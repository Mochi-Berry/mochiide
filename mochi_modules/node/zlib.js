// node:zlib for MochiBerry: pure-JS DEFLATE (LZ77 + fixed Huffman), full INFLATE, gzip/zlib/raw
// framing, crc32/adler32, sync + callback + stream APIs. Brotli/zstd are not provided.
import { Buffer } from "./buffer.js";
import { Transform } from "./stream.js";
import { codeError, unsupported } from "./_internal/errors.js";

export const constants = Object.freeze({
    Z_NO_FLUSH: 0, Z_PARTIAL_FLUSH: 1, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4, Z_BLOCK: 5,
    Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5, Z_VERSION_ERROR: -6,
    Z_NO_COMPRESSION: 0, Z_BEST_SPEED: 1, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1,
    Z_FILTERED: 1, Z_HUFFMAN_ONLY: 2, Z_RLE: 3, Z_FIXED: 4, Z_DEFAULT_STRATEGY: 0, ZLIB_VERNUM: 4865,
    DEFLATE: 1, INFLATE: 2, GZIP: 3, GUNZIP: 4, DEFLATERAW: 5, INFLATERAW: 6, UNZIP: 7, BROTLI_DECODE: 8, BROTLI_ENCODE: 9,
    Z_MIN_WINDOWBITS: 8, Z_MAX_WINDOWBITS: 15, Z_DEFAULT_WINDOWBITS: 15, Z_MIN_CHUNK: 64, Z_MAX_CHUNK: Infinity, Z_DEFAULT_CHUNK: 16384,
    Z_MIN_MEMLEVEL: 1, Z_MAX_MEMLEVEL: 9, Z_DEFAULT_MEMLEVEL: 8, Z_MIN_LEVEL: -1, Z_MAX_LEVEL: 9, Z_DEFAULT_LEVEL: -1,
    BROTLI_OPERATION_PROCESS: 0, BROTLI_OPERATION_FLUSH: 1, BROTLI_OPERATION_FINISH: 2, BROTLI_OPERATION_EMIT_METADATA: 3,
    BROTLI_PARAM_MODE: 0, BROTLI_MODE_GENERIC: 0, BROTLI_MODE_TEXT: 1, BROTLI_MODE_FONT: 2, BROTLI_DEFAULT_MODE: 0,
    BROTLI_PARAM_QUALITY: 1, BROTLI_MIN_QUALITY: 0, BROTLI_MAX_QUALITY: 11, BROTLI_DEFAULT_QUALITY: 11,
    BROTLI_PARAM_LGWIN: 2, BROTLI_PARAM_SIZE_HINT: 5,
});
export const codes = { Z_OK: 0, Z_STREAM_END: 1, Z_NEED_DICT: 2, Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5, Z_VERSION_ERROR: -6 };

// ---------------- checksums ----------------
const CRC_TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
export function crc32(data, value = 0) {
    const b = typeof data === "string" ? Buffer.from(data) : data;
    let c = ~value;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
    return ~c >>> 0;
}
function adler32(b) {
    let a = 1, s = 0;
    for (let i = 0; i < b.length;) {
        const end = Math.min(i + 5552, b.length);
        for (; i < end; i++) { a += b[i]; s += a; }
        a %= 65521; s %= 65521;
    }
    return ((s << 16) | a) >>> 0;
}

