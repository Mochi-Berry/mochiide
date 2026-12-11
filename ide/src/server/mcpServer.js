/**
 * Model Context Protocol (MCP) server for agents (Claude Code, other MCP clients).
 *
 *   POST /mcp   JSON-RPC 2.0, "Streamable HTTP" transport answered with plain JSON
 *               (initialize, ping, tools/list, tools/call, resources/list, resources/read,
 *               prompts/list, prompts/get). GET/DELETE /mcp -> 405 (no server push stream).
 *
 * Security: the server listens on 127.0.0.1 only, every request must carry
 * "Authorization: Bearer <token>" (token in .ide/mcp.token, shown in Settings > Debug)
 * and requests that carry a browser Origin other than localhost are refused (DNS rebinding).
 *
 * The tools reuse the IDE's own /api routes through app.request(), so an agent and the
 * workbench see the same behaviour and the same parameter.log lines (kind "mcp.*").
 *
 * Agent <-> live UI bridge: ide_inspector / ide_ui_state run MochiCode Inspector commands
 * (`mochi.state`, `mochi.open("a.js")` ...) inside the open workbench. The page polls
 * GET /api/agent/bridge/poll and answers on POST /api/agent/bridge/result.
 *
 * Connect from a PC (Android: `adb forward tcp:3001 tcp:3001` first):
 *   claude mcp add --transport http mochi-ide http://127.0.0.1:3001/mcp \
 *     --header "Authorization: Bearer <token>"
 */
import * as std from "mbjs:std";
import { IDE_ROOT } from "./paths.js";
import { logParam, noteGap, debugSummary, readLogTail, markLogs, LOG_FILES, cut } from "./debugLog.js";
import { getWorkspace, updateFile, createFile, getDiskWorkspaceRoot } from "./workspaceService.js";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const TOKEN_FILE = `${IDE_ROOT}/.ide/mcp.token`;

