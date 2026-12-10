// node:crypto for MochiBerry: incremental pure-JS digests (md4/md5/sha1/sha2), HMAC, PBKDF2,
// secure random from the OS. Ciphers/signatures are not provided (named error).
import * as os from "mbjs:os";
import { Buffer } from "./buffer.js";
import { Transform } from "./stream.js";
import { codeError, unsupported } from "./_internal/errors.js";

// ---------------- random ----------------
let urandomFd = -2;
function fillRandom(u8) {
    if (urandomFd === -2) urandomFd = os.platform === "win32" ? -1 : os.open("/dev/urandom", os.O_RDONLY);
    if (urandomFd >= 0) {
        let off = 0;
        while (off < u8.length) {
            const n = os.read(urandomFd, u8.buffer, u8.byteOffset + off, u8.length - off);
            if (n <= 0) break;
            off += n;
        }
        if (off === u8.length) return u8;
    }
    // fallback (no /dev/urandom): xorshift seeded from the clock — not cryptographic
    let s = (Date.now() ^ (os.now() * 1000)) >>> 0 || 0x9e3779b9;
    for (let i = 0; i < u8.length; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; u8[i] = (s ^ (Math.random() * 256)) & 255; }
    return u8;
}

export function randomBytes(size, cb) {
    const b = fillRandom(Buffer.alloc(size >>> 0));
    if (typeof cb === "function") { queueMicrotask(() => cb(null, b)); return; }
    return b;
}
export const pseudoRandomBytes = randomBytes;
export function randomFillSync(buf, offset = 0, size) {
    const u8 = new Uint8Array(buf.buffer || buf, (buf.byteOffset || 0) + offset, size ?? (buf.byteLength - offset));
    fillRandom(u8);
    return buf;
}
export function randomFill(buf, offset, size, cb) {
    if (typeof offset === "function") { cb = offset; offset = 0; size = undefined; }
    else if (typeof size === "function") { cb = size; size = undefined; }
    randomFillSync(buf, offset, size);
    queueMicrotask(() => cb(null, buf));
}
export function getRandomValues(arr) {
    if (arr.byteLength > 65536) { const e = new Error("The ArrayBufferView's byte length exceeds the number of bytes of entropy available via this API (65536)"); e.name = "QuotaExceededError"; throw e; }
    fillRandom(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
    return arr;
}
export function randomUUID() {
    const b = fillRandom(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export function randomInt(min, max, cb) {
    if (max === undefined || typeof max === "function") { cb = max; max = min; min = 0; }
    const range = max - min;
    if (!(range > 0)) throw codeError(RangeError, "ERR_OUT_OF_RANGE", `The value of "max" is out of range. It must be greater than the value of "min" (${min}). Received ${max}`);
    const b = fillRandom(new Uint8Array(6));
    const r = (b[0] * 2 ** 40 + b[1] * 2 ** 32 + b[2] * 2 ** 24 + b[3] * 2 ** 16 + b[4] * 256 + b[5]) / 2 ** 48;
    const v = min + Math.floor(r * range);
    if (typeof cb === "function") { queueMicrotask(() => cb(null, v)); return; }
    return v;
}

// ---------------- digests ----------------
function toBytes(data, enc) {
    if (typeof data === "string") return Buffer.from(data, enc || "utf8");
    if (data instanceof Uint8Array) return data;
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView.');
}

// Merkle–Damgård engine: subclasses implement compress(words/bytes at offset)
class MD {
    constructor(blockSize, lenBytes, bigEndian) {
        this.blockSize = blockSize; this.lenBytes = lenBytes; this.be = bigEndian;
        this.buf = new Uint8Array(blockSize); this.bufLen = 0; this.total = 0;
    }
    update(bytes) {
        let i = 0;
        const n = bytes.length;
        this.total += n;
        if (this.bufLen) {
            const take = Math.min(n, this.blockSize - this.bufLen);
            this.buf.set(bytes.subarray(0, take), this.bufLen);
            this.bufLen += take; i = take;
            if (this.bufLen === this.blockSize) { this.compress(this.buf, 0); this.bufLen = 0; }
        }
        for (; i + this.blockSize <= n; i += this.blockSize) this.compress(bytes, i);
        if (i < n) { this.buf.set(bytes.subarray(i), 0); this.bufLen = n - i; }
    }
    finish() {
        const bits = this.total * 8;
        const padLen = (this.blockSize - ((this.bufLen + 1 + this.lenBytes) % this.blockSize)) % this.blockSize + 1 + this.lenBytes;
        const p = new Uint8Array(padLen);
        p[0] = 0x80;
        const hi = Math.floor(bits / 2 ** 32), lo = bits >>> 0;
        if (this.be) {
            p[padLen - 8] = hi >>> 24; p[padLen - 7] = (hi >>> 16) & 255; p[padLen - 6] = (hi >>> 8) & 255; p[padLen - 5] = hi & 255;
            p[padLen - 4] = lo >>> 24; p[padLen - 3] = (lo >>> 16) & 255; p[padLen - 2] = (lo >>> 8) & 255; p[padLen - 1] = lo & 255;
        } else {
            p[padLen - 8] = lo & 255; p[padLen - 7] = (lo >>> 8) & 255; p[padLen - 6] = (lo >>> 16) & 255; p[padLen - 5] = lo >>> 24;
            p[padLen - 4] = hi & 255; p[padLen - 3] = (hi >>> 8) & 255; p[padLen - 2] = (hi >>> 16) & 255; p[padLen - 1] = hi >>> 24;
        }
        const t = this.total;
        this.update(p);
        this.total = t;
        return this.digestBytes();
    }
    words(out, le) {
        const r = new Uint8Array(out.length * 4);
        for (let i = 0; i < out.length; i++) {
            const w = out[i];
            if (le) { r[i * 4] = w & 255; r[i * 4 + 1] = (w >>> 8) & 255; r[i * 4 + 2] = (w >>> 16) & 255; r[i * 4 + 3] = w >>> 24; }
            else { r[i * 4] = w >>> 24; r[i * 4 + 1] = (w >>> 16) & 255; r[i * 4 + 2] = (w >>> 8) & 255; r[i * 4 + 3] = w & 255; }
        }
        return r;
    }
}

const rotl = (x, n) => (x << n) | (x >>> (32 - n));

class MD4 extends MD {
    constructor() { super(64, 8, false); this.h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]; this.x = new Int32Array(16); }
    compress(b, o) {
        const x = this.x;
        for (let i = 0; i < 16; i++) x[i] = b[o + i * 4] | (b[o + i * 4 + 1] << 8) | (b[o + i * 4 + 2] << 16) | (b[o + i * 4 + 3] << 24);
        let [a, bb, c, d] = this.h;
        const F = (x, y, z) => (x & y) | (~x & z), G = (x, y, z) => (x & y) | (x & z) | (y & z), H = (x, y, z) => x ^ y ^ z;
        for (const i of [0, 4, 8, 12]) {
            a = rotl((a + F(bb, c, d) + x[i]) | 0, 3); d = rotl((d + F(a, bb, c) + x[i + 1]) | 0, 7);
            c = rotl((c + F(d, a, bb) + x[i + 2]) | 0, 11); bb = rotl((bb + F(c, d, a) + x[i + 3]) | 0, 19);
        }
        for (const i of [0, 1, 2, 3]) {
            a = rotl((a + G(bb, c, d) + x[i] + 0x5a827999) | 0, 3); d = rotl((d + G(a, bb, c) + x[i + 4] + 0x5a827999) | 0, 5);
            c = rotl((c + G(d, a, bb) + x[i + 8] + 0x5a827999) | 0, 9); bb = rotl((bb + G(c, d, a) + x[i + 12] + 0x5a827999) | 0, 13);
        }
        for (const i of [0, 2, 1, 3]) {
            a = rotl((a + H(bb, c, d) + x[i] + 0x6ed9eba1) | 0, 3); d = rotl((d + H(a, bb, c) + x[i + 8] + 0x6ed9eba1) | 0, 9);
            c = rotl((c + H(d, a, bb) + x[i + 4] + 0x6ed9eba1) | 0, 11); bb = rotl((bb + H(c, d, a) + x[i + 12] + 0x6ed9eba1) | 0, 15);
        }
        this.h[0] = (this.h[0] + a) | 0; this.h[1] = (this.h[1] + bb) | 0; this.h[2] = (this.h[2] + c) | 0; this.h[3] = (this.h[3] + d) | 0;
    }
    digestBytes() { return this.words(this.h, true); }
}

const MD5_K = new Int32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
class MD5 extends MD {
    constructor() { super(64, 8, false); this.h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476]; this.x = new Int32Array(16); }
    compress(b, o) {
        const x = this.x;
        for (let i = 0; i < 16; i++) x[i] = b[o + i * 4] | (b[o + i * 4 + 1] << 8) | (b[o + i * 4 + 2] << 16) | (b[o + i * 4 + 3] << 24);
        let [a, bb, c, d] = this.h;
        for (let i = 0; i < 64; i++) {
            let f, g;
            if (i < 16) { f = (bb & c) | (~bb & d); g = i; }
            else if (i < 32) { f = (d & bb) | (~d & c); g = (5 * i + 1) & 15; }
            else if (i < 48) { f = bb ^ c ^ d; g = (3 * i + 5) & 15; }
            else { f = c ^ (bb | ~d); g = (7 * i) & 15; }
            const tmp = d; d = c; c = bb;
            bb = (bb + rotl((a + f + MD5_K[i] + x[g]) | 0, MD5_S[i])) | 0;
            a = tmp;
        }
        this.h[0] = (this.h[0] + a) | 0; this.h[1] = (this.h[1] + bb) | 0; this.h[2] = (this.h[2] + c) | 0; this.h[3] = (this.h[3] + d) | 0;
    }
    digestBytes() { return this.words(this.h, true); }
}

class SHA1 extends MD {
    constructor() { super(64, 8, true); this.h = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476, 0xc3d2e1f0 | 0]; this.w = new Int32Array(80); }
    compress(b, o) {
        const w = this.w;
        for (let i = 0; i < 16; i++) w[i] = (b[o + i * 4] << 24) | (b[o + i * 4 + 1] << 16) | (b[o + i * 4 + 2] << 8) | b[o + i * 4 + 3];
        for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        let [a, bb, c, d, e] = this.h;
        for (let i = 0; i < 80; i++) {
            let f, k;
            if (i < 20) { f = (bb & c) | (~bb & d); k = 0x5a827999; }
            else if (i < 40) { f = bb ^ c ^ d; k = 0x6ed9eba1; }
            else if (i < 60) { f = (bb & c) | (bb & d) | (c & d); k = 0x8f1bbcdc | 0; }
            else { f = bb ^ c ^ d; k = 0xca62c1d6 | 0; }
            const t = (rotl(a, 5) + f + e + k + w[i]) | 0;
            e = d; d = c; c = rotl(bb, 30); bb = a; a = t;
        }
        const h = this.h;
        h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0;
    }
    digestBytes() { return this.words(this.h, false); }
}

