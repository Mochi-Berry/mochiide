/**
 * Model Context Protocol (MCP) server for agents on the Node UI server (:3001),
 * sharing the tool/resource/prompt set with the mbjs server via src/server/mcpCore.js.
 *
 *   POST /mcp          JSON-RPC 2.0 (initialize, ping, tools/list|call, resources/list|read,
 *                      prompts/list|get). GET/DELETE /mcp -> 405 (no SSE stream).
 *   GET /api/agent/*   bridge poll / activity / mcp-info   (agent <-> workbench)
 *   POST /api/agent/*  bridge result / inbox                (agent <-> workbench)
 *
 * Security: "Authorization: Bearer <token>" (token in .ide/mcp.token, also shown by
 * Settings > Debug). Non-localhost browser Origins are refused unless
 * MBBIDE_ALLOW_REMOTE=1. Token is shared with the mbjs server (same file).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createMcpCore } from "../../src/server/mcpCore.js";
import * as d from "../debug/debugLog.js";
import { getWorkspace, updateFile, createFile } from "../services/workspaceService.js";
import { MOCHI_IDE_VERSION } from "../../src/version.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IDE_ROOT = path.resolve(path.join(__dirname, "..", ".."));
const TOKEN_FILE = path.join(IDE_ROOT, ".ide", "mcp.token");

let token = "";
export function loadToken() {
  if (token) return token;
  const env = process.env.MBBIDE_MCP_TOKEN;
  if (env && env.trim()) return (token = env.trim());
  try {
    const saved = fs.readFileSync(TOKEN_FILE, "utf8");
    if (saved && saved.trim().length >= 16) return (token = saved.trim());
  } catch { /* first run */ }
  token = crypto.randomBytes(24).toString("hex");
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, token);
  } catch { /* .ide not writable: token lives until restart */ }
  return token;
}

const projectCwd = () => {
  try {
    return getWorkspace()?.diskWorkspaceRoot || undefined;
  } catch {
    return undefined;
  }
};

export function createNodeMcp(app) {
  const callApi = async (method, path, body) => {
    if (!String(path).startsWith("/api/")) throw new Error("path must start with /api/");
    const init = { method: String(method || "GET").toUpperCase(), headers: { "x-mbb-trace": "mcp" } };
    if (body !== undefined && init.method !== "GET") {
      init.headers["content-type"] = "application/json";
      init.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    const res = await app.request(path, init);
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json, text };
  };

  return createMcpCore({
    version: MOCHI_IDE_VERSION,
    logs: {
      logParam: d.logParam, noteGap: d.noteGap, noteFeature: d.noteFeature, debugSummary: d.debugSummary,
      readLogTail: d.readLogTail, markLogs: d.markLogs, gapJournal: d.gapJournal, searchLogs: d.searchLogs,
      featureReport: d.featureReport, debugReport: d.debugReport, LOG_FILES: d.LOG_FILES, cut: d.cut
    },
    workspace: { getWorkspace, projectCwd, createFile, updateFile },
    callApi,
    token: { load: loadToken },
    readFileText: (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } },
    allowRemoteFrom: () => process.env.MBBIDE_ALLOW_REMOTE === "1" || process.env.MBBIDE_REMOTE === "1"
  });
}

export function registerMcpRoutes(app) {
  const core = createNodeMcp(app);
  const json = (c, status, data) => new Response(data === null || data === undefined ? "" : JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });

  app.post("/mcp", async (c) => {
    const raw = await c.req.text();
    const headers = { ...c.req.header() };
    const r = await core.mcpPost(headers, raw);
    if (r.json === null) return new Response("", { status: 202 });
    return json(c, r.status, r.json);
  });
  const noStream = () => new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This server answers POST /mcp with JSON only (no SSE stream)." } }), { status: 405, headers: { "Content-Type": "application/json" } });
  app.get("/mcp", noStream);
  app.delete("/mcp", noStream);

  app.get("/api/agent/mcp-info", (c) => c.json(core.mcpInfo(c.req.header("host"))));
  app.post("/api/agent/inbox", async (c) => {
    let body = {};
    try { body = await c.req.json(); } catch { /* empty */ }
    const r = core.agentInbox({ ...c.req.header() }, body);
    return json(c, r.status, r.json);
  });
  app.get("/api/agent/activity", (c) => c.json(core.agentActivity().json));
  app.get("/api/agent/bridge/poll", (c) => {
    const r = core.bridgePoll({ ...c.req.header() }, c.req.query());
    return json(c, r.status, r.json);
  });
  app.post("/api/agent/bridge/result", async (c) => {
    let body = {};
    try { body = await c.req.json(); } catch { /* empty */ }
    const r = core.bridgeResult({ ...c.req.header() }, body);
    return json(c, r.status, r.json);
  });

  return { token: loadToken, core };
}
