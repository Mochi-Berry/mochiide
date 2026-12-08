/*
 * rspackService.js — HVM build path.
 *
 * Measured on this machine (see mochi_modules/rspack_compat/probe.js):
 * Rspack cannot run under mbjs. @rspack/binding is a Node-API addon and mbjs
 * answers `SyntaxError: invalid UTF-8 sequence` when asked to import it.
 *
 * So there is exactly one working path: Node-hosted. Every result says which
 * mode ran — nothing falls back silently.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";
import { isPortBusy } from "./hotspot/registry.js";


export const DEFAULT_TEMPLATE_DIR = "E:/mochiide/ide/templates/hvm-vue-rspack";
export const HVM_DEV_PORT = 5174;

const NODE_CANDIDATES = [
  "C:/Program Files/nodejs/node.exe",
  "C:/Program Files (x86)/nodejs/node.exe",
  "%LOCALAPPDATA%/Programs/nodejs/node.exe"
];

let cachedNode = null;

function statInfo(path) {
  try {
    const st = os.stat(String(path));
    if (Array.isArray(st) && st[0] && Number(st[1] || 0) === 0) return st[0];
    return null;
  } catch {
    return null;
  }
}

/* mbjs os.stat returns POSIX fields only (dev/ino/mode/…), so directory-ness
 * comes from the mode bits — there is no isDirectory flag to read. */
function isDirStat(st) {
  return Boolean(st) && (Number(st.mode) & 0xf000) === 0x4000;
}

function dirExists(path) {
  return isDirStat(statInfo(path));
}

function resolveNode() {
  if (cachedNode) return cachedNode;

  const fromEnv = (() => {
    try {
      return typeof std.getenv === "function" ? String(std.getenv("NODE_BIN") || "") : "";
    } catch {
      return "";
    }
  })();
  if (fromEnv && statInfo(fromEnv)) {
    cachedNode = { available: true, path: fromEnv.replace(/\\/g, "/") };
    return cachedNode;
  }

  try {
    const res = exec("where node", { mergeStderr: true });
    if (res.ok) {
      const first = String(res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && statInfo(first)) {
        cachedNode = { available: true, path: first.replace(/\\/g, "/") };
        return cachedNode;
      }
    }
  } catch {
    /* fall through */
  }

  for (const candidate of NODE_CANDIDATES) {
    const expanded = candidate.replace("%LOCALAPPDATA%", (() => {
      try {
        return String(std.getenv("LOCALAPPDATA") || "");
      } catch {
        return "";
      }
    })());
    if (statInfo(expanded)) {
      cachedNode = { available: true, path: expanded.replace(/\\/g, "/") };
      return cachedNode;
    }
  }

  cachedNode = { available: false, path: "", error: "node.exe not found (NODE_BIN / PATH / Program Files)" };
  return cachedNode;
}

function walkDir(dir, acc = []) {
  let entries = [];
  try {
    const res = os.readdir(String(dir));
    entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
  } catch {
    return acc;
  }
  for (const name of entries) {
    if (name === "." || name === "..") continue;
    const full = `${String(dir).replace(/\/+$/, "")}/${name}`;
    const st = statInfo(full);
    if (!st) continue;
    if (isDirStat(st)) walkDir(full, acc);
    else acc.push({ path: full, bytes: Number(st.size || 0) });
  }
  return acc;
}

export function distStats(projectDir = DEFAULT_TEMPLATE_DIR) {
  const dir = `${String(projectDir || DEFAULT_TEMPLATE_DIR).replace(/\/+$/, "")}/dist`;
  if (!dirExists(dir)) return { exists: false, dir, files: [], totalBytes: 0 };
  const files = walkDir(dir).map((f) => ({ ...f, name: f.path.slice(dir.length + 1) }));
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  return { exists: true, dir, files, totalBytes };
}