const K256 = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
class SHA256 extends MD {
    constructor(is224) {
        super(64, 8, true);
        this.is224 = is224;
        this.h = new Int32Array(is224
            ? [0xc1059ed8, 0x367cd507, 0x3070dd17, 0xf70e5939, 0xffc00b31, 0x68581511, 0x64f98fa7, 0xbefa4fa4]
            : [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
        this.w = new Int32Array(64);
    }
    compress(b, o) {
        const w = this.w, h = this.h;
        for (let i = 0; i < 16; i++) w[i] = (b[o + i * 4] << 24) | (b[o + i * 4 + 1] << 16) | (b[o + i * 4 + 2] << 8) | b[o + i * 4 + 3];
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15], y = w[i - 2];
            const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
            const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
        }
        let a = h[0], bb = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const t1 = (hh + S1 + ch + K256[i] + w[i]) | 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & bb) ^ (a & c) ^ (bb & c);
            const t2 = (S0 + maj) | 0;
            hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
        }
        h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
        h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    digestBytes() { const r = this.words(Array.from(this.h), false); return this.is224 ? r.subarray(0, 28) : r; }
}

// SHA-512 with (hi, lo) 32-bit pairs
const K512 = [
    "428a2f98d728ae22", "7137449123ef65cd", "b5c0fbcfec4d3b2f", "e9b5dba58189dbbc", "3956c25bf348b538", "59f111f1b605d019", "923f82a4af194f9b", "ab1c5ed5da6d8118",
    "d807aa98a3030242", "12835b0145706fbe", "243185be4ee4b28c", "550c7dc3d5ffb4e2", "72be5d74f27b896f", "80deb1fe3b1696b1", "9bdc06a725c71235", "c19bf174cf692694",
    "e49b69c19ef14ad2", "efbe4786384f25e3", "0fc19dc68b8cd5b5", "240ca1cc77ac9c65", "2de92c6f592b0275", "4a7484aa6ea6e483", "5cb0a9dcbd41fbd4", "76f988da831153b5",
    "983e5152ee66dfab", "a831c66d2db43210", "b00327c898fb213f", "bf597fc7beef0ee4", "c6e00bf33da88fc2", "d5a79147930aa725", "06ca6351e003826f", "142929670a0e6e70",
    "27b70a8546d22ffc", "2e1b21385c26c926", "4d2c6dfc5ac42aed", "53380d139d95b3df", "650a73548baf63de", "766a0abb3c77b2a8", "81c2c92e47edaee6", "92722c851482353b",
    "a2bfe8a14cf10364", "a81a664bbc423001", "c24b8b70d0f89791", "c76c51a30654be30", "d192e819d6ef5218", "d69906245565a910", "f40e35855771202a", "106aa07032bbd1b8",
    "19a4c116b8d2d0c8", "1e376c085141ab53", "2748774cdf8eeb99", "34b0bcb5e19b48a8", "391c0cb3c5c95a63", "4ed8aa4ae3418acb", "5b9cca4f7763e373", "682e6ff3d6b2b8a3",
    "748f82ee5defb2fc", "78a5636f43172f60", "84c87814a1f0ab72", "8cc702081a6439ec", "90befffa23631e28", "a4506cebde82bde9", "bef9a3f7b2c67915", "c67178f2e372532b",
    "ca273eceea26619c", "d186b8c721c0c207", "eada7dd6cde0eb1e", "f57d4f7fee6ed178", "06f067aa72176fba", "0a637dc5a2c898a6", "113f9804bef90dae", "1b710b35131c471b",
    "28db77f523047d84", "32caab7b40c72493", "3c9ebe0a15c9bebc", "431d67c49c100d4c", "4cc5d4becb3e42b6", "597f299cfc657e2a", "5fcb6fab3ad6faec", "6c44198c4a475817",
];
const K512H = new Int32Array(80), K512L = new Int32Array(80);
K512.forEach((s, i) => { K512H[i] = parseInt(s.slice(0, 8), 16) | 0; K512L[i] = parseInt(s.slice(8), 16) | 0; });

