/**
 * Platform-neutral core of the Mochi IDE MCP server ("mcpCore").
 *
 * Both server stacks embed this file:
 *   - mbjs embedded server (ide/src/server/mcpServer.js) — the full IDE on :8080
 *   - Node UI server       (ide/server/mcpRoutes.js)     — dev/node hosting on :3001
 *
 * Everything platform-specific comes in through `deps`, so the tool behaviour,
 * the bridge protocol and the auth model are identical on both:
 *
 *   deps.version          server version string
 *   deps.logs             debugLog module (logParam, noteGap, noteFeature, debugSummary,
 *                         readLogTail, markLogs, gapJournal, searchLogs, featureReport,
 *                         debugReport, LOG_FILES, cut)
 *   deps.workspace        { getWorkspace(), projectCwd(), createFile(rel), updateFile(key, content) }
 *   deps.exec             optional direct shell for ide_exec when /api/terminal/exec is unavailable
 *   deps.callApi          (method, path, body) => Promise<{ status, json, text }>
 *   deps.token            { load(): string }  (reads/creates the persistent token)
 *   deps.readFileText     (absPath) => string | null
 *   deps.allowRemoteFrom  () => boolean  (true → accept non-localhost Origin)
 */

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export function createMcpCore(deps) {
  const {
    version = "dev",
    logs,
    workspace,
    callApi,
    token,
    readFileText,
    allowRemoteFrom = () => false,
    run = null /* { writeFileInsideProject } — reserved */
  } = deps;
  const { logParam, noteGap, noteFeature, debugSummary, readLogTail, markLogs, gapJournal, searchLogs, featureReport, debugReport, LOG_FILES, cut } = logs;

  const getToken = () => {
    try {
      return token.load();
    } catch {
      return "";
    }
  };
  const loadToken = getToken;

  /* ---------------- live UI bridge ---------------- */
  const bridge = {
    queue: [], // jobs not yet picked up by the page
    waiting: new Map(), // id -> { resolve, timer }
    lastPoll: 0,
    visible: true, // the page says whether it is on screen (WebView hidden / screen off)
    seq: 0
  };
  const hiddenHint = () => (bridge.visible ? "" : " The workbench page is in the background (app hidden): bring Mochi IDE to the front for the answer.");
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
      // A backgrounded workbench is slower (timers are throttled, the screen may be off):
      // give it more time instead of dropping the job.
      const waitMs = bridge.visible ? timeoutMs : Math.max(timeoutMs, 180000);
      const timer = setTimeout(() => {
        bridge.waiting.delete(id);
        bridge.queue = bridge.queue.filter((j) => j.id !== id);
        resolve({ ok: false, output: `Timed out after ${waitMs} ms waiting for the workbench.${hiddenHint()}` });
      }, waitMs);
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

  const cleanRel = (p) => String(p || "").replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/+$/, "");
  function findFileKey(relPath) {
    const ws = workspace.getWorkspace() || {};
    const want = cleanRel(relPath);
    for (const [key, f] of Object.entries(ws.files || {})) {
      if (key === want || (f && cleanRel(f.path) === want)) return { key, file: f, ws };
    }
    return { key: null, file: null, ws };
  }
  const projectCwd = () => {
    try {
      return workspace.projectCwd() || undefined;
    } catch {
      return undefined;
    }
  };

  const text = (t) => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) }] });
  const fail = (t) => ({ ...text(t), isError: true });

  /* ---------------- tools ---------------- */
  const TOOLS = [
    {
      name: "ide_status",
      description: "Overview of the running Mochi IDE: version, open project and its folder on disk, file/folder counts, whether the workbench UI is connected to the agent bridge, which host tools are missing (features blocked by them), features failing at runtime, API error counts and the feature gaps (GAP.*) noticed so far. Call this first.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const ws = workspace.getWorkspace() || {};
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
          missingTools: s.tools.missing,
          blockedFeatures: s.features.blocked.map((b) => `${b.feature} (needs ${(b.needs || []).join("|")})`),
          failingFeatures: s.features.failing.map((b) => `${b.feature} x${b.fail}`),
          gapsByKind: s.gapsByKind,
          logs: LOG_FILES,
          hint: "ide_missing_features gives the whole 'needs work' ledger; ide_read_log reads boot/ide/parameter/gaps logs; ide_inspector and ide_ui_* drive the live UI."
        });
      }
    },
    {
      name: "ide_debug_summary",
      description: "Missing or broken features recorded since the server started: GAP.* entries (api-missing, vscode-api, node-module, tool-missing, js-error, vue-warn, vue-error, module-missing, asset-missing, feature-fail, feature-blocked) with counts, missing host tools, per-feature status, client usage counters, plus the latest failed API calls and the calls still running.",
      inputSchema: { type: "object", properties: {} },
      async run() { return text(debugSummary()); }
    },
    {
      name: "ide_read_log",
      description: "Read the tail of a diagnostic log in .ide/logs. boot = server + workbench boot stages, environment, tools found/missing; ide = DOM interaction trace of the workbench (taps, clicks with labels, menus, modals, errors, api.call/api.done); parameter = every API request/response, shell commands with exit codes, terminal stdin/stdout, extension activation; gaps = persistent GAP journal (works across restarts — the definitive 'which features are missing' ledger). Use grep (a regular expression) to filter, e.g. 'GAP|FAIL'.",
      inputSchema: {
        type: "object",
        properties: {
          file: { type: "string", enum: ["boot", "ide", "parameter", "gaps"] },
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
        const ws = workspace.getWorkspace() || {};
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
        const content = full ? readFileText(full) : null;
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
        if (!key && workspace.createFile) {
          const created = workspace.createFile(rel);
          key = created && (created.key || (created.file && created.file.key));
          if (!key) key = findFileKey(rel).key;
        }
        if (!key || !workspace.updateFile(key, String(content))) return fail(`Could not write ${rel}`);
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
      description: "Call any IDE HTTP route under /api/ directly (method, path with query, JSON body). For features without a dedicated tool, e.g. GET /api/scm/status, POST /api/workspace/project. Returns status and JSON.",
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
    },
    {
      name: "ide_missing_features",
      description: "The 'fitur yang masih kurang' ledger: features blocked because a host tool is missing (git, curl, unzip, ...), features that failed at runtime (counted per feature, e.g. api or button), and what the user clicks most (usage counts). Call this first when the user reports something does not work.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const s = debugSummary();
        const f = featureReport();
        return text({
          runId: s.runId,
          missingTools: s.tools.missing,
          blocked: f.blocked.map((b) => ({ feature: b.feature, needs: b.needs, why: b.why })),
          failing: f.failing.map((b) => ({ feature: b.feature, count: b.fail, lastError: b.extra && b.extra.error })),
          gapsByKind: s.gapsByKind,
          topUsed: f.used.slice(0, 12).map((b) => ({ feature: b.feature, count: b.used }))
        });
      }
    },
    {
      name: "ide_debug_gaps",
      description: "The persistent GAP journal (.ide/logs/gaps.log): one JSON record per gap event with timestamps, counts, source and error. Shows cumulative gaps across restarts. tail limits records.",
      inputSchema: {
        type: "object",
        properties: { tail: { type: "integer", minimum: 1, maximum: 1000, default: 100 } }
      },
      async run({ tail = 100 }) {
        const j = gapJournal({ tail });
        return text({ totalRecords: j.totalRecords, tallyByType: j.tallyByType, records: j.records });
      }
    },
    {
      name: "ide_debug_search",
      description: "Grep across all .ide/logs files (ide.log, parameter.log, boot.log, gaps.log). Case-insensitive substring or /regular expression/.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
          file: { type: "string", enum: ["all", "ide", "parameter", "boot", "gaps"], default: "all" },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 80 }
        },
        required: ["query"]
      },
      async run({ query, file = "all", limit = 80 }) {
        const r = searchLogs({ query, file, limit });
        if (!r.ok) return fail(r.error || "search failed");
        if (!r.hits.length) return text("No match.");
        return text(`${r.hits.length} hit(s)${r.truncated ? " (truncated)" : ""}:\n${r.hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join("\n")}`);
      }
    },
    {
      name: "ide_debug_report",
      description: "One human-readable digest of everything: boot stages and failures, missing host tools, blocked/failing features, gap tally, recent API failures and top used features. Paste into a bug report or read to understand what needs work.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        return text(debugReport());
      }
    },
    {
      name: "ide_workspace_search",
      description: "Search the text of the open workspace files (case-insensitive substring). Returns path:line: text matches. Use it to find symbols, TODOs and call sites without shelling out.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 300, default: 80 }
        },
        required: ["query"]
      },
      async run({ query, limit = 80 }) {
        const ws = workspace.getWorkspace() || {};
        const q = String(query || "").toLowerCase();
        if (!q) return fail("query is required");
        const hits = [];
        let skipped = 0;
        for (const f of Object.values(ws.files || {})) {
          if (f.lazyContent) { skipped += 1; continue; }
          const lines = String(f.content || "").split("\n");
          for (let i = 0; i < lines.length && hits.length < limit; i += 1) {
            if (lines[i].toLowerCase().includes(q)) hits.push(`${f.path}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
          }
          if (hits.length >= limit) break;
        }
        const note = skipped ? `\n(${skipped} lazy large file(s) not searched; use ide_exec with grep/ripgrep for those)` : "";
        return text(hits.length ? hits.join("\n") + note : `No match${note}`);
      }
    },
    {
      name: "ide_scm_status",
      description: "Git status of the open project's folder: branch, upstream ahead/behind and changed files (porcelain).",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const r = await callApi("GET", "/api/scm/status");
        const j = r.json || {};
        if (r.status >= 400 || j.ok === false) return fail(j.error || `HTTP ${r.status}`);
        return text(JSON.stringify(j, null, 2));
      }
    },
    {
      name: "ide_scm_diff",
      description: "Git diff of the open project. path limits to one file; staged=true diffs the index instead of the working tree.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
          staged: { type: "boolean", default: false }
        }
      },
      async run({ path = "", staged = false }) {
        const qs = new URLSearchParams();
        if (path) qs.set("path", path);
        if (staged) qs.set("staged", "1");
        const r = await callApi("GET", `/api/scm/diff?${qs}`);
        if (r.status >= 400) return fail(`HTTP ${r.status}`);
        const j = r.json || {};
        return text(String(j.diff ?? j.output ?? j.stdout ?? JSON.stringify(j, null, 2)).slice(0, 60000));
      }
    },
    {
      name: "ide_ui_click",
      description: "Click a UI element in the open workbench by visible text (fuzzy, case-insensitive: 'Save', 'Git Clone') or CSS selector ('.pastel-modal .tool-pill'). Requires the IDE window open.",
      inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
      async run({ target }) {
        const r = await runInUi(`mochi.click(${JSON.stringify(String(target))})`, { timeoutMs: 15000 });
        return r.ok ? text(r.output) : fail(r.output);
      }
    },
    {
      name: "ide_ui_fill",
      description: "Set the value of an input/textarea in the open workbench by CSS selector. Fires input+change events, works for Monaco-backed form fields.",
      inputSchema: {
        type: "object",
        properties: { selector: { type: "string" }, value: { type: "string" } },
        required: ["selector", "value"]
      },
      async run({ selector, value }) {
        const r = await runInUi(`mochi.fill(${JSON.stringify(String(selector))}, ${JSON.stringify(String(value))})`, { timeoutMs: 15000 });
        return r.ok ? text(r.output) : fail(r.output);
      }
    },
    {
      name: "ide_ui_hotkey",
      description: "Press a key combination in the open workbench, e.g. 'mod+s' (save), 'mod+shift+p' (command palette / quick open), 'escape'. 'mod' = ctrl on Linux/Windows, cmd on macOS.",
      inputSchema: { type: "object", properties: { combo: { type: "string" } }, required: ["combo"] },
      async run({ combo }) {
        const r = await runInUi(`mochi.hotkey(${JSON.stringify(String(combo))})`, { timeoutMs: 10000 });
        return r.ok ? text(r.output) : fail(r.output);
      }
    },
    {
      name: "ide_ui_wait",
      description: "Wait for a CSS selector to appear in the workbench (or for N ms with no selector). Use after a click that opens a modal or menu before scraping it with ide_ui_inspect/ide_inspector.",
      inputSchema: {
        type: "object",
        properties: {
          selector: { type: "string", description: "CSS selector to wait for; omit to just sleep" },
          ms: { type: "integer", minimum: 50, maximum: 30000, default: 300 }
        }
      },
      async run({ selector, ms = 300 }) {
        const code = selector
          ? `mochi.until(${JSON.stringify(String(selector))}, ${Math.max(50, Math.min(30000, Number(ms) || 3000))})`
          : `mochi.wait(${Math.max(0, Math.min(10000, Number(ms) || 300))})`;
        const r = await runInUi(code, { timeoutMs: Number(ms) + 8000 || 35000 });
        return r.ok ? text(r.output) : fail(r.output);
      }
    },

    /* ---------------- workspace live-sync (fingerprint) ---------------- */
    {
      name: "ide_workspace_fingerprint",
      description: "Cheap fingerprint of the open project's on-disk tree (paths + sizes folded into a hash). Call it twice to detect whether files changed on disk outside the IDE (another process, git, a device on the hotspot) — a different hash means the Explorer will live-sync. Also reports the entry count and the root folder.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const r = await callApi("GET", "/api/workspace/fingerprint");
        if (r.status >= 400 || !r.json) return fail(`HTTP ${r.status}`);
        const j = r.json;
        return text(`${j.hash}  (${j.entries} entries${j.truncated ? ", truncated" : ""})\nroot: ${j.root}`);
      }
    },

    /* ---------------- preferences backup / restore ---------------- */
    {
      name: "ide_prefs_export",
      description: "Build a portable preferences bundle (theme, panel style, layout, language, feature flags, agent settings, workspace state, the active theme). Returns the bundle JSON — save it, or POST it to ide_prefs_import on another machine/instance to clone the setup. Secrets (agent API keys) are excluded unless includeSecrets is set.",
      inputSchema: {
        type: "object",
        properties: {
          includeSecrets: { type: "boolean", default: false, description: "also include agent API keys (sensitive)" }
        }
      },
      async run({ includeSecrets = false }) {
        const r = await callApi("POST", "/api/preferences/export", { preferences: {}, includeSecrets });
        if (r.status >= 400 || !r.json || !r.json.ok) return fail(`HTTP ${r.status} ${JSON.stringify(r.json)}`);
        const b = r.json.bundle;
        return text(JSON.stringify({ schemaVersion: b.schemaVersion, ideVersion: b.ideVersion, exportedAt: b.exportedAt, preferences: b.preferences, workspace: b.workspace, theme: b.theme ? "included" : null, bundle: b }, null, 2).slice(0, 120000));
      }
    },
    {
      name: "ide_prefs_import",
      description: "Restore a preferences bundle produced by ide_prefs_export (pass it back as `bundle`), or fetch one from a URL. Applies settings with per-key fallback — unknown/future keys are skipped, invalid values fall back to defaults, so a bundle from a different IDE version never hard-fails. Server-owned parts (theme, workspace) only apply on the owner instance.",
      inputSchema: {
        type: "object",
        properties: {
          bundle: { type: "object", description: "a preferences bundle object" },
          url: { type: "string", description: "http(s) URL serving a preferences bundle (used when bundle is omitted)" },
          restoreWorkspace: { type: "boolean", default: true },
          restoreTheme: { type: "boolean", default: true }
        }
      },
      async run({ bundle, url, restoreWorkspace = true, restoreTheme = true }) {
        const path = url ? "/api/preferences/import-url" : "/api/preferences/import";
        const body = url ? { url, restoreWorkspace, restoreTheme } : { bundle, restoreWorkspace, restoreTheme };
        if (!url && !bundle) return fail("Provide either `bundle` or `url`.");
        const r = await callApi("POST", path, body);
        if (r.status >= 400 || !r.json || !r.json.ok) return fail(`HTTP ${r.status} ${JSON.stringify(r.json)}`);
        const j = r.json;
        const applied = Object.keys(j.preferences || {}).length;
        return text([
          `gate: ${j.gate}`,
          `client settings applied: ${applied}`,
          j.appliedThemeId ? `theme installed: ${j.appliedThemeId}` : "theme: kept",
          `workspace merged: ${j.workspaceApplied ? "yes" : "no"}`,
          ...(j.notes || []).map((n) => `note: ${n}`)
        ].join("\n"));
      }
    },
    {
      name: "ide_prefs_snapshots",
      description: "List the local preference snapshots (timestamped backups kept in .ide/preferences/backups, last 20) or restore one by name. Owner only.",
      inputSchema: {
        type: "object",
        properties: {
          restore: { type: "string", description: "snapshot name to restore (from the list)" }
        }
      },
      async run({ restore = "" }) {
        if (restore) {
          const snap = await callApi("GET", `/api/preferences/snapshots/${encodeURIComponent(restore)}`);
          if (snap.status >= 400 || !snap.json || !snap.json.ok) return fail(`snapshot not found: HTTP ${snap.status}`);
          const imp = await callApi("POST", "/api/preferences/import", { bundle: snap.json.bundle });
          if (!imp.json || !imp.json.ok) return fail(`restore failed: HTTP ${imp.status}`);
          return text(`Restored snapshot "${restore}" (gate ${imp.json.gate}).`);
        }
        const r = await callApi("GET", "/api/preferences/snapshots");
        if (r.status >= 400 || !r.json || !r.json.ok) return fail(`HTTP ${r.status}`);
        const snaps = r.json.snapshots || [];
        return snaps.length
          ? text(snaps.map((s) => `${s.name}${s.ideVersion ? `  (IDE ${s.ideVersion})` : ""}`).join("\n"))
          : text("No snapshots yet.");
      }
    },

    /* ---------------- devtools inspection (CDP: network / cpu / heap) ---------------- */
    {
      name: "ide_devtools_network",
      description: "Chrome-DevTools-grade Network waterfall of the IDE's own browser page (DNS/TCP/TLS/TTFB timings, statuses, priorities, WebSocket frames) captured over CDP — invisible to page-level fetch hooks. Needs a reachable Chromium with the CDP port open (MOCHI_CDP_PORT); otherwise returns the reason it is unavailable.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, maximum: 500, default: 30 } }
      },
      async run({ limit = 30 }) {
        const r = await callApi("GET", `/api/devtools/network?limit=${Math.max(1, Math.min(500, Number(limit) || 30))}`);
        return (r.status >= 400 ? fail : text)(JSON.stringify(r.json, null, 2).slice(0, 60000));
      }
    },
    {
      name: "ide_devtools_profile",
      description: "Start or stop a sampled V8 CPU profile of the IDE page (a real flamegraph with C++/JS frames — not performance.now() around a function). Call with start:true, do some work in the UI (ide_ui_click ...), then call with start:false to get the profile summary.",
      inputSchema: {
        type: "object",
        properties: { start: { type: "boolean", default: true } }
      },
      async run({ start = true }) {
        const r = await callApi("POST", start ? "/api/devtools/profile/start" : "/api/devtools/profile/stop");
        return (r.status >= 400 ? fail : text)(JSON.stringify(r.json, null, 2).slice(0, 60000));
      }
    },
    {
      name: "ide_devtools_heap",
      description: "Take a Heap snapshot of the IDE page over CDP (the object graph with retainers) — unreachable from page JS, which cannot see the GC heap. Useful to find leaks / what is holding memory. Needs a reachable Chromium with the CDP port open.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const r = await callApi("POST", "/api/devtools/heap-snapshot");
        return (r.status >= 400 ? fail : text)(JSON.stringify(r.json, null, 2).slice(0, 60000));
      }
    }
  ];

  const RESOURCES = [
    { uri: "mochi-ide://logs/boot", name: "boot.log", mimeType: "text/plain", description: "Server and workbench boot stages, environment, tools found/missing" },
    { uri: "mochi-ide://logs/ide", name: "ide.log", mimeType: "text/plain", description: "DOM interaction trace of the workbench (last 400 lines)" },
    { uri: "mochi-ide://logs/parameter", name: "parameter.log", mimeType: "text/plain", description: "API calls, shell commands, terminal I/O, extension host (last 400 lines)" },
    { uri: "mochi-ide://logs/gaps", name: "gaps.log", mimeType: "text/plain", description: "Persistent GAP journal: one record per missing/broken-feature event, survives restarts (last 400 lines)" },
    { uri: "mochi-ide://debug/summary", name: "Feature gaps", mimeType: "application/json", description: "GAP.* registry and recent failures" },
    { uri: "mochi-ide://debug/features", name: "Feature status", mimeType: "application/json", description: "features blocked by missing tools, failing at runtime, and used most" },
    { uri: "mochi-ide://debug/report", name: "Debug report", mimeType: "text/plain", description: "One-page digest: boot stages, missing tools, blocked/failing features, gaps, recent failures" }
  ];

  const PROMPTS = [
    {
      name: "trace_feature_gap",
      description: "Find why an IDE feature is missing or broken, using the logs and the live UI",
      arguments: [{ name: "feature", description: "what does not work, e.g. 'git clone leaves the explorer empty'", required: true }]
    },
    {
      name: "audit_missing_features",
      description: "Read the whole IDE debug surface and list the features that still need work (no live reproduction needed)",
      arguments: []
    },
    {
      name: "connect_from_claude_code",
      description: "Step-by-step: connect Claude Code (or any MCP client) to this IDE and prove it can open files, read logs and drive the workbench",
      arguments: []
    }
  ];

  /* ---------------- JSON-RPC ---------------- */
  async function handleMessage(msg, versionOverride) {
    const serverVersion = versionOverride || version;
    const { id, method, params = {} } = msg || {};
    const isNotification = id === undefined || id === null;
    const reply = (result) => (isNotification ? null : { jsonrpc: "2.0", id, result });
    const error = (code, message) => (isNotification ? null : { jsonrpc: "2.0", id, error: { code, message } });

    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false }, logging: {} },
          serverInfo: { name: "mochi-ide", title: "Mochi IDE", version: serverVersion },
          instructions: "Mochi IDE (mobile/desktop IDE on the MochiBerry runtime). Start with ide_status. To find missing/broken features: ide_missing_features, then ide_debug_gaps and ide_debug_report; ide_read_log (boot/ide/parameter/gaps) and ide_debug_search dig deeper. Edit with ide_list_files/ide_read_file/ide_write_file (ide_workspace_search searches contents). Run with ide_exec / ide_scm_status / ide_scm_diff / ide_git. Drive the live UI with ide_ui_click / ide_ui_fill / ide_ui_hotkey / ide_ui_wait, or anything via ide_inspector (mochi.help() lists the in-page API; what you run is echoed in the user's mochicode terminal). The user can write to you from that terminal with mochi.agent(\"...\"): read it with ide_inspector_inbox whenever ide_status shows unreadInspectorMessages."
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
          noteFeature(`mcp:${tool.name}`, out.isError ? "fail" : "used");
          logParam(out.isError ? "mcp.tool.FAIL" : "mcp.tool", { tool: tool.name, args: cut(JSON.stringify(params.arguments || {}), 300), ms: Date.now() - t0 });
          return reply(out);
        } catch (err) {
          noteFeature(`mcp:${tool.name}`, "fail", { error: err && err.message ? err.message : String(err) });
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
        const m = uri.match(/^mochi-ide:\/\/logs\/(boot|ide|parameter|gaps)$/);
        if (m) {
          const r = readLogTail(m[1], { tail: 400 });
          return reply({ contents: [{ uri, mimeType: "text/plain", text: r && r.lines ? r.lines.join("\n") : "" }] });
        }
        if (uri === "mochi-ide://debug/summary") return reply({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify(debugSummary(), null, 2) }] });
        if (uri === "mochi-ide://debug/features") return reply({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify(featureReport(), null, 2) }] });
        if (uri === "mochi-ide://debug/report") return reply({ contents: [{ uri, mimeType: "text/plain", text: debugReport() }] });
        return error(-32002, `Resource not found: ${uri}`);
      }
      case "prompts/list":
        return reply({ prompts: PROMPTS });
      case "prompts/get": {
        const name = String(params.name || "");
        const args = params.arguments || {};
        const prompt = PROMPTS.find((p) => p.name === name);
        if (!prompt) return error(-32602, `Unknown prompt: ${params.name}`);
        if (name === "trace_feature_gap") {
          const feature = args.feature || "(unspecified)";
          return reply({
            description: prompt.description,
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: `In Mochi IDE this does not work: ${feature}\n1. ide_status, ide_missing_features and ide_debug_summary.\n2. ide_mark_log "repro", then reproduce (ide_inspector / ide_ui_click if it is a UI action).\n3. ide_read_log parameter / ide / boot / gaps with grep 'GAP|FAIL|ERROR' and the feature's API path (ide_debug_search for a cross-log grep).\n4. Name the missing piece (route, vscode API, tool, module, feature state) and propose the fix.`
              }
            }]
          });
        }
        if (name === "audit_missing_features") {
          return reply({
            description: prompt.description,
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: "Audit this Mochi IDE for features that still need work.\n1. ide_missing_features (blocked by missing tools, failing at runtime, most used).\n2. ide_debug_report for the full digest; ide_debug_gaps for the persistent journal.\n3. ide_read_log gaps (tail 200) to see which gaps repeat.\n4. Produce a short list: feature, evidence (count + last error), likely cause (missing route / missing tool / missing host API), and the smallest fix."
              }
            }]
          });
        }
        return reply({
          description: prompt.description,
          messages: [{
            role: "user",
            content: {
              type: "text",
              text: "Connect an MCP client (Claude Code) to this Mochi IDE and prove it works.\n1. ide_status (endpoint + UI bridge state).\n2. In the IDE terminal run `mochi.mcp()` to get the endpoint, token and the ready-made commands.\n3. From the client: claude mcp add --transport http mochi-ide <url> --header \"Authorization: Bearer <token>\".\n4. Prove control: ide_list_files, ide_read_file, ide_write_file, ide_ui_click, ide_ui_state.\n5. Report what worked and what needs the IDE window open (the UI bridge only works while the workbench is visible)."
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

  const originAllowed = (origin) => {
    if (!origin) return true; // MCP clients (CLI) send no Origin
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin))) return true;
    return Boolean(allowRemoteFrom());
  };

  const authOk = (headers) => {
    const auth = String((headers && (headers.authorization || headers.Authorization)) || "");
    return auth === `Bearer ${loadToken()}`;
  };

  /* ---------- request handlers shared by both stacks (framework glue is per-stack) ---------- */
  async function mcpPost(headers, rawBody) {
    if (!originAllowed(headers && headers.origin)) {
      return { status: 403, json: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } } };
    }
    if (!authOk(headers)) {
      logParam("mcp.DENIED", { reason: headers && headers.authorization ? "wrong token" : "no Authorization header" });
      return { status: 401, json: { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized: send 'Authorization: Bearer <token>' (Mochi IDE > Settings > Debug > MCP)" } } };
    }
    let body;
    try {
      body = typeof rawBody === "string" ? JSON.parse(rawBody) : rawBody;
    } catch {
      body = undefined;
    }
    if (!body || typeof body !== "object") {
      return { status: 400, json: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } } };
    }
    const messages = Array.isArray(body) ? body : [body];
    const out = [];
    for (const m of messages) {
      if (m && m.method && !String(m.method).startsWith("notifications/")) logParam("mcp", { method: m.method, tool: m.params && m.params.name });
      const r = await handleMessage(m, version);
      if (r) out.push(r);
    }
    if (!out.length) return { status: 202, json: null };
    return { status: 200, json: Array.isArray(body) ? out : out[0] };
  }

  const mcpInfo = (hostHeader) => {
    const host = String(hostHeader || "127.0.0.1:3001");
    const url = `http://${host.replace(/^localhost/, "127.0.0.1")}/mcp`;
    return {
      ok: true,
      url,
      token: loadToken(),
      tools: TOOLS.map((t) => t.name),
      uiConnected: uiConnected(),
      claudeCode: `claude mcp add --transport http mochi-ide ${url} --header "Authorization: Bearer ${loadToken()}"`,
      json: { mcpServers: { "mochi-ide": { type: "http", url, headers: { Authorization: `Bearer ${loadToken()}` } } } }
    };
  };

  const bridgePoll = (headers, query) => {
    if (!originAllowed(headers && headers.origin)) return { status: 403, json: { ok: false } };
    bridge.lastPoll = Date.now();
    bridge.visible = !(query && (query.visible === "0" || query.visible === "false"));
    // Jobs are handed out even when the page is hidden: the workbench keeps polling in the
    // background (the agent panel stays mounted, the IDE service stays alive), so the agent
    // must not be paused just because the window is in the background.
    const jobs = bridge.queue.splice(0, 4);
    return { status: 200, json: { ok: true, jobs } };
  };

  const bridgeResult = (headers, body) => {
    if (!originAllowed(headers && headers.origin)) return { status: 403, json: { ok: false } };
    const w = bridge.waiting.get(String(body && body.id));
    if (w) {
      clearTimeout(w.timer);
      bridge.waiting.delete(String(body && body.id));
      w.resolve({ ok: body.ok !== false, output: String(body.output ?? "") });
    }
    return { status: 200, json: { ok: true, matched: !!w } };
  };

  const agentInbox = (headers, body) => {
    if (!originAllowed(headers && headers.origin)) return { status: 403, json: { ok: false } };
    const message = String((body && body.message) || "").trim().slice(0, 4000);
    if (!message) return { status: 400, json: { ok: false, error: "message is required" } };
    inbox.push({ at: new Date().toISOString(), message, read: false });
    if (inbox.length > 200) inbox.shift();
    logParam("agent.inbox", { message: cut(message, 200) });
    return { status: 200, json: { ok: true, unread: inbox.filter((m) => !m.read).length } };
  };

  const agentActivity = () => ({
    status: 200,
    json: { ok: true, uiConnected: uiConnected(), unread: inbox.filter((m) => !m.read).length, inbox: inbox.slice(-20), jobs: activity.slice(-20) }
  });

  return {
    TOOLS,
    RESOURCES,
    PROMPTS,
    handleMessage,
    mcpPost,
    mcpInfo,
    bridgePoll,
    bridgeResult,
    agentInbox,
    agentActivity,
    originAllowed,
    bridge,
    inbox,
    uiConnected
  };
}
