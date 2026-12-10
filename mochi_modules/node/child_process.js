// node:child_process on mbjs:os (exec + pipe + waitpid). POSIX only; Windows reports ERR_MOCHI_UNSUPPORTED
// for async spawn (spawnSync/execSync still work through blocking os.exec there).
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { EventEmitter } from "./events.js";
import { Readable, Writable } from "./stream.js";
import { Buffer } from "./buffer.js";
import * as loop from "./_internal/loop.js";
import { uvError, codeError, unsupported } from "./_internal/errors.js";

const IS_WIN = os.platform === "win32";
const SIGNUM = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20 };
const SIGNAME = Object.fromEntries(Object.entries(SIGNUM).map(([k, v]) => [v, k]));

function decodeStatus(st) {
    // raw wait status
    const sig = st & 0x7f;
    if (sig === 0) return { code: (st >> 8) & 0xff, signal: null };
    return { code: null, signal: SIGNAME[sig] || `SIG${sig}` };
}

function shellArgs(cmd, shell) {
    if (IS_WIN) return [typeof shell === "string" ? shell : std.getenv("ComSpec") || "cmd.exe", "/d", "/s", "/c", cmd];
    return [typeof shell === "string" ? shell : "/bin/sh", "-c", cmd];
}

function envOf(options) {
    const e = options && options.env;
    if (!e) return undefined;
    const out = {};
    for (const k of Object.keys(e)) if (e[k] !== undefined) out[k] = String(e[k]);
    return out;
}

function normalizeSpawn(file, args, options) {
    if (!Array.isArray(args)) { options = args; args = []; }
    options = { ...(options || {}) };
    let argv = [String(file), ...args.map(String)];
    if (options.shell) argv = shellArgs([file, ...args].join(" "), options.shell);
    if (options.argv0) argv[0] = options.argv0;
    return { argv, options };
}

// ---------- child tracking ----------
const children = new Map(); // pid -> ChildProcess
let sigInstalled = false, pollTimer = null;
function reap() {
    for (const [pid, cp] of children) {
        const [ret, status] = os.waitpid(pid, os.WNOHANG);
        if (ret === pid) { children.delete(pid); cp._exited(decodeStatus(status)); }
    }
    if (children.size === 0 && pollTimer) { pollTimer.close(); pollTimer = null; }
}
function track(cp) {
    children.set(cp.pid, cp);
    if (!sigInstalled && typeof os.signal === "function" && os.SIGCHLD) {
        sigInstalled = true;
        try { os.signal(os.SIGCHLD, () => reap()); } catch (_) { /* ignore */ }
    }
    if (!pollTimer) pollTimer = loop.setInterval(reap, 50);   // SIGCHLD can be missed in proot
}

function pipeReader(fd, cp) {
    const r = new Readable({ read() {} });
    r.fd = fd;
    let open = true;
    const buf = new Uint8Array(65536);
    loop.refHandle();
    const close = () => {
        if (!open) return;
        open = false;
        os.setReadHandler(fd, null);
        os.close(fd);
        loop.unrefHandle();
        r.push(null);
        cp._pipeClosed();
    };
    os.setReadHandler(fd, loop.guard(() => {
        const n = os.read(fd, buf.buffer, 0, buf.length);
        if (n > 0) r.push(Buffer.from(buf.slice(0, n)));
        else if (n === 0 || (n < 0 && n !== -11 && n !== -4)) close();
    }));
    r._destroy = (err, cb) => { close(); cb(err); };
    r._mochiClose = close;
    return r;
}

function pipeWriter(fd) {
    const w = new Writable({
        write(chunk, enc, cb) {
            const b = typeof chunk === "string" ? Buffer.from(chunk, enc) : chunk;
            let off = 0;
            while (off < b.length) {
                const n = os.write(fd, b.buffer, b.byteOffset + off, b.length - off);
                if (n < 0) { if (n === -11 || n === -4) { os.sleep(1); continue; } cb(uvError(n, "write")); return; }
                off += n;
            }
            cb();
        },
        final(cb) { os.close(fd); fd = -1; cb(); },
        destroy(err, cb) { if (fd >= 0) { os.close(fd); fd = -1; } cb(err); },
    });
    w.fd = fd;
    return w;
}

