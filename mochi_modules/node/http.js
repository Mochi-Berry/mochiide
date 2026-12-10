// node:http — HTTP/1.1 server and client over node:net (MochiBerry).
import { EventEmitter } from "./events.js";
import { Readable, Writable } from "./stream.js";
import { Buffer } from "./buffer.js";
import * as net from "./net.js";
import * as loop from "./_internal/loop.js";
import { codeError } from "./_internal/errors.js";

export const METHODS = ["ACL", "BIND", "CHECKOUT", "CONNECT", "COPY", "DELETE", "GET", "HEAD", "LINK", "LOCK", "M-SEARCH", "MERGE", "MKACTIVITY", "MKCALENDAR", "MKCOL", "MOVE", "NOTIFY", "OPTIONS", "PATCH", "POST", "PROPFIND", "PROPPATCH", "PURGE", "PUT", "QUERY", "REBIND", "REPORT", "SEARCH", "SOURCE", "SUBSCRIBE", "TRACE", "UNBIND", "UNLINK", "UNLOCK", "UNSUBSCRIBE"];
export const STATUS_CODES = {
    100: "Continue", 101: "Switching Protocols", 102: "Processing", 103: "Early Hints", 200: "OK", 201: "Created", 202: "Accepted",
    203: "Non-Authoritative Information", 204: "No Content", 205: "Reset Content", 206: "Partial Content", 207: "Multi-Status",
    300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect",
    308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found",
    405: "Method Not Allowed", 406: "Not Acceptable", 407: "Proxy Authentication Required", 408: "Request Timeout", 409: "Conflict",
    410: "Gone", 411: "Length Required", 412: "Precondition Failed", 413: "Payload Too Large", 414: "URI Too Long",
    415: "Unsupported Media Type", 416: "Range Not Satisfiable", 417: "Expectation Failed", 418: "I'm a Teapot", 422: "Unprocessable Entity",
    425: "Too Early", 426: "Upgrade Required", 428: "Precondition Required", 429: "Too Many Requests", 431: "Request Header Fields Too Large",
    451: "Unavailable For Legal Reasons", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway", 503: "Service Unavailable",
    504: "Gateway Timeout", 505: "HTTP Version Not Supported", 507: "Insufficient Storage", 511: "Network Authentication Required",
};
export const maxHeaderSize = 16384;

