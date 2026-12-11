// node:process for MochiBerry.
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { EventEmitter } from "./events.js";
import { Writable, Readable } from "./stream.js";
import { Buffer } from "./buffer.js";
import * as loop from "./_internal/loop.js";

const NODE_VERSION = "22.12.0";

function popenLine(cmd) {
    try {
        const f = std.popen(cmd + " 2>/dev/null", "r");
        const l = (f.getline() || "").trim();
        f.close();
        return l;
    } catch (_) { return ""; }
}

function nodeArch() {
    const env = std.getenv("MOCHI_NODE_ARCH");
    if (env) return env;
    let m = "";
    if (os.platform === "win32") m = (std.getenv("PROCESSOR_ARCHITECTURE") || "").toLowerCase();
    else m = popenLine("uname -m");
    switch (m) {
        case "aarch64": case "arm64": return "arm64";
        case "x86_64": case "amd64": return "x64";
        case "i386": case "i686": case "x86": return "ia32";
        case "armv7l": case "armv6l": case "arm": return "arm";
        case "riscv64": return "riscv64";
        case "s390x": return "s390x";
        case "ppc64le": return "ppc64";
        case "loongarch64": return "loong64";
        default: return m || "x64";
    }
}

// ---- env: live view of the C environment ----
const env = new Proxy(Object.create(null), {
    get(_t, k) {
        if (typeof k !== "string") return undefined;
        const v = std.getenv(k);
        return v === undefined || v === null ? undefined : v;
    },
    set(_t, k, v) { if (typeof k === "string") std.setenv(k, String(v)); return true; },
    deleteProperty(_t, k) { if (typeof k === "string") std.unsetenv(k); return true; },
    has(_t, k) { return typeof k === "string" && std.getenv(k) !== undefined; },
    ownKeys() { return Object.keys(std.getenviron()); },
    getOwnPropertyDescriptor(_t, k) {
        if (typeof k !== "string") return undefined;
        const v = std.getenv(k);
        if (v === undefined) return undefined;
        return { value: v, writable: true, enumerable: true, configurable: true };
    },
    defineProperty(_t, k, d) { if (typeof k === "string") std.setenv(k, String(d.value)); return true; },
});

// ---- stdio ----
function writeAllSync(fd, chunk) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let off = 0;
    while (off < buf.length) {
        const n = os.write(fd, buf.buffer, buf.byteOffset + off, buf.length - off);
        if (n <= 0) {
            if (n === -11 || n === -35) { os.sleep(1); continue; }   // EAGAIN
            throw new Error(`write to fd ${fd} failed (${n})`);
        }
        off += n;
    }
}

