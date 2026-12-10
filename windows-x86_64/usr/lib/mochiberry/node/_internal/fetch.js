// WHATWG fetch for the Node layer: Headers, Request, Response and fetch() over node:http.
// Covers what build tools use (GET/POST, redirects, text/json/arrayBuffer/blob, streamed body,
// AbortSignal, data: URLs). https: needs TLS, which this layer does not have yet: it rejects
// with TypeError("fetch failed") and cause.code ERR_MOCHI_NO_TLS, as Node reports network errors.
import * as http from "../http.js";
import { Buffer, Blob } from "../buffer.js";
import { URL, URLSearchParams } from "../url.js";
import { ReadableStream } from "../stream/web.js";

const BODY = Symbol("body"), USED = Symbol("bodyUsed");
const norm = (n) => {
    n = String(n);
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(n)) throw new TypeError(`Invalid header name: "${n}"`);
    return n.toLowerCase();
};
const normValue = (v) => String(v).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, "");

export class Headers {
    #m = new Map(); // lower name -> [values]
    constructor(init) {
        if (init == null) return;
        if (init instanceof Headers) { for (const [k, v] of init) this.append(k, v); return; }
        if (typeof init[Symbol.iterator] === "function") {
            for (const pair of init) {
                const p = [...pair];
                if (p.length !== 2) throw new TypeError("Headers init pairs must have two items");
                this.append(p[0], p[1]);
            }
            return;
        }
        for (const k of Object.keys(init)) this.append(k, init[k]);
    }
    append(n, v) { const k = norm(n); const a = this.#m.get(k); if (a) a.push(normValue(v)); else this.#m.set(k, [normValue(v)]); }
    set(n, v) { this.#m.set(norm(n), [normValue(v)]); }
    get(n) { const a = this.#m.get(norm(n)); return a ? a.join(", ") : null; }
    getSetCookie() { return [...(this.#m.get("set-cookie") || [])]; }
    has(n) { return this.#m.has(norm(n)); }
    delete(n) { this.#m.delete(norm(n)); }
    forEach(cb, self) { for (const [k, v] of this) cb.call(self, v, k, this); }
    *entries() {
        for (const k of [...this.#m.keys()].sort()) {
            if (k === "set-cookie") for (const v of this.#m.get(k)) yield [k, v];
            else yield [k, this.#m.get(k).join(", ")];
        }
    }
    *keys() { for (const [k] of this.entries()) yield k; }
    *values() { for (const [, v] of this.entries()) yield v; }
    [Symbol.iterator]() { return this.entries(); }
    get [Symbol.toStringTag]() { return "Headers"; }
}

/* body init -> { bytes: Buffer | null, stream: ReadableStream | null, type } */
function extractBody(body) {
    if (body == null) return { bytes: null, stream: null, type: null };
    if (typeof body === "string") return { bytes: Buffer.from(body, "utf8"), stream: null, type: "text/plain;charset=UTF-8" };
    if (body instanceof URLSearchParams) return { bytes: Buffer.from(body.toString()), stream: null, type: "application/x-www-form-urlencoded;charset=UTF-8" };
    if (body instanceof ArrayBuffer) return { bytes: Buffer.from(new Uint8Array(body.slice(0))), stream: null, type: null };
    if (ArrayBuffer.isView(body)) return { bytes: Buffer.from(new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice()), stream: null, type: null };
    if (typeof Blob === "function" && body instanceof Blob) return { blob: body, bytes: null, stream: null, type: body.type || null };
    if (body instanceof ReadableStream || (body && typeof body.getReader === "function")) return { bytes: null, stream: body, type: null };
    if (body && typeof body[Symbol.asyncIterator] === "function") return { bytes: null, iter: body, stream: null, type: null };
    return { bytes: Buffer.from(String(body)), stream: null, type: "text/plain;charset=UTF-8" };
}
async function readAll(b) {
    if (!b) return Buffer.alloc(0);
    if (b.bytes) return b.bytes;
    if (b.blob) return Buffer.from(new Uint8Array(await b.blob.arrayBuffer()));
    const parts = [];
    if (b.stream) {
        const r = b.stream.getReader();
        for (;;) { const { done, value } = await r.read(); if (done) break; parts.push(Buffer.from(value)); }
    } else if (b.iter) {
        for await (const c of b.iter) parts.push(typeof c === "string" ? Buffer.from(c) : Buffer.from(c));
    }
    return Buffer.concat(parts);
}

class Body {
    get body() {
        const b = this[BODY];
        if (!b) return null;
        if (!b.stream) {
            const src = { ...b, stream: null };
            b.stream = new ReadableStream({
                async start(c) {
                    try { const all = await readAll(src); if (all.length) c.enqueue(new Uint8Array(all)); c.close(); }
                    catch (e) { c.error(e); }
                }
            });
            b.bytes = null; b.blob = null; b.iter = null;
        }
        return b.stream;
    }
    get bodyUsed() { return !!this[USED]; }
    async #consume() {
        if (this[USED]) throw new TypeError("Body is unusable: Body has already been read");
        this[USED] = true;
        return readAll(this[BODY]);
    }
    async arrayBuffer() { const b = await this.#consume(); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
    async bytes() { return new Uint8Array(await this.arrayBuffer()); }
    async text() { return (await this.#consume()).toString("utf8"); }
    async json() { return JSON.parse(await this.text()); }
    async blob() { const b = await this.#consume(); return new Blob([b], { type: this.headers.get("content-type") || "" }); }
    async formData() { throw new TypeError("formData() is not supported by MochiBerry's fetch"); }
}

export class Request extends Body {
    constructor(input, init = {}) {
        super();
        const src = input instanceof Request ? input : null;
        const href = src ? src.url : String(input instanceof URL ? input.href : input);
        let u;
        try { u = new URL(href); } catch (_) { throw new TypeError(`Failed to parse URL from ${href}`); }
        if (u.username || u.password) throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${href}`);
        this.url = u.href;
        this.method = String(init.method || (src && src.method) || "GET").toUpperCase();
        this.headers = new Headers(init.headers || (src && src.headers) || undefined);
        this.redirect = init.redirect || (src && src.redirect) || "follow";
        this.signal = init.signal || (src && src.signal) || null;
        this.cache = init.cache || "default"; this.credentials = init.credentials || "same-origin";
        this.mode = init.mode || "cors"; this.referrer = init.referrer || "about:client";
        this.keepalive = !!init.keepalive; this.integrity = init.integrity || "";
        this.duplex = init.duplex || "half";
        const body = init.body !== undefined ? init.body : src ? src[BODY] && src[BODY].stream ? src.body : null : null;
        if (body != null && (this.method === "GET" || this.method === "HEAD")) throw new TypeError("Request with GET/HEAD method cannot have body.");
        this[BODY] = body == null ? null : extractBody(body);
        if (this[BODY] && this[BODY].type && !this.headers.has("content-type")) this.headers.set("content-type", this[BODY].type);
    }
    clone() {
        if (this[USED]) throw new TypeError("Request.clone: Body has already been consumed.");
        return new Request(this, { body: this[BODY] && this[BODY].bytes ? this[BODY].bytes : undefined });
    }
    get [Symbol.toStringTag]() { return "Request"; }
}

export class Response extends Body {
    constructor(body = null, init = {}) {
        super();
        const status = init.status === undefined ? 200 : Number(init.status);
        if (!(status >= 200 && status <= 599)) throw new RangeError(`init["status"] must be in the range of 200 to 599, inclusive.`);
        this.status = status;
        this.statusText = init.statusText === undefined ? "" : String(init.statusText);
        this.headers = new Headers(init.headers);
        this.type = "default"; this.url = ""; this.redirected = false;
        this[BODY] = body == null ? null : extractBody(body);
        if (this[BODY] && this[BODY].type && !this.headers.has("content-type")) this.headers.set("content-type", this[BODY].type);
    }
    get ok() { return this.status >= 200 && this.status < 300; }
    clone() {
        if (this[USED]) throw new TypeError("Response.clone: Body has already been consumed.");
        const r = new Response(null, { status: this.status, statusText: this.statusText, headers: this.headers });
        Object.assign(r, { type: this.type, url: this.url, redirected: this.redirected });
        const b = this[BODY];
        if (b) {
            if (b.bytes) r[BODY] = { ...b };
            else {
                const [a, c] = this.body.tee();
                this[BODY] = { stream: a }; r[BODY] = { stream: c };
            }
        }
        return r;
    }
    static error() { const r = new Response(null, { status: 200 }); r.status = 0; r.type = "error"; return r; }
    static redirect(url, status = 302) { return new Response(null, { status, headers: { location: new URL(String(url)).href } }); }
    static json(data, init = {}) {
        const h = new Headers(init.headers); if (!h.has("content-type")) h.set("content-type", "application/json");
        return new Response(JSON.stringify(data), { ...init, headers: h });
    }
    get [Symbol.toStringTag]() { return "Response"; }
}

const failed = (cause) => Object.assign(new TypeError("fetch failed"), { cause });
const abortError = (signal) => (signal && signal.reason) || Object.assign(new Error("This operation was aborted"), { name: "AbortError", code: 20 });

function dataUrl(u) {
    const s = u.href.slice(5), comma = s.indexOf(",");
    if (comma < 0) throw failed(new Error("invalid data: URL"));
    let meta = s.slice(0, comma), payload = decodeURIComponent(s.slice(comma + 1));
    const b64 = /;base64$/i.test(meta);
    if (b64) meta = meta.slice(0, -7);
    const bytes = b64 ? Buffer.from(payload, "base64") : Buffer.from(payload, "latin1");
    const r = new Response(bytes, { status: 200, statusText: "OK", headers: { "content-type": meta || "text/plain;charset=US-ASCII" } });
    r.url = u.href;
    return r;
}

export async function fetch(input, init = undefined) {
    const req = new Request(input, init);
    const signal = req.signal;
    if (signal && signal.aborted) throw abortError(signal);
    let url = new URL(req.url), method = req.method, redirects = 0;
    let bodyBytes = req[BODY] ? await readAll(req[BODY]) : null;
    const headers = new Headers(req.headers);
    for (;;) {
        if (url.protocol === "data:") return dataUrl(url);
        if (url.protocol === "https:") {
            throw failed(Object.assign(new Error(`https is not available in MochiBerry's node layer yet (${url.href})`), { code: "ERR_MOCHI_NO_TLS" }));
        }
        if (url.protocol !== "http:") throw failed(new Error(`unsupported URL scheme ${url.protocol}`));
        const h = {};
        for (const [k, v] of headers) h[k] = k in h ? `${h[k]}, ${v}` : v;
        if (!("accept" in h)) h.accept = "*/*";
        if (!("user-agent" in h)) h["user-agent"] = "node";
        if (!("accept-encoding" in h)) h["accept-encoding"] = "identity";
        if (bodyBytes) h["content-length"] = String(bodyBytes.length);
        const res = await new Promise((resolve, reject) => {
            const cr = http.request({ protocol: "http:", hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || 80,
                path: url.pathname + url.search, method, headers: h }, resolve);
            cr.on("error", (e) => reject(failed(e)));
            if (signal) {
                const onAbort = () => { cr.destroy(); reject(abortError(signal)); };
                signal.addEventListener("abort", onAbort, { once: true });
                cr.on("close", () => signal.removeEventListener("abort", onAbort));
            }
            cr.end(bodyBytes || undefined);
        });
        const status = res.statusCode;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && req.redirect !== "manual") {
            res.resume();
            if (req.redirect === "error") throw failed(new Error("unexpected redirect"));
            if (++redirects > 20) throw failed(new Error("redirect count exceeded"));
            url = new URL(res.headers.location, url);
            if (status === 303 || ((status === 301 || status === 302) && method === "POST")) {
                if (method !== "HEAD") method = "GET";
                bodyBytes = null;
                for (const k of ["content-type", "content-length", "content-encoding", "content-language", "content-location"]) headers.delete(k);
            }
            continue;
        }
        const rh = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) rh.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        const noBody = method === "HEAD" || status === 204 || status === 304;
        const stream = noBody ? null : new ReadableStream({
            start(c) {
                res.on("data", (d) => c.enqueue(new Uint8Array(d)));
                res.on("end", () => c.close());
                res.on("error", (e) => c.error(e));
                if (signal) signal.addEventListener("abort", () => { res.destroy(); try { c.error(abortError(signal)); } catch (_) { /* closed */ } }, { once: true });
            },
            cancel() { res.destroy(); }
        });
        const r = new Response(null, { status: status < 200 ? 200 : status, statusText: res.statusMessage || "", headers: rh });
        if (status < 200) r.status = status;
        r[BODY] = stream ? { stream } : null;
        r.url = url.href; r.redirected = redirects > 0;
        r.type = "basic";
        return r;
    }
}