class SHA512 extends MD {
    constructor(is384) {
        super(128, 16, true);
        this.is384 = is384;
        const iv = is384
            ? ["cbbb9d5dc1059ed8", "629a292a367cd507", "9159015a3070dd17", "152fecd8f70e5939", "67332667ffc00b31", "8eb44a8768581511", "db0c2e0d64f98fa7", "47b5481dbefa4fa4"]
            : ["6a09e667f3bcc908", "bb67ae8584caa73b", "3c6ef372fe94f82b", "a54ff53a5f1d36f1", "510e527fade682d1", "9b05688c2b3e6c1f", "1f83d9abfb41bd6b", "5be0cd19137e2179"];
        this.hh = new Int32Array(8); this.hl = new Int32Array(8);
        iv.forEach((s, i) => { this.hh[i] = parseInt(s.slice(0, 8), 16) | 0; this.hl[i] = parseInt(s.slice(8), 16) | 0; });
        this.wh = new Int32Array(80); this.wl = new Int32Array(80);
    }
    compress(b, o) {
        const wh = this.wh, wl = this.wl;
        for (let i = 0; i < 16; i++) {
            const j = o + i * 8;
            wh[i] = (b[j] << 24) | (b[j + 1] << 16) | (b[j + 2] << 8) | b[j + 3];
            wl[i] = (b[j + 4] << 24) | (b[j + 5] << 16) | (b[j + 6] << 8) | b[j + 7];
        }
        for (let i = 16; i < 80; i++) {
            let xh = wh[i - 15], xl = wl[i - 15];
            const s0h = ((xh >>> 1) | (xl << 31)) ^ ((xh >>> 8) | (xl << 24)) ^ (xh >>> 7);
            const s0l = ((xl >>> 1) | (xh << 31)) ^ ((xl >>> 8) | (xh << 24)) ^ ((xl >>> 7) | (xh << 25));
            xh = wh[i - 2]; xl = wl[i - 2];
            const s1h = ((xh >>> 19) | (xl << 13)) ^ ((xl >>> 29) | (xh << 3)) ^ (xh >>> 6);
            const s1l = ((xl >>> 19) | (xh << 13)) ^ ((xh >>> 29) | (xl << 3)) ^ ((xl >>> 6) | (xh << 26));
            let l = (wl[i - 16] >>> 0) + (s0l >>> 0) + (wl[i - 7] >>> 0) + (s1l >>> 0);
            wh[i] = (wh[i - 16] + s0h + wh[i - 7] + s1h + Math.floor(l / 4294967296)) | 0;
            wl[i] = l | 0;
        }
        let ah = this.hh[0], al = this.hl[0], bh = this.hh[1], bl = this.hl[1], ch = this.hh[2], cl = this.hl[2], dh = this.hh[3], dl = this.hl[3];
        let eh = this.hh[4], el = this.hl[4], fh = this.hh[5], fl = this.hl[5], gh = this.hh[6], gl = this.hl[6], hh = this.hh[7], hl = this.hl[7];
        for (let i = 0; i < 80; i++) {
            const S1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
            const S1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
            const chh = (eh & fh) ^ (~eh & gh), chl = (el & fl) ^ (~el & gl);
            let l = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K512L[i] >>> 0) + (this.wl[i] >>> 0);
            const t1h = (hh + S1h + chh + K512H[i] + this.wh[i] + Math.floor(l / 4294967296)) | 0, t1l = l | 0;
            const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
            const S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
            const mh = (ah & bh) ^ (ah & ch) ^ (bh & ch), ml = (al & bl) ^ (al & cl) ^ (bl & cl);
            l = (S0l >>> 0) + (ml >>> 0);
            const t2h = (S0h + mh + Math.floor(l / 4294967296)) | 0, t2l = l | 0;
            hh = gh; hl = gl; gh = fh; gl = fl; fh = eh; fl = el;
            l = (dl >>> 0) + (t1l >>> 0); eh = (dh + t1h + Math.floor(l / 4294967296)) | 0; el = l | 0;
            dh = ch; dl = cl; ch = bh; cl = bl; bh = ah; bl = al;
            l = (t1l >>> 0) + (t2l >>> 0); ah = (t1h + t2h + Math.floor(l / 4294967296)) | 0; al = l | 0;
        }
        const add = (i, h, lo) => { const l = (this.hl[i] >>> 0) + (lo >>> 0); this.hh[i] = (this.hh[i] + h + Math.floor(l / 4294967296)) | 0; this.hl[i] = l | 0; };
        add(0, ah, al); add(1, bh, bl); add(2, ch, cl); add(3, dh, dl); add(4, eh, el); add(5, fh, fl); add(6, gh, gl); add(7, hh, hl);
    }
    digestBytes() {
        const words = [];
        for (let i = 0; i < 8; i++) words.push(this.hh[i], this.hl[i]);
        const r = this.words(words, false);
        return this.is384 ? r.subarray(0, 48) : r;
    }
}