/* ---------------- token ---------------- */
function randomHex(bytes) {
  try {
    const f = std.open("/dev/urandom", "rb");
    if (f) {
      const buf = new Uint8Array(bytes);
      f.read(buf.buffer, 0, bytes);
      f.close();
      return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* Windows: no /dev/urandom */
  }
  let out = "";
  for (let i = 0; i < bytes; i += 1) out += Math.floor(Math.random() * 256).toString(16).padStart(2, "0");
  return out;
}

let token = "";
function loadToken() {
  if (token) return token;
  const env = typeof std.getenv === "function" ? std.getenv("MBBIDE_MCP_TOKEN") : "";
  if (env) return (token = env.trim());
  try {
    const saved = std.loadFile(TOKEN_FILE);
    if (saved && saved.trim().length >= 16) return (token = saved.trim());
  } catch {
    /* first run */
  }
  token = randomHex(24);
  try {
    const f = std.open(TOKEN_FILE, "w");
    if (f) { f.puts(token); f.close(); }
  } catch {
    /* .ide not writable: token lives until restart */
  }
  return token;
}

/* ---------------- live UI bridge ---------------- */
const bridge = {
  queue: [], // jobs not yet picked up by the page
  waiting: new Map(), // id -> { resolve, timer }
  lastPoll: 0,
  visible: true, // the page says whether it is on screen (Android freezes hidden WebViews)
  seq: 0
};
const hiddenHint = () => (bridge.visible ? "" : " The workbench page is in the background (app hidden or screen off) and Android pauses it: bring Mochi IDE to the front.");
const uiConnected = () => Date.now() - bridge.lastPoll < 8000;

/* inspector -> agent messages (mochi.agent("...")) and the agent's recent jobs */
const inbox = []; // { at, message, read }
const activity = []; // { at, code, ok, ms, output }
function remember(entry) {
  activity.push(entry);
  if (activity.length > 50) activity.shift();
}

function runInUi(code, { timeoutMs = 30000, silent = false } = {}) {
  if (!uiConnected()) {
    return Promise.resolve({ ok: false, output: `The workbench is not connected (no page polled the agent bridge in the last 8 s). Open the IDE in the app/browser and retry.${hiddenHint()}` });
  }
  const id = `j${++bridge.seq}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      bridge.waiting.delete(id);
      bridge.queue = bridge.queue.filter((j) => j.id !== id);
      resolve({ ok: false, output: `Timed out after ${timeoutMs} ms waiting for the workbench.${hiddenHint()}` });
    }, timeoutMs);
    const started = Date.now();
    bridge.waiting.set(id, {
      resolve: (r) => {
        remember({ at: new Date(started).toISOString(), code: String(code).slice(0, 300), ok: r.ok, ms: Date.now() - started, output: String(r.output || "").slice(0, 300) });
        resolve(r);
      },
      timer
    });
    bridge.queue.push({ id, code: String(code), at: started, silent });
  });
}

/* ---------------- helpers ---------------- */
let appRef = null;
async function callApi(method, path, body) {
  if (!String(path).startsWith("/api/")) throw new Error("path must start with /api/");
  const net = { method: String(method || "GET").toUpperCase(), url: String(path), headers: { host: "127.0.0.1", "x-mbb-trace": "mcp" }, body: "" };
  if (body !== undefined && net.method !== "GET") {
    net.headers["content-type"] = "application/json";
    net.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await appRef.inject(net);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text };
}

const cleanRel = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/+$/, "");
function findFileKey(relPath) {
  const ws = getWorkspace() || {};
  const want = cleanRel(relPath);
  for (const [key, f] of Object.entries(ws.files || {})) {
    if (key === want || (f && cleanRel(f.path) === want)) return { key, file: f, ws };
  }
  return { key: null, file: null, ws };
}

const text = (t) => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) }] });
const fail = (t) => ({ ...text(t), isError: true });
const projectCwd = () => {
  try { return getDiskWorkspaceRoot() || undefined; } catch { return undefined; }
};
const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/* ---------------- tools ---------------- */
const TOOLS = [
  {
    name: "ide_status",
    description: "Overview of the running Mochi IDE: version, open project and its folder on disk, file/folder counts, whether the workbench UI is connected to the agent bridge, API error counts and the feature gaps (GAP.*) noticed so far. Call this first.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const ws = getWorkspace() || {};
      const v = await callApi("GET", "/api/version");
      const s = debugSummary();
      return text({
        version: v.json,
        project: ws.projectOpen ? ws.projectName : null,
        folderOnDisk: projectCwd() || null,
        files: Object.keys(ws.files || {}).length,
        folders: (ws.folders || []).length,
        uiConnected: uiConnected(),
        uiVisible: uiConnected() ? bridge.visible : null,
        unreadInspectorMessages: inbox.filter((x) => !x.read).length,
        api: { total: s.api.total, failed: s.api.failed, errors: s.api.errors, slow: s.api.slow, inflight: s.api.inflight.length },
        gapsByKind: s.gapsByKind,
        logs: LOG_FILES,
        hint: "ide_debug_summary lists each gap; ide_read_log reads boot/ide/parameter logs; ide_inspector drives the live UI."
      });
    }
  },
  {
    name: "ide_debug_summary",
    description: "Missing or broken features recorded since the server started: GAP.* entries (api-missing, vscode-api, node-module, tool-missing, js-error, vue-warn, vue-error, module-missing, asset-missing) with counts, plus the latest failed API calls and the calls still running.",
    inputSchema: { type: "object", properties: {} },
    async run() { return text(debugSummary()); }
  },
  {
    name: "ide_read_log",
    description: "Read the tail of a diagnostic log in .ide/logs. boot = server + workbench boot stages, environment, tools found/missing; ide = DOM interaction trace of the workbench (taps, clicks with labels, menus, modals, errors, api.call/api.done); parameter = every API request/response, shell commands with exit codes, terminal stdin/stdout, extension activation. Use grep (a regular expression) to filter, e.g. 'GAP|FAIL'.",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", enum: ["boot", "ide", "parameter"] },
        tail: { type: "integer", minimum: 1, maximum: 2000, default: 200 },
        grep: { type: "string", description: "regular expression to keep matching lines only" }
      },
      required: ["file"]
    },
    async run({ file, tail = 200, grep = "" }) {
      const r = readLogTail(file, { tail, grep });
      if (!r || r.ok === false) return fail(r ? r.error : "log not found");
      return text(`${r.file} (${r.totalLines} lines${grep ? `, filter /${grep}/` : ""}):\n${r.lines.join("\n")}`);
    }
  },
  {
    name: "ide_mark_log",
    description: "Write a separator '===== MARK <label> =====' into boot.log, ide.log and parameter.log, so the lines of the next reproduction are easy to find.",
    inputSchema: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
    async run({ label }) { return text(markLogs(label)); }
  },
  {
    name: "ide_list_files",
    description: "List the folders and files of the open project (paths relative to the project folder). Files marked lazy are not loaded in memory yet; ide_read_file still reads them from disk.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "only paths under this folder" },
        limit: { type: "integer", minimum: 1, maximum: 20000, default: 1000 }
      }
    },
    async run({ prefix = "", limit = 1000 }) {
      const ws = getWorkspace() || {};
      const pre = cleanRel(prefix);
      const inside = (p) => !pre || p === pre || p.startsWith(`${pre}/`);
      const folders = (ws.folders || []).map(cleanRel).filter(inside);
      const files = Object.values(ws.files || {}).filter((f) => f && inside(cleanRel(f.path)));
      const lines = [...folders.map((d) => `${d}/`), ...files.map((f) => `${cleanRel(f.path)}${f.lazyContent ? "  (lazy)" : ""}`)];
      return text(`${ws.projectOpen ? ws.projectName : "(no project open)"} — ${folders.length} folders, ${files.length} files${lines.length > limit ? `, first ${limit} shown` : ""}\n${lines.slice(0, limit).join("\n")}`);
    }
  },
  {
    name: "ide_read_file",
    description: "Read a text file of the open project (path relative to the project folder). Reads the version open in the IDE, or the file on disk when it is not loaded.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    async run({ path }) {
      const { file } = findFileKey(path);
      if (file && !file.lazyContent && typeof file.content === "string") return text(file.content);
      const root = projectCwd();
      const full = root ? `${root}/${cleanRel(path)}` : null;
      const content = full ? std.loadFile(full) : null;
      if (content === null || content === undefined) return fail(`File not found: ${path}`);
      return text(content);
    }
  },
  {
    name: "ide_write_file",
    description: "Create or overwrite a text file of the open project and save it to disk. When the workbench is open the change goes through the editor (so open tabs update); otherwise the server writes it.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"]
    },
    async run({ path, content }) {
      const rel = cleanRel(path);
      if (!rel || rel.split("/").includes("..")) return fail("path must be relative to the project and must not contain ..");
      if (uiConnected()) {
        const r = await runInUi(`mochi.write(${JSON.stringify(rel)}, ${JSON.stringify(String(content))})`);
        return r.ok ? text(r.output) : fail(r.output);
      }
      let { key } = findFileKey(rel);
      if (!key) {
        const created = createFile(rel);
        key = created && (created.key || (created.file && created.file.key));
        if (!key) key = findFileKey(rel).key;
      }
      if (!key || !updateFile(key, String(content))) return fail(`Could not write ${rel}`);
      return text(`Saved ${rel} (${String(content).length} chars). The workbench is closed; it shows the file on next load.`);
    }
  },
  {
    name: "ide_exec",
    description: "Run a shell command (sh, with a timeout; stdin closed) on the IDE host — on Android inside the Alpine Linux guest. Runs in the project folder unless cwd is given. Returns exit code, stdout and stderr.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string", description: "absolute folder; default the project folder" },
        timeoutMs: { type: "integer", minimum: 1000, maximum: 600000, default: 60000 }
      },
      required: ["command"]
    },
    async run({ command, cwd, timeoutMs = 60000 }) {
      const r = await callApi("POST", "/api/terminal/exec", { shellMode: "sh", command, cwd: cwd || projectCwd(), timeoutMs });
      const j = r.json || {};
      const out = [
        `exit ${j.exitCode ?? j.code ?? (j.ok ? 0 : "?")}${j.timedOut ? " (timed out)" : ""}`,
        j.stdout || j.output || "",
        j.stderr ? `--- stderr ---\n${j.stderr}` : ""
      ].filter(Boolean).join("\n");
      return j.ok === false ? fail(out) : text(out);
    }
  },
  {
    name: "ide_git",
    description: "Run git in the open project's folder, e.g. args 'status --short', 'log --oneline -10', 'diff'. Same as ide_exec with 'git <args>'.",
    inputSchema: { type: "object", properties: { args: { type: "string" } }, required: ["args"] },
    async run({ args }) {
      return TOOLS.find((t) => t.name === "ide_exec").run({ command: `git ${args}`, cwd: projectCwd(), timeoutMs: 120000 });
    }
  },
  {
    name: "ide_inspector",
    description: "Run a MochiCode Inspector command inside the live workbench UI (needs the IDE open). JavaScript expression with the `mochi` API, e.g. mochi.state, mochi.open('src/a.js'), mochi.modal('settings'), mochi.dom('.mbb-statusbar'), mochi.menu(), mochi.errors(), mochi.help(). Returns what the expression returns (awaited).",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string" }, timeoutMs: { type: "integer", minimum: 1000, maximum: 120000, default: 30000 } },
      required: ["code"]
    },
    async run({ code, timeoutMs = 30000 }) {
      const r = await runInUi(code, { timeoutMs });
      return r.ok ? text(r.output || "(no output)") : fail(r.output);
    }
  },
  {
    name: "ide_ui_state",
    description: "Snapshot of the live workbench: open project, active file, tabs, cursor, terminal tabs, open modal and menu, visible error banners, window size. Needs the IDE open.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const r = await runInUi("mochi.snapshot()", { silent: true });
      return r.ok ? text(r.output) : fail(r.output);
    }
  },
  {
    name: "ide_inspector_inbox",
    description: "Messages the user typed for you in the MochiCode Inspector terminal with mochi.agent(\"...\") (instructions, what they see on screen, feedback). Returns the unread ones and marks them read; all=true returns the last 50 again.",
    inputSchema: { type: "object", properties: { all: { type: "boolean", default: false } } },
    async run({ all = false }) {
      const list = all ? inbox.slice(-50) : inbox.filter((m) => !m.read);
      for (const m of list) m.read = true;
      if (!list.length) return text(all ? "No messages yet." : "No unread messages. (The user writes them with mochi.agent(\"...\") in a mochicode terminal.)");
      return text(list.map((m) => `[${m.at}] ${m.message}`).join("\n"));
    }
  },
  {
    name: "ide_extensions",
    description: "VS Code extensions in the IDE. action list = installed extensions; details = manifest/readme info of id; activate = run the extension's activate() in the extension host and report errors and missing vscode APIs (also in ide_debug_summary).",
    inputSchema: {
      type: "object",
      properties: { action: { type: "string", enum: ["list", "details", "activate"] }, id: { type: "string" } },
      required: ["action"]
    },
    async run({ action, id }) {
      if (action === "list") return text((await callApi("GET", "/api/extensions")).json);
      if (!id) return fail("id is required");
      if (action === "details") return text((await callApi("GET", `/api/extensions/details?id=${encodeURIComponent(id)}`)).json);
      const r = await callApi("POST", "/api/extensions/activate", { id });
      const gaps = debugSummary().gaps.filter((g) => g.extension === id || String(g.detail).includes(id));
      return (r.json && r.json.ok === false ? fail : text)({ result: r.json, gaps });
    }
  },
  {
    name: "ide_api",
    description: "Call any IDE HTTP route under /api/ directly (method, path with query, JSON body). For features without a dedicated tool, e.g. GET /api/scm/status, POST /api/workspace/clone-git. Returns status and JSON.",
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"], default: "GET" },
        path: { type: "string" },
        body: { type: "object" }
      },
      required: ["path"]
    },
    async run({ method = "GET", path, body }) {
      const r = await callApi(method, path, body);
      return (r.status >= 400 ? fail : text)(`HTTP ${r.status}\n${r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text}`.slice(0, 200000));
    }
  }
];

const RESOURCES = [
  { uri: "mochi-ide://logs/boot", name: "boot.log", mimeType: "text/plain", description: "Server and workbench boot stages, environment, tools found/missing" },
  { uri: "mochi-ide://logs/ide", name: "ide.log", mimeType: "text/plain", description: "DOM interaction trace of the workbench (last 400 lines)" },
  { uri: "mochi-ide://logs/parameter", name: "parameter.log", mimeType: "text/plain", description: "API calls, shell commands, terminal I/O, extension host (last 400 lines)" },
  { uri: "mochi-ide://debug/summary", name: "Feature gaps", mimeType: "application/json", description: "GAP.* registry and recent failures" }
];

const PROMPTS = [
  {
    name: "trace_feature_gap",
    description: "Find why an IDE feature is missing or broken, using the logs and the live UI",
    arguments: [{ name: "feature", description: "what does not work, e.g. 'git clone leaves the explorer empty'", required: true }]
  }
];

/* ---------------- JSON-RPC ---------------- */
async function handleMessage(msg, version) {
  const { id, method, params = {} } = msg || {};
  const isNotification = id === undefined || id === null;
  const reply = (result) => (isNotification ? null : { jsonrpc: "2.0", id, result });
  const error = (code, message) => (isNotification ? null : { jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: "mochi-ide", title: "Mochi IDE", version },
        instructions: "Mochi IDE (mobile/desktop IDE on the MochiBerry runtime). Start with ide_status. Diagnose with ide_debug_summary and ide_read_log (boot/ide/parameter; ide_mark_log before reproducing). Edit with ide_list_files/ide_read_file/ide_write_file, run with ide_exec/ide_git, drive the live UI with ide_inspector (mochi.help() lists the API; what you run is echoed in the user's mochicode terminal). The user can write to you from that terminal with mochi.agent(\"...\"): read it with ide_inspector_inbox whenever ide_status shows unreadInspectorMessages."
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return error(-32602, `Unknown tool: ${params.name}`);
      const t0 = Date.now();
      try {
        const out = await tool.run(params.arguments || {});
        logParam(out.isError ? "mcp.tool.FAIL" : "mcp.tool", { tool: tool.name, args: cut(JSON.stringify(params.arguments || {}), 300), ms: Date.now() - t0 });
        return reply(out);
      } catch (err) {
        logParam("mcp.tool.ERROR", { tool: tool.name, error: err, ms: Date.now() - t0 });
        return reply(fail(`${tool.name} failed: ${err && err.message ? err.message : err}`));
      }
    }
    case "resources/list":
      return reply({ resources: RESOURCES });
    case "resources/templates/list":
      return reply({ resourceTemplates: [] });
    case "resources/read": {
      const uri = String(params.uri || "");
      const m = uri.match(/^mochi-ide:\/\/logs\/(boot|ide|parameter)$/);
      if (m) {
        const r = readLogTail(m[1], { tail: 400 });
        return reply({ contents: [{ uri, mimeType: "text/plain", text: r && r.lines ? r.lines.join("\n") : "" }] });
      }
      if (uri === "mochi-ide://debug/summary") return reply({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify(debugSummary(), null, 2) }] });
      return error(-32002, `Resource not found: ${uri}`);
    }
    case "prompts/list":
      return reply({ prompts: PROMPTS });
    case "prompts/get": {
      if (params.name !== "trace_feature_gap") return error(-32602, `Unknown prompt: ${params.name}`);
      const feature = (params.arguments && params.arguments.feature) || "(unspecified)";
      return reply({
        description: PROMPTS[0].description,
        messages: [{
          role: "user",
          content: {
            type: "text",
            text: `In Mochi IDE this does not work: ${feature}\n1. ide_status and ide_debug_summary.\n2. ide_mark_log "repro", then reproduce (ide_inspector if it is a UI action).\n3. ide_read_log parameter / ide / boot with grep 'GAP|FAIL|ERROR' and the feature's API path.\n4. Name the missing piece (route, vscode API, tool, module) and propose the fix.`
          }
        }]
      });
    }
    default:
      if (isNotification) return null;
      noteGap("mcp-method", String(method), { quiet: true });
      return error(-32601, `Method not found: ${method}`);
  }
}

