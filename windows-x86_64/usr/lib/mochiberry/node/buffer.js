// node:buffer for MochiBerry — Buffer is a Uint8Array subclass, as in Node.
export const kMaxLength = 2 ** 32 - 1;
export const kStringMaxLength = 2 ** 29 - 24;
export const constants = { MAX_LENGTH: kMaxLength, MAX_STRING_LENGTH: kStringMaxLength };
export const INSPECT_MAX_BYTES = 50;

// ---------------- encodings ----------------
export function utf8Encode(str) {
    str = String(str);
    const n = str.length;
    let out = new Uint8Array(n * 3 < 64 ? 64 : n + (n >> 1) + 16);
    let o = 0;
    for (let i = 0; i < n; i++) {
        let c = str.charCodeAt(i);
        if (o + 4 > out.length) { const g = new Uint8Array(out.length * 2); g.set(out); out = g; }
        if (c < 0x80) { out[o++] = c; continue; }
        if (c < 0x800) { out[o++] = 0xc0 | (c >> 6); out[o++] = 0x80 | (c & 63); continue; }
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
            const d = str.charCodeAt(i + 1);
            if (d >= 0xdc00 && d <= 0xdfff) {
                c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
                i++;
                out[o++] = 0xf0 | (c >> 18); out[o++] = 0x80 | ((c >> 12) & 63);
                out[o++] = 0x80 | ((c >> 6) & 63); out[o++] = 0x80 | (c & 63);
                continue;
            }
        }
        if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;   // lone surrogate
        out[o++] = 0xe0 | (c >> 12); out[o++] = 0x80 | ((c >> 6) & 63); out[o++] = 0x80 | (c & 63);
    }
    return out.subarray(0, o);
}

export function utf8Decode(bytes, start = 0, end = bytes.length) {
    let s = "";
    const chunk = [];
    let i = start;
    while (i < end) {
        const b = bytes[i];
        let cp;
        if (b < 0x80) { cp = b; i++; }
        else if (b >= 0xc2 && b < 0xe0 && i + 1 < end && (bytes[i + 1] & 0xc0) === 0x80) {
            cp = ((b & 31) << 6) | (bytes[i + 1] & 63); i += 2;
        } else if (b >= 0xe0 && b < 0xf0 && i + 2 < end && (bytes[i + 1] & 0xc0) === 0x80 && (bytes[i + 2] & 0xc0) === 0x80) {
            cp = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63);
            if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) { cp = 0xfffd; i += 1; } else i += 3;
        } else if (b >= 0xf0 && b < 0xf5 && i + 3 < end && (bytes[i + 1] & 0xc0) === 0x80 && (bytes[i + 2] & 0xc0) === 0x80 && (bytes[i + 3] & 0xc0) === 0x80) {
            cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63);
            if (cp < 0x10000 || cp > 0x10ffff) { cp = 0xfffd; i += 1; } else i += 4;
        } else { cp = 0xfffd; i++; }
        if (cp > 0xffff) {
            cp -= 0x10000;
            chunk.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
        } else chunk.push(cp);
        if (chunk.length >= 8192) { s += String.fromCharCode.apply(null, chunk); chunk.length = 0; }
    }
    if (chunk.length) s += String.fromCharCode.apply(null, chunk);
    return s;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64REV = new Int16Array(256).fill(-1);
for (let i = 0; i < 64; i++) { B64REV[B64.charCodeAt(i)] = i; B64REV[B64URL.charCodeAt(i)] = i; }

function base64Encode(bytes, url) {
    const T = url ? B64URL : B64;
    let s = "";
    const parts = [];
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
        s += T[n >> 18] + T[(n >> 12) & 63] + T[(n >> 6) & 63] + T[n & 63];
        if (s.length > 16384) { parts.push(s); s = ""; }
    }
    const rem = bytes.length - i;
    if (rem === 1) { const n = bytes[i] << 16; s += T[n >> 18] + T[(n >> 12) & 63] + (url ? "" : "=="); }
    else if (rem === 2) { const n = (bytes[i] << 16) | (bytes[i + 1] << 8); s += T[n >> 18] + T[(n >> 12) & 63] + T[(n >> 6) & 63] + (url ? "" : "="); }
    parts.push(s);
    return parts.join("");
}

