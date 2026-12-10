/*
 * mochi_modules/rspack_compat/index.js
 *
 * A JS shim layer for the Node APIs Rspack's *JavaScript* side touches, built
 * only on mochi APIs (mbjs:std, mbjs:os, mochicrypto, mochinode exec).
 * No ffi, no koffi, no N-API.
 *
 * IMPORTANT — measured on this machine: Rspack cannot run on mbjs at all.
 * @rspack/binding is a Node-API native addon (binding-win32-x64-msvc), and mbjs
 * loads only its own ABI plugins (mbjs_init_module) + ES modules. The
 * wasm32-wasi binding needs a real WASI runtime; mochiwasmy is a stub (one
 * export: ping). So this layer exists to (a) provide the shims the IDE's own
 * build helpers need, and (b) fail with a *named* capability instead of a
 * crash. The supported Rspack path is Node-hosted (`node_modules/.bin/rspack`),
 * driven by src/server/rspackService.js.
 */
import fsMod from "./fs.js";
import pathMod from "./path.js";
import osMod from "./os.js";
import processMod from "./process.js";
import cryptoMod from "./crypto.js";
import childProcessMod from "./child_process.js";
import { MissingCapabilityError, missingCapability } from "./errors.js";
import { isMochiberryRequest, mochiberryExternals, MOCHI_EXTERNAL_PREFIXES, withMochiberry } from "./mochiberry-target.js";

export { isMochiberryRequest, mochiberryExternals, MOCHI_EXTERNAL_PREFIXES, withMochiberry };

export const capabilities = {
  "fs.readFileSync/writeFileSync/mkdir/stat/readdir/rm/copy": "shimmed",
  "fs.createReadStream/createWriteStream": "missing",
  "fs.watch": "missing",
  "path.*": "shimmed",
  "os.platform/arch/homedir/tmpdir/EOL": "shimmed",
  "os.cpus/totalmem/networkInterfaces": "missing",
  "process.env/cwd/chdir/nextTick/hrtime": "shimmed",
  "process.memoryUsage": "stubbed (zeros)",
  "crypto.createHash/createHmac/randomBytes/timingSafeEqual": "shimmed",
  "crypto.createCipheriv/createSign": "missing",
  "child_process.execSync/exec": "shimmed",
  "child_process.spawn/execFile/fork": "missing",
  "node-api-addon (@rspack/binding)": "missing",
  "worker_threads": "missing (mochiworker_threads is a separate engine plugin, not Node's API)",
  "wasm32-wasi (@rspack/binding-wasm32-wasi)": "missing (mochiwasmy is a stub)"
};

const BUILTINS = {
  fs: fsMod,
  "node:fs": fsMod,
  path: pathMod,
  "node:path": pathMod,
  os: osMod,
  "node:os": osMod,
  process: processMod,
  "node:process": processMod,
  crypto: cryptoMod,
  "node:crypto": cryptoMod,
  child_process: childProcessMod,
  "node:child_process": childProcessMod
};

export function createNodeCompat() {
  return { ...BUILTINS };
}

export function requireBuiltin(name) {
  const key = String(name || "");
  if (key in BUILTINS) return BUILTINS[key];
  throw missingCapability(`node:${key}`, "rspack_compat", "no shim exists for this builtin");
}

/*
 * Rspack's @rspack/binding is a Node-API addon. On MochiBerry it loads through the
 * N-API layer (mochi_modules/napi -> mochinapi, the dynalib "napi" ABI), provided the
 * addon for this platform/arch is present. This resolves the addon path the way the
 * Node layer's require() would, then loads it. Throws MissingCapabilityError when the
 * N-API layer or the addon is not available.
 */
export async function loadRspackBinding(bindingDir) {
  const platform = String(processMod.platform || "linux").toLowerCase();
  const rawArch = String(processMod.arch || "x64").toLowerCase();
  const arch = rawArch === "aarch64" || rawArch === "arm64" ? "arm64" : rawArch === "amd64" || rawArch === "x64" ? "x64" : rawArch;
  const base = (bindingDir || (typeof processMod.cwd === "function" ? processMod.cwd() : ".")).replace(/\\/g, "/");
  const variants = platform === "win32"
    ? [`${platform}-${arch}-msvc`]
    : platform === "darwin"
      ? [`${platform}-${arch}`]
      : [`${platform}-${arch}-gnu`, `${platform}-${arch}-musl`];
  const candidates = [];
  for (const v of variants) {
    candidates.push(`${base}/node_modules/@rspack/binding-${v}/rspack.${v}.node`);
    candidates.push(`${base}/node_modules/@rspack/binding/rspack.${v}.node`);
  }
  const found = candidates.find((c) => fsMod.existsSync(c));
  if (!found) {
    throw missingCapability(
      "node-api-addon (@rspack/binding)",
      "rspack",
      `no @rspack/binding .node for ${platform}-${arch} under ${base}/node_modules (@rspack/binding-*); install the platform package, or load through mochinapi/dynalib (its "napi" ABI)`
    );
  }
  try {
    const napi = await import("../napi/index.js");
    await napi.ready();
    return napi.loadAddonSync(found);
  } catch (err) {
    throw missingCapability(
      "node-api-addon (@rspack/binding)",
      "rspack",
      `mochinapi could not load ${found}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function assertRspackRunnable() {
  return loadRspackBinding();
}

export function describeMissingCapability(err) {
  if (err instanceof MissingCapabilityError) {
    return { ok: false, code: err.code, capability: err.capability, neededBy: err.neededBy, message: err.message };
  }
  return { ok: false, code: "UNKNOWN", message: err instanceof Error ? err.message : String(err) };
}

export { fsMod as fs, pathMod as path, osMod as os, processMod as process, cryptoMod as crypto, childProcessMod as child_process };
export { MissingCapabilityError, missingCapability };