// ---------------- incremental parser ----------------
// feed(buf) -> calls onHead({...}), onBody(chunk), onDone(); handles content-length / chunked / until-close
class Parser {
    constructor(kind, handlers) { this.kind = kind; this.h = handlers; this.buf = Buffer.alloc(0); this.state = "head"; this.remaining = 0; this.chunkState = null; this.expectBody = true; }
    feed(chunk) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
        for (;;) {
            if (this.state === "head") {
                const i = this.buf.indexOf("\r\n\r\n");
                if (i < 0) { if (this.buf.length > maxHeaderSize) this.h.onError(codeError(Error, "HPE_HEADER_OVERFLOW", "Header overflow")); return; }
                const head = this.buf.subarray(0, i).toString("latin1");
                this.buf = this.buf.subarray(i + 4);
                const lines = head.split("\r\n");
                const first = lines.shift();
                const rawHeaders = [];
                for (const l of lines) { const c = l.indexOf(":"); if (c > 0) rawHeaders.push(l.slice(0, c).trim(), l.slice(c + 1).trim()); }
                const info = { rawHeaders };
                if (this.kind === "request") {
                    const m = /^(\S+) (\S+) HTTP\/(\d)\.(\d)$/.exec(first);
                    if (!m) { this.h.onError(codeError(Error, "HPE_INVALID_METHOD", "Parse Error: Invalid method encountered")); return; }
                    Object.assign(info, { method: m[1], url: m[2], versionMajor: +m[3], versionMinor: +m[4] });
                } else {
                    const m = /^HTTP\/(\d)\.(\d) (\d{3})(?: (.*))?$/.exec(first);
                    if (!m) { this.h.onError(codeError(Error, "HPE_INVALID_CONSTANT", "Parse Error: Expected HTTP/")); return; }
                    Object.assign(info, { versionMajor: +m[1], versionMinor: +m[2], statusCode: +m[3], statusMessage: m[4] || "" });
                }
                const get = (n) => { for (let k = 0; k < rawHeaders.length; k += 2) if (rawHeaders[k].toLowerCase() === n) return rawHeaders[k + 1]; return undefined; };
                const te = get("transfer-encoding"), cl = get("content-length");
                const noBody = this.kind === "response" && (info.statusCode === 204 || info.statusCode === 304 || (info.statusCode >= 100 && info.statusCode < 200) || this.headRequest);
                const upgrade = this.kind === "request" ? (get("upgrade") !== undefined && /upgrade/i.test(get("connection") || "")) || info.method === "CONNECT" : info.statusCode === 101;
                info.upgrade = upgrade;
                this.h.onHead(info);
                if (upgrade) { this.state = "upgraded"; const rest = this.buf; this.buf = Buffer.alloc(0); this.h.onUpgrade(rest); return; }
                if (noBody) { this.state = "head"; this.h.onDone(); continue; }
                if (te && /chunked/i.test(te)) { this.state = "chunked"; this.chunkState = "size"; }
                else if (cl !== undefined) { this.remaining = parseInt(cl, 10) || 0; this.state = this.remaining ? "length" : "head"; if (!this.remaining) { this.h.onDone(); continue; } }
                else if (this.kind === "request") { this.state = "head"; this.h.onDone(); continue; }
                else this.state = "close";
            }
            if (this.state === "length") {
                if (!this.buf.length) return;
                const take = Math.min(this.remaining, this.buf.length);
                this.h.onBody(this.buf.subarray(0, take));
                this.buf = this.buf.subarray(take);
                this.remaining -= take;
                if (this.remaining === 0) { this.state = "head"; this.h.onDone(); continue; }
                return;
            }
            if (this.state === "chunked") {
                if (this.chunkState === "size") {
                    const i = this.buf.indexOf("\r\n");
                    if (i < 0) return;
                    const size = parseInt(this.buf.subarray(0, i).toString("latin1").split(";")[0], 16);
                    this.buf = this.buf.subarray(i + 2);
                    if (size === 0) { this.chunkState = "trailer"; } else { this.remaining = size; this.chunkState = "data"; }
                }
                if (this.chunkState === "data") {
                    if (!this.buf.length) return;
                    const take = Math.min(this.remaining, this.buf.length);
                    this.h.onBody(this.buf.subarray(0, take));
                    this.buf = this.buf.subarray(take);
                    this.remaining -= take;
                    if (this.remaining) return;
                    this.chunkState = "crlf";
                }
                if (this.chunkState === "crlf") { if (this.buf.length < 2) return; this.buf = this.buf.subarray(2); this.chunkState = "size"; continue; }
                if (this.chunkState === "trailer") {
                    const i = this.buf.indexOf("\r\n");
                    if (i < 0) return;
                    const line = this.buf.subarray(0, i);
                    this.buf = this.buf.subarray(i + 2);
                    if (line.length === 0) { this.state = "head"; this.h.onDone(); continue; }
                    continue;
                }
                continue;
            }
            if (this.state === "close") { if (this.buf.length) { this.h.onBody(this.buf); this.buf = Buffer.alloc(0); } return; }
            return;
        }
    }
    end() { if (this.state === "close") { this.state = "head"; this.h.onDone(); } }
}

