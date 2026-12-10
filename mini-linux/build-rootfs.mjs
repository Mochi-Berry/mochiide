#!/usr/bin/env node
/*
 * Mochi mini-linux rootfs builder — no Docker, no emulation, runs on Windows / Linux / macOS.
 *
 *   node mini-linux/build-rootfs.mjs [--arch aarch64] [--out <file>] [--cache <dir>]
 *                                        [--packages bash,git,curl] [--mochiberry <dir>] [--minimal]
 *
 * 1. Alpine minirootfs from latest-stable (sha256 from latest-releases.yaml).
 * 2. Packages + all dependencies resolved from APKINDEX (main + community), each .apk verified:
 *    SHA1 of its control stream == APKINDEX "C:" and SHA256 of its data stream == .PKGINFO datahash.
 * 3. Everything merged into one rootfs tar.gz with a real /lib/apk/db/installed (so `apk add`
 *    keeps working on the device), plus resolv.conf and the /etc/mochi-ide-ready marker.
 *
 * Default output: androidApp/src/main/jniLibs/arm64-v8a/libmochirootfs.so — the Android app
 * embeds the rootfs as a "native library" (extracted at install time, no download on first boot).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");   // repository root (androidApp/, ide/, ...)
const MIRROR = process.env.ALPINE_MIRROR || "https://dl-cdn.alpinelinux.org/alpine";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const ARCH = arg("arch", "aarch64");
const OUT = path.resolve(arg("out", path.join(ROOT, "androidApp/src/main/jniLibs/arm64-v8a/libmochirootfs.so")));
const CACHE = path.resolve(arg("cache", process.env.MOCHI_ALPINE_CACHE || path.join(ROOT, ".alpine-cache")));
// --minimal: the plain minirootfs (~4 MB; already has apk + wget + CA certs + repositories).
// MochiBerry (--mochiberry) is the JavaScript runtime: there is no Node.js in this rootfs, and
// nothing is installed on first launch. --packages adds plain Alpine packages (default: shell comfort).
const MINIMAL = process.argv.includes("--minimal");
const PACKAGES = MINIMAL ? [] : arg("packages", "bash,git,curl").split(",").map((s) => s.trim()).filter(Boolean);

const log = (...a) => console.log("[rootfs]", ...a);
fs.mkdirSync(CACHE, { recursive: true });

/* ---------------- download helpers ---------------- */
async function get(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 4) throw err;
      log(`retry ${attempt} ${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}
async function cached(name, url, verify) {
  const file = path.join(CACHE, name);
  if (fs.existsSync(file)) {
    const buf = fs.readFileSync(file);
    if (!verify || verify(buf)) return buf;
    log(`cache entry ${name} failed verification, downloading again`);
  }
  const buf = await get(url);
  if (verify && !verify(buf)) throw new Error(`verification failed for ${url}`);
  fs.writeFileSync(file, buf);
  return buf;
}
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sha1b64 = (b) => crypto.createHash("sha1").update(b).digest("base64");

/* ---------------- tar ---------------- */
function parseTar(buf) {
  const out = [];
  let off = 0;
  let longName = null;
  let longLink = null;
  let pax = {};
  const str = (o, l) => {
    let e = o;
    while (e < o + l && buf[e] !== 0) e++;
    return buf.toString("utf8", o, e);
  };
  const oct = (o, l) => {
    if (buf[o] & 0x80) { let v = 0; for (let i = o + 1; i < o + l; i++) v = v * 256 + buf[i]; return v; }
    const s = str(o, l).trim();
    return s ? parseInt(s, 8) : 0;
  };
  while (off + 512 <= buf.length) {
    if (buf.subarray(off, off + 512).every((x) => x === 0)) break;
    const size = oct(off + 124, 12);
    const type = String.fromCharCode(buf[off + 156] || 48);
    let name = str(off, 100);
    const prefix = str(off + 345, 155);
    if (prefix && buf.toString("ascii", off + 257, off + 262) === "ustar") name = `${prefix}/${name}`;
    const entry = {
      name: pax.path || longName || name,
      type: type === "\0" ? "0" : type,
      mode: oct(off + 100, 8),
      uid: oct(off + 108, 8),
      gid: oct(off + 116, 8),
      mtime: oct(off + 136, 12),
      linkname: pax.linkpath || longLink || str(off + 157, 100),
      data: buf.subarray(off + 512, off + 512 + size)
    };
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = entry.data.toString("utf8").replace(/\0+$/, ""); continue; }
    if (type === "K") { longLink = entry.data.toString("utf8").replace(/\0+$/, ""); continue; }
    if (type === "x") {
      pax = {};
      for (const rec of entry.data.toString("utf8").split("\n")) {
        const m = /^\d+ ([^=]+)=(.*)$/.exec(rec);
        if (m) pax[m[1]] = m[2];
      }
      continue;
    }
    if (type === "g") continue;
    longName = null; longLink = null; pax = {};
    entry.name = entry.name.replace(/^\.\//, "");
    if (entry.name) out.push(entry);
  }
  return out;
}

function tarHeader(name, type, mode, size, mtime, linkname, uid = 0, gid = 0) {
  const h = Buffer.alloc(512);
  const put = (s, o, l) => h.write(s, o, Math.min(l, Buffer.byteLength(s)), "utf8");
  const oct = (v, o, l) => put(v.toString(8).padStart(l - 1, "0"), o, l - 1);
  put(name.slice(0, 99), 0, 100);
  oct(mode & 0o7777, 100, 8); oct(uid, 108, 8); oct(gid, 116, 8);
  oct(size, 124, 12); oct(Math.max(0, Math.floor(mtime)), 136, 12);
  h[156] = type.charCodeAt(0);
  put((linkname || "").slice(0, 99), 157, 100);
  put("ustar\0", 257, 6); put("00", 263, 2);
  h.fill(0x20, 148, 156);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
  return h;
}
function writeTar(entries) {
  const parts = [];
  const pad = (n) => Buffer.alloc((512 - (n % 512)) % 512);
  for (const e of entries) {
    const needPax = Buffer.byteLength(e.name) > 99 || Buffer.byteLength(e.linkname || "") > 99;
    if (needPax) {
      let body = "";
      for (const [k, v] of [["path", e.name], ["linkpath", e.linkname]]) {
        if (!v) continue;
        const rec = ` ${k}=${v}\n`;
        let len = Buffer.byteLength(rec) + 1;
        while (String(len).length + Buffer.byteLength(rec) !== len) len = String(len).length + Buffer.byteLength(rec);
        body += len + rec;
      }
      const b = Buffer.from(body);
      parts.push(tarHeader("PaxHeader", "x", 0o644, b.length, e.mtime), b, pad(b.length));
    }
    const data = e.type === "0" ? e.data : Buffer.alloc(0);
    parts.push(tarHeader(e.name + (e.type === "5" && !e.name.endsWith("/") ? "/" : ""), e.type, e.mode, data.length, e.mtime, e.linkname, e.uid, e.gid), data, pad(data.length));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/* ---------------- gzip members (.apk = signature | control | data) ---------------- */
function gzipMembers(buf) {
  const members = [];
  let off = 0;
  while (off < buf.length) {
    if (buf[off] !== 0x1f || buf[off + 1] !== 0x8b) throw new Error("not a gzip member");
    const flg = buf[off + 3];
    let p = off + 10;
    if (flg & 4) p += 2 + buf.readUInt16LE(p);
    if (flg & 8) { while (buf[p] !== 0) p++; p++; }
    if (flg & 16) { while (buf[p] !== 0) p++; p++; }
    if (flg & 2) p += 2;
    const r = zlib.inflateRawSync(buf.subarray(p), { info: true });
    const end = p + r.engine.bytesWritten + 8;
    members.push({ raw: buf.subarray(off, end), data: r.buffer });
    off = end;
  }
  return members;
}

/* ---------------- APKINDEX ---------------- */
function parseIndex(text) {
  const pkgs = [];
  for (const block of text.split(/\n\n+/)) {
    const p = { deps: [], provides: [] };
    for (const line of block.split("\n")) {
      const k = line[0];
      const v = line.slice(2);
      if (!v && k !== "D") continue;
      if (k === "C") p.checksum = v;
      else if (k === "P") p.name = v;
      else if (k === "V") p.version = v;
      else if (k === "A") p.arch = v;
      else if (k === "S") p.size = v;
      else if (k === "I") p.isize = v;
      else if (k === "T") p.desc = v;
      else if (k === "U") p.url = v;
      else if (k === "L") p.license = v;
      else if (k === "o") p.origin = v;
      else if (k === "m") p.maint = v;
      else if (k === "t") p.buildtime = v;
      else if (k === "c") p.commit = v;
      else if (k === "k") p.priority = Number(v) || 0;
      else if (k === "D") p.deps = v.split(" ").filter(Boolean);
      else if (k === "p") p.provides = v.split(" ").filter(Boolean);
    }
    if (p.name) pkgs.push(p);
  }
  return pkgs;
}
const depName = (d) => d.replace(/^!/, "").split(/[<>=~]/)[0];

/* ---------------- main ---------------- */
const yaml = (await get(`${MIRROR}/latest-stable/releases/${ARCH}/latest-releases.yaml`)).toString("utf8");
const entry = yaml.split(/\n-\s*\n/).find((b) => /flavor:\s*alpine-minirootfs\b/.test(b));
if (!entry) throw new Error(`no alpine-minirootfs for ${ARCH}`);
const field = (k) => (new RegExp(`^\\s*${k}:\\s*(\\S+)`, "m").exec(entry) || [])[1];
const branch = field("branch");
const rootfsFile = field("file");
const rootfsSha = field("sha256");
log(`Alpine ${field("version")} (${branch}, ${ARCH}): ${rootfsFile}`);
const rootfsGz = await cached(rootfsFile, `${MIRROR}/${branch}/releases/${ARCH}/${rootfsFile}`, (b) => sha256(b) === rootfsSha);
log(`minirootfs sha256 verified (${(rootfsGz.length / 1048576).toFixed(1)} MB)`);
const files = new Map();
for (const e of parseTar(zlib.gunzipSync(rootfsGz))) files.set(e.name.replace(/\/$/, ""), e);

// what the minirootfs already has
const installedText = files.get("lib/apk/db/installed").data.toString("utf8");
const have = new Set();
for (const p of parseIndex(installedText)) {
  have.add(p.name);
  for (const pr of p.provides) have.add(depName(pr));
}

// repositories
const index = [];
for (const repo of ["main", "community"]) {
  const url = `${MIRROR}/${branch}/${repo}/${ARCH}/APKINDEX.tar.gz`;
  const raw = await get(url);
  const tar = Buffer.concat(gzipMembers(raw).map((m) => m.data));
  const idx = parseTar(tar).find((e) => e.name === "APKINDEX");
  for (const p of parseIndex(idx.data.toString("utf8"))) index.push({ ...p, repo });
  log(`APKINDEX ${repo}: ${index.filter((p) => p.repo === repo).length} packages`);
}
const byName = new Map();
const byProvide = new Map();
for (const p of index) {
  if (!byName.has(p.name)) byName.set(p.name, p);
  for (const pr of p.provides) {
    const n = depName(pr);
    const prev = byProvide.get(n);
    if (!prev || (p.priority || 0) > (prev.priority || 0)) byProvide.set(n, p);
  }
}

// resolve
const want = [];
const seen = new Set();
const queue = [...PACKAGES];
while (queue.length) {
  const d = queue.shift();
  if (d.startsWith("!")) continue;
  const n = depName(d);
  if (have.has(n) || seen.has(n)) continue;
  const p = byName.get(n) || byProvide.get(n);
  if (!p) throw new Error(`cannot resolve dependency "${d}"`);
  seen.add(n);
  if (seen.has(`pkg:${p.name}`) || have.has(p.name)) continue;
  seen.add(`pkg:${p.name}`);
  want.push(p);
  for (const pr of p.provides) have.add(depName(pr));
  have.add(p.name);
  queue.push(...p.deps);
}
log(`installing ${want.length} packages: ${want.map((p) => p.name).join(" ")}`);

// fetch + verify + merge
let installed = installedText.replace(/\n*$/, "\n\n");
for (const p of want) {
  const file = `${p.name}-${p.version}.apk`;
  const buf = await cached(file, `${MIRROR}/${branch}/${p.repo}/${ARCH}/${file}`);
  const members = gzipMembers(buf);
  const control = members.length === 3 ? members[1] : members[0];
  const data = members[members.length - 1];
  if ("Q1" + sha1b64(control.raw) !== p.checksum) throw new Error(`${file}: control checksum mismatch`);
  const pkginfo = parseTar(control.data).find((e) => e.name === ".PKGINFO").data.toString("utf8");
  const datahash = (/^datahash = (\w+)$/m.exec(pkginfo) || [])[1];
  if (datahash && sha256(data.raw) !== datahash) throw new Error(`${file}: data hash mismatch`);
  const entries = parseTar(data.data).filter((e) => !e.name.startsWith("."));
  const dirs = new Map();
  for (const e of entries) {
    const key = e.name.replace(/\/$/, "");
    files.set(key, { ...e, name: key });
    if (e.type === "5") { if (!dirs.has(key)) dirs.set(key, []); continue; }
    const dir = path.posix.dirname(key);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir).push(path.posix.basename(key));
  }
  const rec = [`C:${p.checksum}`, `P:${p.name}`, `V:${p.version}`, `A:${p.arch}`, `S:${p.size}`, `I:${p.isize}`,
    `T:${p.desc || ""}`, `U:${p.url || ""}`, `L:${p.license || ""}`];
  if (p.origin) rec.push(`o:${p.origin}`);
  if (p.maint) rec.push(`m:${p.maint}`);
  if (p.buildtime) rec.push(`t:${p.buildtime}`);
  if (p.commit) rec.push(`c:${p.commit}`);
  if (p.deps.length) rec.push(`D:${p.deps.join(" ")}`);
  if (p.provides.length) rec.push(`p:${p.provides.join(" ")}`);
  for (const [dir, names] of dirs) {
    rec.push(`F:${dir}`);
    for (const n of names) rec.push(`R:${n}`);
  }
  installed += rec.join("\n") + "\n\n";
  log(`  ✓ ${p.name} ${p.version} (${(buf.length / 1024).toFixed(0)} KB, verified)`);
}

// finishing touches
const now = Math.floor(Date.now() / 1000);
const fileEntry = (name, text, mode = 0o644) => files.set(name, { name, type: "0", mode, uid: 0, gid: 0, mtime: now, linkname: "", data: Buffer.from(text) });
fileEntry("lib/apk/db/installed", installed);
const world = new Set(files.get("etc/apk/world").data.toString("utf8").split(/\s+/).filter(Boolean));
for (const p of PACKAGES) world.add(p);
fileEntry("etc/apk/world", [...world].sort().join("\n") + "\n");
fileEntry("etc/resolv.conf", "nameserver 1.1.1.1\nnameserver 8.8.8.8\n");
fileEntry("etc/profile.d/mochi.sh", "export LANG=C.UTF-8\nexport PS1='\\[\\e[35m\\]mochi\\[\\e[0m\\]:\\w\\$ '\n");
/*
 * MochiBerry is part of the system, not an add-on: --mochiberry <dir> takes the CI output in
 * the usr/ layout (usr/bin/{mbjs,mbjsc,cmochi}, usr/lib/libmbjs.so, usr/include/mochiberry, ...)
 * or a flat folder of binaries, and installs it under /usr like any Alpine package. musl
 * itself comes from Alpine, so the bundled lib/ld-musl and etc/ld-musl-*.path are skipped.
 */
const MOCHIBERRY_DIR = arg("mochiberry", "");
const mochiberry = { bins: [], libs: [], version: "", nodeLayer: false };
const dirEntry = (n) => {
  if (!files.has(n)) files.set(n, { name: n, type: "5", mode: 0o755, uid: 0, gid: 0, mtime: now, linkname: "", data: Buffer.alloc(0) });
};
const isElf = (b) => b.length > 4 && b.readUInt32BE(0) === 0x7f454c46;
const isScript = (b) => b.length > 2 && b[0] === 0x23 && b[1] === 0x21; // "#!"
if (MOCHIBERRY_DIR) {
  const root = path.resolve(MOCHIBERRY_DIR);
  const usrLayout = fs.existsSync(path.join(root, "usr", "bin"));
  const walk = (dir, rel) => {
    for (const n of fs.readdirSync(dir)) {
      const abs = path.join(dir, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = fs.lstatSync(abs);
      if (st.isDirectory()) { walk(abs, r); continue; }
      let dest;
      if (usrLayout) {
        if (!r.startsWith("usr/")) continue; // lib/ld-musl-*, etc/ld-musl-*.path: Alpine has its own musl
        if (/^usr\/lib\/libc\.musl/.test(r) || /^usr\/lib64\/libc\.musl/.test(r)) continue;
        dest = r;
      } else {
        if (n === "VERSION") { dest = "usr/share/mochiberry/VERSION"; }
        else if (/\.so(\.\d+)*$/.test(n)) dest = `usr/lib/${n}`;
        else dest = `usr/bin/${n}`;
      }
      // lib64 is a mirror of lib: a symlink inside the rootfs instead of a second copy
      if (dest.startsWith("usr/lib64/")) {
        dirEntry("usr/lib64");
        files.set(dest, { name: dest, type: "2", mode: 0o777, uid: 0, gid: 0, mtime: now, linkname: `../lib/${path.posix.basename(dest)}`, data: Buffer.alloc(0) });
        continue;
      }
      const parts = dest.split("/");
      for (let i = 1; i < parts.length; i++) dirEntry(parts.slice(0, i).join("/"));
      if (st.isSymbolicLink()) {
        files.set(dest, { name: dest, type: "2", mode: 0o777, uid: 0, gid: 0, mtime: now, linkname: fs.readlinkSync(abs), data: Buffer.alloc(0) });
        continue;
      }
      const data = fs.readFileSync(abs);
      const exec = dest.startsWith("usr/bin/") || /\.so(\.\d+)*$/.test(dest);
      if (dest.startsWith("usr/bin/") && !isElf(data) && !isScript(data)) throw new Error(`${r} is neither an ELF binary nor a script`);
      if (dest.startsWith("usr/lib/mochiberry/node/")) mochiberry.nodeLayer = true;
      files.set(dest, { name: dest, type: "0", mode: exec ? 0o755 : 0o644, uid: 0, gid: 0, mtime: now, linkname: "", data });
      if (dest.startsWith("usr/bin/")) mochiberry.bins.push(path.posix.basename(dest));
      if (dest.startsWith("usr/lib/") && /\.so/.test(dest)) mochiberry.libs.push(path.posix.basename(dest));
      if (dest === "usr/share/mochiberry/VERSION") mochiberry.version = data.toString("utf8").trim().split("\n")[0];
      if (!dest.startsWith("usr/lib/mochiberry/node/")) log(`  ✓ mochiberry /${dest} (${(data.length / 1024).toFixed(0)} KB)`);
    }
  };
  walk(root, "");
  if (!mochiberry.bins.includes("mbjs")) throw new Error(`--mochiberry ${MOCHIBERRY_DIR}: no mbjs binary`);
  // older layouts put the toolchain in /usr/local/bin; keep those names working
  dirEntry("usr/local"); dirEntry("usr/local/bin");
  for (const b of mochiberry.bins) {
    const n = `usr/local/bin/${b}`;
    if (!files.has(n)) files.set(n, { name: n, type: "2", mode: 0o777, uid: 0, gid: 0, mtime: now, linkname: `../../bin/${b}`, data: Buffer.alloc(0) });
  }
  // `node` is MochiBerry: ide/mochiberry/install-node-layer.sh puts the Node layer in
  // /usr/lib/mochiberry/node and the /usr/bin/node launcher in the prefix (there is no Node.js
  // in this rootfs). A prefix without the layer still gets a plain mbjs alias.
  if (mochiberry.nodeLayer) {
    if (!files.has("usr/bin/node")) throw new Error(`--mochiberry ${MOCHIBERRY_DIR}: node layer without usr/bin/node`);
    log("  ✓ node layer /usr/lib/mochiberry/node -> /usr/bin/node");
  } else if (!files.has("usr/bin/node")) {
    log("  ! no node layer in --mochiberry: /usr/bin/node is a bare mbjs alias (run install-node-layer.sh)");
    files.set("usr/bin/node", { name: "usr/bin/node", type: "2", mode: 0o777, uid: 0, gid: 0, mtime: now, linkname: "mbjs", data: Buffer.alloc(0) });
  }
  fileEntry("etc/profile.d/mochiberry.sh",
    "# MochiBerry is the system JavaScript runtime of this rootfs\nexport MBJS_BIN=/usr/bin/mbjs\nexport MBJS_INCLUDE=/usr/include/mochiberry\n");
  if (!mochiberry.version) fileEntry("usr/share/mochiberry/VERSION", mochiberry.bins.join(" ") + "\n");
}
// The ready marker means "the IDE runtime (MochiBerry) is installed": the app needs no first-boot
// download and no network. Without MochiBerry there is no marker and the app reports it.
if (mochiberry.bins.includes("mbjs")) {
  fileEntry("etc/mochi-ide-ready",
    `alpine=${field("version")}\narch=${ARCH}\nruntime=mochiberry\nmochiberry=${mochiberry.version || "unknown"}\n` +
    `node=${mochiberry.nodeLayer ? "mochiberry-node-layer" : "mbjs-alias"}\n` +
    `packages=${PACKAGES.join(",")}\nbuilt=${new Date().toISOString()}\n`);
}

// parents before children
const sorted = [...files.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
const tar = writeTar(sorted);
const gz = zlib.gzipSync(tar, { level: 9 });
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, gz);
const manifest = {
  alpine: field("version"), branch, arch: ARCH, packages: PACKAGES, mochiberry, installed: want.map((p) => `${p.name}-${p.version}`),
  files: sorted.length, tarBytes: tar.length, gzBytes: gz.length, sha256: sha256(gz)
};
fs.writeFileSync(OUT.replace(/\.so$/, "") + ".manifest.json", JSON.stringify(manifest, null, 2));
log(`wrote ${OUT}: ${(gz.length / 1048576).toFixed(1)} MB gz (${(tar.length / 1048576).toFixed(1)} MB rootfs, ${sorted.length} entries)`);