function base64Decode(str) {
    const out = new Uint8Array(Math.ceil(str.length * 3 / 4) + 3);
    let o = 0, acc = 0, bits = 0;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        if (c === 61) break;                       // '='
        const v = c < 256 ? B64REV[c] : -1;
        if (v < 0) continue;                       // Node skips whitespace / invalid
        acc = (acc << 6) | v;
        bits += 6;
        if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
    }
    return out.subarray(0, o);
}

function hexDecode(str) {
    const n = str.length >>> 1;
    const out = new Uint8Array(n);
    let o = 0;
    for (let i = 0; i < n; i++) {
        const v = parseInt(str.substr(i * 2, 2), 16);
        if (Number.isNaN(v)) break;
        out[o++] = v;
    }
    return out.subarray(0, o);
}

const HEX = Array.from({ length: 256 }, (_, i) => (i < 16 ? "0" : "") + i.toString(16));

function normEnc(enc) {
    if (enc === undefined || enc === null) return "utf8";
    const e = String(enc).toLowerCase();
    switch (e) {
        case "utf8": case "utf-8": return "utf8";
        case "hex": return "hex";
        case "base64": return "base64";
        case "base64url": return "base64url";
        case "latin1": case "binary": return "latin1";
        case "ascii": return "ascii";
        case "ucs2": case "ucs-2": case "utf16le": case "utf-16le": return "utf16le";
        default: return null;
    }
}

function encodeString(str, enc) {
    switch (normEnc(enc)) {
        case "utf8": return utf8Encode(str);
        case "hex": return hexDecode(str);
        case "base64": case "base64url": return base64Decode(str);
        case "latin1": case "ascii": {
            const out = new Uint8Array(str.length);
            for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
            return out;
        }
        case "utf16le": {
            const out = new Uint8Array(str.length * 2);
            for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); out[i * 2] = c & 0xff; out[i * 2 + 1] = c >> 8; }
            return out;
        }
        default: { const e = new TypeError(`Unknown encoding: ${enc}`); e.code = "ERR_UNKNOWN_ENCODING"; throw e; }
    }
}