export function getRspackStatus(projectDir = DEFAULT_TEMPLATE_DIR) {
  const node = resolveNode();
  const hasModules = dirExists(`${projectDir}/node_modules/@rspack/core`);
  return {
    stack: "HVM (Rspack + Vue 3 + MochiBerry)",
    projectDir,
    mode: node.available ? "node-hosted" : "unavailable",
    mbjs: {
      runnable: false,
      reason:
        "MISSING_CAPABILITY: node-api-addon (@rspack/binding-win32-x64-msvc) — mbjs imports it as JS and fails with SyntaxError: invalid UTF-8 sequence",
      probe: "mbjs -m mochi_modules/rspack_compat/probe.js"
    },
    node,
    dependenciesInstalled: hasModules,
    installHint: hasModules ? "" : "npm install (in the project directory, or in templates/hvm-vue-rspack)",
    dist: distStats(projectDir),
    devPort: HVM_DEV_PORT
  };
}

export function runRspackBuild({ projectDir = DEFAULT_TEMPLATE_DIR, mode = "production" } = {}) {
  const node = resolveNode();
  const dir = String(projectDir || DEFAULT_TEMPLATE_DIR).replace(/"/g, "");
  if (!node.available) {
    return { ok: false, mode: "unavailable", error: "node.exe not found — the Node-hosted Rspack path needs Node." };
  }
  if (!dirExists(`${dir}/node_modules/@rspack/core`)) {
    return {
      ok: false,
      mode: "node-hosted",
      error: `@rspack/core is not installed in ${dir} — run: npm install`,
      installHint: `cd /d "${dir}" && npm install`
    };
  }

  const safeCwd = String(dir).replace(/"/g, "");
  const bin = `${safeCwd}/node_modules/@rspack/cli/bin/rspack.js`;
  const command = `cd /d "${safeCwd}" && "${node.path}" "${bin}" build --mode ${mode === "development" ? "development" : "production"}`;
  const startedAt = Date.now();
  let res;
  try {
    res = exec(command, { mergeStderr: true });
  } catch (err) {
    return { ok: false, mode: "node-hosted", error: String(err && err.message ? err.message : err), durationMs: Date.now() - startedAt };
  }
  const durationMs = Date.now() - startedAt;
  const output = String(res.stdout || "");
  const dist = distStats(dir);
  return {
    ok: Boolean(res.ok),
    mode: "node-hosted",
    runtime: `Node ${node.path}`,
    exitCode: res.code,
    durationMs,
    output: output.slice(-4000),
    dist,
    error: res.ok ? "" : output.trim().split(/\r?\n/).slice(-8).join("\n") || `rspack exited with code ${res.code}`
  };
}

/*
 * Dev server: hand over the command instead of spawning it.
 *
 * Measured: mochinode's exec() waits until the child's stdio handles close, so
 * launching a long-running `rspack serve` from inside the engine blocks the one
 * server thread (a request hung for 180 s and took the whole IDE down with it).
 * So this endpoint reports whether something already answers on the port, and
 * otherwise returns the exact command for the terminal panel — no silent spawn,
 * no wedged engine.
 */
export async function runRspackServe({ projectDir = DEFAULT_TEMPLATE_DIR, port = HVM_DEV_PORT } = {}) {
  const node = resolveNode();
  const dir = String(projectDir || DEFAULT_TEMPLATE_DIR).replace(/\/+$/, "");
  const url = `http://127.0.0.1:${Number(port)}/`;
  const logPath = `${dir}/.rspack-serve.log`;
  const bin = `${dir}/node_modules/@rspack/cli/bin/rspack.js`;
  const command = `cd /d "${dir}" && "${node.path || "node"}" "${bin}" serve --mode development --port ${Number(port)}`;

  /* The engine's server context has no global fetch (only the browser bundle
   * does), so probe the port the same way the allocator does. */
  let running = false;
  try {
    running = await isPortBusy(Number(port));
  } catch {
    running = false;
  }

  if (!node.available) {
    return { ok: false, mode: "unavailable", running: false, url, command, error: "node.exe not found — the Node-hosted Rspack path needs Node." };
  }
  if (!dirExists(`${dir}/node_modules/@rspack/cli`)) {
    return {
      ok: false,
      mode: "node-hosted",
      running: false,
      url,
      command,
      error: `@rspack/cli is not installed in ${dir} — run: npm install`
    };
  }

  return {
    ok: true,
    mode: "node-hosted",
    running,
    url,
    command,
    logHint: `run it in the terminal panel (redirect to ${logPath} if you want a log)`,
    note: running
      ? `something already answers on ${url}`
      : "the IDE does not spawn this: mochinode exec is synchronous, so a long-running child would block the server thread"
  };
}