export class ChildProcess extends EventEmitter {
    constructor() {
        super();
        this.pid = undefined; this.exitCode = null; this.signalCode = null; this.killed = false; this.connected = false;
        this.stdin = null; this.stdout = null; this.stderr = null; this.stdio = [null, null, null];
        this.spawnfile = null; this.spawnargs = [];
        this._openPipes = 0; this._exitInfo = null;
    }
    _pipeClosed() { this._openPipes--; this._maybeClose(); }
    _exited(info) {
        this.exitCode = info.code; this.signalCode = info.signal;
        this._exitInfo = info;
        loop.unrefHandle();
        this.emit("exit", info.code, info.signal);
        // drain any pipe data still buffered before "close"
        loop.setImmediate(() => {
            for (const s of [this.stdout, this.stderr]) if (s && s._mochiClose) {
                // read what is left without blocking
                s._mochiClose();
            }
            this._maybeClose();
        });
    }
    _maybeClose() {
        if (this._exitInfo && this._openPipes <= 0 && !this._closed) {
            this._closed = true;
            loop.nextTick(() => this.emit("close", this._exitInfo.code, this._exitInfo.signal));
        }
    }
    kill(sig = "SIGTERM") {
        if (this.pid === undefined || this.exitCode !== null || this.signalCode !== null) return false;
        const n = typeof sig === "number" ? sig : SIGNUM[sig];
        if (n === undefined) throw codeError(TypeError, "ERR_UNKNOWN_SIGNAL", `Unknown signal: ${sig}`);
        const r = os.kill(this.pid, n);
        if (r === 0 || r === undefined) { this.killed = true; return true; }
        return false;
    }
    ref() { return this; }
    unref() { return this; }
    disconnect() {}
    send() { throw unsupported("child_process IPC (send)"); }
    get [Symbol.toStringTag]() { return "ChildProcess"; }
}

export function spawn(file, args, opts) {
    const { argv, options } = normalizeSpawn(file, args, opts);
    const cp = new ChildProcess();
    cp.spawnfile = argv[0]; cp.spawnargs = argv;
    if (IS_WIN) { loop.nextTick(() => cp.emit("error", unsupported("child_process.spawn on Windows"))); return cp; }
    let stdio = options.stdio ?? "pipe";
    if (typeof stdio === "string") stdio = [stdio, stdio, stdio];
    stdio = [0, 1, 2].map((i) => stdio[i] ?? (i === 0 ? "pipe" : "pipe"));
    const execOpts = { block: false, usePath: true };
    if (options.cwd) execOpts.cwd = String(options.cwd);
    const env = envOf(options);
    if (env) execOpts.env = env;
    const parentEnds = [], childEnds = [];
    const devnull = () => os.open("/dev/null", os.O_RDWR);
    for (let i = 0; i < 3; i++) {
        const s = stdio[i];
        const key = ["stdin", "stdout", "stderr"][i];
        if (s === "pipe" || s === "overlapped") {
            const [r, w] = os.pipe();
            if (i === 0) { execOpts.stdin = r; childEnds.push(r); parentEnds[i] = w; }
            else { execOpts[key] = w; childEnds.push(w); parentEnds[i] = r; }
        } else if (s === "ignore") { const fd = devnull(); execOpts[key] = fd; childEnds.push(fd); }
        else if (s === "inherit") execOpts[key] = i;
        else if (typeof s === "number") execOpts[key] = s;
        else if (s && typeof s.fd === "number") execOpts[key] = s.fd;
    }
    let pid;
    try { pid = os.exec(argv, execOpts); }
    catch (e) { pid = -1; }
    for (const fd of childEnds) os.close(fd);
    if (typeof pid !== "number" || pid < 0) {
        for (const fd of parentEnds) if (fd !== undefined) os.close(fd);
        const err = uvError(-2, "spawn " + argv[0], argv[0]);
        err.spawnargs = argv.slice(1);
        loop.nextTick(() => { cp.emit("error", err); });
        return cp;
    }
    cp.pid = pid;
    loop.refHandle();
    if (parentEnds[0] !== undefined) cp.stdin = pipeWriter(parentEnds[0]);
    if (parentEnds[1] !== undefined) { cp.stdout = pipeReader(parentEnds[1], cp); cp._openPipes++; }
    if (parentEnds[2] !== undefined) { cp.stderr = pipeReader(parentEnds[2], cp); cp._openPipes++; }
    cp.stdio = [cp.stdin, cp.stdout, cp.stderr];
    track(cp);
    loop.nextTick(() => cp.emit("spawn"));
    if (options.signal) {
        const onAbort = () => { cp.kill(options.killSignal || "SIGTERM"); const e = new Error("The operation was aborted"); e.name = "AbortError"; e.code = "ABORT_ERR"; cp.emit("error", e); };
        if (options.signal.aborted) loop.nextTick(onAbort); else options.signal.addEventListener("abort", onAbort, { once: true });
    }
    if (options.timeout > 0) {
        const t = loop.setTimeout(() => cp.kill(options.killSignal || "SIGTERM"), options.timeout);
        cp.once("exit", () => t.close());
    }
    return cp;
}

