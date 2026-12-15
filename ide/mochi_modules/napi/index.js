/*
 * mochi_modules/napi — Node's native-addon API, served by MochiBerry.
 *
 * Node addons (*.node, built with node-addon-api / napi-rs, e.g. @rspack/binding) are plain
 * shared objects whose undefined napi_* symbols Node normally provides. Here those symbols
 * come from mochinapi (lib/mochinapi_<arch>.so|dll), so an addon loads under mbjs with no
 * Node.js anywhere:
 *
 *   import { loadAddon, installProcessDlopen } from ".../mochi_modules/napi/index.js";
 *   const binding = await loadAddon("/path/rspack.linux-arm64-musl.node");
 *
 * The same loader is reachable through dynalib (napi is dynalib's "napi" ABI):
 *   dynalib("x.node")                    -> exports of the addon
 *   dynalib(file, null, null, "napi")    -> same, for addons with another extension
 *   dynalib.napi(file)
 *
 * and through Node's own entry points, for JS that was written for Node:
 *   process.dlopen(module, filename)     (installProcessDlopen())
 *   require("./x.node")                  (makeNativeRequire() / the rspack_compat require)
 *
 * Event loop: addon worker threads post to threadsafe functions; mochinapi wakes the main
 * thread through a pipe. While anything is outstanding (a ref'd tsfn or an unsettled
 * promise) the pipe is registered with os.setReadHandler, which also keeps mbjs alive.
 */
import * as os from "mbjs:os";
import * as std from "mbjs:std";

const SELF_DIR = (() => {
    // import.meta.url is a file:// URL in browsers but a plain path in mbjs ("E:/x/index.js").
    let p = decodeURIComponent(String(import.meta.url)).replace(/^file:\/\//, "");
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);           // file:///E:/x -> /E:/x -> E:/x
    return p.slice(0, p.lastIndexOf("/"));
})();

const PLATFORM = os.platform;                                  // "linux" | "darwin" | "win32"
// mbjs import()s native modules by its native suffix: ".dll" on Windows, ".so" on every POSIX
// system (macOS included: the file is Mach-O, only the name ends in .so)
const EXT = PLATFORM === "win32" ? ".dll" : ".so";

function hostArch() {
    const env = std.getenv("MOCHI_ARCH");
    if (env) return env;
    if (PLATFORM === "win32") {
        const a = (std.getenv("PROCESSOR_ARCHITECTURE") || "").toLowerCase();
        return a === "arm64" ? "aarch64" : "x86_64";
    }
    try {
        const f = std.popen("uname -m 2>/dev/null", "r");
        const m = (f.getline() || "").trim();
        f.close();
        if (m === "arm64") return "aarch64";
        if (m === "amd64") return "x86_64";
        if (m) return m;
    } catch (_) { /* fall through */ }
    return "x86_64";
}

export const arch = hostArch();

function exists(p) {
    const [st, err] = os.stat(p);
    return err === 0 && st && (st.mode & os.S_IFMT) === os.S_IFREG;
}

/* Where mochinapi lives: $MOCHINAPI_PATH, then lib/mochinapi_<arch>, then lib/mochinapi. */
export function nativePath() {
    const env = std.getenv("MOCHINAPI_PATH");
    if (env && exists(env)) return env;
    const tries = [
        `${SELF_DIR}/lib/mochinapi_${arch}${EXT}`,
        `${SELF_DIR}/lib/mochinapi${EXT}`,
        `/usr/lib/mochiberry/mochinapi${EXT}`,
    ];
    for (const t of tries) if (exists(t)) return t;
    return null;
}

let nativeP = null;
async function native() {
    if (!nativeP) {
        nativeP = (async () => {
            const p = nativePath();
            if (!p) throw new Error(`napi: mochinapi_${arch}${EXT} is not built (run mochi_modules/build-native.sh)`);
            const m = await import(p);
            wireLoop(m);
            loadedNative = m;
            return m;
        })();
    }
    return nativeP;
}

/* keep the main loop draining threadsafe-function calls while anything is outstanding */
function wireLoop(m) {
    const fd = m.wakeFd();
    let on = false;
    const pump = () => { m.pump(); };
    m.setKeepAlive((want) => {
        if (want === on) return;
        on = want;
        os.setReadHandler(fd, want ? pump : null);
        /* the Node layer arms unref'd timers only while something keeps the loop alive */
        const lp = globalThis.__mochiLoop;
        if (lp && typeof lp.setExternal === "function") lp.setExternal(want);
    });
}

const cache = new Map();          // realpath -> exports (Node caches addons per process)
let loadedNative = null;

/* true once any addon has been loaded into this process */
export function hasAddons() { return cache.size > 0; }

/*
 * Tear down the Node-API environment the way Node does before the process exits: env cleanup
 * hooks (napi-rs stops its tokio runtime there), threadsafe functions closed, instance data and
 * queued finalizers run. Returns the number of cleanup hooks run; safe to call more than once.
 */
export function shutdown() {
    if (!loadedNative || typeof loadedNative.shutdown !== "function") return 0;
    return loadedNative.shutdown() | 0;
}

function realpath(p) {
    const [r, err] = os.realpath(p);
    return err === 0 ? r : p;
}

/* Load a Node-API addon and return its exports object. */
export async function loadAddon(file) {
    const p = realpath(String(file));
    if (cache.has(p)) return cache.get(p);
    const m = await native();
    const exports = m.load(p);
    cache.set(p, exports);
    return exports;
}

/* Synchronous variant for callers that already awaited ready() (require() is sync). */
let nativeSync = null;
let readyError = null;
export async function ready() {
    try { nativeSync = await native(); readyError = null; } catch (e) { readyError = e; throw e; }
    return nativeSync;
}

export function loadAddonSync(file) {
    if (!nativeSync) {
        if (readyError) throw new Error(`napi: the Node-API layer did not load: ${readyError.message || readyError}`);
        throw new Error("napi: call `await napi.ready()` before synchronous addon loads");
    }
    const p = realpath(String(file));
    if (cache.has(p)) return cache.get(p);
    const exports = nativeSync.load(p);
    cache.set(p, exports);
    return exports;
}

/* Node's process.dlopen(module, filename[, flags]) */
export function dlopen(module, filename) {
    module.exports = loadAddonSync(filename);
    return module.exports;
}

export async function installProcessDlopen(proc) {
    await ready();
    const target = proc || globalThis.process || (globalThis.process = {});
    target.dlopen = dlopen;
    return target;
}

/*
 * makeNativeRequire(fallback): wraps a require() so that "*.node" paths load through napi and
 * everything else goes to fallback (the CommonJS loader of rspack_compat, for instance).
 */
export function makeNativeRequire(fallback, baseDir) {
    return function require(id) {
        const s = String(id);
        if (s.endsWith(".node")) {
            const abs = s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s) ? s : `${baseDir || os.getcwd()[0]}/${s}`;
            return loadAddonSync(abs.replace(/\\/g, "/"));
        }
        if (!fallback) throw new Error(`napi: cannot require '${s}' (only .node addons)`);
        return fallback(s);
    };
}

/* Is this file a Node-API addon? (exports napi_register_module_v1 or a classic module ctor) */
export function isAddonPath(file) {
    return /\.node$/i.test(String(file));
}

export async function stats() { return (await native()).stats(); }

export default { arch, nativePath, loadAddon, loadAddonSync, ready, dlopen, installProcessDlopen, makeNativeRequire, isAddonPath, stats };