const ALGOS = {
    md4: () => new MD4(), md5: () => new MD5(), sha1: () => new SHA1(), "sha-1": () => new SHA1(),
    sha224: () => new SHA256(true), "sha-224": () => new SHA256(true), sha256: () => new SHA256(false), "sha-256": () => new SHA256(false),
    sha384: () => new SHA512(true), "sha-384": () => new SHA512(true), sha512: () => new SHA512(false), "sha-512": () => new SHA512(false),
    rsa_sha256: () => new SHA256(false), "rsa-sha256": () => new SHA256(false),
};
const BLOCK = { md4: 64, md5: 64, sha1: 64, sha224: 64, sha256: 64, sha384: 128, sha512: 128 };
const normAlg = (a) => String(a).toLowerCase().replace(/^rsa[-_]/, "").replace(/^sha-/, "sha");

function newEngine(algorithm) {
    const f = ALGOS[String(algorithm).toLowerCase()];
    if (!f) { const e = new Error("Digest method not supported"); e.code = "ERR_OSSL_EVP_UNSUPPORTED"; throw e; }
    return f();
}

function output(bytes, enc) {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return enc && enc !== "buffer" ? b.toString(enc) : b;
}

export class Hash extends Transform {
    constructor(algorithm, options) {
        super(options);
        this._alg = algorithm;
        this._engine = newEngine(algorithm);
        this._done = false;
    }
    update(data, enc) {
        if (this._done) throw codeError(Error, "ERR_CRYPTO_HASH_FINALIZED", "Digest already called");
        this._engine.update(toBytes(data, enc));
        return this;
    }
    digest(enc) {
        if (this._done) throw codeError(Error, "ERR_CRYPTO_HASH_FINALIZED", "Digest already called");
        this._done = true;
        return output(this._engine.finish(), enc);
    }
    copy() {
        const h = new Hash(this._alg);
        const src = this._engine, dst = h._engine;
        for (const k of Object.keys(src)) { const v = src[k]; dst[k] = ArrayBuffer.isView(v) ? v.slice() : Array.isArray(v) ? v.slice() : v; }
        return h;
    }
    _transform(chunk, enc, cb) { this.update(chunk, enc); cb(); }
    _flush(cb) { this.push(this.digest()); cb(); }
}

