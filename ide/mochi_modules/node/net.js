// node:net — TCP over the mochinode_net native (socket/bind/listen/accept/connect) with data
// moved through mbjs:os read/write on the real descriptors (POSIX). Address helpers are pure JS.
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { EventEmitter } from "./events.js";
import { Duplex } from "./stream.js";
import { Buffer } from "./buffer.js";
import * as loop from "./_internal/loop.js";
import { uvError, codeError, unsupported } from "./_internal/errors.js";

// ---------------- address helpers ----------------
const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export function isIPv4(s) { return V4.test(String(s)); }
export function isIPv6(s) {
    s = String(s);
    const z = s.indexOf("%");
    if (z >= 0) s = s.slice(0, z);
    if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(":")) return false;
    let tail = 0;
    const lastColon = s.lastIndexOf(":");
    if (s.slice(lastColon + 1).includes(".")) { if (!isIPv4(s.slice(lastColon + 1))) return false; s = s.slice(0, lastColon + 1) + "0:0"; tail = 0; }
    const dbl = s.split("::");
    if (dbl.length > 2) return false;
    const parts = (p) => (p === "" ? [] : p.split(":"));
    const head = parts(dbl[0]), rest = dbl.length === 2 ? parts(dbl[1]) : [];
    const groups = [...head, ...rest];
    if (groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    void tail;
    return dbl.length === 2 ? groups.length < 8 : groups.length === 8;
}
export function isIP(s) { return isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0; }

export class SocketAddress {
    constructor(o = {}) { this.address = o.address ?? (o.family === "ipv6" ? "::" : "127.0.0.1"); this.port = o.port ?? 0; this.family = o.family ?? "ipv4"; this.flowlabel = o.flowlabel ?? 0; }
    static parse(s) { const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(s); if (!m) return undefined; return new SocketAddress({ address: m[1], port: m[2] ? +m[2] : 0, family: isIPv6(m[1]) ? "ipv6" : "ipv4" }); }
}
const ip4num = (a) => a.split(".").reduce((n, x) => n * 256 + +x, 0);
export class BlockList {
    constructor() { this.rules = []; }
    addAddress(a, type = "ipv4") { this.rules.push({ kind: "addr", a: String(a.address ?? a), type }); }
    addRange(s, e, type = "ipv4") { this.rules.push({ kind: "range", s: String(s.address ?? s), e: String(e.address ?? e), type }); }
    addSubnet(net, prefix, type = "ipv4") { this.rules.push({ kind: "subnet", net: String(net.address ?? net), prefix, type }); }
    check(a, type = "ipv4") {
        a = String(a.address ?? a);
        return this.rules.some((r) => {
            if (r.kind === "addr") return r.a === a;
            if (type !== "ipv4" || !isIPv4(a)) return false;
            const n = ip4num(a);
            if (r.kind === "range") return n >= ip4num(r.s) && n <= ip4num(r.e);
            const mask = r.prefix === 0 ? 0 : (~0 << (32 - r.prefix)) >>> 0;
            return ((n & mask) >>> 0) === ((ip4num(r.net) & mask) >>> 0);
        });
    }
    get rules_() { return this.rules; }
}
let autoSelect = true, autoTimeout = 250;
export const getDefaultAutoSelectFamily = () => autoSelect;
export const setDefaultAutoSelectFamily = (v) => { autoSelect = !!v; };
export const getDefaultAutoSelectFamilyAttemptTimeout = () => autoTimeout;
export const setDefaultAutoSelectFamilyAttemptTimeout = (v) => { autoTimeout = v; };

