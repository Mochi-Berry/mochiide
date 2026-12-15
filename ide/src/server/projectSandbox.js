/*
 * Project sandbox: project locks (password) and the /home/<project> view.
 *
 * Every host: a project can have a password. Opening a locked project asks for it in the IDE window
 * (POST /api/workspace/project/load { password }); once unlocked it stays unlocked until the server
 * stops, so terminals and tools never ask again. Only a hash is kept (PBKDF2-SHA256, random salt) in
 * <ide>/.ide/project-locks.json.
 *
 * Android (MBBIDE_SANDBOX=1, set by AlpineHost): the projects are not where a terminal can find them.
 * The app binds both project stores under a random hidden path known only to this server
 *   <vault>/internal  app storage (files/projects): full Linux, runs ELF binaries
 *   <vault>/sdcard    /sdcard/mochiide: open to file managers, but shared storage cannot run ELF
 * and masks /sdcard/mochiide (and its /storage, /mnt/sdcard aliases) with an empty folder. The
 * project that is open shows up as /home/<project> (a symlink into the vault); no other project is
 * visible. /home has no read or write bit: `ls /home` and `rm -rf /home/*` cannot list or remove the
 * entries, and /home/<project> itself cannot be unlinked. Inside the open project files are normal
 * (builds, git and package managers delete files). A project is deleted only from the IDE
 * (Workspace Manager / F1), never from a terminal. The terminal runs as proot's emulated root with
 * the app's own uid, so this keeps scripts and stray commands away from other projects; it is not a
 * barrier against someone who deliberately restores the folder permissions.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { IDE_ROOT } from "./paths.js";

const env = (k) => String((typeof std.getenv === "function" && std.getenv(k)) || "");

export const SANDBOX = env("MBBIDE_SANDBOX") === "1";
export const INTERNAL_ROOT = env("MBBIDE_INTERNAL_ROOT").replace(/\/+$/, "");
const HOME = "/home";
/* legacy guest paths of projects (before the vault): "old=new;old2=new2" */
const LEGACY = env("MBBIDE_LEGACY_ROOTS").split(";").map((p) => p.split("=")).filter((p) => p.length === 2 && p[0] && p[1]);
// the vault paths must not reach terminals (their environment comes from this server)
if (SANDBOX && typeof std.unsetenv === "function") {
  for (const k of ["MBBIDE_PROJECTS_ROOT", "MBBIDE_INTERNAL_ROOT", "MBBIDE_LEGACY_ROOTS"]) std.unsetenv(k);
}

const LOCKS_FILE = `${IDE_ROOT}/.ide/project-locks.json`;

/* ---------------- PBKDF2-SHA256 (pure JS; mbjs has no WebCrypto here) ---------------- */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
function sha256(bytes) {
  const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[len] = 0x80;
  const bits = len * 8;
  m[total - 4] = bits >>> 24; m[total - 3] = bits >>> 16; m[total - 2] = bits >>> 8; m[total - 1] = bits;
  m[total - 5] = Math.floor(bits / 0x100000000);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (m[o + i * 4] << 24) | (m[o + i * 4 + 1] << 16) | (m[o + i * 4 + 2] << 8) | m[o + i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = h[i] >>> 24; out[i * 4 + 1] = h[i] >>> 16; out[i * 4 + 2] = h[i] >>> 8; out[i * 4 + 3] = h[i]; }
  return out;
}
function utf8(s) {
  const out = [];
  for (const ch of String(s)) {
    let c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}
function hmacKeyPads(key) {
  let k = key.length > 64 ? sha256(key) : key;
  const ipad = new Uint8Array(64), opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) { const b = k[i] || 0; ipad[i] = b ^ 0x36; opad[i] = b ^ 0x5c; }
  return { ipad, opad };
}
function hmac(pads, msg) {
  const inner = new Uint8Array(64 + msg.length); inner.set(pads.ipad); inner.set(msg, 64);
  const ih = sha256(inner);
  const outer = new Uint8Array(96); outer.set(pads.opad); outer.set(ih, 64);
  return sha256(outer);
}
/** PBKDF2-HMAC-SHA256, one 32-byte block */
export function pbkdf2(password, saltHex, iterations) {
  const pads = hmacKeyPads(utf8(password));
  const salt = hexToBytes(saltHex);
  const first = new Uint8Array(salt.length + 4); first.set(salt); first[salt.length + 3] = 1;
  let u = hmac(pads, first);
  const t = u.slice();
  for (let i = 1; i < iterations; i++) { u = hmac(pads, u); for (let j = 0; j < 32; j++) t[j] ^= u[j]; }
  return bytesToHex(t);
}
function bytesToHex(b) { return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); }
function hexToBytes(h) { const out = new Uint8Array(h.length >> 1); for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16); return out; }
function randomHex(n) {
  try {
    const f = std.open("/dev/urandom", "rb");
    if (f) { const buf = new ArrayBuffer(n); f.read(buf, 0, n); f.close(); return bytesToHex(new Uint8Array(buf)); }
  } catch { /* Windows */ }
  let s = ""; for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 256).toString(16).padStart(2, "0");
  return s;
}
const ITERATIONS = 6000;

