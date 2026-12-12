/*
  * rspackService.js — HRVM build path.
 *
 * Rspack runs on MochiBerry: the Node layer (mochi_modules/node, installed as
 * /usr/lib/mochiberry/node with a `node` launcher) gives mbjs Node's builtins and CommonJS,
 * and mochinapi (mochi_modules/napi) loads the @rspack/binding Node-API addon. Verified with
 * rsbuild 2.3 / rspack 2.3 build + dev server on linux-aarch64-musl
 * (tests/rsbuild-mochiberry/run.sh, run in CI for every OS with an N-API layer).
 *
 * Runner order, every result says which one ran (nothing falls back silently):
 *   1. "mochiberry"  — the Node layer + a mochinapi build for this host
 *   2. "node-hosted" — a Node.js install (NODE_BIN / PATH / Program Files), e.g. on Windows,
 *                      where mochinapi is not available yet
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { isPortBusy } from "./hotspot/registry.js";
import { resolveMbjsPath } from "./mochiberryService.js";
import { IDE_ROOT, IS_WINDOWS, NATIVE_EXT } from "./paths.js";


export const DEFAULT_TEMPLATE_DIR = `${IDE_ROOT}/templates/hvm-vue-rspack`;
export const HVM_DEV_PORT = 5174;

const NODE_CANDIDATES = [
  "C:/Program Files/nodejs/node.exe",
  "C:/Program Files (x86)/nodejs/node.exe",
  "%LOCALAPPDATA%/Programs/nodejs/node.exe"
];

let cachedNode = null;
let cachedMochi = null;

const slash = (p) => String(p).replace(/\\/g, "/");
const getenv = (k) => {
  try {
    return typeof std.getenv === "function" ? String(std.getenv(k) || "") : "";
  } catch {
    return "";
  }
};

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

function listDir(dir) {
  try {
    const res = os.readdir(String(dir));
    return Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}

const parentDir = (p) => slash(p).replace(/\/[^/]*$/, "");

/*
 * MochiBerry's Node layer: an installed prefix (<prefix>/bin/node + <prefix>/lib/mochiberry)
 * next to the mbjs in use, /usr/lib/mochiberry, or this IDE tree's mochi_modules (dev).
 * Rspack also needs mochinapi for the host, since @rspack/binding is a .node addon.
 */
export function resolveMochiNode() {
  if (cachedMochi) return cachedMochi;
  const mbjs = (() => {
    try {
      return slash(resolveMbjsPath() || "");
    } catch {
      return "";
    }
  })();
  const roots = [];
  if (getenv("MBJS_NODE_LIB")) roots.push({ lib: parentDir(slash(getenv("MBJS_NODE_LIB"))), launcher: "" });
  if (mbjs) {
    const prefix = parentDir(parentDir(mbjs));
    roots.push({ lib: `${prefix}/lib/mochiberry`, launcher: `${prefix}/bin/node${IS_WINDOWS ? ".cmd" : ""}` });
  }
  roots.push({ lib: "/usr/lib/mochiberry", launcher: "/usr/bin/node" });
  roots.push({ lib: `${IDE_ROOT}/mochi_modules`, launcher: "" });

  for (const r of roots) {
    const run = `${r.lib}/node/_run.js`;
    if (!statInfo(run)) continue;
    const napiLib = `${r.lib}/napi/lib`;
    const napi = listDir(napiLib).find((n) => n.startsWith("mochinapi") && n.endsWith(NATIVE_EXT)) || "";
    const launcher = r.launcher && statInfo(r.launcher) ? r.launcher : "";
    if (!mbjs && !launcher) continue;
    // a prefix launcher wins: it sets MOCHI_NODE_BIN, so rspack's own child `node`s are MochiBerry too
    const command = launcher ? `"${launcher}"` : `"${mbjs}" -m "${run}"`;
    cachedMochi = {
      available: Boolean(napi),
      path: launcher || mbjs,
      command,
      layer: `${r.lib}/node`,
      napi: napi ? `${napiLib}/${napi}` : "",
      error: napi ? "" : `no mochinapi${NATIVE_EXT} in ${napiLib}: @rspack/binding (a Node-API addon) cannot load (build it with mochi_modules/build-native.sh)`
    };
    return cachedMochi;
  }
  cachedMochi = {
    available: false, path: "", command: "", layer: "", napi: "",
    error: mbjs ? "MochiBerry's Node layer (lib/mochiberry/node/_run.js) was not found" : "mbjs not found"
  };
  return cachedMochi;
}