function decodeBytes(bytes, enc, start, end) {
    switch (normEnc(enc)) {
        case "utf8": return utf8Decode(bytes, start, end);
        case "hex": { let s = ""; for (let i = start; i < end; i++) s += HEX[bytes[i]]; return s; }
        case "base64": return base64Encode(bytes.subarray(start, end), false);
        case "base64url": return base64Encode(bytes.subarray(start, end), true);
        case "latin1": case "ascii": {
            const mask = normEnc(enc) === "ascii" ? 0x7f : 0xff;
            let s = "";
            for (let i = start; i < end; i += 8192) {
                const part = bytes.subarray(i, Math.min(end, i + 8192));
                s += String.fromCharCode.apply(null, mask === 0xff ? part : Array.from(part, (b) => b & mask));
            }
            return s;
        }
        case "utf16le": {
            let s = "";
            for (let i = start; i + 1 < end; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
            return s;
        }
        default: { const e = new TypeError(`Unknown encoding: ${enc}`); e.code = "ERR_UNKNOWN_ENCODING"; throw e; }
    }
}

// ---------------- Buffer ----------------
export class Buffer extends Uint8Array {
    // new Buffer(x) is deprecated but still used by old packages
    constructor(arg, encOrOffset, length) {
        if (typeof arg === "number") super(arg);
        else if (arg instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && arg instanceof SharedArrayBuffer))
            super(arg, encOrOffset || 0, length === undefined ? arg.byteLength - (encOrOffset || 0) : length);
        else {
            const src = typeof arg === "string" ? encodeString(arg, encOrOffset) : Uint8Array.from(arg && arg.type === "Buffer" && Array.isArray(arg.data) ? arg.data : arg);
            super(src.length);
            this.set(src);
        }
    }

    static from(value, encOrOffset, length) {
        if (typeof value === "string") return fromBytes(encodeString(value, encOrOffset));
        if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer)) {
            const off = encOrOffset >>> 0;
            const len = length === undefined ? value.byteLength - off : length >>> 0;
            return new Buffer(value, off, len);
        }
        if (ArrayBuffer.isView(value)) {
            const b = Buffer.allocUnsafe(value.byteLength);
            b.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            return b;
        }
        if (value && typeof value === "object") {
            if (value.type === "Buffer" && Array.isArray(value.data)) return fromBytes(Uint8Array.from(value.data));
            if (typeof value.length === "number" || Array.isArray(value)) return fromBytes(Uint8Array.from(value, (x) => x & 255));
            if (typeof value.valueOf === "function" && value.valueOf() !== value) return Buffer.from(value.valueOf(), encOrOffset, length);
            if (typeof value[Symbol.toPrimitive] === "function") return Buffer.from(value[Symbol.toPrimitive]("string"), encOrOffset, length);
        }
        const e = new TypeError("The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object.");
        e.code = "ERR_INVALID_ARG_TYPE";
        throw e;
    }
    static alloc(size, fill, enc) {
        const b = new Buffer(size >>> 0);
        if (fill !== undefined && fill !== 0) b.fill(fill, 0, b.length, enc);
        return b;
    }
    static allocUnsafe(size) { return new Buffer(size >>> 0); }
    static allocUnsafeSlow(size) { return new Buffer(size >>> 0); }
    static isBuffer(b) { return b instanceof Buffer; }
    static isEncoding(enc) { return typeof enc === "string" && normEnc(enc) !== null; }
    static byteLength(v, enc) {
        if (typeof v !== "string") return v.byteLength;
        const e = normEnc(enc);
        if (e === "utf8") {
            let n = 0;
            for (let i = 0; i < v.length; i++) {
                const c = v.charCodeAt(i);
                if (c < 0x80) n += 1;
                else if (c < 0x800) n += 2;
                else if (c >= 0xd800 && c <= 0xdbff && i + 1 < v.length && (v.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
                else n += 3;
            }
            return n;
        }
        if (e === "latin1" || e === "ascii") return v.length;
        if (e === "utf16le") return v.length * 2;
        if (e === "hex") return v.length >>> 1;
        return encodeString(v, enc).length;
    }
    static concat(list, total) {
        if (total === undefined) total = list.reduce((n, b) => n + b.length, 0);
        const out = Buffer.allocUnsafe(total);
        let o = 0;
        for (const b of list) {
            if (o >= total) break;
            const part = b.length + o > total ? b.subarray(0, total - o) : b;
            out.set(part, o);
            o += part.length;
        }
        if (o < total) out.fill(0, o);
        return out;
    }
    static compare(a, b) {
        const n = Math.min(a.length, b.length);
        for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
        return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
    }
    static copyBytesFrom(view, offset = 0, length) {
        const u8 = new Uint8Array(view.buffer, view.byteOffset + offset * view.BYTES_PER_ELEMENT, (length ?? view.length - offset) * view.BYTES_PER_ELEMENT);
        return Buffer.from(u8);
    }
    static get poolSize() { return 8192; }

    get parent() { return this.buffer; }
    get offset() { return this.byteOffset; }

    toString(enc, start, end) {
        start = start === undefined ? 0 : Math.max(0, start | 0);
        end = end === undefined ? this.length : Math.min(this.length, end | 0);
        if (end <= start) return "";
        return decodeBytes(this, enc, start, end);
    }
    toLocaleString(enc, s, e) { return this.toString(enc, s, e); }
    toJSON() { return { type: "Buffer", data: Array.from(this) }; }
    equals(other) { return Buffer.compare(this, other) === 0; }
    compare(target, ts = 0, te = target.length, ss = 0, se = this.length) {
        return Buffer.compare(this.subarray(ss, se), target.subarray(ts, te));
    }
    copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
        if (sourceEnd > this.length) sourceEnd = this.length;
        const n = Math.max(0, Math.min(sourceEnd - sourceStart, target.length - targetStart));
        if (n > 0) target.set(this.subarray(sourceStart, sourceStart + n), targetStart);
        return n;
    }
    slice(start, end) { return this.subarray(start, end); }
    subarray(start, end) {
        const u = Uint8Array.prototype.subarray.call(this, start, end);
        Object.setPrototypeOf(u, Buffer.prototype);
        return u;
    }
    write(str, offset, length, enc) {
        if (typeof offset === "string") { enc = offset; offset = 0; length = undefined; }
        else if (typeof length === "string") { enc = length; length = undefined; }
        offset = offset >>> 0;
        const bytes = encodeString(str, enc);
        const n = Math.min(bytes.length, length === undefined ? this.length - offset : length, this.length - offset);
        this.set(bytes.subarray(0, n), offset);
        return n;
    }
    fill(value, offset = 0, end = this.length, enc) {
        if (typeof offset === "string") { enc = offset; offset = 0; end = this.length; }
        if (typeof end === "string") { enc = end; end = this.length; }
        if (typeof value === "number") return Uint8Array.prototype.fill.call(this, value & 255, offset, end);
        const bytes = typeof value === "string" ? encodeString(value, enc) : value instanceof Uint8Array ? value : Uint8Array.from([Number(value) & 255]);
        if (bytes.length === 0) return Uint8Array.prototype.fill.call(this, 0, offset, end);
        for (let i = offset, j = 0; i < end; i++, j = (j + 1) % bytes.length) this[i] = bytes[j];
        return this;
    }
    indexOf(value, byteOffset = 0, enc) {
        if (typeof byteOffset === "string") { enc = byteOffset; byteOffset = 0; }
        if (byteOffset < 0) byteOffset = Math.max(0, this.length + byteOffset);
        if (typeof value === "number") return Uint8Array.prototype.indexOf.call(this, value & 255, byteOffset);
        const needle = typeof value === "string" ? encodeString(value, enc) : value;
        if (needle.length === 0) return byteOffset <= this.length ? byteOffset : this.length;
        outer: for (let i = byteOffset; i <= this.length - needle.length; i++) {
            for (let j = 0; j < needle.length; j++) if (this[i + j] !== needle[j]) continue outer;
            return i;
        }
        return -1;
    }
    lastIndexOf(value, byteOffset = this.length, enc) {
        if (typeof value === "number") return Uint8Array.prototype.lastIndexOf.call(this, value & 255, byteOffset);
        const needle = typeof value === "string" ? encodeString(value, enc) : value;
        outer: for (let i = Math.min(byteOffset, this.length - needle.length); i >= 0; i--) {
            for (let j = 0; j < needle.length; j++) if (this[i + j] !== needle[j]) continue outer;
            return i;
        }
        return -1;
    }
    includes(value, byteOffset, enc) { return this.indexOf(value, byteOffset, enc) !== -1; }
    _dv() { return new DataView(this.buffer, this.byteOffset, this.byteLength); }
    swap16() { for (let i = 0; i + 1 < this.length; i += 2) { const t = this[i]; this[i] = this[i + 1]; this[i + 1] = t; } return this; }
    swap32() { for (let i = 0; i + 3 < this.length; i += 4) { this.subarray(i, i + 4).reverse(); } return this; }
    swap64() { for (let i = 0; i + 7 < this.length; i += 8) { this.subarray(i, i + 8).reverse(); } return this; }
    readUIntBE(o, n) { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + this[o + i]; return v; }
    readUIntLE(o, n) { let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 256 + this[o + i]; return v; }
    readIntBE(o, n) { const v = this.readUIntBE(o, n); return v >= 2 ** (8 * n - 1) ? v - 2 ** (8 * n) : v; }
    readIntLE(o, n) { const v = this.readUIntLE(o, n); return v >= 2 ** (8 * n - 1) ? v - 2 ** (8 * n) : v; }
    writeUIntBE(v, o, n) { for (let i = n - 1; i >= 0; i--) { this[o + i] = v & 255; v = Math.floor(v / 256); } return o + n; }
    writeUIntLE(v, o, n) { for (let i = 0; i < n; i++) { this[o + i] = v & 255; v = Math.floor(v / 256); } return o + n; }
    writeIntBE(v, o, n) { return this.writeUIntBE(v < 0 ? v + 2 ** (8 * n) : v, o, n); }
    writeIntLE(v, o, n) { return this.writeUIntLE(v < 0 ? v + 2 ** (8 * n) : v, o, n); }
}