// ---------------- bit writer ----------------
class BitWriter {
    constructor(cap) { this.buf = new Uint8Array(Math.max(64, cap)); this.pos = 0; this.bit = 0; this.cur = 0; }
    ensure(n) { if (this.pos + n > this.buf.length) { const nb = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n)); nb.set(this.buf); this.buf = nb; } }
    bits(v, n) {
        this.cur |= v << this.bit; this.bit += n;
        while (this.bit >= 8) { this.ensure(1); this.buf[this.pos++] = this.cur & 255; this.cur >>>= 8; this.bit -= 8; }
    }
    rev(code, len) { let r = 0; for (let i = 0; i < len; i++) { r = (r << 1) | (code & 1); code >>>= 1; } this.bits(r, len); }
    align() { if (this.bit > 0) { this.ensure(1); this.buf[this.pos++] = this.cur & 255; this.cur = 0; this.bit = 0; } }
    bytes(b) { this.align(); this.ensure(b.length); this.buf.set(b, this.pos); this.pos += b.length; }
    out() { this.align(); return this.buf.subarray(0, this.pos); }
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const LEN_CODE = new Uint16Array(259), DIST_CODE = new Uint8Array(32769);
for (let c = 0; c < 29; c++) for (let l = LEN_BASE[c]; l < LEN_BASE[c] + (1 << LEN_EXTRA[c]) && l <= 258; l++) LEN_CODE[l] = c;
LEN_CODE[258] = 28;
for (let c = 0; c < 30; c++) for (let d = DIST_BASE[c]; d < DIST_BASE[c] + (1 << DIST_EXTRA[c]) && d <= 32768; d++) DIST_CODE[d] = c;

function fixedLit(w, sym) {
    if (sym < 144) w.rev(0x30 + sym, 8);
    else if (sym < 256) w.rev(0x190 + sym - 144, 9);
    else if (sym < 280) w.rev(sym - 256, 7);
    else w.rev(0xc0 + sym - 280, 8);
}

function deflateRawBytes(src, level) {
    const w = new BitWriter((src.length >> 1) + 64);
    if (level === 0 || src.length === 0) {
        if (src.length === 0) { w.bits(1, 1); w.bits(1, 2); fixedLit(w, 256); return w.out(); }
        for (let i = 0; i < src.length; i += 65535) {
            const n = Math.min(65535, src.length - i);
            w.bits(i + n >= src.length ? 1 : 0, 1); w.bits(0, 2); w.align();
            w.bytes(new Uint8Array([n & 255, n >> 8, ~n & 255, (~n >> 8) & 255]));
            w.bytes(src.subarray(i, i + n));
        }
        return w.out();
    }
    const maxChain = level >= 9 ? 256 : level >= 6 ? 32 : 8;
    const HBITS = 15, HSIZE = 1 << HBITS, WMASK = 32767;
    const head = new Int32Array(HSIZE).fill(-1), prev = new Int32Array(32768);
    const hash = (i) => (((src[i] << 10) ^ (src[i + 1] << 5) ^ src[i + 2]) & (HSIZE - 1));
    w.bits(1, 1); w.bits(1, 2);   // single final block, fixed Huffman
    const n = src.length;
    let i = 0;
    const insert = (p) => { if (p + 2 < n) { const h = hash(p); prev[p & WMASK] = head[h]; head[h] = p; } };
    while (i < n) {
        let bestLen = 0, bestDist = 0;
        if (i + 2 < n) {
            let cand = head[hash(i)], chain = maxChain;
            const maxLen = Math.min(258, n - i);
            while (cand >= 0 && i - cand <= 32768 && chain-- > 0) {
                if (src[cand + bestLen] === src[i + bestLen] && src[cand] === src[i]) {
                    let l = 0;
                    while (l < maxLen && src[cand + l] === src[i + l]) l++;
                    if (l > bestLen) { bestLen = l; bestDist = i - cand; if (l === maxLen) break; }
                }
                const p = prev[cand & WMASK];
                if (p >= cand) break;
                cand = p;
            }
        }
        if (bestLen >= 3) {
            const lc = LEN_CODE[bestLen];
            fixedLit(w, 257 + lc);
            if (LEN_EXTRA[lc]) w.bits(bestLen - LEN_BASE[lc], LEN_EXTRA[lc]);
            const dc = DIST_CODE[bestDist];
            w.rev(dc, 5);
            if (DIST_EXTRA[dc]) w.bits(bestDist - DIST_BASE[dc], DIST_EXTRA[dc]);
            for (let k = 0; k < bestLen; k++) insert(i + k);
            i += bestLen;
        } else {
            fixedLit(w, src[i]);
            insert(i);
            i++;
        }
    }
    fixedLit(w, 256);
    return w.out();
}

