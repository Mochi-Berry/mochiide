/*
 * tests/mcp-tools.test.mjs — run with Node:
 *
 *   node tests/mcp-tools.test.mjs
 *
 * Drives the platform-neutral MCP core (src/server/mcpCore.js) directly with stub deps, so
 * no server has to boot. Proves the newly added tools are registered and behave:
 *   - tools/list includes the preferences / live-sync / devtools tools
 *   - ide_workspace_fingerprint calls the fingerprint route and formats the hash
 *   - ide_prefs_import rejects a missing bundle/url and gates a corrupt one (fallback, no throw)
 *   - ide_devtools_* surface the route payload (or the unavailable reason)
 */
import { createMcpCore } from "../src/server/mcpCore.js";

let pass = 0;
let failCount = 0;
function ok(name, cond, extra = "") {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); }
  else { failCount += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}

/* --- stub deps: minimal, deterministic --- */
const stubLogs = {
  logParam: () => {}, noteGap: () => {}, noteFeature: () => {},
  debugSummary: () => ({ api: {}, tools: { missing: [] }, features: { blocked: [], failing: [] }, gapsByKind: {}, gaps: [] }),
  readLogTail: () => ({ ok: true, file: "x", totalLines: 0, lines: [] }),
  markLogs: () => "marked", gapJournal: [], searchLogs: () => ({}),
  featureReport: () => ({}), debugReport: () => "", LOG_FILES: ["boot"], cut: (s) => s
};
const stubWorkspace = {
  getWorkspace: () => ({ projectOpen: true, projectName: "demo", folders: ["src"], files: { "a.js": { path: "a.js" } } }),
  projectCwd: () => "E:/demo",
  createFile: () => ({}), updateFile: () => ({})
};

/* Route calls are intercepted so no server is needed. */
let lastCall = null;
function makeCore(routeHandler) {
  return createMcpCore({
    version: "test",
    logs: stubLogs,
    workspace: stubWorkspace,
    callApi: async (method, path, body) => {
      lastCall = { method, path, body };
      return routeHandler({ method, path, body });
    },
    token: { load: () => "tok" },
    readFileText: () => null,
    allowRemoteFrom: () => false
  });
}

/* JSON-RPC helpers over the core's handleMessage. Returns the `result` (or the whole error
 * envelope for a JSON-RPC error, so assertions can check isError / text either way). */
async function rpc(core, method, params) {
  const res = await core.handleMessage({ jsonrpc: "2.0", id: 1, method, params });
  if (res && res.error) return { isError: true, content: [{ type: "text", text: res.error.message }] };
  return (res && res.result) || {};
}
const textOf = (res) => (res && res.content && res.content[0] && res.content[0].text) || "";

const core = makeCore(() => ({ status: 200, json: {} }));

/* ---- 1. tools/list ---- */
const listRes = await rpc(core, "tools/list", {});
const names = (listRes.tools || []).map((t) => t.name);
ok("tools/list returns an array", Array.isArray(listRes.tools) && listRes.tools.length > 0, `${(listRes.tools || []).length} tools`);
const expectTools = [
  "ide_workspace_fingerprint",
  "ide_prefs_export", "ide_prefs_import", "ide_prefs_snapshots",
  "ide_devtools_network", "ide_devtools_profile", "ide_devtools_heap"
];
for (const t of expectTools) ok(`tools/list has ${t}`, names.includes(t));

/* ---- 2. ide_workspace_fingerprint ---- */
const fpCore = makeCore(({ path }) =>
  path === "/api/workspace/fingerprint"
    ? { status: 200, json: { ok: true, hash: "fnv1a-deadbeef", entries: 42, truncated: false, root: "E:/demo" } }
    : { status: 404, json: {} }
);
const fp = await rpc(fpCore, "tools/call", { name: "ide_workspace_fingerprint", arguments: {} });
ok("fingerprint calls the right route", lastCall.path === "/api/workspace/fingerprint" && lastCall.method === "GET");
ok("fingerprint formats the hash", /fnv1a-deadbeef/.test(textOf(fp)) && /42 entries/.test(textOf(fp)), textOf(fp).slice(0, 80));

/* ---- 3. ide_prefs_import: validation + gate ---- */
const noArgs = await rpc(core, "tools/call", { name: "ide_prefs_import", arguments: {} });
ok("prefs_import without bundle/url errors", Boolean(noArgs.isError) && /bundle.*url|Provide/i.test(textOf(noArgs)), textOf(noArgs).slice(0, 80));