// fixed-width readers / writers (both spellings Node accepts: UInt and Uint)
const RW = [
    ["UInt8", "Uint8", 1], ["Int8", "Int8", 1],
    ["UInt16LE", "Uint16", 2, true], ["UInt16BE", "Uint16", 2, false],
    ["Int16LE", "Int16", 2, true], ["Int16BE", "Int16", 2, false],
    ["UInt32LE", "Uint32", 4, true], ["UInt32BE", "Uint32", 4, false],
    ["Int32LE", "Int32", 4, true], ["Int32BE", "Int32", 4, false],
    ["FloatLE", "Float32", 4, true], ["FloatBE", "Float32", 4, false],
    ["DoubleLE", "Float64", 8, true], ["DoubleBE", "Float64", 8, false],
    ["BigUInt64LE", "BigUint64", 8, true], ["BigUInt64BE", "BigUint64", 8, false],
    ["BigInt64LE", "BigInt64", 8, true], ["BigInt64BE", "BigInt64", 8, false],
];
for (const [name, dv, size, le] of RW) {
    const read = function (offset = 0) {
        offset = offset >>> 0;
        if (offset + size > this.length) { const e = new RangeError(`The value of "offset" is out of range. It must be >= 0 and <= ${this.length - size}. Received ${offset}`); e.code = "ERR_OUT_OF_RANGE"; throw e; }
        return this._dv()["get" + dv](offset, le);
    };
    const write = function (value, offset = 0) {
        offset = offset >>> 0;
        if (offset + size > this.length) { const e = new RangeError(`The value of "offset" is out of range. It must be >= 0 and <= ${this.length - size}. Received ${offset}`); e.code = "ERR_OUT_OF_RANGE"; throw e; }
        this._dv()["set" + dv](offset, value, le);
        return offset + size;
    };
    Buffer.prototype["read" + name] = read;
    Buffer.prototype["write" + name] = write;
    if (name.includes("UInt")) {
        Buffer.prototype["read" + name.replace("UInt", "Uint")] = read;
        Buffer.prototype["write" + name.replace("UInt", "Uint")] = write;
    }
}
for (const n of ["UIntBE", "UIntLE"]) {
    Buffer.prototype["read" + n.replace("UInt", "Uint")] = Buffer.prototype["read" + n];
    Buffer.prototype["write" + n.replace("UInt", "Uint")] = Buffer.prototype["write" + n];
}
for (const enc of ["utf8", "hex", "base64", "latin1", "ascii", "ucs2", "utf16le"]) {
    Buffer.prototype[enc + "Slice"] = function (s, e) { return this.toString(enc, s, e); };
    Buffer.prototype[enc + "Write"] = function (str, o, l) { return this.write(str, o, l, enc); };
}