function resolveNode() {
  if (cachedNode) return cachedNode;

  const fromEnv = getenv("NODE_BIN");
  if (fromEnv && statInfo(fromEnv)) {
    cachedNode = { available: true, path: slash(fromEnv) };
    return cachedNode;
  }

  try {
    const res = exec(IS_WINDOWS ? "where node" : "command -v node", { mergeStderr: true });
    if (res.ok) {
      const first = String(res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      // the MochiBerry launcher is not Node.js; it is reported as the mochiberry runner
      if (first && statInfo(first) && slash(first) !== resolveMochiNode().path) {
        cachedNode = { available: true, path: slash(first) };
        return cachedNode;
      }
    }
  } catch {
    /* fall through */
  }

  if (IS_WINDOWS) {
    for (const candidate of NODE_CANDIDATES) {
      const expanded = candidate.replace("%LOCALAPPDATA%", getenv("LOCALAPPDATA"));
      if (statInfo(expanded)) {
        cachedNode = { available: true, path: slash(expanded) };
        return cachedNode;
      }
    }
  }

  cachedNode = { available: false, path: "", error: "Node.js not found (NODE_BIN / PATH / Program Files)" };
  return cachedNode;
}

/* Which runner executes Rspack: { mode, command, label } or { mode: "unavailable", error }. */
function resolveRunner() {
  const mochi = resolveMochiNode();
  if (mochi.available) return { mode: "mochiberry", command: mochi.command, label: `MochiBerry node layer (${mochi.path})` };
  const node = resolveNode();
  if (node.available) return { mode: "node-hosted", command: `"${node.path}"`, label: `Node ${node.path}` };
  return { mode: "unavailable", error: `${mochi.error}; and ${node.error}` };
}

const cdCommand = (dir) => (IS_WINDOWS ? `cd /d "${dir}"` : `cd "${dir}"`);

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
  const mochi = resolveMochiNode();
  const node = resolveNode();
  const runner = resolveRunner();
  const hasModules = dirExists(`${projectDir}/node_modules/@rspack/core`);
  return {
    stack: "HRVM (Rspack + Vue 3 + MochiBerry)",
    projectDir,
    mode: runner.mode,
    runtime: runner.label || "",
    mbjs: {
      runnable: mochi.available,
      reason: mochi.available ? `node layer ${mochi.layer}, Node-API via ${mochi.napi}` : mochi.error,
      command: mochi.command,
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
  const runner = resolveRunner();
  const dir = String(projectDir || DEFAULT_TEMPLATE_DIR).replace(/"/g, "");
  if (runner.mode === "unavailable") {
    return { ok: false, mode: "unavailable", error: runner.error };
  }
  if (!dirExists(`${dir}/node_modules/@rspack/core`)) {
    return {
      ok: false,
      mode: runner.mode,
      error: `@rspack/core is not installed in ${dir} — run: npm install`,
      installHint: `${cdCommand(dir)} && npm install`
    };
  }

  const bin = `${dir}/node_modules/@rspack/cli/bin/rspack.js`;
  const command = `${cdCommand(dir)} && ${runner.command} "${bin}" build --mode ${mode === "development" ? "development" : "production"}`;
  const startedAt = Date.now();
  let res;
  try {
    res = exec(command, { mergeStderr: true });
  } catch (err) {
    return { ok: false, mode: runner.mode, error: String(err && err.message ? err.message : err), durationMs: Date.now() - startedAt };
  }
  const durationMs = Date.now() - startedAt;
  const output = String(res.stdout || "");
  const dist = distStats(dir);
  return {
    ok: Boolean(res.ok),
    mode: runner.mode,
    runtime: runner.label,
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
  const runner = resolveRunner();
  const dir = String(projectDir || DEFAULT_TEMPLATE_DIR).replace(/\/+$/, "");
  const url = `http://127.0.0.1:${Number(port)}/`;
  const logPath = `${dir}/.rspack-serve.log`;
  const bin = `${dir}/node_modules/@rspack/cli/bin/rspack.js`;
  const command = `${cdCommand(dir)} && ${runner.command || "node"} "${bin}" serve --mode development --port ${Number(port)}`;

  /* probe the port the same way the allocator does */
  let running = false;
  try {
    running = await isPortBusy(Number(port));
  } catch {
    running = false;
  }

  if (runner.mode === "unavailable") {
    return { ok: false, mode: "unavailable", running: false, url, command, error: runner.error };
  }
  if (!dirExists(`${dir}/node_modules/@rspack/cli`)) {
    return {
      ok: false,
      mode: runner.mode,
      running: false,
      url,
      command,
      error: `@rspack/cli is not installed in ${dir} — run: npm install`
    };
  }

  return {
    ok: true,
    mode: runner.mode,
    runtime: runner.label,
    running,
    url,
    command,
    logHint: `run it in the terminal panel (redirect to ${logPath} if you want a log)`,
    note: running
      ? `something already answers on ${url}`
      : "the IDE does not spawn this: mochinode exec is synchronous, so a long-running child would block the server thread"
  };
}