// ---------------- inflate ----------------
function buildHuff(lengths) {
    let max = 0;
    for (const l of lengths) if (l > max) max = l;
    const count = new Uint16Array(max + 1);
    for (const l of lengths) if (l) count[l]++;
    const next = new Uint16Array(max + 2);
    let code = 0;
    for (let b = 1; b <= max; b++) { code = (code + count[b - 1]) << 1; next[b] = code; }
    const map = new Map();   // key: (len << 16) | code -> symbol
    for (let s = 0; s < lengths.length; s++) { const l = lengths[s]; if (l) map.set((l << 16) | next[l]++, s); }
    return { map, max };
}
const FIXED_LIT = (() => { const l = new Uint8Array(288); l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288); return buildHuff(l); })();
const FIXED_DIST = buildHuff(new Uint8Array(30).fill(5));
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function dataError(msg) { const e = new Error(msg); e.code = "Z_DATA_ERROR"; e.errno = -3; return e; }

function inflateRawBytes(src, startPos = 0) {
    let pos = startPos, bitBuf = 0, bitCnt = 0;
    let out = new Uint8Array(Math.max(1024, src.length * 4)), op = 0;
    const need = (n) => { if (op + n > out.length) { const nb = new Uint8Array(Math.max(out.length * 2, op + n)); nb.set(out.subarray(0, op)); out = nb; } };
    const bits = (n) => {
        while (bitCnt < n) { if (pos >= src.length) throw dataError("unexpected end of file"); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
        const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v;
    };
    const decode = (h) => {
        let code = 0;
        for (let len = 1; len <= h.max; len++) {
            code = (code << 1) | bits(1);
            const s = h.map.get((len << 16) | code);
            if (s !== undefined) return s;
        }
        throw dataError("invalid code");
    };
    let final = 0;
    do {
        final = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitBuf = 0; bitCnt = 0;
            if (pos + 4 > src.length) throw dataError("unexpected end of file");
            const len = src[pos] | (src[pos + 1] << 8);
            pos += 4;
            if (pos + len > src.length) throw dataError("unexpected end of file");
            need(len); out.set(src.subarray(pos, pos + len), op); op += len; pos += len;
        } else if (type === 1 || type === 2) {
            let lit = FIXED_LIT, dist = FIXED_DIST;
            if (type === 2) {
                const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
                const cl = new Uint8Array(19);
                for (let k = 0; k < hclen; k++) cl[CL_ORDER[k]] = bits(3);
                const clh = buildHuff(cl);
                const lens = new Uint8Array(hlit + hdist);
                for (let k = 0; k < hlit + hdist;) {
                    const s = decode(clh);
                    if (s < 16) lens[k++] = s;
                    else if (s === 16) { if (!k) throw dataError("invalid bit length repeat"); const p = lens[k - 1]; let r = 3 + bits(2); while (r--) lens[k++] = p; }
                    else if (s === 17) { let r = 3 + bits(3); while (r--) lens[k++] = 0; }
                    else { let r = 11 + bits(7); while (r--) lens[k++] = 0; }
                }
                lit = buildHuff(lens.subarray(0, hlit));
                dist = buildHuff(lens.subarray(hlit));
            }
            for (;;) {
                const s = decode(lit);
                if (s < 256) { need(1); out[op++] = s; }
                else if (s === 256) break;
                else {
                    const lc = s - 257;
                    if (lc >= 29) throw dataError("invalid literal/length code");
                    const len = LEN_BASE[lc] + (LEN_EXTRA[lc] ? bits(LEN_EXTRA[lc]) : 0);
                    const dc = decode(dist);
                    if (dc >= 30) throw dataError("invalid distance code");
                    const d = DIST_BASE[dc] + (DIST_EXTRA[dc] ? bits(DIST_EXTRA[dc]) : 0);
                    if (d > op) throw dataError("invalid distance too far back");
                    need(len);
                    for (let k = 0; k < len; k++) { out[op] = out[op - d]; op++; }
                }
            }
        } else throw dataError("invalid block type");
    } while (!final);
    return { data: out.subarray(0, op), end: pos };
}

