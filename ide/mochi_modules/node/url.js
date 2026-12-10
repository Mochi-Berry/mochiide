// node:url for MochiBerry: WHATWG URL / URLSearchParams + Node's file URL helpers and legacy API.
import * as os from "mbjs:os";
import { posix, win32 } from "./path.js";

const SPECIAL = { "ftp:": 21, "file:": null, "http:": 80, "https:": 443, "ws:": 80, "wss:": 443 };
const IS_WIN = os.platform === "win32";

function invalid(input) {
    const e = new TypeError(`Invalid URL`);
    e.code = "ERR_INVALID_URL";
    e.input = input;
    return e;
}

// percent-encode sets (WHATWG)
const C0 = (c) => c < 0x20 || c > 0x7e;
const FRAGMENT = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x3c || c === 0x3e || c === 0x60;
const QUERY = (c) => C0(c) || c === 0x20 || c === 0x22 || c === 0x23 || c === 0x3c || c === 0x3e;
const SPECIAL_QUERY = (c) => QUERY(c) || c === 0x27;
const PATH = (c) => QUERY(c) || c === 0x3f || c === 0x5e || c === 0x60 || c === 0x7b || c === 0x7d;
const USERINFO = (c) => PATH(c) || c === 0x2f || c === 0x3a || c === 0x3b || c === 0x3d || c === 0x40 || (c >= 0x5b && c <= 0x5d) || c === 0x7c;
const FORM = (c) => !((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x2a || c === 0x2d || c === 0x2e || c === 0x5f);

function utf8(s) {
    const out = [];
    for (const ch of s) {
        let c = ch.codePointAt(0);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
}

function pct(s, set, spaceAsPlus) {
    let out = "";
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (spaceAsPlus && c === 0x20) { out += "+"; continue; }
        if (c < 0x80 && !set(c)) { out += ch; continue; }
        if (c === 0x25 && set !== FORM) { out += ch; continue; }   // keep existing %XX
        for (const b of utf8(ch)) out += "%" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
    }
    return out;
}

function pctDecode(s) {
    if (!s.includes("%")) return s;
    const bytes = [];
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c === 0x25 && i + 2 < s.length + 0 && /^[0-9a-fA-F]{2}$/.test(s.substr(i + 1, 2))) { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
        else if (c < 0x80) bytes.push(c);
        else bytes.push(...utf8(s[i] + (c >= 0xd800 && c <= 0xdbff ? s[++i] || "" : "")));
    }
    // utf8 decode
    let out = "";
    for (let i = 0; i < bytes.length;) {
        const b = bytes[i];
        let cp, n = 1;
        if (b < 0x80) cp = b;
        else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) { cp = ((b & 31) << 6) | (bytes[i + 1] & 63); n = 2; }
        else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) { cp = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63); n = 3; }
        else if (b >= 0xf0 && i + 3 < bytes.length) { cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63); n = 4; }
        else cp = 0xfffd;
        out += String.fromCodePoint(cp);
        i += n;
    }
    return out;
}

function parseIPv4(host) {
    const parts = host.split(".");
    if (parts[parts.length - 1] === "") parts.pop();
    if (parts.length > 4 || parts.length === 0) return null;
    const nums = [];
    for (const p of parts) {
        if (p === "") return null;
        let n;
        if (/^0[xX][0-9a-fA-F]*$/.test(p)) n = p.length === 2 ? 0 : parseInt(p.slice(2), 16);
        else if (/^0[0-7]+$/.test(p)) n = parseInt(p.slice(1), 8);
        else if (/^\d+$/.test(p)) n = parseInt(p, 10);
        else return null;
        nums.push(n);
    }
    for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 255) return undefined;
    if (nums[nums.length - 1] >= 256 ** (5 - nums.length)) return undefined;
    let ipv4 = nums[nums.length - 1];
    for (let i = 0; i < nums.length - 1; i++) ipv4 += nums[i] * 256 ** (3 - i);
    return [ipv4 >>> 24, (ipv4 >>> 16) & 255, (ipv4 >>> 8) & 255, ipv4 & 255].join(".");
}