// ---------- sync ----------
function readFdFile(f) {
    f.seek(0, std.SEEK_SET);
    const chunks = [];
    for (;;) {
        const b = new Uint8Array(65536);
        const n = f.read(b.buffer, 0, b.length);
        if (!n) break;
        chunks.push(Buffer.from(b.subarray(0, n)));
    }
    return Buffer.concat(chunks);
}

export function spawnSync(file, args, opts) {
    const { argv, options } = normalizeSpawn(file, args, opts);
    let stdio = options.stdio ?? "pipe";
    if (typeof stdio === "string") stdio = [stdio, stdio, stdio];
    const execOpts = { block: true, usePath: true };
    if (options.cwd) execOpts.cwd = String(options.cwd);
    const env = envOf(options);
    if (env) execOpts.env = env;
    const tmp = [];
    let inFile = null;
    if (options.input !== undefined && options.input !== null) {
        inFile = std.tmpfile();
        const b = typeof options.input === "string" ? Buffer.from(options.input) : Buffer.from(options.input.buffer || options.input, options.input.byteOffset || 0, options.input.byteLength);
        inFile.write(b.buffer, b.byteOffset, b.byteLength);
        inFile.flush();
        inFile.seek(0, std.SEEK_SET);
        execOpts.stdin = inFile.fileno();
        tmp.push(inFile);
    } else if (stdio[0] === "inherit") execOpts.stdin = 0;
    else if (typeof stdio[0] === "number") execOpts.stdin = stdio[0];
    else { const f = std.open(IS_WIN ? "NUL" : "/dev/null", "r"); if (f) { execOpts.stdin = f.fileno(); tmp.push(f); } }
    const outs = [null, null];
    for (const i of [1, 2]) {
        const key = i === 1 ? "stdout" : "stderr";
        const s = stdio[i] ?? "pipe";
        if (s === "pipe") { const f = std.tmpfile(); outs[i - 1] = f; tmp.push(f); execOpts[key] = f.fileno(); }
        else if (s === "inherit") execOpts[key] = i;
        else if (typeof s === "number") execOpts[key] = s;
        else if (s === "ignore") { const f = std.open(IS_WIN ? "NUL" : "/dev/null", "w"); if (f) { tmp.push(f); execOpts[key] = f.fileno(); } }
    }
    let ret, error;
    try { ret = os.exec(argv, execOpts); } catch (e) { error = e; ret = -1; }
    const res = { pid: 0, output: null, stdout: null, stderr: null, status: null, signal: null, error: undefined };
    const out = outs[0] ? readFdFile(outs[0]) : null;
    const err = outs[1] ? readFdFile(outs[1]) : null;
    for (const f of tmp) f.close();
    const enc = options.encoding && options.encoding !== "buffer" ? options.encoding : null;
    res.stdout = out && enc ? out.toString(enc) : out;
    res.stderr = err && enc ? err.toString(enc) : err;
    res.output = [null, res.stdout, res.stderr];
    if (error || ret === 127 && err && /not found|No such file/.test(err.toString())) {
        res.error = uvError(-2, "spawnSync " + argv[0], argv[0]);
        res.error.spawnargs = argv.slice(1);
        res.status = null;
    } else if (ret < 0) res.signal = SIGNAME[-ret] || `SIG${-ret}`;
    else res.status = ret;
    return res;
}