function makeStdout(fd) {
    const w = new Writable({
        decodeStrings: false,
        write(chunk, enc, cb) {
            try { writeAllSync(fd, typeof chunk === "string" ? Buffer.from(chunk, enc === "buffer" ? "utf8" : enc) : chunk); cb(); }
            catch (e) { cb(e); }
        },
    });
    w.fd = fd;
    w._type = os.isatty(fd) ? "tty" : "fs";
    w._isStdio = true;
    w.destroySoon = w.destroy;
    w._destroy = (err, cb) => cb(err);   // never close the real fd
    Object.defineProperty(w, "isTTY", { get: () => os.isatty(fd) || undefined, enumerable: true, configurable: true });
    Object.defineProperty(w, "columns", { get: () => { try { const s = os.ttyGetWinSize(fd); return s ? s[0] : undefined; } catch (_) { return undefined; } }, configurable: true });
    Object.defineProperty(w, "rows", { get: () => { try { const s = os.ttyGetWinSize(fd); return s ? s[1] : undefined; } catch (_) { return undefined; } }, configurable: true });
    w.getWindowSize = () => [w.columns || 80, w.rows || 24];
    w.getColorDepth = (envv = env) => {
        if (envv.FORCE_COLOR === "0" || envv.NO_COLOR !== undefined) return 1;
        if (envv.FORCE_COLOR) return envv.FORCE_COLOR === "3" ? 24 : 8;
        if (!os.isatty(fd)) return 1;
        if (envv.COLORTERM === "truecolor" || envv.COLORTERM === "24bit") return 24;
        if ((envv.TERM || "").includes("256")) return 8;
        return envv.TERM === "dumb" ? 1 : 4;
    };
    w.hasColors = (count = 16, envv) => { if (typeof count === "object") { envv = count; count = 16; } return 2 ** w.getColorDepth(envv) >= count; };
    w.clearLine = (dir, cb) => { w.write(dir < 0 ? "\x1b[1K" : dir > 0 ? "\x1b[0K" : "\x1b[2K"); if (cb) cb(); return true; };
    w.cursorTo = (x, y, cb) => { if (typeof y === "function") { cb = y; y = undefined; } w.write(y === undefined ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`); if (cb) cb(); return true; };
    w.moveCursor = (dx, dy, cb) => { let s = ""; if (dx < 0) s += `\x1b[${-dx}D`; else if (dx > 0) s += `\x1b[${dx}C`; if (dy < 0) s += `\x1b[${-dy}A`; else if (dy > 0) s += `\x1b[${dy}B`; if (s) w.write(s); if (cb) cb(); return true; };
    w.clearScreenDown = (cb) => { w.write("\x1b[0J"); if (cb) cb(); return true; };
    w.ref = w.unref = () => w;
    return w;
}

let stdinStream = null;
function makeStdin() {
    let reading = false;
    const buf = new Uint8Array(65536);
    const stop = () => { if (reading) { os.setReadHandler(0, null); reading = false; loop.unrefHandle(); } };
    const r = new Readable({
        highWaterMark: 65536,
        read() {
            if (reading) return;
            reading = true;
            loop.refHandle();
            os.setReadHandler(0, loop.guard(() => {
                const n = os.read(0, buf.buffer, 0, buf.length);
                if (n <= 0) { stop(); r.push(null); return; }
                if (!r.push(Buffer.from(buf.subarray(0, n)))) stop();
            }));
        },
        destroy(err, cb) { stop(); cb(err); },
    });
    r.fd = 0;
    r.on("pause", stop);
    Object.defineProperty(r, "isTTY", { get: () => os.isatty(0) || undefined, enumerable: true });
    r.isRaw = false;
    r.setRawMode = (mode) => { os.ttySetRaw(0); r.isRaw = !!mode; return r; };
    r.ref = () => r;
    r.unref = () => { stop(); return r; };
    return r;
}

// ---- process object ----
const proc = new EventEmitter();
let exitCode;
let argv = [os.exePath ? os.exePath() : "mbjs", ...(typeof scriptArgs !== "undefined" ? scriptArgs : [])];

const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGWINCH: 28 };
if (os.platform === "darwin") Object.assign(SIGNALS, { SIGBUS: 10, SIGUSR1: 30, SIGSEGV: 11, SIGUSR2: 31, SIGCHLD: 20, SIGCONT: 19, SIGSTOP: 17, SIGTSTP: 18 });
const signalHooked = new Set();

function hookSignal(name) {
    if (!(name in SIGNALS) || signalHooked.has(name) || typeof os.signal !== "function") return;
    if (name === "SIGKILL" || name === "SIGSTOP") return;
    signalHooked.add(name);
    try { os.signal(SIGNALS[name], () => proc.emit(name, name, SIGNALS[name])); } catch (_) { /* not supported */ }
}

const origOn = proc.on;
proc.on = proc.addListener = function (ev, fn) {
    if (typeof ev === "string" && ev.startsWith("SIG")) hookSignal(ev);
    return origOn.call(this, ev, fn);
};
proc.once = function (ev, fn) {
    if (typeof ev === "string" && ev.startsWith("SIG")) hookSignal(ev);
    return EventEmitter.prototype.once.call(this, ev, fn);
};

let uidCache;
const idOf = (flag) => { if (os.platform === "win32") return -1; const v = parseInt(popenLine("id " + flag), 10); return Number.isNaN(v) ? -1 : v; };

let stdoutStream = null, stderrStream = null;
let exiting = false;

Object.assign(proc, {
    title: "node",
    version: "v" + NODE_VERSION,
    versions: {
        node: NODE_VERSION, v8: "12.4.254.21-node.21", uv: "1.49.2", zlib: "1.3.0.1-motley", modules: "127", napi: "9",
        unicode: "15.1", mochiberry: (() => { try { return String(std.loadFile(os.exePath().replace(/\/bin\/[^/]*$/, "/share/mochiberry/VERSION")) || "").trim() || "0.0.4"; } catch (_) { return "0.0.4"; } })(),
    },
    release: { name: "node", lts: "Jod" },
    platform: os.platform,
    arch: nodeArch(),
    env,
    pid: os.getpid ? os.getpid() : 0,
    ppid: (() => {
        if (os.platform === "win32" || !os.getpid) return 0;
        const pid = os.getpid();
        let v = NaN;
        try { const st = std.loadFile(`/proc/${pid}/stat`); if (st) v = parseInt(st.slice(st.lastIndexOf(")") + 2).split(" ")[1], 10); } catch (_) { /* no procfs */ }
        if (Number.isNaN(v)) v = parseInt(popenLine(`ps -o ppid= -p ${pid}`), 10);
        return Number.isNaN(v) ? 0 : v;
    })(),
    execPath: std.getenv("MOCHI_NODE_BIN") || (os.exePath ? os.exePath() : "mbjs"),
    execArgv: [],
    argv0: "node",
    exitCode: undefined,
    config: { variables: { napi_build_version: "9", node_shared: false, host_arch: "x64" } },
    features: { inspector: false, debug: false, uv: true, ipv6: true, tls_alpn: false, tls_sni: false, tls_ocsp: false, tls: false, cached_builtins: true, require_module: true, typescript: false },
    allowedNodeEnvironmentFlags: new Set(),
    noDeprecation: false,
    throwDeprecation: false,
    traceDeprecation: false,
    moduleLoadList: [],
    debugPort: 9229,
    report: { getReport() { return { header: { glibcVersionRuntime: undefined } }; }, directory: "", filename: "" },
    cwd() { const [d, err] = os.getcwd(); if (err) throw new Error("process.cwd failed"); return os.platform === "win32" ? d.replace(/\//g, "\\") : d; },
    chdir(dir) {
        const r = os.chdir(String(dir));
        if (r < 0 || (Array.isArray(r) && r[1])) {
            const e = new Error(`ENOENT: no such file or directory, chdir ${proc.cwd()} -> '${dir}'`);
            e.code = "ENOENT"; e.syscall = "chdir"; e.path = String(dir);
            throw e;
        }
    },
    exit(code) {
        if (code !== undefined) proc.exitCode = code;
        const c = proc.exitCode === undefined ? 0 : Number(proc.exitCode) | 0;
        if (!exiting && !proc._exiting) {
            exiting = true;
            try { proc.emit("exit", c); } catch (e) { std.err.puts(String(e && e.stack || e) + "\n"); }
        }
        proc._napiTeardown();
        std.out.flush();
        std.err.flush();
        std.exit(c);
    },
    // Node-API environment teardown before exit (env cleanup hooks, threadsafe functions).
    // Returns true when a native addon was loaded in this process.
    _napiTeardown() {
        const n = globalThis.__mochiNapi;
        if (!n || typeof n.hasAddons !== "function" || !n.hasAddons()) return false;
        try {
            const hooks = n.shutdown();
            if (std.getenv("MOCHI_NODE_DEBUG")) std.err.puts(`[node] napi shutdown: ${hooks} cleanup hook(s)\n`);
        } catch (e) { std.err.puts(`napi shutdown: ${(e && e.stack) || e}\n`); }
        return true;
    },
    reallyExit(code) { std.exit(code | 0); },
    abort() { std.exit(134); },
    kill(pid, sig = "SIGTERM") {
        const n = typeof sig === "number" ? sig : SIGNALS[sig];
        if (n === undefined) { const e = new TypeError(`Unknown signal: ${sig}`); e.code = "ERR_UNKNOWN_SIGNAL"; throw e; }
        const r = os.kill(pid, n);
        if (r < 0) { const e = new Error(`kill ${r === -3 ? "ESRCH" : "EPERM"}`); e.code = r === -3 ? "ESRCH" : "EPERM"; e.errno = r; e.syscall = "kill"; throw e; }
        return true;
    },
    nextTick: loop.nextTick,
    hrtime: Object.assign(function hrtime(prev) {
        const ms = loop.nowMs();
        let sec = Math.floor(ms / 1000), ns = Math.floor((ms % 1000) * 1e6);
        if (prev) { sec -= prev[0]; ns -= prev[1]; if (ns < 0) { sec--; ns += 1e9; } }
        return [sec, ns];
    }, { bigint() { return BigInt(Math.floor(loop.nowMs() * 1e6)); } }),
    uptime() { return (loop.nowMs() - startMs) / 1000; },
    memoryUsage: Object.assign(function memoryUsage() {
        const m = os.memoryInfo ? os.memoryInfo() : {};
        return { rss: m.rss || 0, heapTotal: m.heapSize || 0, heapUsed: m.heapUsed || 0, external: 0, arrayBuffers: 0 };
    }, { rss() { const m = os.memoryInfo ? os.memoryInfo() : {}; return m.rss || 0; } }),
    resourceUsage() { const m = os.memoryInfo ? os.memoryInfo() : {}; const t = os.cputime ? os.cputime() : 0; return { userCPUTime: t, systemCPUTime: 0, maxRSS: Math.round((m.peakRss || 0) / 1024), sharedMemorySize: 0, unsharedDataSize: 0, unsharedStackSize: 0, minorPageFault: 0, majorPageFault: m.pageFaultCount || 0, swappedOut: 0, fsRead: 0, fsWrite: 0, ipcSent: 0, ipcReceived: 0, signalsCount: 0, voluntaryContextSwitches: 0, involuntaryContextSwitches: 0 }; },
    cpuUsage(prev) { const t = os.cputime ? os.cputime() : 0; const u = { user: t, system: 0 }; if (prev) { u.user -= prev.user; u.system -= prev.system; } return u; },
    constrainedMemory() { return 0; },
    availableMemory() { return 0; },
    umask() { return 0o022; },
    getuid() { if (uidCache === undefined) uidCache = idOf("-u"); return uidCache; },
    geteuid() { return proc.getuid(); },
    getgid() { return idOf("-g"); },
    getegid() { return idOf("-g"); },
    getgroups() { return []; },
    emitWarning(warning, type, code) {
        let name = "Warning", detail;
        if (typeof type === "object" && type !== null) { detail = type.detail; code = type.code; name = type.type || name; }
        else if (typeof type === "string") name = type;
        if (typeof warning === "string") { const w = new Error(warning); w.name = name; if (code) w.code = code; if (detail) w.detail = detail; warning = w; }
        if (warning.name === "DeprecationWarning" && proc.noDeprecation) return;
        if (warning.name === "DeprecationWarning" && proc.throwDeprecation) throw warning;
        loop.nextTick(() => {
            proc.emit("warning", warning);
            if (proc.listenerCount("warning") === 0 || !proc._warningHandled) {
                if (!(env.NODE_NO_WARNINGS === "1")) std.err.puts(`(node:${proc.pid}) ${warning.code ? `[${warning.code}] ` : ""}${warning.name}: ${warning.message}\n`);
            }
        });
    },
    binding(name) { const e = new Error(`No such module: ${name}`); e.code = "ERR_INVALID_MODULE"; throw e; },
    _linkedBinding(name) { return proc.binding(name); },
    dlopen(module, filename) {
        if (!globalThis.__mochiNapi) { const e = new Error("process.dlopen: Node-API layer not loaded"); e.code = "ERR_DLOPEN_FAILED"; throw e; }
        return globalThis.__mochiNapi.dlopen(module, filename);
    },
    setUncaughtExceptionCaptureCallback(fn) { proc._uncaughtCapture = fn; },
    hasUncaughtExceptionCaptureCallback() { return !!proc._uncaughtCapture; },
    setSourceMapsEnabled() {},
    sourceMapsEnabled: false,
    getActiveResourcesInfo() { const s = loop.stats(); return [...Array(s.refHandles).fill("Handle"), ...Array(s.refTimers).fill("Timeout")]; },
    loadEnvFile(path = ".env") {
        const text = std.loadFile(path);
        if (text === null) { const e = new Error(`ENOENT: no such file or directory, open '${path}'`); e.code = "ENOENT"; throw e; }
        for (const line of text.split(/\r?\n/)) {
            const m = /^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)?\s*$/.exec(line);
            if (!m || env[m[1]] !== undefined) continue;
            let v = (m[2] || "").trim();
            if (/^(['"`]).*\1$/.test(v)) v = v.slice(1, -1).replace(/\\n/g, "\n");
            else v = v.replace(/\s+#.*$/, "");
            env[m[1]] = v;
        }
    },
    getBuiltinModule(id) { return globalThis.__mochiBuiltin ? globalThis.__mochiBuiltin(id) : undefined; },
    ref() {}, unref() {},
    channel: undefined,
    connected: false,
    send: undefined,
    disconnect: undefined,
});

Object.defineProperty(proc, "argv", { get: () => argv, set: (v) => { argv = v; }, enumerable: true, configurable: true });
Object.defineProperty(proc, "exitCode", { get: () => exitCode, set: (v) => { exitCode = v; }, enumerable: true, configurable: true });
Object.defineProperty(proc, "stdout", { get: () => stdoutStream || (stdoutStream = makeStdout(1)), enumerable: true, configurable: true });
Object.defineProperty(proc, "stderr", { get: () => stderrStream || (stderrStream = makeStdout(2)), enumerable: true, configurable: true });
Object.defineProperty(proc, "stdin", { get: () => stdinStream || (stdinStream = makeStdin()), enumerable: true, configurable: true });
Object.defineProperty(proc, Symbol.toStringTag, { value: "process", enumerable: false, configurable: true });

const startMs = loop.nowMs();

export default proc;
export const {
    title, version, versions, release, platform, arch, pid, ppid, execPath, execArgv, argv0, config, features,
    cwd, chdir, exit, abort, kill, nextTick, hrtime, uptime, memoryUsage, resourceUsage, cpuUsage, umask, getuid,
    geteuid, getgid, getegid, emitWarning, binding, dlopen, getBuiltinModule, loadEnvFile,
} = proc;
export { env };
export const stdout = proc.stdout, stderr = proc.stderr;
export function on(...a) { return proc.on(...a); }
export function once(...a) { return proc.once(...a); }
export function off(...a) { return proc.off(...a); }
export function emit(...a) { return proc.emit(...a); }
export function removeListener(...a) { return proc.removeListener(...a); }
export function removeAllListeners(...a) { return proc.removeAllListeners(...a); }
export function listeners(...a) { return proc.listeners(...a); }
export function listenerCount(...a) { return proc.listenerCount(...a); }
export { SIGNALS as _signals };