// ---------------- framing ----------------
const asBytes = (b) => (typeof b === "string" ? Buffer.from(b) : b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : b instanceof ArrayBuffer ? new Uint8Array(b) : (() => { throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "buffer" argument must be of type string or an instance of Buffer, TypedArray, DataView, or ArrayBuffer.'); })());
const lvl = (o) => { const l = o && o.level !== undefined ? o.level : -1; return l < 0 ? 6 : l; };

function gzipBytes(src, opts) {
    const body = deflateRawBytes(src, lvl(opts));
    const out = new Uint8Array(10 + body.length + 8);
    out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, lvl(opts) === 9 ? 2 : lvl(opts) === 1 ? 4 : 0, 3]);
    out.set(body, 10);
    const c = crc32(src), n = src.length >>> 0, p = 10 + body.length;
    out[p] = c & 255; out[p + 1] = (c >>> 8) & 255; out[p + 2] = (c >>> 16) & 255; out[p + 3] = c >>> 24;
    out[p + 4] = n & 255; out[p + 5] = (n >>> 8) & 255; out[p + 6] = (n >>> 16) & 255; out[p + 7] = n >>> 24;
    return out;
}
function zlibBytes(src, opts) {
    const body = deflateRawBytes(src, lvl(opts));
    const out = new Uint8Array(2 + body.length + 4);
    out[0] = 0x78; out[1] = 0x9c;
    out.set(body, 2);
    const a = adler32(src), p = 2 + body.length;
    out[p] = a >>> 24; out[p + 1] = (a >>> 16) & 255; out[p + 2] = (a >>> 8) & 255; out[p + 3] = a & 255;
    return out;
}
function gunzipBytes(src) {
    const parts = [];
    let pos = 0;
    while (pos < src.length) {
        if (src[pos] !== 0x1f || src[pos + 1] !== 0x8b) { if (parts.length) break; throw dataError("incorrect header check"); }
        const flg = src[pos + 3];
        let p = pos + 10;
        if (flg & 4) p += 2 + (src[p] | (src[p + 1] << 8));
        if (flg & 8) { while (src[p]) p++; p++; }
        if (flg & 16) { while (src[p]) p++; p++; }
        if (flg & 2) p += 2;
        const r = inflateRawBytes(src, p);
        parts.push(r.data);
        pos = r.end + 8;
        if (pos > src.length) throw dataError("unexpected end of file");
    }
    if (parts.length === 1) return parts[0];
    const total = parts.reduce((a, b) => a + b.length, 0), out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}
function inflateZlibBytes(src) {
    if (src.length < 2 || (src[0] & 0x0f) !== 8 || ((src[0] << 8) | src[1]) % 31) throw dataError("incorrect header check");
    return inflateRawBytes(src, src[1] & 0x20 ? 6 : 2).data;
}
function unzipBytes(src) { return src[0] === 0x1f && src[1] === 0x8b ? gunzipBytes(src) : inflateZlibBytes(src); }

const ENGINES = {
    deflate: zlibBytes, inflate: inflateZlibBytes, gzip: gzipBytes, gunzip: gunzipBytes,
    deflateRaw: (b, o) => deflateRawBytes(b, lvl(o)), inflateRaw: (b) => inflateRawBytes(b).data, unzip: unzipBytes,
};
const wrapOut = (u8, opts) => { const b = Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength); return opts && opts.info ? { buffer: b, engine: null } : b; };

function syncFn(name) { return (buf, opts) => wrapOut(ENGINES[name](asBytes(buf), opts), opts); }
function cbFn(name) {
    return (buf, opts, cb) => {
        if (typeof opts === "function") { cb = opts; opts = {}; }
        let r, err = null;
        try { r = wrapOut(ENGINES[name](asBytes(buf), opts), opts); } catch (e) { err = e; }
        queueMicrotask(() => cb(err, r));
    };
}
export const deflateSync = syncFn("deflate"), inflateSync = syncFn("inflate"), gzipSync = syncFn("gzip"), gunzipSync = syncFn("gunzip");
export const deflateRawSync = syncFn("deflateRaw"), inflateRawSync = syncFn("inflateRaw"), unzipSync = syncFn("unzip");
export const deflate = cbFn("deflate"), inflate = cbFn("inflate"), gzip = cbFn("gzip"), gunzip = cbFn("gunzip");
export const deflateRaw = cbFn("deflateRaw"), inflateRaw = cbFn("inflateRaw"), unzip = cbFn("unzip");