const impCore = makeCore(({ path, body }) => {
  if (path !== "/api/preferences/import") return { status: 404, json: {} };
  // A minimal valid bundle the service would return after applying (fallback, never throws).
  return {
    status: 200,
    json: {
      ok: true, gate: "newer", appliedThemeId: "custom.theme_x", workspaceApplied: false,
      preferences: { mbbide_theme_id: "custom.theme_x" }, notes: ["Bundle schema v99 is newer than this IDE (v1). Extra keys are skipped."]
    }
  };
});
const imp = await rpc(impCore, "tools/call", {
  name: "ide_prefs_import",
  arguments: { bundle: { schemaVersion: 99, preferences: { mbbide_theme_id: "custom.theme_x" } } }
});
ok("prefs_import calls the import route", lastCall.path === "/api/preferences/import" && lastCall.method === "POST");
const impText = textOf(imp);
ok("prefs_import reports the gate", /gate: newer/.test(impText), impText.slice(0, 120));
ok("prefs_import reports theme install", /theme installed: custom\.theme_x/.test(impText), impText.slice(0, 160));
ok("prefs_import surfaces service notes", /newer than this IDE/.test(impText), impText.slice(0, 200));

/* ---- 4. ide_prefs_snapshots (list + restore) ---- */
const snapCore = makeCore(({ path }) => {
  if (path === "/api/preferences/snapshots") return { status: 200, json: { ok: true, snapshots: [{ name: "2026-a.mbbide-prefs.json", ideVersion: "0.0.3_alpha" }] } };
  if (path.startsWith("/api/preferences/snapshots/")) return { status: 200, json: { ok: true, bundle: { schemaVersion: 1, preferences: {} } } };
  if (path === "/api/preferences/import") return { status: 200, json: { ok: true, gate: "compatible", preferences: {}, notes: [] } };
  return { status: 404, json: {} };
});
const snapList = await rpc(snapCore, "tools/call", { name: "ide_prefs_snapshots", arguments: {} });
ok("snapshots lists", /2026-a\.mbbide-prefs\.json/.test(textOf(snapList)), textOf(snapList).slice(0, 80));
const snapRestore = await rpc(snapCore, "tools/call", { name: "ide_prefs_snapshots", arguments: { restore: "2026-a.mbbide-prefs.json" } });
ok("snapshots restore reads then imports", lastCall.path === "/api/preferences/import" && /Restored snapshot/.test(textOf(snapRestore)), textOf(snapRestore).slice(0, 80));

/* ---- 5. ide_devtools_* ---- */
const devCore = makeCore(({ path, method }) => {
  if (path.startsWith("/api/devtools/network")) return { status: 200, json: { ok: true, requests: [{ url: "https://x", status: 200 }] } };
  if (path === "/api/devtools/profile/start") return { status: 200, json: { ok: true, profiling: true } };
  if (path === "/api/devtools/profile/stop") return { status: 200, json: { ok: true, profile: { nodes: [] } } };
  if (path === "/api/devtools/heap-snapshot") return { status: 200, json: { ok: false, reason: "no Chromium reachable" } };
  return { status: 404, json: {} };
});
const net = await rpc(devCore, "tools/call", { name: "ide_devtools_network", arguments: { limit: 5 } });
ok("devtools_network hits the route with limit", lastCall.path === "/api/devtools/network?limit=5" && /https:\/\/x/.test(textOf(net)));
const profStart = await rpc(devCore, "tools/call", { name: "ide_devtools_profile", arguments: { start: true } });
ok("devtools_profile start hits profile/start", lastCall.path === "/api/devtools/profile/start" && /profiling/.test(textOf(profStart)));
const profStop = await rpc(devCore, "tools/call", { name: "ide_devtools_profile", arguments: { start: false } });
ok("devtools_profile stop hits profile/stop", lastCall.path === "/api/devtools/profile/stop");
const heap = await rpc(devCore, "tools/call", { name: "ide_devtools_heap", arguments: {} });
ok("devtools_heap surfaces unavailable reason", lastCall.path === "/api/devtools/heap-snapshot" && /no Chromium reachable/.test(textOf(heap)));

console.log(`\n${pass} passed, ${failCount} failed`);
if (failCount > 0) process.exit(1);