// ---------------- IncomingMessage ----------------
export function IncomingMessage(socket) {
    if (!(this instanceof IncomingMessage)) return new IncomingMessage(socket);
    Readable.call(this);
    this.socket = socket; this.connection = socket;
    this.httpVersionMajor = 1; this.httpVersionMinor = 1; this.httpVersion = "1.1";
    this.complete = false; this.headers = {}; this.rawHeaders = []; this.trailers = {}; this.rawTrailers = [];
    this.headersDistinct = {}; this.trailersDistinct = {};
    this.aborted = false; this.upgrade = false;
    this.url = ""; this.method = null; this.statusCode = null; this.statusMessage = null;
}
Object.setPrototypeOf(IncomingMessage.prototype, Readable.prototype);
IncomingMessage.prototype._read = function () {};
IncomingMessage.prototype.setTimeout = function (ms, cb) { if (this.socket) this.socket.setTimeout(ms, cb); return this; };
IncomingMessage.prototype._setHead = function (info) {
    this.rawHeaders = info.rawHeaders;
    this.httpVersionMajor = info.versionMajor; this.httpVersionMinor = info.versionMinor; this.httpVersion = `${info.versionMajor}.${info.versionMinor}`;
    const h = Object.create(null), hd = Object.create(null);
    for (let i = 0; i < info.rawHeaders.length; i += 2) {
        const k = info.rawHeaders[i].toLowerCase(), v = info.rawHeaders[i + 1];
        (hd[k] ||= []).push(v);
        if (h[k] === undefined) h[k] = k === "set-cookie" ? [v] : v;
        else if (k === "set-cookie") h[k].push(v);
        else if (!["content-type", "content-length", "user-agent", "referer", "host", "authorization", "proxy-authorization", "if-modified-since", "if-unmodified-since", "from", "location", "max-forwards", "retry-after", "etag", "last-modified", "server", "age", "expires"].includes(k)) h[k] += (k === "cookie" ? "; " : ", ") + v;
    }
    this.headers = h; this.headersDistinct = hd;
    if (info.method !== undefined) { this.method = info.method; this.url = info.url; }
    if (info.statusCode !== undefined) { this.statusCode = info.statusCode; this.statusMessage = info.statusMessage; }
    this.upgrade = !!info.upgrade;
};

// ---------------- OutgoingMessage ----------------
export function OutgoingMessage(opts) {
    Writable.call(this, opts);
    this._headers = Object.create(null);   // lower -> [name, value]
    this.headersSent = false; this.finished = false; this.sendDate = false; this.chunkedEncoding = false;
    this._hasBody = true; this._contentLength = null; this._keepAlive = true; this.socket = null;
    this.on("finish", () => { this.finished = true; });
}
Object.setPrototypeOf(OutgoingMessage.prototype, Writable.prototype);
Object.assign(OutgoingMessage.prototype, {
    setHeader(name, value) {
        if (this.headersSent) throw codeError(Error, "ERR_HTTP_HEADERS_SENT", "Cannot set headers after they are sent to the client");
        this._headers[String(name).toLowerCase()] = [String(name), value];
        return this;
    },
    setHeaders(h) { for (const [k, v] of h instanceof Map || (typeof Headers !== "undefined" && h instanceof Headers) ? h.entries() : Object.entries(h)) this.setHeader(k, v); return this; },
    appendHeader(name, value) { const k = String(name).toLowerCase(); const cur = this._headers[k]; if (!cur) return this.setHeader(name, value); cur[1] = [].concat(cur[1], value); return this; },
    getHeader(name) { const e = this._headers[String(name).toLowerCase()]; return e ? e[1] : undefined; },
    getHeaders() { const o = Object.create(null); for (const k in this._headers) o[k] = this._headers[k][1]; return o; },
    getHeaderNames() { return Object.keys(this._headers); },
    getRawHeaderNames() { return Object.values(this._headers).map((e) => e[0]); },
    hasHeader(name) { return String(name).toLowerCase() in this._headers; },
    removeHeader(name) { if (this.headersSent) throw codeError(Error, "ERR_HTTP_HEADERS_SENT", "Cannot remove headers after they are sent to the client"); delete this._headers[String(name).toLowerCase()]; },
    flushHeaders() { if (!this.headersSent) this._sendHead(); },
    setTimeout(ms, cb) { if (this.socket) this.socket.setTimeout(ms, cb); else this.once("socket", (s) => s.setTimeout(ms, cb)); return this; },
    _headerBlock(firstLine) {
        let s = firstLine + "\r\n";
        for (const k in this._headers) {
            const [n, v] = this._headers[k];
            for (const x of Array.isArray(v) ? v : [v]) s += `${n}: ${x}\r\n`;
        }
        return s + "\r\n";
    },
    _writeRaw(data) { if (this.socket && !this.socket.destroyed) this.socket.write(data); },
    _write(chunk, enc, cb) {
        if (!this.headersSent) this._sendHead(chunk.length);
        if (!this._hasBody) { cb(); return; }
        if (this.chunkedEncoding) { if (chunk.length) { this._writeRaw(chunk.length.toString(16) + "\r\n"); this._writeRaw(chunk); this._writeRaw("\r\n"); } }
        else this._writeRaw(chunk);
        cb();
    },
    _final(cb) {
        if (!this.headersSent) this._sendHead(0, true);
        if (this.chunkedEncoding && this._hasBody) this._writeRaw("0\r\n\r\n");
        this._onFinished();
        cb();
    },
    _onFinished() {},
    addTrailers() {},
});
Object.defineProperty(OutgoingMessage.prototype, "writableFinished", { get() { return this.finished; }, configurable: true });