function parseHost(input, special) {
    if (input.startsWith("[")) {
        if (!input.endsWith("]")) return null;
        return "[" + input.slice(1, -1).toLowerCase() + "]";
    }
    if (!special) return pct(input, C0);
    const domain = pctDecode(input).toLowerCase();
    if (domain === "" || /[\u0000\t\n\r #/:<>?@[\\\]^|%]/.test(domain)) return null;
    const last = domain.replace(/\.$/, "").split(".").pop();
    if (/^(\d+|0[xX][0-9a-fA-F]*)$/.test(last)) {
        const v4 = parseIPv4(domain);
        if (!v4) return null;
        return v4;
    }
    return domain;
}

function shortenPath(path, scheme) {
    if (scheme === "file:" && path.length === 1 && /^[a-zA-Z]:$/.test(path[0])) return;
    path.pop();
}

const kState = Symbol("url.state");

function basicParse(input, base) {
    input = String(input).replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "");
    const st = { scheme: "", username: "", password: "", host: null, port: null, path: [], opaque: null, query: null, fragment: null };
    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(input);
    let rest;
    if (m) {
        st.scheme = m[1].toLowerCase() + ":";
        rest = input.slice(m[0].length);
    } else {
        if (!base) return null;
        st.scheme = base.scheme;
        rest = null;
    }
    const special = st.scheme in SPECIAL;

    const splitTail = (s) => {
        let frag = null, query = null;
        const h = s.indexOf("#");
        if (h >= 0) { frag = s.slice(h + 1); s = s.slice(0, h); }
        const q = s.indexOf("?");
        if (q >= 0) { query = s.slice(q + 1); s = s.slice(0, q); }
        return [s, query, frag];
    };
    const setPath = (p, baseSegs) => {
        const segs = baseSegs ? baseSegs.slice() : [];
        const parts = (special ? p.replace(/\\/g, "/") : p).split("/");
        if (parts[0] === "" && parts.length > 1) parts.shift();
        for (let i = 0; i < parts.length; i++) {
            const seg = parts[i];
            const lower = seg.toLowerCase();
            const last = i === parts.length - 1;
            if (seg === ".." || lower === "%2e%2e" || lower === ".%2e" || lower === "%2e.") { shortenPath(segs, st.scheme); if (last) segs.push(""); }
            else if (seg === "." || lower === "%2e") { if (last) segs.push(""); }
            else segs.push(pct(seg, PATH));
        }
        st.path = segs;
    };
    const parseAuthority = (auth) => {
        const at = auth.lastIndexOf("@");
        if (at >= 0) {
            const cred = auth.slice(0, at);
            auth = auth.slice(at + 1);
            const c = cred.indexOf(":");
            st.username = pct(c >= 0 ? cred.slice(0, c) : cred, USERINFO);
            st.password = c >= 0 ? pct(cred.slice(c + 1), USERINFO) : "";
        }
        let hostStr = auth, portStr = null;
        const pm = /:(\d*)$/.exec(auth);
        if (pm && !auth.endsWith("]")) { hostStr = auth.slice(0, pm.index); portStr = pm[1]; }
        if (special && hostStr === "" && st.scheme !== "file:") return false;
        const host = st.scheme === "file:" && (hostStr === "" || hostStr.toLowerCase() === "localhost") ? "" : parseHost(hostStr, special);
        if (host === null) return false;
        st.host = host;
        if (portStr) {
            const port = parseInt(portStr, 10);
            if (port > 65535) return false;
            st.port = SPECIAL[st.scheme] === port ? null : port;
        }
        return true;
    };

    if (rest !== null) {
        // absolute URL
        if (special && st.scheme !== "file:" && base && base.scheme === st.scheme && !/^[\\/]/.test(rest)) {
            return basicParse(rest, base);       // "http:foo" relative to an http base
        }
        if (/^[\\/]{2}/.test(rest) && (special || rest.startsWith("//"))) {
            rest = rest.slice(2);
            const end = rest.search(special ? /[\\/?#]/ : /[/?#]/);
            const auth = end >= 0 ? rest.slice(0, end) : rest;
            rest = end >= 0 ? rest.slice(end) : "";
            if (st.scheme === "file:" && /^[a-zA-Z][:|]$/.test(auth)) {
                st.host = "";
                rest = "/" + auth + rest;
            } else if (!parseAuthority(auth)) return null;
            const [p, q, f] = splitTail(rest);
            setPath(p);
            st.query = q; st.fragment = f;
        } else if (special || rest.startsWith("/")) {
            if (st.scheme === "file:") st.host = "";
            const [p, q, f] = splitTail(rest);
            setPath(p);
            st.query = q; st.fragment = f;
            if (special && st.scheme !== "file:") return null;
        } else {
            const [p, q, f] = splitTail(rest);
            st.opaque = pct(p, C0);
            st.query = q; st.fragment = f;
        }
    } else {
        // relative reference against base
        if (base.opaque !== null) {
            if (!input.startsWith("#")) return null;
            Object.assign(st, { opaque: base.opaque, query: base.query, fragment: input.slice(1) });
            return st;
        }
        st.username = base.username; st.password = base.password; st.host = base.host; st.port = base.port;
        if (/^[\\/]{2}/.test(input) && (special || input.startsWith("//"))) {
            let r = input.slice(2);
            const end = r.search(special ? /[\\/?#]/ : /[/?#]/);
            const auth = end >= 0 ? r.slice(0, end) : r;
            r = end >= 0 ? r.slice(end) : "";
            st.username = ""; st.password = ""; st.port = null;
            if (!parseAuthority(auth)) return null;
            const [p, q, f] = splitTail(r);
            setPath(p);
            st.query = q; st.fragment = f;
        } else if (/^[\\/]/.test(input) && (special || input.startsWith("/"))) {
            const [p, q, f] = splitTail(input);
            if (st.scheme === "file:" && base.path.length && /^[a-zA-Z]:$/.test(base.path[0]) && !/^[\\/][a-zA-Z][:|]/.test(input)) setPath(p, [base.path[0]]);
            else setPath(p);
            st.query = q; st.fragment = f;
        } else if (input.startsWith("?")) {
            st.path = base.path.slice();
            const [, q, f] = splitTail(input);
            st.query = q; st.fragment = f;
        } else if (input.startsWith("#")) {
            st.path = base.path.slice();
            st.query = base.query;
            st.fragment = input.slice(1);
        } else if (input === "") {
            st.path = base.path.slice();
            st.query = base.query;
        } else {
            const [p, q, f] = splitTail(input);
            const segs = base.path.slice(0, -1);
            setPath(p, segs);
            st.query = q; st.fragment = f;
        }
    }
    if (st.query !== null) st.query = pct(st.query, special ? SPECIAL_QUERY : QUERY);
    if (st.fragment !== null) st.fragment = pct(st.fragment, FRAGMENT);
    return st;
}

function serializePath(st) {
    if (st.opaque !== null) return st.opaque;
    let s = "";
    if (st.host === null && st.path.length > 1 && st.path[0] === "") s += "/.";
    for (const seg of st.path) s += "/" + seg;
    return s;
}

export class URLSearchParams {
    constructor(init = "") {
        this._list = [];
        this._url = null;
        if (init instanceof URLSearchParams) this._list = init._list.map((p) => p.slice());
        else if (typeof init === "object" && init !== null) {
            if (typeof init[Symbol.iterator] === "function") {
                for (const pair of init) {
                    const p = Array.from(pair);
                    if (p.length !== 2) { const e = new TypeError("Each query pair must be an iterable [name, value] tuple"); e.code = "ERR_INVALID_TUPLE"; throw e; }
                    this._list.push([String(p[0]), String(p[1])]);
                }
            } else for (const k of Object.keys(init)) this._list.push([k, String(init[k])]);
        } else {
            let s = String(init);
            if (s.startsWith("?")) s = s.slice(1);
            this._parse(s);
        }
    }
    _parse(s) {
        this._list = [];
        for (const part of s.split("&")) {
            if (part === "") continue;
            const i = part.indexOf("=");
            const k = i >= 0 ? part.slice(0, i) : part;
            const v = i >= 0 ? part.slice(i + 1) : "";
            this._list.push([pctDecode(k.replace(/\+/g, " ")), pctDecode(v.replace(/\+/g, " "))]);
        }
    }
    _update() {
        if (!this._url) return;
        const s = this.toString();
        this._url[kState].query = s === "" ? null : s;
    }
    get size() { return this._list.length; }
    append(k, v) { this._list.push([String(k), String(v)]); this._update(); }
    delete(k, v) { k = String(k); this._list = this._list.filter(([a, b]) => !(a === k && (v === undefined || b === String(v)))); this._update(); }
    get(k) { k = String(k); const p = this._list.find(([a]) => a === k); return p ? p[1] : null; }
    getAll(k) { k = String(k); return this._list.filter(([a]) => a === k).map(([, b]) => b); }
    has(k, v) { k = String(k); return this._list.some(([a, b]) => a === k && (v === undefined || b === String(v))); }
    set(k, v) {
        k = String(k); v = String(v);
        const i = this._list.findIndex(([a]) => a === k);
        if (i < 0) this._list.push([k, v]);
        else { this._list[i][1] = v; this._list = this._list.filter(([a], j) => a !== k || j === i); }
        this._update();
    }
    sort() { this._list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); this._update(); }
    forEach(cb, thisArg) { for (const [k, v] of this._list) cb.call(thisArg, v, k, this); }
    keys() { return this._list.map(([k]) => k)[Symbol.iterator](); }
    values() { return this._list.map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this._list.map((p) => p.slice())[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return this._list.map(([k, v]) => pct(k, FORM, true) + "=" + pct(v, FORM, true)).join("&"); }
    get [Symbol.toStringTag]() { return "URLSearchParams"; }
}

export class URL {
    constructor(input, base) {
        let baseState;
        if (base !== undefined) {
            baseState = base instanceof URL ? base[kState] : basicParse(String(base));
            if (!baseState) throw invalid(String(base));
        }
        const st = basicParse(String(input), baseState);
        if (!st) throw invalid(String(input));
        this[kState] = st;
        this._sp = null;
    }
    static canParse(input, base) { try { new URL(input, base); return true; } catch (_) { return false; } }
    static parse(input, base) { try { return new URL(input, base); } catch (_) { return null; } }
    static createObjectURL() { throw new Error("URL.createObjectURL is not supported"); }
    static revokeObjectURL() {}

    get href() {
        const st = this[kState];
        let s = st.scheme;
        if (st.host !== null) {
            s += "//";
            if (st.username || st.password) s += st.username + (st.password ? ":" + st.password : "") + "@";
            s += st.host + (st.port !== null ? ":" + st.port : "");
        }
        s += serializePath(st);
        if (st.query !== null) s += "?" + st.query;
        if (st.fragment !== null) s += "#" + st.fragment;
        return s;
    }
    set href(v) { const st = basicParse(String(v)); if (!st) throw invalid(v); this[kState] = st; if (this._sp) this._sp._parse(st.query || ""); }
    get origin() {
        const st = this[kState];
        if (st.scheme === "blob:") { try { return new URL(serializePath(st)).origin; } catch (_) { return "null"; } }
        if (st.scheme in SPECIAL && st.scheme !== "file:") return st.scheme + "//" + st.host + (st.port !== null ? ":" + st.port : "");
        return "null";
    }
    get protocol() { return this[kState].scheme; }
    set protocol(v) {
        const s = String(v).replace(/:.*$/, "").toLowerCase() + ":";
        if (!/^[a-z][a-z0-9+.-]*:$/.test(s)) return;
        if ((s in SPECIAL) !== (this[kState].scheme in SPECIAL)) return;
        this[kState].scheme = s;
        if (SPECIAL[s] === this[kState].port) this[kState].port = null;
    }
    get username() { return this[kState].username; }
    set username(v) { if (this[kState].host) this[kState].username = pct(String(v), USERINFO); }
    get password() { return this[kState].password; }
    set password(v) { if (this[kState].host) this[kState].password = pct(String(v), USERINFO); }
    get host() { const st = this[kState]; return st.host === null ? "" : st.host + (st.port !== null ? ":" + st.port : ""); }
    set host(v) {
        const st = this[kState];
        if (st.opaque !== null) return;
        const m = /^([^:/?#]*|\[[^\]]*\])(?::(\d*))?/.exec(String(v));
        const h = parseHost(m[1], st.scheme in SPECIAL);
        if (h === null) return;
        st.host = h;
        if (m[2]) { const p = parseInt(m[2], 10); st.port = SPECIAL[st.scheme] === p ? null : p; }
    }
    get hostname() { return this[kState].host === null ? "" : this[kState].host; }
    set hostname(v) { const st = this[kState]; if (st.opaque !== null) return; const h = parseHost(String(v), st.scheme in SPECIAL); if (h !== null) st.host = h; }
    get port() { const p = this[kState].port; return p === null ? "" : String(p); }
    set port(v) {
        const st = this[kState];
        if (st.host === null || st.host === "" || st.scheme === "file:") return;
        const s = String(v);
        if (s === "") { st.port = null; return; }
        const m = /^\d+/.exec(s);
        if (!m) return;
        const p = parseInt(m[0], 10);
        if (p > 65535) return;
        st.port = SPECIAL[st.scheme] === p ? null : p;
    }
    get pathname() { return serializePath(this[kState]); }
    set pathname(v) {
        const st = this[kState];
        if (st.opaque !== null) return;
        const tmp = basicParse(st.scheme + (st.host !== null ? "//" + (st.host || "") : "") + (String(v).startsWith("/") ? "" : "/") + String(v).replace(/[?#]/g, (c) => (c === "?" ? "%3F" : "%23")));
        if (tmp) st.path = tmp.path;
    }
    get search() { const q = this[kState].query; return q === null || q === "" ? "" : "?" + q; }
    set search(v) {
        let s = String(v);
        if (s.startsWith("?")) s = s.slice(1);
        this[kState].query = s === "" ? null : pct(s, this[kState].scheme in SPECIAL ? SPECIAL_QUERY : QUERY);
        if (this._sp) this._sp._parse(s);
    }
    get searchParams() {
        if (!this._sp) {
            this._sp = new URLSearchParams(this[kState].query || "");
            this._sp._url = this;
        }
        return this._sp;
    }
    get hash() { const f = this[kState].fragment; return f === null || f === "" ? "" : "#" + f; }
    set hash(v) {
        let s = String(v);
        if (s.startsWith("#")) s = s.slice(1);
        this[kState].fragment = s === "" ? null : pct(s, FRAGMENT);
    }
    toString() { return this.href; }
    toJSON() { return this.href; }
    get [Symbol.toStringTag]() { return "URL"; }
    [Symbol.for("nodejs.util.inspect.custom")]() { return `URL { href: '${this.href}' }`; }
}

// ---------------- Node helpers ----------------
export function fileURLToPath(url, options = {}) {
    const u = typeof url === "string" ? new URL(url) : url;
    if (!(u instanceof URL) && !(u && u.href)) { const e = new TypeError('The "path" argument must be of type string or an instance of URL'); e.code = "ERR_INVALID_ARG_TYPE"; throw e; }
    const uu = u instanceof URL ? u : new URL(u.href);
    if (uu.protocol !== "file:") { const e = new TypeError("The URL must be of scheme file"); e.code = "ERR_INVALID_URL_SCHEME"; throw e; }
    const windows = options.windows ?? IS_WIN;
    const pathname = uu.pathname;
    if (/%2f/i.test(pathname) || (windows && /%5c/i.test(pathname))) {
        const e = new TypeError("File URL path must not include encoded / characters"); e.code = "ERR_INVALID_FILE_URL_PATH"; throw e;
    }
    if (windows) {
        const host = uu.hostname;
        const p = pctDecode(pathname).replace(/\//g, "\\");
        if (host) return `\\\\${host}${p}`;
        const m = /^\\([a-zA-Z]):(\\|$)/.exec(p);
        if (!m) { const e = new TypeError("File URL path must be absolute"); e.code = "ERR_INVALID_FILE_URL_PATH"; throw e; }
        return p.slice(1);
    }
    if (uu.hostname !== "") { const e = new TypeError(`File URL host must be "localhost" or empty on ${os.platform}`); e.code = "ERR_INVALID_FILE_URL_HOST"; throw e; }
    return pctDecode(pathname);
}

export function pathToFileURL(filepath, options = {}) {
    const windows = options.windows ?? IS_WIN;
    let resolved;
    if (windows) {
        resolved = win32.resolve(filepath).replace(/\\/g, "/");
        if (/[\\/]$/.test(filepath) && !resolved.endsWith("/")) resolved += "/";
        if (resolved.startsWith("//")) {
            const [host, ...rest] = resolved.slice(2).split("/");
            const u = new URL("file://" + host + "/");
            u.pathname = rest.map(encodePathChars).join("/");
            return u;
        }
        resolved = "/" + resolved;
    } else {
        resolved = posix.resolve(filepath);
        if (filepath.endsWith("/") && resolved !== "/") resolved += "/";
    }
    return new URL("file://" + resolved.split("/").map(encodePathChars).join("/"));
}

function encodePathChars(seg) {
    return seg.replace(/%/g, "%25").replace(/\\/g, IS_WIN ? "/" : "%5C").replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/\t/g, "%09")
        .replace(/#/g, "%23").replace(/\?/g, "%3F").replace(/ /g, "%20").replace(/"/g, "%22").replace(/[\u0080-￿]/g, (c) => encodeURIComponent(c));
}

export function urlToHttpOptions(url) {
    const o = {
        protocol: url.protocol, hostname: url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname,
        hash: url.hash, search: url.search, pathname: url.pathname, path: `${url.pathname || ""}${url.search || ""}`, href: url.href,
    };
    if (url.port !== "") o.port = Number(url.port);
    if (url.username || url.password) o.auth = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
    return o;
}

export function domainToASCII(d) { return String(d).toLowerCase(); }
export function domainToUnicode(d) { return String(d); }

// ---------------- legacy url.parse / format / resolve ----------------
export function Url() {
    this.protocol = null; this.slashes = null; this.auth = null; this.host = null; this.port = null; this.hostname = null;
    this.hash = null; this.search = null; this.query = null; this.pathname = null; this.path = null; this.href = null;
}

export function parse(urlStr, parseQueryString, slashesDenoteHost) {
    if (urlStr instanceof Url) return urlStr;
    const u = new Url();
    let rest = String(urlStr).trim();
    const hashIdx = rest.indexOf("#");
    if (hashIdx >= 0) { u.hash = rest.slice(hashIdx); rest = rest.slice(0, hashIdx); }
    const qIdx = rest.indexOf("?");
    if (qIdx >= 0) { u.search = rest.slice(qIdx); u.query = rest.slice(qIdx + 1); rest = rest.slice(0, qIdx); }
    else if (parseQueryString) { u.search = ""; u.query = {}; }
    const pm = /^([a-z0-9.+-]+:)/i.exec(rest);
    if (pm) { u.protocol = pm[1].toLowerCase(); rest = rest.slice(pm[1].length); }
    if (rest.startsWith("//") && (pm || slashesDenoteHost) && u.protocol !== "javascript:") {
        u.slashes = true;
        rest = rest.slice(2);
        const end = rest.search(/[/\\]/);
        let auth = end >= 0 ? rest.slice(0, end) : rest;
        rest = end >= 0 ? rest.slice(end) : "";
        const at = auth.lastIndexOf("@");
        if (at >= 0) { u.auth = decodeURIComponent(auth.slice(0, at)); auth = auth.slice(at + 1); }
        u.host = auth.toLowerCase();
        const portM = /:(\d*)$/.exec(u.host);
        if (portM) { u.port = portM[1] || null; u.hostname = u.host.slice(0, portM.index); }
        else u.hostname = u.host;
        if (u.hostname.startsWith("[") && u.hostname.endsWith("]")) u.hostname = u.hostname.slice(1, -1);
        if (u.protocol in SPECIAL && rest === "") rest = "/";
    }
    u.pathname = rest || (u.slashes ? "/" : null);
    if (u.pathname === "" ) u.pathname = null;
    if (parseQueryString && typeof u.query === "string") {
        const q = {};
        for (const [k, v] of new URLSearchParams(u.query)) { if (k in q) q[k] = [].concat(q[k], v); else q[k] = v; }
        u.query = q;
    }
    u.path = (u.pathname || "") + (u.search || "") || null;
    u.href = format(u);
    return u;
}

export function format(obj, options) {
    if (typeof obj === "string") obj = parse(obj);
    if (obj instanceof URL) {
        const o = options || {};
        let s = obj.protocol + (obj.host !== "" || obj.protocol === "file:" ? "//" : "");
        if (o.auth !== false && (obj.username || obj.password)) s += obj.username + (obj.password ? ":" + obj.password : "") + "@";
        s += o.unicode ? domainToUnicode(obj.host) : obj.host;
        s += obj.pathname;
        if (o.search !== false) s += obj.search;
        if (o.fragment !== false) s += obj.hash;
        return s;
    }
    let auth = obj.auth ? encodeURIComponent(obj.auth).replace(/%3A/i, ":") + "@" : "";
    let protocol = obj.protocol || "";
    if (protocol && !protocol.endsWith(":")) protocol += ":";
    let host = "";
    if (obj.host) host = auth + obj.host;
    else if (obj.hostname) host = auth + (obj.hostname.includes(":") ? `[${obj.hostname}]` : obj.hostname) + (obj.port ? ":" + obj.port : "");
    let pathname = obj.pathname || "";
    let search = obj.search || "";
    if (!search && obj.query && typeof obj.query === "object") {
        const qs = new URLSearchParams(Object.entries(obj.query).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]]))).toString();
        if (qs) search = "?" + qs;
    } else if (!search && typeof obj.query === "string" && obj.query) search = "?" + obj.query;
    if (search && search[0] !== "?") search = "?" + search;
    let hash = obj.hash || "";
    if (hash && hash[0] !== "#") hash = "#" + hash;
    const slashes = obj.slashes || protocol in SPECIAL || host !== "";
    if (slashes && host !== "") { if (pathname && pathname[0] !== "/") pathname = "/" + pathname; host = "//" + host; }
    else if (protocol === "file:") host = "//";
    pathname = pathname.replace(/[?#]/g, encodeURIComponent);
    search = search.replace(/#/g, "%23");
    return protocol + host + pathname + search + hash;
}

export function resolve(from, to) {
    try {
        const r = new URL(to, new URL(from, "resolve://"));
        if (r.protocol === "resolve:") {
            const { pathname, search, hash } = r;
            return pathname + search + hash;
        }
        return r.toString();
    } catch (_) {
        return to;
    }
}
export function resolveObject(from, to) { return parse(resolve(from, to)); }
Url.prototype.format = function () { return format(this); };
Url.prototype.resolve = function (to) { return resolve(format(this), to); };

export default { URL, URLSearchParams, fileURLToPath, pathToFileURL, urlToHttpOptions, domainToASCII, domainToUnicode, parse, format, resolve, resolveObject, Url };
