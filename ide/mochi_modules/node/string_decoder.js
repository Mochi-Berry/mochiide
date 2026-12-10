// node:string_decoder — keeps incomplete multi-byte sequences between writes.
import { Buffer } from "./buffer.js";

const normEnc = (e) => {
    const s = String(e || "utf8").toLowerCase();
    if (s === "utf-8") return "utf8";
    if (s === "ucs2" || s === "ucs-2" || s === "utf-16le") return "utf16le";
    if (s === "binary") return "latin1";
    if (!Buffer.isEncoding(s)) { const err = new TypeError(`Unknown encoding: ${e}`); err.code = "ERR_UNKNOWN_ENCODING"; throw err; }
    return s;
};

function utf8Need(b) {
    // bytes still needed to complete the trailing sequence of b (0 if complete)
    const n = b.length;
    for (let back = 1; back <= Math.min(3, n); back++) {
        const c = b[n - back];
        if ((c & 0xc0) === 0x80) continue;           // continuation
        const len = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
        return len > back ? back : 0;                  // returns count of bytes belonging to incomplete tail
    }
    return 0;
}

export class StringDecoder {
    constructor(encoding) {
        this.encoding = normEnc(encoding);
        this._tail = Buffer.alloc(0);
    }
    write(buf) {
        if (typeof buf === "string") return buf;
        let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer || buf, buf.byteOffset || 0, buf.byteLength);
        if (this._tail.length) b = Buffer.concat([this._tail, b]);
        let keep = 0;
        if (this.encoding === "utf8") keep = utf8Need(b);
        else if (this.encoding === "utf16le") {
            keep = b.length % 2;
            if (!keep && b.length >= 2) { const hi = b[b.length - 1]; if (hi >= 0xd8 && hi <= 0xdb) keep = 2; }
        } else if (this.encoding === "base64" || this.encoding === "base64url") keep = b.length % 3;
        this._tail = keep ? Buffer.from(b.subarray(b.length - keep)) : Buffer.alloc(0);
        return b.toString(this.encoding, 0, b.length - keep);
    }
    end(buf) {
        let r = buf ? this.write(buf) : "";
        if (this._tail.length) { r += this.encoding === "utf8" ? "�" : this._tail.toString(this.encoding); this._tail = Buffer.alloc(0); }
        return r;
    }
    text(buf, offset) { return this.write(buf.subarray(offset)); }
    get lastNeed() { return this._tail.length ? 1 : 0; }
    get lastTotal() { return this._tail.length; }
}
export default { StringDecoder };