// ---------------- native ----------------
const IS_WIN = os.platform === "win32";
// Loaded eagerly but never awaited at top level: mbjs never settles a dynamic import() of a module
// whose dependency used top-level await, so the Node layer keeps its modules TLA-free. The launcher
// awaits ready() before user code runs.
let native = null, nativeErr = null;
const nativeReady = (async () => {
    const here = decodeURIComponent(String(import.meta.url).replace(/^file:\/\//, "")).replace(/\/[^/]*$/, "");
    const ext = IS_WIN ? "dll" : "so"; // mbjs native suffix: .so on every POSIX system, macOS too
    const archs = ["aarch64", "arm64", "x86_64", "x64", "armv7", "arm", "riscv64", "i686"];
    const cands = [];
    const env = std.getenv("MOCHINODE_NET_PATH");
    if (env) cands.push(env);
    for (const a of archs) cands.push(`${here}/../mochinode_net/lib/mochinode_net_${a}.${ext}`);
    cands.push(`${here}/../mochinode_net.${ext}`, `/usr/lib/mochiberry/mochinode_net.${ext}`, `mochinode_net.${ext}`);
    for (const p of cands) {
        if (p.startsWith("/") && os.stat(p)[1] !== 0) continue;
        try { native = await import(p); break; } catch (e) { nativeErr = e; }
    }
})();
export function ready() { return nativeReady.then(() => !!native); }
function requireNative(what) {
    if (!native) throw unsupported(what, "the mochinode_net native module was not found" + (nativeErr ? `: ${nativeErr.message}` : ""));
    return native;
}

// ---------------- Socket ----------------
export function Socket(options = {}) {
    if (!(this instanceof Socket)) return new Socket(options);
    Duplex.call(this, { allowHalfOpen: !!options.allowHalfOpen, ...options, decodeStrings: true });
    this._fd = options.fd ?? -1;
    this.connecting = false;
    this.bytesRead = 0; this.bytesWritten = 0;
    this.remoteAddress = undefined; this.remotePort = undefined; this.remoteFamily = undefined;
    this.localAddress = undefined; this.localPort = undefined;
    this._timeoutMs = 0; this._timer = null; this._reading = false; this._refed = false;
    this.server = null;
    this.on("end", () => { if (!this.allowHalfOpen) this.end(); });
    if (this._fd >= 0) this._attach();
}
Object.setPrototypeOf(Socket.prototype, Duplex.prototype);
Object.setPrototypeOf(Socket, Duplex);

Socket.prototype._attach = function () {
    this.remoteAddress = this.remoteAddress || "127.0.0.1"; this.remoteFamily = "IPv4";
    this.ref();
    this._startReading();
};
const NET_DEBUG = !!std.getenv("MOCHI_NET_DEBUG");
Socket.prototype._startReading = function () {
    if (NET_DEBUG) std.err.puts(`[net] start fd=${this._fd} reading=${this._reading}\n`);
    if (this._reading || this._fd < 0) return;
    this._reading = true;
    const buf = new Uint8Array(65536);
    const fd = this._fd;
    os.setReadHandler(fd, loop.guard(() => {
        if (IS_WIN) {
            const s = native.httpRead(fd, 65536);
            if (s === -2) return;
            if (s === undefined) { this._stopReading(); this.push(null); return; }
            const b = Buffer.from(s, "latin1");
            this.bytesRead += b.length; this._touch(); this.push(b);
            return;
        }
        const n = os.read(fd, buf.buffer, 0, buf.length);
        if (n > 0) { this.bytesRead += n; this._touch(); if (!this.push(Buffer.from(buf.slice(0, n)))) this._stopReading(); }
        else if (n === 0) { this._stopReading(); this.push(null); }
        else if (n !== -11 && n !== -4 && n !== -35) { this._stopReading(); this.destroy(uvError(n, "read")); }
    }));
};
Socket.prototype._stopReading = function () {
    if (NET_DEBUG) std.err.puts(`[net] stop fd=${this._fd} reading=${this._reading}\n`);
    if (this._reading && this._fd >= 0) { os.setReadHandler(this._fd, null); this._reading = false; }
};
Socket.prototype._read = function () { if (this._fd >= 0 && !this.connecting) this._startReading(); };
Socket.prototype._write = function (chunk, enc, cb) {
    if (this.connecting) { this.once("connect", () => this._write(chunk, enc, cb)); return; }
    if (this._fd < 0) { cb(codeError(Error, "ERR_SOCKET_CLOSED", "Socket is closed")); return; }
    const b = typeof chunk === "string" ? Buffer.from(chunk, enc) : chunk;
    const fd = this._fd;
    if (IS_WIN) { native.httpWrite(fd, b.toString("latin1")); this.bytesWritten += b.length; cb(); return; }
    let off = 0;
    const pump = () => {
        while (off < b.length) {
            const n = os.write(fd, b.buffer, b.byteOffset + off, b.length - off);
            if (n > 0) { off += n; this.bytesWritten += n; continue; }
            if (n === -11 || n === -4 || n === -35) { os.setWriteHandler(fd, () => { os.setWriteHandler(fd, null); pump(); }); return; }
            cb(uvError(n, "write")); return;
        }
        this._touch();
        cb();
    };
    pump();
};
Socket.prototype._final = function (cb) {
    // half-close is not exposed by the native; close fully once reading is also done
    if (this.readableEnded || !this.allowHalfOpen) loop.setImmediate(() => this.destroy());
    cb();
};
Socket.prototype._destroy = function (err, cb) {
    this._stopReading();
    if (this._timer) { this._timer.close(); this._timer = null; }
    if (this._fd >= 0) {
        os.setWriteHandler(this._fd, null);
        if (native) native.httpClose(this._fd); else os.close(this._fd);
        this._fd = -1;
    }
    this.unref();
    if (this.server) this.server._connClosed(this);
    cb(err);
};
Socket.prototype.connect = function (...args) {
    let opts = args[0], cb = args[args.length - 1];
    if (typeof cb !== "function") cb = null;
    if (typeof opts !== "object" || opts === null) opts = { port: args[0], host: typeof args[1] === "string" ? args[1] : "localhost" };
    if (opts.path) throw unsupported("net.connect to a Unix socket path");
    if (cb) this.once("connect", cb);
    const host = opts.host || "localhost", port = +opts.port;
    this.connecting = true;
    this.ref();
    loop.setImmediate(() => {
        let fd = -1;
        try { fd = requireNative("net.connect").tcpConnect(host === "localhost" ? "127.0.0.1" : host, port); }
        catch (e) { this.connecting = false; this.destroy(e); return; }
        this.connecting = false;
        if (typeof fd !== "number" || fd < 0) {
            const e = uvError(-111, "connect"); e.address = host; e.port = port;
            e.message = `connect ECONNREFUSED ${host}:${port}`;
            this.destroy(e); return;
        }
        this._fd = fd;
        this.remoteAddress = isIP(host) ? host : "127.0.0.1"; this.remotePort = port; this.remoteFamily = "IPv4";
        this._startReading();
        this.emit("connect"); this.emit("ready");
    });
    return this;
};
Socket.prototype.setTimeout = function (ms, cb) {
    this._timeoutMs = ms;
    if (cb) { if (ms) this.once("timeout", cb); else this.removeListener("timeout", cb); }
    this._touch();
    return this;
};
Socket.prototype._touch = function () {
    if (this._timer) { this._timer.close(); this._timer = null; }
    if (this._timeoutMs > 0 && !this.destroyed) { this._timer = loop.setTimeout(() => this.emit("timeout"), this._timeoutMs); this._timer.unref(); }
};
Socket.prototype.setNoDelay = function () { return this; };
Socket.prototype.setKeepAlive = function () { return this; };
Socket.prototype.address = function () { return { address: this.localAddress || "127.0.0.1", family: "IPv4", port: this.localPort || 0 }; };
Socket.prototype.ref = function () { if (!this._refed) { this._refed = true; loop.refHandle(); } return this; };
Socket.prototype.unref = function () { if (this._refed) { this._refed = false; loop.unrefHandle(); } return this; };
Socket.prototype.resetAndDestroy = function () { return this.destroy(); };
Object.defineProperty(Socket.prototype, "readyState", { get() { return this.connecting ? "opening" : this._fd < 0 ? "closed" : this.writable && this.readable ? "open" : this.readable ? "readOnly" : "writeOnly"; } });
Object.defineProperty(Socket.prototype, "pending", { get() { return this._fd < 0 || this.connecting; } });
Object.defineProperty(Socket.prototype, "bufferSize", { get() { return this.writableLength; } });
export const Stream = Socket;

export function connect(...args) {
    const opts = typeof args[0] === "object" && args[0] !== null ? args[0] : {};
    const s = new Socket(opts);
    if (opts.timeout) s.setTimeout(opts.timeout);
    return s.connect(...args);
}
export const createConnection = connect;

// ---------------- Server ----------------
export function Server(options, listener) {
    if (!(this instanceof Server)) return new Server(options, listener);
    EventEmitter.call(this);
    if (typeof options === "function") { listener = options; options = {}; }
    this._opts = options || {};
    if (listener) this.on("connection", listener);
    this._fd = -1; this._addr = null; this._conns = new Set(); this._refed = true; this.listening = false;
    this.maxConnections = undefined;
}
Object.setPrototypeOf(Server.prototype, EventEmitter.prototype);
Object.setPrototypeOf(Server, EventEmitter);

Server.prototype.listen = function (...args) {
    let cb = typeof args[args.length - 1] === "function" ? args.pop() : null;
    let port = 0, host;
    const a0 = args[0];
    if (a0 && typeof a0 === "object") { if (a0.path) throw unsupported("net.Server.listen on a Unix socket path"); port = a0.port ?? 0; host = a0.host; }
    else { port = a0 ?? 0; host = typeof args[1] === "string" ? args[1] : undefined; }
    port = +port;
    if (cb) this.once("listening", cb);
    let fd;
    try { fd = requireNative("net.Server.listen").httpServer(port, host === "::" || host === undefined ? "0.0.0.0" : host === "localhost" || host === "::1" ? "127.0.0.1" : host); }
    catch (e) { loop.nextTick(() => this.emit("error", e)); return this; }
    if (typeof fd !== "number" || fd < 0) {
        const e = uvError(-98, "listen"); e.address = host || "::"; e.port = port;
        e.message = `listen EADDRINUSE: address already in use ${host || "::"}:${port}`;
        loop.nextTick(() => this.emit("error", e));
        return this;
    }
    this._fd = fd;
    this._addr = { address: host && host !== "localhost" ? host : host === "localhost" ? "127.0.0.1" : "::", family: host && isIPv4(host) ? "IPv4" : "IPv6", port };
    this.listening = true;
    if (this._refed) loop.refHandle();
    os.setReadHandler(fd, loop.guard(() => {
        for (;;) {
            const c = native.httpAccept(fd);
            if (typeof c !== "number" || c < 0) break;
            if (this.maxConnections !== undefined && this._conns.size >= this.maxConnections) { native.httpClose(c); continue; }
            const s = new Socket({ fd: c, allowHalfOpen: !!this._opts.allowHalfOpen });
            s.server = this;
            s.localPort = port;
            this._conns.add(s);
            this.emit("connection", s);
        }
    }));
    loop.nextTick(() => this.emit("listening"));
    return this;
};
Server.prototype._connClosed = function (s) { this._conns.delete(s); if (!this.listening && this._conns.size === 0 && this._closeCbs) this._finishClose(); };
Server.prototype._finishClose = function () { const cbs = this._closeCbs; this._closeCbs = null; loop.nextTick(() => { this.emit("close"); for (const cb of cbs) cb(); }); };
Server.prototype.close = function (cb) {
    if (!this.listening) {
        if (cb) loop.nextTick(() => cb(codeError(Error, "ERR_SERVER_NOT_RUNNING", "Server is not running.")));
        return this;
    }
    os.setReadHandler(this._fd, null);
    native.httpClose(this._fd);
    this._fd = -1; this.listening = false;
    if (this._refed) loop.unrefHandle();
    this._closeCbs = (this._closeCbs || []).concat(cb ? [cb] : []);
    if (this._conns.size === 0) this._finishClose();
    return this;
};
Server.prototype.address = function () { return this.listening ? { ...this._addr } : null; };
Server.prototype.getConnections = function (cb) { const n = this._conns.size; loop.nextTick(() => cb(null, n)); return this; };
Server.prototype.ref = function () { if (!this._refed) { this._refed = true; if (this.listening) loop.refHandle(); } return this; };
Server.prototype.unref = function () { if (this._refed) { this._refed = false; if (this.listening) loop.unrefHandle(); } return this; };
if (Symbol.asyncDispose) Server.prototype[Symbol.asyncDispose] = function () { return new Promise((r) => this.close(() => r())); };

export function createServer(options, listener) { return new Server(options, listener); }
export const _nativeAvailable = () => !!native;

export default {
    isIP, isIPv4, isIPv6, SocketAddress, BlockList, Socket, Stream, Server, connect, createConnection, createServer,
    getDefaultAutoSelectFamily, setDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout,
};