// ---------------- streams (buffer until end) ----------------
function ZStream(kind, opts) {
    Transform.call(this, opts);
    this._kind = kind; this._opts = opts || {}; this._chunks = []; this.bytesWritten = 0;
}
Object.setPrototypeOf(ZStream.prototype, Transform.prototype);
ZStream.prototype._transform = function (chunk, enc, cb) { const b = asBytes(typeof chunk === "string" ? Buffer.from(chunk, enc) : chunk); this._chunks.push(b); this.bytesWritten += b.length; cb(); };
ZStream.prototype._flush = function (cb) {
    try {
        const all = Buffer.concat(this._chunks);
        this._chunks = [];
        const out = ENGINES[this._kind](all, this._opts);
        if (out.length) this.push(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
        cb();
    } catch (e) { cb(e); }
};
ZStream.prototype.flush = function (kind, cb) { if (typeof kind === "function") cb = kind; if (cb) queueMicrotask(cb); };
ZStream.prototype.params = function (level, strategy, cb) { this._opts.level = level; if (cb) queueMicrotask(cb); };
ZStream.prototype.reset = function () { this._chunks = []; };
ZStream.prototype.close = function (cb) { if (cb) this.once("close", cb); this.destroy(); };

const makeClass = (kind) => {
    const C = function (opts) { if (!(this instanceof C)) return new C(opts); ZStream.call(this, kind, opts); };
    Object.setPrototypeOf(C.prototype, ZStream.prototype);
    Object.defineProperty(C, "name", { value: kind[0].toUpperCase() + kind.slice(1) });
    return C;
};
export const Deflate = makeClass("deflate"), Inflate = makeClass("inflate"), Gzip = makeClass("gzip"), Gunzip = makeClass("gunzip");
export const DeflateRaw = makeClass("deflateRaw"), InflateRaw = makeClass("inflateRaw"), Unzip = makeClass("unzip");
export const createDeflate = (o) => new Deflate(o), createInflate = (o) => new Inflate(o), createGzip = (o) => new Gzip(o), createGunzip = (o) => new Gunzip(o);
export const createDeflateRaw = (o) => new DeflateRaw(o), createInflateRaw = (o) => new InflateRaw(o), createUnzip = (o) => new Unzip(o);

const noBrotli = (n) => () => { throw unsupported(`zlib.${n}`, "Brotli is not available in MochiBerry's zlib"); };
export const brotliCompressSync = noBrotli("brotliCompressSync"), brotliDecompressSync = noBrotli("brotliDecompressSync");
export const brotliCompress = (b, o, cb) => { if (typeof o === "function") cb = o; queueMicrotask(() => { try { noBrotli("brotliCompress")(); } catch (e) { cb(e); } }); };
export const brotliDecompress = (b, o, cb) => { if (typeof o === "function") cb = o; queueMicrotask(() => { try { noBrotli("brotliDecompress")(); } catch (e) { cb(e); } }); };
export const createBrotliCompress = noBrotli("createBrotliCompress"), createBrotliDecompress = noBrotli("createBrotliDecompress");
export const BrotliCompress = createBrotliCompress, BrotliDecompress = createBrotliDecompress;
export const zstdCompressSync = noBrotli("zstdCompressSync"), zstdDecompressSync = noBrotli("zstdDecompressSync");

export default {
    constants, codes, crc32, deflateSync, inflateSync, gzipSync, gunzipSync, deflateRawSync, inflateRawSync, unzipSync,
    deflate, inflate, gzip, gunzip, deflateRaw, inflateRaw, unzip, Deflate, Inflate, Gzip, Gunzip, DeflateRaw, InflateRaw,
    Unzip, createDeflate, createInflate, createGzip, createGunzip, createDeflateRaw, createInflateRaw, createUnzip,
    brotliCompressSync, brotliDecompressSync, brotliCompress, brotliDecompress, createBrotliCompress, createBrotliDecompress,
    BrotliCompress, BrotliDecompress, zstdCompressSync, zstdDecompressSync,
};