function fromBytes(u8) {
    Object.setPrototypeOf(u8, Buffer.prototype);
    return u8;
}

export const SlowBuffer = Buffer;
export function transcode(buf, from, to) { return Buffer.from(Buffer.from(buf).toString(from), to); }
export function isUtf8(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    return utf8Encode(utf8Decode(b)).length === b.length && !utf8Decode(b).includes("�");
}
export function isAscii(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    for (let i = 0; i < b.length; i++) if (b[i] > 127) return false;
    return true;
}
export const atob = globalThis.atob;
export const btoa = globalThis.btoa;

// web encoding classes (Node exposes them globally and through util)
export class TextEncoder {
    get encoding() { return "utf-8"; }
    encode(s = "") { return new Uint8Array(utf8Encode(s)); }
    encodeInto(s, dest) {
        const b = utf8Encode(s);
        const n = Math.min(b.length, dest.length);
        dest.set(b.subarray(0, n));
        return { read: s.length, written: n };
    }
}

export class TextDecoder {
    constructor(label = "utf-8", options = {}) {
        const l = String(label).toLowerCase();
        this._enc = l === "utf8" || l === "utf-8" || l === "unicode-1-1-utf-8" ? "utf8" : normEnc(l) || (l === "iso-8859-1" || l === "windows-1252" ? "latin1" : null);
        if (!this._enc) { const e = new RangeError(`The "${label}" encoding is not supported`); e.code = "ERR_ENCODING_NOT_SUPPORTED"; throw e; }
        this.fatal = !!options.fatal;
        this.ignoreBOM = !!options.ignoreBOM;
        this._pending = null;
    }
    get encoding() { return this._enc === "utf8" ? "utf-8" : this._enc === "utf16le" ? "utf-16le" : this._enc; }
    decode(input, options = {}) {
        let bytes = input === undefined ? new Uint8Array(0)
            : input instanceof Uint8Array ? input
            : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
            : new Uint8Array(input);
        if (this._pending) { const m = new Uint8Array(this._pending.length + bytes.length); m.set(this._pending); m.set(bytes, this._pending.length); bytes = m; this._pending = null; }
        let end = bytes.length;
        if (options.stream && this._enc === "utf8") {
            // keep an incomplete trailing sequence for the next call
            let i = end - 1, k = 0;
            while (i >= 0 && k < 3 && (bytes[i] & 0xc0) === 0x80) { i--; k++; }
            if (i >= 0) {
                const b = bytes[i];
                const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
                if (need > end - i) { this._pending = bytes.slice(i); end = i; }
            }
        }
        let start = 0;
        if (!this.ignoreBOM && this._enc === "utf8" && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
        const s = decodeBytes(bytes, this._enc, start, end);
        if (this.fatal && s.includes("�")) { const e = new TypeError("The encoded data was not valid for encoding " + this.encoding); e.code = "ERR_ENCODING_INVALID_ENCODED_DATA"; throw e; }
        return s;
    }
}

export class Blob {
    constructor(parts = [], options = {}) {
        const chunks = parts.map((p) => p instanceof Blob ? p._bytes : typeof p === "string" ? utf8Encode(p) : ArrayBuffer.isView(p) ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength) : new Uint8Array(p));
        this._bytes = Buffer.concat(chunks.map((c) => Buffer.from(c)));
        this.type = options.type ? String(options.type).toLowerCase() : "";
    }
    get size() { return this._bytes.length; }
    async text() { return utf8Decode(this._bytes); }
    async arrayBuffer() { return this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.length); }
    async bytes() { return new Uint8Array(this._bytes); }
    slice(start, end, type) { const b = new Blob([], { type }); b._bytes = this._bytes.subarray(start, end); return b; }
}
export class File extends Blob {
    constructor(parts, name, options = {}) { super(parts, options); this.name = String(name); this.lastModified = options.lastModified ?? Date.now(); }
}

export default { Buffer, SlowBuffer, kMaxLength, kStringMaxLength, constants, INSPECT_MAX_BYTES, transcode, isUtf8, isAscii, atob, btoa, Blob, File, TextEncoder, TextDecoder };
