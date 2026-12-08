/*
 * hotspot/identity.js — stable device identity.
 *
 * A device gets an id once, then carries it in a long-lived cookie. The cookie
 * value is `<deviceId>.<hmac>` so a guest cannot claim someone else's slot by
 * guessing an id. Nothing here needs a login: the identity is per-browser, and
 * the registry (not the client) is the source of truth for the port.
 */
import crypto from "E:/bcf/sevm/node_modules/mochicrypto/index.js";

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

export function signValue(secret, value) {
  try {
    return crypto.createHmac("sha256", secret).update(String(value)).digest("hex").slice(0, 32);
  } catch {
    return randomHex(16);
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