function checkSync(r, cmd, options) {
    if (r.error) throw r.error;
    if (r.status !== 0) {
        const stderr = r.stderr ? r.stderr.toString() : "";
        const e = new Error(`Command failed: ${cmd}${stderr ? "\n" + stderr : ""}`);
        Object.assign(e, { status: r.status, signal: r.signal, output: r.output, pid: r.pid, stdout: r.stdout, stderr: r.stderr });
        if ((options.stdio || "pipe") === "pipe" && r.stderr && options.stdio !== "ignore") { /* node prints stderr only when inherited */ }
        throw e;
    }
    return r.stdout;
}
export function execSync(cmd, options = {}) {
    const stdio = options.stdio ?? ["pipe", "pipe", "inherit"];
    const r = spawnSync(cmd, [], { ...options, shell: options.shell || true, stdio });
    return checkSync(r, cmd, options);
}
export function execFileSync(file, args, options) {
    if (!Array.isArray(args)) { options = args; args = []; }
    options = options || {};
    const r = spawnSync(file, args, { ...options, stdio: options.stdio ?? ["pipe", "pipe", "inherit"] });
    return checkSync(r, [file, ...args].join(" "), options);
}

function collect(cp, options, cmd, cb) {
    const enc = options.encoding === undefined ? "utf8" : options.encoding;
    const maxBuffer = options.maxBuffer ?? 1024 * 1024;
    const out = [], err = [];
    let outLen = 0, errLen = 0, done = false;
    if (cp.stdout) cp.stdout.on("data", (d) => { outLen += d.length; if (outLen <= maxBuffer) out.push(d); });
    if (cp.stderr) cp.stderr.on("data", (d) => { errLen += d.length; if (errLen <= maxBuffer) err.push(d); });
    const finish = (code, signal, e) => {
        if (done) return; done = true;
        let stdout = Buffer.concat(out), stderr = Buffer.concat(err);
        if (enc && enc !== "buffer") { stdout = stdout.toString(enc); stderr = stderr.toString(enc); }
        if (!e && (code !== 0 || signal)) {
            e = new Error(`Command failed: ${cmd}\n${stderr}`);
            e.code = code; e.killed = cp.killed; e.signal = signal; e.cmd = cmd;
        }
        if (e) { e.stdout = stdout; e.stderr = stderr; }
        if (cb) cb(e || null, stdout, stderr);
    };
    cp.on("close", (code, signal) => finish(code, signal));
    cp.on("error", (e) => finish(null, null, e));
}
export function exec(cmd, options, cb) {
    if (typeof options === "function") { cb = options; options = {}; }
    options = options || {};
    const cp = spawn(cmd, [], { ...options, shell: options.shell || true });
    collect(cp, options, cmd, cb);
    return cp;
}
export function execFile(file, args, options, cb) {
    if (typeof args === "function") { cb = args; args = []; options = {}; }
    else if (!Array.isArray(args)) { cb = options; options = args; args = []; }
    if (typeof options === "function") { cb = options; options = {}; }
    options = options || {};
    const cp = spawn(file, args, options);
    collect(cp, options, [file, ...args].join(" "), cb);
    return cp;
}
const customPromisify = Symbol.for("nodejs.util.promisify.custom");
exec[customPromisify] = (cmd, options) => new Promise((res, rej) => { const cp = exec(cmd, options, (e, stdout, stderr) => (e ? rej(e) : res({ stdout, stderr }))); void cp; });
execFile[customPromisify] = (file, args, options) => new Promise((res, rej) => execFile(file, args, options, (e, stdout, stderr) => (e ? rej(e) : res({ stdout, stderr }))));

export function fork() { throw unsupported("child_process.fork", "IPC channels are not implemented"); }
export const _forkChild = () => {};
export default { ChildProcess, spawn, spawnSync, exec, execSync, execFile, execFileSync, fork };