// ---------------- ServerResponse ----------------
export function ServerResponse(req) {
    if (!(this instanceof ServerResponse)) return new ServerResponse(req);
    OutgoingMessage.call(this);
    this.req = req; this.statusCode = 200; this.statusMessage = undefined; this.sendDate = true;
    this._hasBody = req.method !== "HEAD";
    this.strictContentLength = false;
}
Object.setPrototypeOf(ServerResponse.prototype, OutgoingMessage.prototype);
ServerResponse.prototype.writeHead = function (code, msg, headers) {
    if (this.headersSent) throw codeError(Error, "ERR_HTTP_HEADERS_SENT", "Cannot write headers after they are sent to the client");
    if (typeof msg !== "string") { headers = msg; msg = undefined; }
    this.statusCode = code;
    if (msg) this.statusMessage = msg;
    if (Array.isArray(headers)) { for (let i = 0; i < headers.length; i += 2) this.appendHeader(headers[i], headers[i + 1]); }
    else if (headers) for (const k of Object.keys(headers)) this.setHeader(k, headers[k]);
    return this;
};
ServerResponse.prototype.writeContinue = function () { this._writeRaw("HTTP/1.1 100 Continue\r\n\r\n"); };
ServerResponse.prototype.writeEarlyHints = function (hints, cb) {
    let s = "HTTP/1.1 103 Early Hints\r\n";
    for (const k of Object.keys(hints)) for (const v of [].concat(hints[k])) s += `${k}: ${v}\r\n`;
    this._writeRaw(s + "\r\n"); if (cb) cb();
};
ServerResponse.prototype._sendHead = function (firstLen, ending) {
    this.headersSent = true;
    const code = this.statusCode;
    if (code === 204 || code === 304 || (code >= 100 && code < 200)) this._hasBody = false;
    if (this.sendDate && !this.hasHeader("date")) this._headers.date = ["Date", new Date().toUTCString()];
    const reqClose = /close/i.test(this.req.headers.connection || "") || (this.req.httpVersionMinor === 0 && !/keep-alive/i.test(this.req.headers.connection || ""));
    this._keepAlive = !reqClose && !/close/i.test(String(this.getHeader("connection") || ""));
    if (this._hasBody && !this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
        if (ending) this._headers["content-length"] = ["Content-Length", String(firstLen || 0)];
        else if (this.req.httpVersionMinor === 0) this._keepAlive = false;
        else { this.chunkedEncoding = true; this._headers["transfer-encoding"] = ["Transfer-Encoding", "chunked"]; }
    } else if (/chunked/i.test(String(this.getHeader("transfer-encoding") || ""))) this.chunkedEncoding = true;
    if (!this.hasHeader("connection")) this._headers.connection = ["Connection", this._keepAlive ? "keep-alive" : "close"];
    if (this._keepAlive && !this.hasHeader("keep-alive")) this._headers["keep-alive"] = ["Keep-Alive", "timeout=5"];
    this._writeRaw(this._headerBlock(`HTTP/1.1 ${code} ${this.statusMessage || STATUS_CODES[code] || "unknown"}`));
};
ServerResponse.prototype.end = function (chunk, enc, cb) {
    if (typeof chunk === "function") { cb = chunk; chunk = undefined; } else if (typeof enc === "function") { cb = enc; enc = undefined; }
    if (!this.headersSent && chunk !== undefined && chunk !== null && !this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
        const len = typeof chunk === "string" ? Buffer.byteLength(chunk, enc) : chunk.length;
        this._headers["content-length"] = ["Content-Length", String(len)];
    }
    return Writable.prototype.end.call(this, chunk, enc, cb);
};
ServerResponse.prototype._onFinished = function () { this.emit("prefinish"); this._done && this._done(); };
ServerResponse.prototype.assignSocket = function (s) { this.socket = s; this.connection = s; this.emit("socket", s); };
ServerResponse.prototype.detachSocket = function () { this.socket = null; };

