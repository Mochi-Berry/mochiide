/*
 * rspack_compat/fs.js — node:fs over mbjs:std / mbjs:os.
 *
 * Sync surface is real (stats, reads, writes, dirs). Watch/streams do not exist
 * in mbjs and fail with a named capability error instead of a crash.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { missingCapability } from "./errors.js";
import { utf8Encode, utf8Decode } from "./util.js";

function statOf(p) {
  try {
    const st = os.stat(String(p));
    if (Array.isArray(st)) {
      if (st[0] === null || st[0] === undefined || Number(st[1] || 0) !== 0) return null;
      return st[0];
    }
    return st || null;
  } catch {
    return null;
  }
}

function readBytes(p) {
  const f = std.open(String(p), "rb");
  if (!f) throw new Error(`ENOENT: no such file or directory, open '${p}'`);
  try {
    f.seek(0, std.SEEK_END);
    const size = Number(f.tell());
    f.seek(0, std.SEEK_SET);
    if (size <= 0) return new Uint8Array(0);
    /* mbjs:std read() wants an ArrayBuffer, not a typed-array view. */
    const ab = new ArrayBuffer(size);
    try {
      f.read(ab, 0, size);
    } catch {
      f.read(new Uint8Array(ab), 0, size);
    }
    return new Uint8Array(ab);
  } finally {
    f.close();
  }
}

function writeBytes(p, bytes) {
  const f = std.open(String(p), "wb");
  if (!f) throw new Error(`EACCES: cannot open '${p}' for writing`);
  try {
    const ab = bytes.buffer instanceof ArrayBuffer
      ? bytes.buffer.slice(bytes.byteOffset || 0, (bytes.byteOffset || 0) + bytes.byteLength)
      : new Uint8Array(bytes).buffer;
    try {
      f.write(ab, 0, bytes.length);
    } catch {
      f.write(bytes, 0, bytes.length);
    }
  } finally {
    f.close();
  }
}

function mkdirp(dir) {
  const clean = String(dir).replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean) return;
  if (statOf(clean)) return;
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) mkdirp(clean.slice(0, idx));
  try {
    os.mkdir(clean, 0o755);
  } catch {
    /* exists */
  }
}

function toBytes(data) {
  if (typeof data === "string") return utf8Encode(data);
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data);
  if (data && data.buffer instanceof ArrayBuffer) {
    return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
  }
  return utf8Encode(String(data ?? ""));
}

/* mbjs os.stat has POSIX fields only; mode bits decide dir vs file. */
function isDirMode(st) {
  return (Number(st.mode) & 0xf000) === 0x4000;
}

const fsMod = {
  constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 },

  existsSync(p) {
    return Boolean(statOf(p));
  },

  statSync(p) {
    const st = statOf(p);
    if (!st) throw new Error(`ENOENT: no such file or directory, stat '${p}'`);
    const stObj = {
      path: String(p),
      size: Number(st.size || 0),
      mode: Number(st.mode || 0),
      mtimeMs: Number(st.mtime || 0) * (Number(st.mtime || 0) > 1e12 ? 1 : 1000),
      isDirectory: () => isDirMode(st),
      isFile: () => !isDirMode(st),
      isSymbolicLink: () => false
    };
    return stObj;
  },

  lstatSync(p) {
    return fsMod.statSync(p);
  },

  readFileSync(p, encoding) {
    const bytes = readBytes(p);
    if (encoding === "utf8" || encoding === "utf-8") return utf8Decode(bytes);
    if (encoding && typeof encoding === "object" && encoding.encoding) return fsMod.readFileSync(p, encoding.encoding);
    return bytes;
  },

  writeFileSync(p, data, encoding) {
    const e = typeof encoding === "string" ? encoding : encoding && encoding.encoding;
    if (e === "utf8" || e === "utf-8" || typeof data === "string") {
      const f = std.open(String(p), "w");
      if (!f) throw new Error(`EACCES: cannot open '${p}' for writing`);
      try {
        f.puts(String(data));
      } finally {
        f.close();
      }
      return;
    }
    writeBytes(p, toBytes(data));
  },

  appendFileSync(p, data) {
    const prev = fsMod.existsSync(p) ? fsMod.readFileSync(p, "utf8") : "";
    fsMod.writeFileSync(p, prev + String(data));
  },

  mkdirSync(p, options) {
    const recursive = Boolean(options && (options === true || options.recursive));
    if (recursive) return mkdirp(p);
    if (statOf(p)) {
      const err = new Error(`EEXIST: file already exists, mkdir '${p}'`);
      err.code = "EEXIST";
      throw err;
    }
    os.mkdir(String(p), 0o755);
  },

  rmdirSync(p) {
    os.remove(String(p));
  },

  rmSync(p, options) {
    const st = statOf(p);
    if (!st) {
      if (options && options.force) return;
      throw new Error(`ENOENT: no such file or directory, rm '${p}'`);
    }
    if (isDirMode(st)) {
      if (!(options && options.recursive)) {
        const err = new Error(`EISDIR: illegal operation on a directory, rm '${p}'`);
        err.code = "EISDIR";
        throw err;
      }
      for (const name of fsMod.readdirSync(p)) {
        fsMod.rmSync(`${String(p).replace(/\/+$/, "")}/${name}`, options);
      }
    }
    os.remove(String(p));
  },

  unlinkSync(p) {
    os.remove(String(p));
  },

  readdirSync(p) {
    let entries = [];
    try {
      const res = os.readdir(String(p));
      entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
    } catch {
      entries = [];
    }
    return entries.filter((n) => n !== "." && n !== "..");
  },

  copyFileSync(from, to) {
    writeBytes(to, readBytes(from));
  },

  renameSync(from, to) {
    if (typeof os.rename !== "function") {
      throw missingCapability("fs.rename", "rspack_compat", "mbjs:os exposes no rename()");
    }
    os.rename(String(from), String(to));
  },

  realpathSync(p) {
    return String(p);
  },

  createReadStream() {
    throw missingCapability("fs.createReadStream", "@rspack/core asset pipeline", "mbjs has no stream layer for files");
  },

  createWriteStream() {
    throw missingCapability("fs.createWriteStream", "@rspack/core asset pipeline", "mbjs has no stream layer for files");
  },

  watch() {
    throw missingCapability("fs.watch", "@rspack/cli dev-server watcher", "mbjs:os has no filesystem notification API");
  },

  openSync() {
    throw missingCapability("fs.openSync", "rspack_compat", "file descriptors are not exposed to JS by mbjs");
  },

  promises: null
};

fsMod.promises = {
  async readFile(p, enc) {
    return fsMod.readFileSync(p, enc);
  },
  async writeFile(p, data, enc) {
    return fsMod.writeFileSync(p, data, enc);
  },
  async mkdir(p, options) {
    return fsMod.mkdirSync(p, options);
  },
  async stat(p) {
    return fsMod.statSync(p);
  },
  async readdir(p) {
    return fsMod.readdirSync(p);
  },
  async rm(p, options) {
    return fsMod.rmSync(p, options);
  },
  async unlink(p) {
    return fsMod.unlinkSync(p);
  },
  async rename(from, to) {
    return fsMod.renameSync(from, to);
  }
};

export default fsMod;