export class Hmac extends Transform {
    constructor(algorithm, key, options) {
        super(options);
        const alg = normAlg(algorithm);
        const bs = BLOCK[alg];
        if (!bs) { const e = new Error("Invalid digest: " + algorithm); e.code = "ERR_CRYPTO_INVALID_DIGEST"; throw e; }
        let k = key && key._keyBytes ? key._keyBytes : toBytes(key);
        if (k.length > bs) { const e = newEngine(alg); e.update(k); k = e.finish(); }
        const ipad = new Uint8Array(bs), opad = new Uint8Array(bs);
        for (let i = 0; i < bs; i++) { const b = k[i] || 0; ipad[i] = b ^ 0x36; opad[i] = b ^ 0x5c; }
        this._inner = newEngine(alg);
        this._inner.update(ipad);
        this._outerPad = opad;
        this._alg = alg;
        this._done = false;
    }
    update(data, enc) { this._inner.update(toBytes(data, enc)); return this; }
    digest(enc) {
        if (this._done) return output(new Uint8Array(0), enc);
        this._done = true;
        const inner = this._inner.finish();
        const outer = newEngine(this._alg);
        outer.update(this._outerPad);
        outer.update(inner);
        return output(outer.finish(), enc);
    }
    _transform(chunk, enc, cb) { this.update(chunk, enc); cb(); }
    _flush(cb) { this.push(this.digest()); cb(); }
}