// ---------------- Server ----------------
export function Server(options, listener) {
    if (!(this instanceof Server)) return new Server(options, listener);
    if (typeof options === "function") { listener = options; options = {}; }
    net.Server.call(this, { allowHalfOpen: true });
    this._httpOpts = options || {};
    this.timeout = 0; this.keepAliveTimeout = 5000; this.headersTimeout = 60000; this.requestTimeout = 300000; this.maxHeadersCount = null;
    this.maxRequestsPerSocket = 0;
    if (listener) this.on("request", listener);
    this.on("connection", (socket) => this._onConnection(socket));
}
Object.setPrototypeOf(Server.prototype, net.Server.prototype);
Object.setPrototypeOf(Server, net.Server);
Server.prototype.setTimeout = function (ms, cb) { this.timeout = ms; if (cb) this.on("timeout", cb); return this; };
Server.prototype.closeAllConnections = function () { for (const s of this._conns) s.destroy(); };
Server.prototype.closeIdleConnections = function () { for (const s of this._conns) if (!s._mochiBusy) s.destroy(); };
Server.prototype._onConnection = function (socket) {
    const queue = [];
    let current = null, req = null;
    const IM = this._httpOpts.IncomingMessage || IncomingMessage, SR = this._httpOpts.ServerResponse || ServerResponse;
    const next = () => {
        if (current || !queue.length) return;
        const { req: r } = queue.shift();
        const res = new SR(r);
        current = res;
        socket._mochiBusy = true;
        res.assignSocket(socket);
        res._done = () => {
            current = null; socket._mochiBusy = false;
            if (!res._keepAlive) { socket.end(); loop.setImmediate(() => socket.destroy()); }
            else { if (this.keepAliveTimeout) socket.setTimeout(this.keepAliveTimeout, () => { if (!socket._mochiBusy) socket.destroy(); }); next(); }
            res.emit("finish_internal");
        };
        if (r.headers.expect && /100-continue/i.test(r.headers.expect)) {
            if (this.listenerCount("checkContinue")) { this.emit("checkContinue", r, res); return; }
            res.writeContinue();
        }
        this.emit("request", r, res);
    };
    const parser = new Parser("request", {
        onHead: (info) => {
            req = new IM(socket);
            req._setHead(info);
            if (info.upgrade) return;
            queue.push({ req });
            next();
        },
        onBody: (b) => { req.push(Buffer.from(b)); },
        onDone: () => { if (req) { req.complete = true; req.push(null); } },
        onUpgrade: (head) => {
            socket._stopReading && socket.removeAllListeners("data");
            const ev = req.method === "CONNECT" ? "connect" : "upgrade";
            if (this.listenerCount(ev)) this.emit(ev, req, socket, Buffer.from(head));
            else socket.destroy();
        },
        onError: (e) => { if (this.listenerCount("clientError")) this.emit("clientError", e, socket); else { try { socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"); } catch (_) { /* ignore */ } socket.destroy(); } },
    });
    socket.on("data", (d) => { if (parser.state !== "upgraded") parser.feed(d); });
    socket.on("end", () => { parser.end(); if (!current) socket.destroy(); });
    socket.on("error", (e) => { if (req && !req.complete) req.destroy(e); });
    socket.on("close", () => { if (req && !req.complete) { req.aborted = true; req.emit("aborted"); req.destroy(); } if (current) current.emit("close"); });
    if (this.timeout) socket.setTimeout(this.timeout, () => { if (this.listenerCount("timeout")) this.emit("timeout", socket); else socket.destroy(); });
};
export function createServer(options, listener) { return new Server(options, listener); }

// ---------------- client ----------------
export class Agent extends EventEmitter {
    constructor(options = {}) { super(); this.options = options; this.keepAlive = !!options.keepAlive; this.maxSockets = options.maxSockets ?? Infinity; this.maxFreeSockets = options.maxFreeSockets ?? 256; this.sockets = {}; this.freeSockets = {}; this.requests = {}; this.defaultPort = 80; this.protocol = "http:"; }
    createConnection(opts, cb) { const s = net.createConnection(opts); if (cb) s.once("connect", () => cb(null, s)); return s; }
    getName(o = {}) { return `${o.host || "localhost"}:${o.port || ""}:${o.localAddress || ""}`; }
    destroy() {}
}
export const globalAgent = new Agent();

export function ClientRequest(input, options, cb) {
    if (!(this instanceof ClientRequest)) return new ClientRequest(input, options, cb);
    // like Node (OutgoingMessage is a plain Stream there): ending the request must not destroy it,
    // or _destroy would close the socket before the response arrives; "close" follows the socket
    OutgoingMessage.call(this, { autoDestroy: false, emitClose: false });
    if (typeof input === "string" || (input && input.href !== undefined && input.protocol !== undefined)) {
        const u = typeof input === "string" ? new URL(input) : input;
        const base = { protocol: u.protocol, hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port, path: (u.pathname || "/") + (u.search || ""), auth: u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : undefined };
        if (typeof options === "function") { cb = options; options = {}; }
        options = { ...base, ...(options || {}) };
    } else { cb = options; options = { ...(input || {}) }; }
    if (typeof cb === "function") this.once("response", cb);
    if (options.protocol && options.protocol !== "http:") throw codeError(TypeError, "ERR_INVALID_PROTOCOL", `Protocol "${options.protocol}" not supported. Expected "http:"`);
    this.method = String(options.method || "GET").toUpperCase();
    this.host = options.hostname || options.host || "localhost";
    this.port = +(options.port || 80);
    this.path = options.path || "/";
    this.protocol = "http:";
    this.reusedSocket = false; this.aborted = false; this.maxHeadersCount = null;
    this._hasBody = true;
    const headers = options.headers || {};
    if (Array.isArray(headers)) for (let i = 0; i < headers.length; i += 2) this.appendHeader(headers[i], headers[i + 1]);
    else for (const k of Object.keys(headers)) if (headers[k] !== undefined) this.setHeader(k, headers[k]);
    if (!this.hasHeader("host")) this.setHeader("Host", this.port === 80 ? this.host : `${this.host}:${this.port}`);
    if (options.auth && !this.hasHeader("authorization")) this.setHeader("Authorization", "Basic " + Buffer.from(options.auth).toString("base64"));
    if (options.timeout) this.setTimeout(options.timeout);
    const agent = options.agent;
    const sock = options.createConnection ? options.createConnection({ host: this.host, port: this.port }) : (agent && agent.createConnection ? agent : globalAgent).createConnection({ host: this.host, port: this.port });
    this.socket = sock; this.connection = sock;
    loop.nextTick(() => this.emit("socket", sock));
    let res = null;
    const parser = new Parser("response", {
        onHead: (info) => {
            if (info.statusCode >= 100 && info.statusCode < 200 && info.statusCode !== 101) { if (info.statusCode === 100) this.emit("continue"); else this.emit("information", { statusCode: info.statusCode, statusMessage: info.statusMessage, headers: {}, rawHeaders: info.rawHeaders }); return; }
            res = new IncomingMessage(sock);
            res._setHead(info);
            res.req = this;
            if (info.upgrade) return;
            this.emit("response", res);
            if (!this.listenerCount("response")) res.resume();
        },
        onBody: (b) => res && res.push(Buffer.from(b)),
        onDone: () => { if (res) { res.complete = true; res.push(null); loop.setImmediate(() => sock.destroy()); } },
        onUpgrade: (head) => { if (this.listenerCount("upgrade")) this.emit("upgrade", res, sock, Buffer.from(head)); else sock.destroy(); },
        onError: (e) => this.emit("error", e),
    });
    parser.headRequest = this.method === "HEAD";
    sock.on("data", (d) => { if (parser.state !== "upgraded") parser.feed(d); });
    sock.on("end", () => parser.end());
    sock.on("error", (e) => { if (!res) this.emit("error", e); else if (!res.complete) res.destroy(e); });
    sock.on("close", () => { if (res && !res.complete) { res.aborted = true; res.emit("aborted"); res.push(null); } this.emit("close"); });
    if (options.signal) options.signal.addEventListener("abort", () => this.destroy(Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" })), { once: true });
}
Object.setPrototypeOf(ClientRequest.prototype, OutgoingMessage.prototype);
ClientRequest.prototype._sendHead = function (firstLen, ending) {
    this.headersSent = true;
    if (!this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
        if (ending) { if (firstLen || !["GET", "HEAD", "DELETE", "OPTIONS", "TRACE", "CONNECT"].includes(this.method)) this._headers["content-length"] = ["Content-Length", String(firstLen || 0)]; }
        else { this.chunkedEncoding = true; this._headers["transfer-encoding"] = ["Transfer-Encoding", "chunked"]; }
    } else if (/chunked/i.test(String(this.getHeader("transfer-encoding") || ""))) this.chunkedEncoding = true;
    if (!this.hasHeader("connection")) this._headers.connection = ["Connection", "close"];
    this._writeRaw(this._headerBlock(`${this.method} ${this.path} HTTP/1.1`));
};
ClientRequest.prototype.end = function (chunk, enc, cb) {
    if (typeof chunk === "function") { cb = chunk; chunk = undefined; } else if (typeof enc === "function") { cb = enc; enc = undefined; }
    if (!this.headersSent && chunk !== undefined && chunk !== null && !this.hasHeader("content-length") && !this.hasHeader("transfer-encoding")) {
        this._headers["content-length"] = ["Content-Length", String(typeof chunk === "string" ? Buffer.byteLength(chunk, enc) : chunk.length)];
    }
    return Writable.prototype.end.call(this, chunk, enc, cb);
};
ClientRequest.prototype.abort = function () { this.aborted = true; this.emit("abort"); this.destroy(); };
ClientRequest.prototype._destroy = function (err, cb) { if (this.socket) this.socket.destroy(); cb(err); };
ClientRequest.prototype.setNoDelay = function () {};
ClientRequest.prototype.setSocketKeepAlive = function () {};
ClientRequest.prototype.getRawHeaderNames = OutgoingMessage.prototype.getRawHeaderNames;

export function request(input, options, cb) { return new ClientRequest(input, options, cb); }
export function get(input, options, cb) { const r = request(input, options, cb); r.end(); return r; }
export function validateHeaderName(name) { if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw codeError(TypeError, "ERR_INVALID_HTTP_TOKEN", `Header name must be a valid HTTP token ["${name}"]`); }
export function validateHeaderValue(name, value) { if (value === undefined) throw codeError(TypeError, "ERR_HTTP_INVALID_HEADER_VALUE", `Invalid value "${value}" for header "${name}"`); if (/[^\t\x20-\x7e\x80-\xff]/.test(String(value))) throw codeError(TypeError, "ERR_INVALID_CHAR", `Invalid character in header content ["${name}"]`); }
export function setMaxIdleHTTPParsers() {}
export const WebSocket = globalThis.WebSocket;
export default {
    METHODS, STATUS_CODES, maxHeaderSize, IncomingMessage, OutgoingMessage, ServerResponse, Server, createServer, Agent, globalAgent,
    ClientRequest, request, get, validateHeaderName, validateHeaderValue, setMaxIdleHTTPParsers,
};
