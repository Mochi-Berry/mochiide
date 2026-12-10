/*
 * hotspot/identity.js — stable device identity.
 *
 * A device gets an id once, then carries it in a long-lived cookie. The cookie
 * value is `<deviceId>.<hmac>` so a guest cannot claim someone else's slot by
 * guessing an id. Nothing here needs a login: the identity is per-browser, and
 * the registry (not the client) is the source of truth for the port.
 */
import crypto from "../../../vendor/sevm/node_modules/mochicrypto/index.js";

export const DEVICE_COOKIE = "mbbide_device";
export const OWNER_COOKIE = "mbbide_owner";
export const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

function hex(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let out = "";
  for (const b of arr) out += Number(b).toString(16).padStart(2, "0");
  return out;
}

export function randomHex(bytes = 16) {
  try {
    return hex(crypto.randomBytes(bytes));
  } catch {
    let out = "";
    for (let i = 0; i < bytes * 2; i += 1) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }
}

export function newDeviceId() {
  return `dev_${randomHex(8)}`;
}

/* ---- Pure-JS SHA-256 / HMAC-SHA256 fallback ----
 * mochicrypto's native plugin is often unavailable under mbjs. The old fallback returned a
 * RANDOM value, so no device cookie ever verified: every lobby visit (and every refresh) was a
 * brand-new device with a brand-new port and workspace. This deterministic implementation keeps
 * device identity stable. Verified against the RFC 4231 HMAC-SHA256 test vectors. */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/* UTF-8 encoder (mbjs has no TextEncoder). */
function utf8Bytes(str) {
  const out = [];
  for (const ch of String(str)) {
    let cp = ch.codePointAt(0);
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // lone surrogate
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return new Uint8Array(out);
}

function sha256Bytes(bytes) {
  const msg = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const bitLen = msg.length * 8;
  const padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) ov.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSha256Hex(key, message) {
  let k = typeof key === "string" ? utf8Bytes(key) : new Uint8Array(key);
  if (k.length > 64) k = sha256Bytes(k);
  const block = new Uint8Array(64);
  block.set(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i += 1) {
    ipad[i] = block[i] ^ 0x36;
    opad[i] = block[i] ^ 0x5c;
  }
  const msg = typeof message === "string" ? utf8Bytes(message) : new Uint8Array(message);
  const inner = new Uint8Array(64 + msg.length);
  inner.set(ipad);
  inner.set(msg, 64);
  const innerHash = sha256Bytes(inner);
  const outer = new Uint8Array(64 + 32);
  outer.set(opad);
  outer.set(innerHash, 64);
  return hex(sha256Bytes(outer));
}

export function signValue(secret, value) {
  try {
    return crypto.createHmac("sha256", secret).update(String(value)).digest("hex").slice(0, 32);
  } catch {
    // Native crypto unavailable: deterministic pure-JS HMAC (never random — see above).
    return hmacSha256Hex(String(secret), String(value)).slice(0, 32);
  }
}

export function makeDeviceCookieToken(secret, deviceId) {
  return `${deviceId}.${signValue(secret, deviceId)}`;
}

export function verifyDeviceCookieToken(secret, token) {
  const raw = String(token || "");
  const idx = raw.lastIndexOf(".");
  if (idx <= 0) return null;
  const deviceId = raw.slice(0, idx);
  const mac = raw.slice(idx + 1);
  if (!deviceId.startsWith("dev_")) return null;
  if (signValue(secret, deviceId) !== mac) return null;
  return deviceId;
}

export function parseCookies(headerValue) {
  const out = Object.create(null);
  for (const part of String(headerValue || "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

export function cookieHeader(name, value, { maxAge = COOKIE_MAX_AGE, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${maxAge}`, "SameSite=Lax"];
  if (httpOnly) parts.push("HttpOnly");
  return parts.join("; ");
}

/* Human-readable host part of a Host header ("192.168.1.5:9001" -> "192.168.1.5"). */
export function hostOnly(hostHeader) {
  const raw = String(hostHeader || "").trim();
  if (!raw) return "127.0.0.1";
  if (raw.startsWith("[")) return raw.slice(0, raw.indexOf("]") + 1);
  return raw.split(":")[0];
}

export function isLoopbackHost(hostHeader) {
  const host = hostOnly(hostHeader).toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}
