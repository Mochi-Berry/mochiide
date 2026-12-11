/**
 * Model Context Protocol (MCP) server for agents (Claude Code, other MCP clients)
 * — embedded mbjs build (the :8080 server).
 *
 *   POST /mcp   JSON-RPC 2.0, "Streamable HTTP" transport answered with plain JSON
 *               (initialize, ping, tools/list, tools/call, resources/list, resources/read,
 *               prompts/list, prompts/get). GET/DELETE /mcp -> 405 (no server push stream).
 *
 * Security: listens only where the server listens (127.0.0.1 unless MBBIDE_HOST is set),
 * every /mcp request must carry "Authorization: Bearer <token>" (token in
 * .ide/mcp.token, shown in Settings > Debug), and non-localhost browser Origins are
 * refused unless MBBIDE_ALLOW_REMOTE=1.
 *
 * The actual tools/resources/prompts live in ./mcpCore.js and are shared with the
 * Node UI server (ide/server/mcpRoutes.js); this file only wires the mbjs primitives.
 *
 * Agent <-> live UI bridge: ide_inspector / ide_ui_state run MochiCode Inspector commands
 * (`mochi.state`, `mochi.open("a.js")` ...) inside the open workbench. The page polls
 * GET /api/agent/bridge/poll and answers on POST /api/agent/bridge/result.
 *
 * Connect from a PC (Android: `adb forward tcp:8080 tcp:8080` first):
 *   claude mcp add --transport http mochi-ide http://127.0.0.1:8080/mcp \
 *     --header "Authorization: Bearer <token>"
 */
import * as std from "mbjs:std";
import { IDE_ROOT } from "./paths.js";
import {
  logParam, noteGap, debugSummary, readLogTail, markLogs, LOG_FILES, cut,
  gapJournal, searchLogs, featureReport, debugReport, noteFeature, RUN_ID
} from "./debugLog.js";
import { getWorkspace, updateFile, createFile, getDiskWorkspaceRoot } from "./workspaceService.js";
import { createMcpCore } from "./mcpCore.js";

const TOKEN_FILE = `${IDE_ROOT}/.ide/mcp.token`;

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

export function createMcp(app, { version = "dev" } = {}) {
  const projectCwd = () => {
    try {
      return getDiskWorkspaceRoot() || undefined;
    } catch {
      return undefined;
    }
  };
  const callApi = async (method, path, body) => {
    if (!String(path).startsWith("/api/")) throw new Error("path must start with /api/");
    const net = {
      method: String(method || "GET").toUpperCase(),
      url: String(path),
      headers: { host: "127.0.0.1", "x-mbb-trace": "mcp" },
      body: ""
    };
    if (body !== undefined && net.method !== "GET") {
      net.headers["content-type"] = "application/json";
      net.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    const res = await app.inject(net);
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text };
  };

  const allowRemote = () => {
    try {
      return String((typeof std.getenv === "function" && std.getenv("MBBIDE_ALLOW_REMOTE")) || "") === "1";
    } catch {
      return false;
    }
  };

  return createMcpCore({
    version,
    logs: { logParam, noteGap, noteFeature, debugSummary, readLogTail, markLogs, gapJournal, searchLogs, featureReport, debugReport, LOG_FILES, cut },
    workspace: { getWorkspace, projectCwd, createFile, updateFile },
    callApi,
    token: { load: loadToken },
    readFileText: (p) => { try { return std.loadFile(p); } catch { return null; } },
    allowRemoteFrom: allowRemote
  });
}

export function registerMcpRoutes(app, { version = "dev" } = {}) {
  const core = createMcp(app, { version });

  const sendJson = (res, status, json) => {
    res.status(status);
    res.set("Content-Type", "application/json; charset=utf-8");
    res.end(json === null || json === undefined ? "" : JSON.stringify(json));
  };

  app.post("/mcp", async (req, res) => {
    const headers = req.headers || {};
    const raw = typeof req.body === "string" ? req.body : req.body ? JSON.stringify(req.body) : "";
    const r = await core.mcpPost(headers, raw);
    if (r.json === null) {
      res.status(202);
      res.end("");
      return;
    }
    res.status(r.status);
    res.set("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(r.json));
  });
  const noStream = (_req, res) => {
    res.status(405).set("Content-Type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This server answers POST /mcp with JSON only (no SSE stream)." } }));
  };
  app.get("/mcp", noStream);
  app.delete("/mcp", noStream);

  /* connection info for Settings > Debug (same-origin page only: no CORS headers are sent) */
  app.get("/api/agent/mcp-info", (req, res) => {
    const host = String((req.headers && req.headers.host) || "127.0.0.1:8080");
    res.json(core.mcpInfo(host));
  });

  /* inspector <-> agent conversation */
  app.post("/api/agent/inbox", (req, res) => {
    const r = core.agentInbox(req.headers || {}, readJsonBody(req));
    res.status(r.status).json(r.json);
  });
  app.get("/api/agent/activity", (_req, res) => {
    const r = core.agentActivity();
    res.status(r.status).json(r.json);
  });

  /* the workbench page picks agent jobs up here */
  app.get("/api/agent/bridge/poll", (req, res) => {
    const r = core.bridgePoll(req.headers || {}, req.query || {});
    res.status(r.status).json(r.json);
  });
  app.post("/api/agent/bridge/result", (req, res) => {
    const r = core.bridgeResult(req.headers || {}, readJsonBody(req));
    res.status(r.status).json(r.json);
  });
}

function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) {
    try { return JSON.parse(req.body); } catch { return undefined; }
  }
  return undefined;
}