/* ---------------- locks ---------------- */
function readLocks() {
  try { const raw = std.loadFile(LOCKS_FILE); const j = raw ? JSON.parse(String(raw)) : null; return j && typeof j === "object" ? j : {}; } catch { return {}; }
}
function writeLocks(locks) {
  try {
    os.mkdir(`${IDE_ROOT}/.ide`);
  } catch { /* exists */ }
  try { const f = std.open(LOCKS_FILE, "w"); if (f) { f.puts(JSON.stringify(locks, null, 1)); f.close(); } } catch { /* best effort */ }
}
const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
const unlocked = new Set();

export function isLocked(diskPath) { return Boolean(readLocks()[norm(diskPath)]); }
export function isUnlocked(diskPath) { return !isLocked(diskPath) || unlocked.has(norm(diskPath)); }
export function setPassword(diskPath, password) {
  const key = norm(diskPath);
  const locks = readLocks();
  if (!password) { delete locks[key]; writeLocks(locks); return; }
  const salt = randomHex(16);
  locks[key] = { salt, iterations: ITERATIONS, hash: pbkdf2(password, salt, ITERATIONS), at: new Date().toISOString() };
  writeLocks(locks);
  unlocked.add(key);
}
export function unlock(diskPath, password) {
  const key = norm(diskPath);
  const lock = readLocks()[key];
  if (!lock) return true;
  const ok = pbkdf2(String(password || ""), lock.salt, lock.iterations || ITERATIONS) === lock.hash;
  if (ok) unlocked.add(key);
  return ok;
}
export function forget(diskPath) {
  const key = norm(diskPath);
  const locks = readLocks();
  if (locks[key]) { delete locks[key]; writeLocks(locks); }
  unlocked.delete(key);
}
/** a lock follows its project when the folder is renamed / moved by the IDE */
export function movedProject(fromPath, toPath) {
  const locks = readLocks();
  const a = norm(fromPath), b = norm(toPath);
  if (!locks[a]) return;
  locks[b] = locks[a]; delete locks[a]; writeLocks(locks);
  if (unlocked.delete(a)) unlocked.add(b);
}

/* ---------------- storage ---------------- */
/** "internal" | "sdcard" | "" (a host without the sandbox) */
export function storageOf(diskPath) {
  if (!SANDBOX) return "";
  const p = norm(diskPath);
  if (INTERNAL_ROOT && (p === INTERNAL_ROOT || p.startsWith(INTERNAL_ROOT + "/"))) return "internal";
  return "sdcard";
}
/** an old guest path (/mnt/sdcard/mochiide/x, /root/projects/x) -> the same folder in the vault */
export function migratePath(p) {
  const s = norm(p);
  for (const [from, to] of LEGACY) {
    if (s === from || s.startsWith(from + "/")) return to + s.slice(from.length);
  }
  return p;
}

/* ---------------- /home/<project> ---------------- */
const sh = (cmd) => { try { return exec(cmd, { mergeStderr: true }); } catch { return { ok: false }; } };
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
let activeLink = "";
let activeTarget = "";

function homeName(name) { return String(name || "project").replace(/[^\w.-]+/g, "-").replace(/^[.-]+/, "") || "project"; }

/** Startup: /home (and the internal store) cannot be listed; stale links from a previous run go. */
export function initSandbox() {
  if (!SANDBOX) return;
  sh(`mkdir -p ${HOME} && chmod 0755 ${HOME} && find ${HOME} -mindepth 1 -maxdepth 1 -type l -delete; chmod 0111 ${HOME}`);
  if (INTERNAL_ROOT) sh(`mkdir -p ${q(INTERNAL_ROOT)} && chmod 0711 ${q(INTERNAL_ROOT)} && chmod 0111 ${q(INTERNAL_ROOT)}`);
}
/** the open project appears as /home/<name>; the previous one disappears */
export function activate(diskPath, name) {
  if (!SANDBOX) return "";
  const target = norm(diskPath);
  const link = `${HOME}/${homeName(name || target.split("/").pop())}`;
  const parts = [`chmod 0755 ${HOME}`];
  if (activeLink) parts.push(`rm -f ${q(activeLink)}`);
  parts.push(`ln -sfn ${q(target)} ${q(link)}`, `chmod 0111 ${HOME}`);
  sh(parts.join("; "));
  activeLink = link;
  activeTarget = target;
  return link;
}
export function deactivate() {
  if (!SANDBOX || !activeLink) return;
  sh(`chmod 0755 ${HOME}; rm -f ${q(activeLink)}; chmod 0111 ${HOME}`);
  activeLink = "";
  activeTarget = "";
}
/** a path in the open project as the terminal sees it (/home/<name>/...) */
export function toGuest(p) {
  if (!SANDBOX || !activeLink) return p;
  const s = norm(p);
  if (s === activeTarget) return activeLink;
  if (s.startsWith(activeTarget + "/")) return activeLink + s.slice(activeTarget.length);
  return p;
}
/** run a shell command on the projects store with its folder permissions opened for a moment */
export function withStoreOpen(root, fn) {
  if (!SANDBOX || !root || storageOf(root) !== "internal") return fn();
  sh(`chmod 0711 ${q(INTERNAL_ROOT)}; chmod 0755 ${q(INTERNAL_ROOT)}`);
  try { return fn(); } finally { sh(`chmod 0111 ${q(INTERNAL_ROOT)}`); }
}
export function sandboxInfo() {
  return { sandbox: SANDBOX, home: SANDBOX ? activeLink : "", storages: SANDBOX ? ["internal", "sdcard"].filter((s) => s !== "internal" || INTERNAL_ROOT) : [] };
}