export function createHash(algorithm, options) { return new Hash(algorithm, options); }
export function createHmac(algorithm, key, options) { return new Hmac(algorithm, key, options); }
export function hash(algorithm, data, outputEncoding = "hex") { return createHash(algorithm).update(data).digest(outputEncoding); }
export function getHashes() { return ["md4", "md5", "sha1", "sha224", "sha256", "sha384", "sha512", "RSA-SHA256"]; }
export function getCiphers() { return []; }
export function getCurves() { return []; }

export function pbkdf2Sync(password, salt, iterations, keylen, digest) {
    const alg = normAlg(digest || "sha1");
    const pw = toBytes(password), sl = toBytes(salt);
    const hlen = createHash(alg).digest().length;
    const out = Buffer.alloc(keylen);
    const blocks = Math.ceil(keylen / hlen);
    for (let i = 1; i <= blocks; i++) {
        const ib = new Uint8Array(4);
        ib[0] = i >>> 24; ib[1] = (i >>> 16) & 255; ib[2] = (i >>> 8) & 255; ib[3] = i & 255;
        let u = createHmac(alg, pw).update(sl).update(ib).digest();
        const t = Buffer.from(u);
        for (let j = 1; j < iterations; j++) {
            u = createHmac(alg, pw).update(u).digest();
            for (let k = 0; k < t.length; k++) t[k] ^= u[k];
        }
        t.copy(out, (i - 1) * hlen, 0, Math.min(hlen, keylen - (i - 1) * hlen));
    }
    return out;
}
export function pbkdf2(password, salt, iterations, keylen, digest, cb) {
    let r, err = null;
    try { r = pbkdf2Sync(password, salt, iterations, keylen, digest); } catch (e) { err = e; }
    queueMicrotask(() => cb(err, r));
}