function originAllowed(origin) {
  if (!origin) return true; // MCP clients (CLI) send no Origin
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin));
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) {
    try { return JSON.parse(req.body); } catch { return undefined; }
  }
  return undefined;
}

export function registerMcpRoutes(app, { version = "dev" } = {}) {
  appRef = app;
  loadToken();

  app.post("/mcp", async (req, res) => {
    const h = req.headers || {};
    if (!originAllowed(h.origin)) {
      res.status(403).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } });
      return;
    }
    const auth = String(h.authorization || "");
    if (auth !== `Bearer ${loadToken()}`) {
      logParam("mcp.DENIED", { reason: auth ? "wrong token" : "no Authorization header" });
      res.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: send 'Authorization: Bearer <token>' (Mochi IDE > Settings > Debug > MCP)" } });
      return;
    }
    const body = readBody(req);
    if (body === undefined) {
      res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const messages = Array.isArray(body) ? body : [body];
    const out = [];
    for (const m of messages) {
      if (m && m.method && !String(m.method).startsWith("notifications/")) logParam("mcp", { method: m.method, tool: m.params && m.params.name });
      const r = await handleMessage(m, version);
      if (r) out.push(r);
    }
    if (!out.length) {
      res.status(202).send("");
      return;
    }
    res.json(Array.isArray(body) ? out : out[0]);
  });
  const noStream = (_req, res) => {
    res.status(405).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This server answers POST /mcp with JSON only (no SSE stream)." } });
  };
  app.get("/mcp", noStream);
  app.delete("/mcp", noStream);

  /* connection info for Settings > Debug (same-origin page only: no CORS headers are sent) */
  app.get("/api/agent/mcp-info", (req, res) => {
    const host = String((req.headers && req.headers.host) || "127.0.0.1:3001");
    const url = `http://${host.replace(/^localhost/, "127.0.0.1")}/mcp`;
    res.json({
      ok: true,
      url,
      token: loadToken(),
      tools: TOOLS.map((t) => t.name),
      uiConnected: uiConnected(),
      claudeCode: `claude mcp add --transport http mochi-ide ${url} --header "Authorization: Bearer ${loadToken()}"`,
      json: { mcpServers: { "mochi-ide": { type: "http", url, headers: { Authorization: `Bearer ${loadToken()}` } } } }
    });
  });

  /* inspector <-> agent conversation */
  app.post("/api/agent/inbox", (req, res) => {
    if (!originAllowed(req.headers && req.headers.origin)) { res.status(403).json({ ok: false }); return; }
    const body = readBody(req) || {};
    const message = String(body.message || "").trim().slice(0, 4000);
    if (!message) { res.status(400).json({ ok: false, error: "message is required" }); return; }
    inbox.push({ at: new Date().toISOString(), message, read: false });
    if (inbox.length > 200) inbox.shift();
    logParam("agent.inbox", { message: cut(message, 200) });
    res.json({ ok: true, unread: inbox.filter((m) => !m.read).length });
  });
  app.get("/api/agent/activity", (_req, res) => {
    res.json({ ok: true, uiConnected: uiConnected(), unread: inbox.filter((m) => !m.read).length, inbox: inbox.slice(-20), jobs: activity.slice(-20) });
  });

  /* the workbench page picks agent jobs up here */
  app.get("/api/agent/bridge/poll", (req, res) => {
    if (!originAllowed(req.headers && req.headers.origin)) { res.status(403).json({ ok: false }); return; }
    bridge.lastPoll = Date.now();
    bridge.visible = !(req.query && req.query.visible === "0");
    // a hidden page may freeze before it answers: keep the jobs until it is visible again
    const jobs = bridge.visible ? bridge.queue.splice(0, 4) : [];
    res.json({ ok: true, jobs });
  });
  app.post("/api/agent/bridge/result", (req, res) => {
    if (!originAllowed(req.headers && req.headers.origin)) { res.status(403).json({ ok: false }); return; }
    const body = readBody(req) || {};
    const w = bridge.waiting.get(String(body.id));
    if (w) {
      clearTimeout(w.timer);
      bridge.waiting.delete(String(body.id));
      w.resolve({ ok: body.ok !== false, output: String(body.output ?? "") });
    }
    res.json({ ok: true, matched: !!w });
  });
}