export function hkdfSync(digest, ikm, salt, info, keylen) {
    const prk = createHmac(digest, toBytes(salt)).update(toBytes(ikm)).digest();
    const out = [];
    let t = Buffer.alloc(0), n = 0;
    for (let i = 1; n < keylen; i++) {
        t = createHmac(digest, prk).update(t).update(toBytes(info)).update(Buffer.from([i])).digest();
        out.push(t);
        n += t.length;
    }
    return Buffer.concat(out).subarray(0, keylen).buffer;
}
export function hkdf(digest, ikm, salt, info, keylen, cb) {
    let r, err = null;
    try { r = hkdfSync(digest, ikm, salt, info, keylen); } catch (e) { err = e; }
    queueMicrotask(() => cb(err, r));
}

export function timingSafeEqual(a, b) {
    const x = toBytes(a), y = toBytes(b);
    if (x.length !== y.length) throw codeError(RangeError, "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH", "Input buffers must have the same byte length");
    let d = 0;
    for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
    return d === 0;
}

export class KeyObject {
    constructor(type, bytes) { this.type = type; this._keyBytes = bytes; }
    get symmetricKeySize() { return this._keyBytes.length; }
    export() { return Buffer.from(this._keyBytes); }
    equals(o) { return o instanceof KeyObject && timingSafeEqual(this._keyBytes, o._keyBytes); }
}
export function createSecretKey(key, enc) { return new KeyObject("secret", Buffer.from(toBytes(key, enc))); }

const notHere = (name) => () => { throw unsupported(`crypto.${name}`, "no cipher/signature backend in the Node layer"); };
export const createCipheriv = notHere("createCipheriv");
export const createDecipheriv = notHere("createDecipheriv");
export const createSign = notHere("createSign");
export const createVerify = notHere("createVerify");
export const sign = notHere("sign");
export const verify = notHere("verify");
export const generateKeyPair = notHere("generateKeyPair");
export const generateKeyPairSync = notHere("generateKeyPairSync");
export const createPrivateKey = notHere("createPrivateKey");
export const createPublicKey = notHere("createPublicKey");
export const publicEncrypt = notHere("publicEncrypt");
export const privateDecrypt = notHere("privateDecrypt");
export const createDiffieHellman = notHere("createDiffieHellman");
export const createECDH = notHere("createECDH");
export const scrypt = notHere("scrypt");
export const scryptSync = notHere("scryptSync");
export const generatePrime = notHere("generatePrime");
export const checkPrime = notHere("checkPrime");
export function setEngine() {}
export function getFips() { return 0; }
export function setFips() {}
export const constants = { RSA_PKCS1_PADDING: 1, RSA_NO_PADDING: 3, RSA_PKCS1_OAEP_PADDING: 4, RSA_PKCS1_PSS_PADDING: 6 };

export const subtle = {
    async digest(algorithm, data) {
        const name = typeof algorithm === "string" ? algorithm : algorithm.name;
        const b = createHash(name).update(toBytes(data)).digest();
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    },
    importKey: notHere("subtle.importKey"), sign: notHere("subtle.sign"), verify: notHere("subtle.verify"),
    encrypt: notHere("subtle.encrypt"), decrypt: notHere("subtle.decrypt"), generateKey: notHere("subtle.generateKey"),
    deriveBits: notHere("subtle.deriveBits"), deriveKey: notHere("subtle.deriveKey"), exportKey: notHere("subtle.exportKey"),
};
export const webcrypto = { subtle, getRandomValues, randomUUID };

export default {
    randomBytes, pseudoRandomBytes, randomFillSync, randomFill, getRandomValues, randomUUID, randomInt, Hash, Hmac, createHash,
    createHmac, hash, getHashes, getCiphers, getCurves, pbkdf2Sync, pbkdf2, hkdfSync, hkdf, timingSafeEqual, KeyObject,
    createSecretKey, createCipheriv, createDecipheriv, createSign, createVerify, sign, verify, generateKeyPair,
    generateKeyPairSync, createPrivateKey, createPublicKey, publicEncrypt, privateDecrypt, createDiffieHellman, createECDH,
    scrypt, scryptSync, generatePrime, checkPrime, setEngine, getFips, setFips, constants, subtle, webcrypto,
};
