// node:fs for MochiBerry — sync core on mbjs:os, callback + promise APIs layered on top.
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { Buffer } from "./buffer.js";
import { EventEmitter } from "./events.js";
import { Readable, Writable } from "./stream.js";
import { uvError, codeError, unsupported } from "./_internal/errors.js";
import * as loop from "./_internal/loop.js";
import pathMod from "./path.js";

const IS_WIN = os.platform === "win32";
const O = {
    O_RDONLY: os.O_RDONLY ?? 0, O_WRONLY: os.O_WRONLY ?? 1, O_RDWR: os.O_RDWR ?? 2, O_CREAT: os.O_CREAT ?? 64,
    O_EXCL: os.O_EXCL ?? 128, O_TRUNC: os.O_TRUNC ?? 512, O_APPEND: os.O_APPEND ?? 1024, O_BINARY: os.O_BINARY ?? 0,
};
const S_IFMT = 0o170000, S_IFREG = 0o100000, S_IFDIR = 0o040000, S_IFLNK = 0o120000, S_IFCHR = 0o020000, S_IFBLK = 0o060000, S_IFIFO = 0o010000, S_IFSOCK = 0o140000;

export const constants = Object.freeze({
    F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
    O_RDONLY: O.O_RDONLY, O_WRONLY: O.O_WRONLY, O_RDWR: O.O_RDWR, O_CREAT: O.O_CREAT, O_EXCL: O.O_EXCL,
    O_TRUNC: O.O_TRUNC, O_APPEND: O.O_APPEND, O_NOCTTY: 256, O_DIRECTORY: 65536, O_NOFOLLOW: 131072, O_SYNC: 1052672, O_DSYNC: 4096,
    O_NONBLOCK: 2048, O_SYMLINK: 0, O_NOATIME: 262144,
    S_IFMT, S_IFREG, S_IFDIR, S_IFCHR, S_IFBLK, S_IFIFO, S_IFLNK, S_IFSOCK,
    S_IRWXU: 0o700, S_IRUSR: 0o400, S_IWUSR: 0o200, S_IXUSR: 0o100, S_IRWXG: 0o70, S_IRGRP: 0o40, S_IWGRP: 0o20, S_IXGRP: 0o10,
    S_IRWXO: 0o7, S_IROTH: 0o4, S_IWOTH: 0o2, S_IXOTH: 0o1,
    COPYFILE_EXCL: 1, COPYFILE_FICLONE: 2, COPYFILE_FICLONE_FORCE: 4,
    UV_FS_SYMLINK_DIR: 1, UV_FS_SYMLINK_JUNCTION: 2, UV_FS_COPYFILE_EXCL: 1, UV_DIRENT_UNKNOWN: 0, UV_DIRENT_FILE: 1, UV_DIRENT_DIR: 2, UV_DIRENT_LINK: 3,
});
export const F_OK = 0, R_OK = 4, W_OK = 2, X_OK = 1;

// ---------------- paths ----------------
function toPath(p, name = "path") {
    if (typeof p === "string") return p;
    if (p instanceof Uint8Array) return Buffer.from(p).toString();
    if (p && typeof p === "object" && (p.href !== undefined && p.protocol !== undefined)) {
        if (p.protocol !== "file:") throw codeError(TypeError, "ERR_INVALID_URL_SCHEME", "The URL must be of scheme file");
        return decodeURIComponent(p.pathname.replace(/^\/([a-zA-Z]:)/, "$1"));
    }
    const e = new TypeError(`The "${name}" argument must be of type string or an instance of Buffer or URL. Received ${p === null ? "null" : typeof p}`);
    e.code = "ERR_INVALID_ARG_TYPE";
    throw e;
}
const osPath = (p) => (IS_WIN ? p.replace(/\\/g, "/") : p);

function encOpt(options, def) {
    if (typeof options === "string") return options;
    if (options && options.encoding !== undefined) return options.encoding;
    return def;
}
const result = (s, enc) => (enc === "buffer" ? Buffer.from(s) : s);

// ---------------- Stats / Dirent ----------------
export class Stats {
    constructor(st) {
        this.dev = st.dev; this.mode = st.mode; this.nlink = st.nlink; this.uid = st.uid; this.gid = st.gid; this.rdev = st.rdev;
        this.blksize = 4096; this.ino = st.ino; this.size = st.size; this.blocks = st.blocks;
        this.atimeMs = st.atime; this.mtimeMs = st.mtime; this.ctimeMs = st.ctime; this.birthtimeMs = st.birthtime ?? st.ctime;
        this.atime = new Date(this.atimeMs); this.mtime = new Date(this.mtimeMs); this.ctime = new Date(this.ctimeMs); this.birthtime = new Date(this.birthtimeMs);
    }
    isFile() { return (this.mode & S_IFMT) === S_IFREG; }
    isDirectory() { return (this.mode & S_IFMT) === S_IFDIR; }
    isSymbolicLink() { return (this.mode & S_IFMT) === S_IFLNK; }
    isBlockDevice() { return (this.mode & S_IFMT) === S_IFBLK; }
    isCharacterDevice() { return (this.mode & S_IFMT) === S_IFCHR; }
    isFIFO() { return (this.mode & S_IFMT) === S_IFIFO; }
    isSocket() { return (this.mode & S_IFMT) === S_IFSOCK; }
}
class BigIntStats extends Stats {
    constructor(st) {
        super(st);
        for (const k of ["dev", "mode", "nlink", "uid", "gid", "rdev", "blksize", "ino", "size", "blocks"]) this[k] = BigInt(Math.trunc(this[k] || 0));
        for (const k of ["atime", "mtime", "ctime", "birthtime"]) { this[k + "Ms"] = BigInt(Math.trunc(st[k] ?? st.ctime)); this[k + "Ns"] = this[k + "Ms"] * 1000000n; }
    }
    isFile() { return (Number(this.mode) & S_IFMT) === S_IFREG; }
    isDirectory() { return (Number(this.mode) & S_IFMT) === S_IFDIR; }
    isSymbolicLink() { return (Number(this.mode) & S_IFMT) === S_IFLNK; }
}

export class Dirent {
    constructor(name, type, parentPath) { this.name = name; this._type = type; this.parentPath = parentPath; this.path = parentPath; }
    isFile() { return this._type === S_IFREG; }
    isDirectory() { return this._type === S_IFDIR; }
    isSymbolicLink() { return this._type === S_IFLNK; }
    isBlockDevice() { return this._type === S_IFBLK; }
    isCharacterDevice() { return this._type === S_IFCHR; }
    isFIFO() { return this._type === S_IFIFO; }
    isSocket() { return this._type === S_IFSOCK; }
}

// ---------------- sync core ----------------
function rawStat(path, follow, syscall) {
    const [st, err] = follow ? os.stat(osPath(path)) : os.lstat(osPath(path));
    if (err) throw uvError(err, syscall, path);
    return st;
}

export function statSync(p, options = {}) {
    const path = toPath(p);
    const [st, err] = os.stat(osPath(path));
    if (err) { if (options.throwIfNoEntry === false && Math.abs(err) === 2) return undefined; throw uvError(err, "stat", path); }
    return options.bigint ? new BigIntStats(st) : new Stats(st);
}
export function lstatSync(p, options = {}) {
    const path = toPath(p);
    const [st, err] = os.lstat(osPath(path));
    if (err) { if (options.throwIfNoEntry === false && Math.abs(err) === 2) return undefined; throw uvError(err, "lstat", path); }
    return options.bigint ? new BigIntStats(st) : new Stats(st);
}

const fdPaths = new Map();      // fd -> path (fstat, error messages)
const fdPos = new Map();        // fd -> logical position (for position=null reads after positional ones)

export function fstatSync(fd, options = {}) {
    if (fd <= 2 && !fdPaths.has(fd)) {
        const st = { dev: 0, mode: S_IFCHR | 0o620, nlink: 1, uid: 0, gid: 0, rdev: 0, ino: 0, size: 0, blocks: 0, atime: Date.now(), mtime: Date.now(), ctime: Date.now() };
        return options.bigint ? new BigIntStats(st) : new Stats(st);
    }
    const p = fdPaths.get(fd);
    if (p === undefined) throw uvError(9, "fstat");
    const st = rawStat(p, true, "fstat");
    return options.bigint ? new BigIntStats(st) : new Stats(st);
}

export function existsSync(p) {
    try { const path = toPath(p); return os.stat(osPath(path))[1] === 0; } catch (_) { return false; }
}

export function accessSync(p, mode = F_OK) {
    const path = toPath(p);
    const st = rawStat(path, true, "access");
    if (mode & W_OK && !(st.mode & 0o222)) throw uvError(13, "access", path);
    if (mode & X_OK && !(st.mode & 0o111) && !IS_WIN) throw uvError(13, "access", path);
}

function parseFlags(flag, def) {
    if (flag === undefined || flag === null) flag = def;
    if (typeof flag === "number") return flag;
    const B = O.O_BINARY;
    switch (flag) {
        case "r": case "rs": case "sr": return O.O_RDONLY | B;
        case "r+": case "rs+": case "sr+": return O.O_RDWR | B;
        case "w": return O.O_TRUNC | O.O_CREAT | O.O_WRONLY | B;
        case "wx": case "xw": return O.O_TRUNC | O.O_CREAT | O.O_WRONLY | O.O_EXCL | B;
        case "w+": return O.O_TRUNC | O.O_CREAT | O.O_RDWR | B;
        case "wx+": case "xw+": return O.O_TRUNC | O.O_CREAT | O.O_RDWR | O.O_EXCL | B;
        case "a": case "as": case "sa": return O.O_APPEND | O.O_CREAT | O.O_WRONLY | B;
        case "ax": case "xa": return O.O_APPEND | O.O_CREAT | O.O_WRONLY | O.O_EXCL | B;
        case "a+": case "as+": case "sa+": return O.O_APPEND | O.O_CREAT | O.O_RDWR | B;
        case "ax+": case "xa+": return O.O_APPEND | O.O_CREAT | O.O_RDWR | O.O_EXCL | B;
    }
    throw codeError(TypeError, "ERR_INVALID_ARG_VALUE", `The argument 'flags' is invalid. Received '${flag}'`);
}

export function openSync(p, flags, mode = 0o666) {
    const path = toPath(p);
    const fd = os.open(osPath(path), parseFlags(flags, "r"), typeof mode === "string" ? parseInt(mode, 8) : mode);
    if (fd < 0) throw uvError(fd, "open", path);
    fdPaths.set(fd, path);
    return fd;
}
export function closeSync(fd) {
    if (fd <= 2) return;
    const r = os.close(fd);
    fdPaths.delete(fd);
    fdPos.delete(fd);
    if (r < 0) throw uvError(r, "close");
}

function seekTo(fd, pos) {
    const r = os.seek(fd, typeof pos === "bigint" ? pos : BigInt(pos), std.SEEK_SET);
    if (typeof r === "number" && r < 0) throw uvError(r, "lseek");
}

export function readSync(fd, buffer, offsetOrOpts, length, position) {
    let offset = offsetOrOpts;
    if (offsetOrOpts !== null && typeof offsetOrOpts === "object" && !ArrayBuffer.isView(offsetOrOpts)) {
        ({ offset = 0, length = buffer.byteLength - offset, position = null } = offsetOrOpts);
    }
    offset = offset | 0;
    if (length === undefined) length = buffer.byteLength - offset;
    if (length === 0) return 0;
    if (position !== null && position !== undefined && position !== -1 && Number(position) >= 0) seekTo(fd, position);
    const n = os.read(fd, buffer.buffer, buffer.byteOffset + offset, length);
    if (n < 0) throw uvError(n, "read");
    return n;
}

export function writeSync(fd, data, offsetOrPos, lengthOrEnc, position) {
    let bytes, offset = 0, length;
    if (typeof data === "string") {
        bytes = Buffer.from(data, typeof lengthOrEnc === "string" ? lengthOrEnc : "utf8");
        position = offsetOrPos;
        length = bytes.length;
    } else {
        bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (offsetOrPos !== null && typeof offsetOrPos === "object") ({ offset = 0, length = bytes.byteLength - offset, position = null } = offsetOrPos);
        else { offset = offsetOrPos | 0; length = lengthOrEnc === undefined ? bytes.byteLength - offset : lengthOrEnc; }
    }
    if (position !== null && position !== undefined && typeof position !== "string" && Number(position) >= 0) seekTo(fd, position);
    let done = 0;
    while (done < length) {
        const n = os.write(fd, bytes.buffer, bytes.byteOffset + offset + done, length - done);
        if (n < 0) { if (n === -11 || n === -35) { os.sleep(1); continue; } throw uvError(n, "write"); }
        if (n === 0) break;
        done += n;
    }
    return done;
}

export function fsyncSync() {}
export const fdatasyncSync = fsyncSync;

function readAll(fd) {
    const chunks = [];
    let total = 0;
    for (;;) {
        const b = Buffer.allocUnsafe(65536);
        const n = os.read(fd, b.buffer, b.byteOffset, b.length);
        if (n < 0) throw uvError(n, "read");
        if (n === 0) break;
        chunks.push(n === b.length ? b : b.subarray(0, n));
        total += n;
    }
    return Buffer.concat(chunks, total);
}

export function readFileSync(p, options) {
    const enc = encOpt(options, null);
    const flag = options && typeof options === "object" ? options.flag : undefined;
    if (typeof p === "number") {
        const b = readAll(p);
        return enc ? b.toString(enc) : b;
    }
    const path = toPath(p);
    if (!flag || flag === "r") {
        if (enc === "utf8" || enc === "utf-8") {
            const s = std.loadFile(osPath(path));
            if (s !== null && s !== undefined) return s;
        } else {
            const u8 = std.loadFile(osPath(path), { binary: true });
            if (u8 !== null && u8 !== undefined) {
                const b = Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
                return enc ? b.toString(enc) : b;
            }
        }
        // why did it fail?
        const [st, err] = os.stat(osPath(path));
        if (err) throw uvError(err, "open", path);
        if ((st.mode & S_IFMT) === S_IFDIR) throw uvError(21, "read");
        if ((st.mode & S_IFMT) !== S_IFREG) {
            const fd = openSync(path, "r");
            try { const b = readAll(fd); return enc ? b.toString(enc) : b; } finally { closeSync(fd); }
        }
        throw uvError(13, "open", path);
    }
    const fd = openSync(path, flag);
    try {
        const b = readAll(fd);
        return enc ? b.toString(enc) : b;
    } finally { closeSync(fd); }
}

function dataBytes(data, enc) {
    if (typeof data === "string") return Buffer.from(data, enc || "utf8");
    if (data instanceof Uint8Array) return data;
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (data && typeof data === "object" && typeof data.toString === "function" && !(data instanceof ArrayBuffer)) return Buffer.from(String(data));
    throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView.');
}

export function writeFileSync(p, data, options) {
    const enc = encOpt(options, "utf8");
    const flag = options && typeof options === "object" && options.flag ? options.flag : "w";
    const mode = options && typeof options === "object" && options.mode !== undefined ? options.mode : 0o666;
    const bytes = dataBytes(data, enc);
    const isFd = typeof p === "number";
    const fd = isFd ? p : openSync(p, flag, mode);
    try { writeSync(fd, bytes, 0, bytes.byteLength, null); }
    finally { if (!isFd) closeSync(fd); }
}

export function appendFileSync(p, data, options) {
    const o = typeof options === "string" ? { encoding: options } : { ...(options || {}) };
    if (!o.flag) o.flag = "a";
    writeFileSync(p, data, o);
}

function direntType(full) {
    const [st, err] = os.lstat(osPath(full));
    return err ? 0 : st.mode & S_IFMT;
}

export function readdirSync(p, options) {
    const path = toPath(p);
    const enc = encOpt(options, "utf8");
    const withFileTypes = !!(options && typeof options === "object" && options.withFileTypes);
    const recursive = !!(options && typeof options === "object" && options.recursive);
    const list = (dir, rel) => {
        const [names, err] = os.readdir(osPath(dir));
        if (err) throw uvError(err, "scandir", dir);
        const out = [];
        for (const n of names.sort()) {
            if (n === "." || n === "..") continue;
            const full = dir.endsWith("/") ? dir + n : dir + "/" + n;
            const relName = rel ? rel + (IS_WIN ? "\\" : "/") + n : n;
            const type = withFileTypes || recursive ? direntType(full) : 0;
            out.push(withFileTypes ? new Dirent(enc === "buffer" ? Buffer.from(n) : n, type, rel ? pathMod.join(path, rel) : path) : result(relName, enc));
            if (recursive && type === S_IFDIR) out.push(...list(full, relName));
        }
        return out;
    };
    return list(path, "");
}

export function mkdirSync(p, options) {
    const path = toPath(p);
    const recursive = typeof options === "object" && options !== null && !!options.recursive;
    const mode = typeof options === "number" ? options : (options && options.mode !== undefined ? options.mode : 0o777);
    if (!recursive) {
        const r = os.mkdir(osPath(path), mode);
        if (r < 0) throw uvError(r, "mkdir", path);
        return undefined;
    }
    const abs = pathMod.resolve(path);
    let first;
    const parts = [];
    let cur = abs;
    while (!existsSync(cur)) {
        parts.unshift(cur);
        const parent = pathMod.dirname(cur);
        if (parent === cur) break;
        cur = parent;
    }
    if (existsSync(cur) && !statSync(cur).isDirectory()) throw uvError(20, "mkdir", path);
    for (const d of parts) {
        const r = os.mkdir(osPath(d), mode);
        if (r < 0 && Math.abs(r) !== 17) throw uvError(r, "mkdir", path);
        if (first === undefined) first = d;
    }
    return first;
}

export function mkdtempSync(prefix, options) {
    const enc = encOpt(options, "utf8");
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    for (let tries = 0; tries < 100; tries++) {
        let s = String(prefix);
        for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
        const r = os.mkdir(osPath(s), 0o700);
        if (r === 0) return result(s, enc);
        if (Math.abs(r) !== 17) throw uvError(r, "mkdtemp", prefix + "XXXXXX");
    }
    throw uvError(17, "mkdtemp", prefix + "XXXXXX");
}

export function rmdirSync(p, options) {
    const path = toPath(p);
    if (options && options.recursive) return rmSync(path, { recursive: true, force: false });
    const st = rawStat(path, false, "rmdir");
    if ((st.mode & S_IFMT) !== S_IFDIR) throw uvError(20, "rmdir", path);
    const r = os.remove(osPath(path));
    if (r < 0) throw uvError(r, "rmdir", path);
}

export function unlinkSync(p) {
    const path = toPath(p);
    const [st, err] = os.lstat(osPath(path));
    if (err) throw uvError(err, "unlink", path);
    if ((st.mode & S_IFMT) === S_IFDIR) throw uvError(IS_WIN ? 1 : 21, "unlink", path);
    const r = os.remove(osPath(path));
    if (r < 0) throw uvError(r, "unlink", path);
}

export function rmSync(p, options = {}) {
    const path = toPath(p);
    const [st, err] = os.lstat(osPath(path));
    if (err) { if (options.force && Math.abs(err) === 2) return; throw uvError(err, "rm", path); }
    if ((st.mode & S_IFMT) === S_IFDIR) {
        if (!options.recursive) { const e = uvError(21, "rm", path); e.code = "ERR_FS_EISDIR"; e.message = `Path is a directory: rm returned EISDIR (is a directory) ${path}`; throw e; }
        const [names, e2] = os.readdir(osPath(path));
        if (e2) throw uvError(e2, "rm", path);
        for (const n of names) if (n !== "." && n !== "..") rmSync(path + "/" + n, options);
    }
    const r = os.remove(osPath(path));
    if (r < 0 && !(options.force && Math.abs(r) === 2)) throw uvError(r, "rm", path);
}

export function renameSync(a, b) {
    const from = toPath(a, "oldPath"), to = toPath(b, "newPath");
    let r = os.rename(osPath(from), osPath(to));
    if (r < 0 && Math.abs(r) === 18) { cpSync(from, to, { recursive: true, force: true }); rmSync(from, { recursive: true, force: true }); r = 0; }   // EXDEV
    if (r < 0) throw uvError(r, "rename", from, to);
}

export function copyFileSync(a, b, mode = 0) {
    const src = toPath(a, "src"), dest = toPath(b, "dest");
    if (mode & constants.COPYFILE_EXCL && existsSync(dest)) throw uvError(17, "copyfile", src, dest);
    const st = rawStat(src, true, "copyfile");
    if ((st.mode & S_IFMT) === S_IFDIR) throw uvError(21, "copyfile", src, dest);
    const inFd = os.open(osPath(src), O.O_RDONLY | O.O_BINARY);
    if (inFd < 0) throw uvError(inFd, "copyfile", src, dest);
    const outFd = os.open(osPath(dest), O.O_WRONLY | O.O_CREAT | O.O_TRUNC | O.O_BINARY, st.mode & 0o777);
    if (outFd < 0) { os.close(inFd); throw uvError(outFd, "copyfile", src, dest); }
    try {
        const buf = new Uint8Array(1 << 17);
        for (;;) {
            const n = os.read(inFd, buf.buffer, 0, buf.length);
            if (n < 0) throw uvError(n, "copyfile", src, dest);
            if (n === 0) break;
            let off = 0;
            while (off < n) { const w = os.write(outFd, buf.buffer, off, n - off); if (w <= 0) throw uvError(w || 5, "copyfile", src, dest); off += w; }
        }
    } finally { os.close(inFd); os.close(outFd); }
    os.utimes(osPath(dest), st.atime, st.mtime);
}

export function cpSync(a, b, options = {}) {
    const src = toPath(a, "src"), dest = toPath(b, "dest");
    const st = options.dereference ? statSync(src) : lstatSync(src);
    if (options.filter && !options.filter(src, dest)) return;
    if (st.isDirectory()) {
        if (!options.recursive) { const e = new Error(`Recursive option is required to copy a directory: ${src}`); e.code = "ERR_FS_EISDIR"; throw e; }
        mkdirSync(dest, { recursive: true });
        for (const n of readdirSync(src)) cpSync(src + "/" + n, dest + "/" + n, options);
    } else if (st.isSymbolicLink()) {
        const target = readlinkSync(src);
        if (existsSync(dest) || lstatSync(dest, { throwIfNoEntry: false })) { if (options.force === false) return; unlinkSync(dest); }
        symlinkSync(target, dest);
    } else {
        if (existsSync(dest)) {
            if (options.errorOnExist && options.force === false) { const e = new Error(`Target already exists: cp returned EEXIST (${dest} already exists)`); e.code = "ERR_FS_CP_EEXIST"; throw e; }
            if (options.force === false) return;
        }
        copyFileSync(src, dest);
        if (options.preserveTimestamps) utimesSync(dest, st.atime, st.mtime);
    }
}

export function realpathSync(p, options) {
    const path = toPath(p);
    const [r, err] = os.realpath(osPath(path));
    if (err) throw uvError(err, "realpath", path);
    return result(IS_WIN ? r.replace(/\//g, "\\") : r, encOpt(options, "utf8"));
}
realpathSync.native = realpathSync;

export function readlinkSync(p, options) {
    const path = toPath(p);
    const [r, err] = os.readlink(osPath(path));
    if (err) throw uvError(err, "readlink", path);
    return result(r, encOpt(options, "utf8"));
}

export function symlinkSync(target, p, type) {
    const path = toPath(p);
    const r = os.symlink(String(target), osPath(path));
    if (r < 0) throw uvError(r, "symlink", String(target), path);
}

function shell(args, syscall, path) {
    if (IS_WIN) return;
    const r = os.exec(args, { block: true, usePath: true });
    if (r !== 0) throw uvError(1, syscall, path);
}
export function linkSync(existing, p) {
    const a = toPath(existing, "existingPath"), b = toPath(p, "newPath");
    if (existsSync(b)) throw uvError(17, "link", a, b);
    if (!existsSync(a)) throw uvError(2, "link", a, b);
    shell(["ln", a, b], "link", a);
}
export function chmodSync(p, mode) {
    const path = toPath(p);
    if (!existsSync(path)) throw uvError(2, "chmod", path);
    shell(["chmod", (typeof mode === "string" ? parseInt(mode, 8) : mode).toString(8), path], "chmod", path);
}
export const lchmodSync = chmodSync;
export function fchmodSync(fd, mode) { const p = fdPaths.get(fd); if (p) chmodSync(p, mode); }
export function chownSync(p, uid, gid) { const path = toPath(p); if (!existsSync(path)) throw uvError(2, "chown", path); shell(["chown", `${uid}:${gid}`, path], "chown", path); }
export const lchownSync = chownSync;
export function fchownSync(fd, uid, gid) { const p = fdPaths.get(fd); if (p) chownSync(p, uid, gid); }

const toMs = (t) => (t instanceof Date ? t.getTime() : typeof t === "string" ? Number(t) * 1000 : Number(t) * 1000);
export function utimesSync(p, atime, mtime) {
    const path = toPath(p);
    const r = os.utimes(osPath(path), toMs(atime), toMs(mtime));
    if (r < 0) throw uvError(r, "utime", path);
}
export const lutimesSync = utimesSync;
export function futimesSync(fd, atime, mtime) { const p = fdPaths.get(fd); if (p) utimesSync(p, atime, mtime); }

export function truncateSync(p, len = 0) {
    if (typeof p === "number") return ftruncateSync(p, len);
    const path = toPath(p);
    const data = readFileSync(path);
    const out = len <= data.length ? data.subarray(0, len) : Buffer.concat([data, Buffer.alloc(len - data.length)]);
    writeFileSync(path, out);
}
export function ftruncateSync(fd, len = 0) {
    const p = fdPaths.get(fd);
    if (!p) throw unsupported("fs.ftruncate on this descriptor");
    truncateSync(p, len);
}

export function readvSync(fd, buffers, position) {
    let total = 0;
    for (const b of buffers) { const n = readSync(fd, b, 0, b.byteLength, position == null ? null : position + total); total += n; if (n < b.byteLength) break; }
    return total;
}
export function writevSync(fd, buffers, position) {
    let total = 0;
    for (const b of buffers) total += writeSync(fd, b, 0, b.byteLength, position == null ? null : position + total);
    return total;
}

export function statfsSync() { return { type: 0, bsize: 4096, blocks: 0, bfree: 0, bavail: 0, files: 0, ffree: 0 }; }

export class Dir {
    constructor(path, entries) { this.path = path; this._entries = entries; this._closed = false; }
    readSync() { return this._entries.shift() || null; }
    read(cb) { const r = Promise.resolve(this.readSync()); if (cb) { r.then((v) => cb(null, v), cb); return; } return r; }
    closeSync() { this._closed = true; }
    close(cb) { this.closeSync(); if (cb) { loop.nextTick(cb, null); return; } return Promise.resolve(); }
    async *[Symbol.asyncIterator]() { let e; while ((e = this.readSync()) !== null) yield e; this.closeSync(); }
    *[Symbol.iterator]() { let e; while ((e = this.readSync()) !== null) yield e; }
}
export function opendirSync(p, options) {
    const path = toPath(p);
    return new Dir(path, readdirSync(path, { ...(options || {}), withFileTypes: true }));
}

export function existsSyncNoThrow(p) { return existsSync(p); }

// ---------------- callback API ----------------
function cbify(syncFn, name) {
    const f = function (...args) {
        let cb = args[args.length - 1];
        if (typeof cb !== "function") {
            const e = new TypeError(`The "cb" argument must be of type function. Received ${typeof cb}`);
            e.code = "ERR_INVALID_ARG_TYPE";
            throw e;
        }
        args.pop();
        let res, err = null;
        try { res = syncFn(...args); } catch (e) { err = e; }
        loop.setImmediate(() => (err ? cb(err) : cb(null, res)));
    };
    Object.defineProperty(f, "name", { value: name });
    return f;
}

export const stat = cbify(statSync, "stat");
export const lstat = cbify(lstatSync, "lstat");
export const fstat = cbify(fstatSync, "fstat");
export const access = cbify(accessSync, "access");
export const open = cbify((p, flags, mode) => openSync(p, typeof flags === "function" ? undefined : flags, mode), "open");
export const close = function close(fd, cb) { let err = null; try { closeSync(fd); } catch (e) { err = e; } if (typeof cb === "function") loop.setImmediate(() => cb(err)); };
export const readFile = cbify(readFileSync, "readFile");
export const writeFile = cbify(writeFileSync, "writeFile");
export const appendFile = cbify(appendFileSync, "appendFile");
export const readdir = cbify(readdirSync, "readdir");
export const mkdir = cbify(mkdirSync, "mkdir");
export const mkdtemp = cbify(mkdtempSync, "mkdtemp");
export const rmdir = cbify(rmdirSync, "rmdir");
export const rm = cbify(rmSync, "rm");
export const unlink = cbify(unlinkSync, "unlink");
export const rename = cbify(renameSync, "rename");
export const copyFile = cbify(copyFileSync, "copyFile");
export const cp = cbify(cpSync, "cp");
export const realpath = cbify(realpathSync, "realpath");
realpath.native = realpath;
export const readlink = cbify(readlinkSync, "readlink");
export const symlink = cbify(symlinkSync, "symlink");
export const link = cbify(linkSync, "link");
export const chmod = cbify(chmodSync, "chmod");
export const lchmod = chmod;
export const fchmod = cbify(fchmodSync, "fchmod");
export const chown = cbify(chownSync, "chown");
export const lchown = chown;
export const fchown = cbify(fchownSync, "fchown");
export const utimes = cbify(utimesSync, "utimes");
export const lutimes = utimes;
export const futimes = cbify(futimesSync, "futimes");
export const truncate = cbify(truncateSync, "truncate");
export const ftruncate = cbify(ftruncateSync, "ftruncate");
export const fsync = cbify(fsyncSync, "fsync");
export const fdatasync = fsync;
export const statfs = cbify(statfsSync, "statfs");
export const opendir = cbify(opendirSync, "opendir");
export const readv = cbify(readvSync, "readv");
export const writev = cbify(writevSync, "writev");
export function read(fd, buffer, offset, length, position, cb) {
    if (typeof buffer === "function") { cb = buffer; buffer = Buffer.alloc(16384); offset = 0; length = buffer.length; position = null; }
    else if (typeof offset === "function") { cb = offset; offset = 0; length = buffer.byteLength; position = null; }
    else if (typeof offset === "object" && offset !== null && typeof length === "function") { cb = length; ({ offset = 0, length = buffer.byteLength - offset, position = null } = offset); }
    let n, err = null;
    try { n = readSync(fd, buffer, offset, length, position); } catch (e) { err = e; }
    loop.setImmediate(() => (err ? cb(err) : cb(null, n, buffer)));
}
export function write(fd, data, ...rest) {
    const cb = rest.pop();
    let n, err = null;
    try { n = writeSync(fd, data, ...rest); } catch (e) { err = e; }
    loop.setImmediate(() => (err ? cb(err) : cb(null, n, data)));
}
export function exists(p, cb) { const r = existsSync(p); loop.setImmediate(() => cb(r)); }

// ---------------- streams ----------------
export function ReadStream(path, options) { return new ReadStreamImpl(path, options); }
class ReadStreamImpl extends Readable {
    constructor(path, options = {}) {
        if (typeof options === "string") options = { encoding: options };
        super({ highWaterMark: options.highWaterMark ?? 65536, encoding: options.encoding, emitClose: options.emitClose !== false, autoDestroy: options.autoClose !== false });
        this.path = path === undefined || path === null ? undefined : toPath(path);
        this.fd = options.fd ?? null;
        this.flags = options.flags ?? "r";
        this.mode = options.mode ?? 0o666;
        this.start = options.start;
        this.end = options.end ?? Infinity;
        this.pos = this.start;
        this.bytesRead = 0;
        this.autoClose = options.autoClose !== false;
        this.pending = this.fd === null;
        if (this.fd === null) {
            loop.nextTick(() => {
                try { this.fd = openSync(this.path, this.flags, this.mode); this.pending = false; this.emit("open", this.fd); this.emit("ready"); }
                catch (e) { this.destroy(e); }
            });
        }
    }
    _read(n) {
        if (this.fd === null) { this.once("open", () => this._read(n)); return; }
        const toRead = Math.min(n, this.end === Infinity ? n : this.end - (this.pos ?? this.bytesRead) + 1);
        if (toRead <= 0) { this.push(null); return; }
        const buf = Buffer.allocUnsafe(toRead);
        let got;
        try { got = readSync(this.fd, buf, 0, toRead, this.pos === undefined ? null : this.pos); }
        catch (e) { this.destroy(e); return; }
        if (this.pos !== undefined) this.pos += got;
        this.bytesRead += got;
        this.push(got > 0 ? buf.subarray(0, got) : null);
    }
    _destroy(err, cb) {
        if (this.fd !== null && this.autoClose && typeof this.fd === "number") { try { closeSync(this.fd); } catch (_) { /* ignore */ } this.fd = null; this.emit("close"); }
        cb(err);
    }
    close(cb) { this.destroy(); if (cb) this.once("close", cb); }
}
ReadStream.prototype = ReadStreamImpl.prototype;

export function WriteStream(path, options) { return new WriteStreamImpl(path, options); }
class WriteStreamImpl extends Writable {
    constructor(path, options = {}) {
        if (typeof options === "string") options = { encoding: options };
        super({ decodeStrings: true, defaultEncoding: options.encoding || "utf8", emitClose: options.emitClose !== false, autoDestroy: options.autoClose !== false });
        this.path = path === undefined || path === null ? undefined : toPath(path);
        this.fd = options.fd ?? null;
        this.flags = options.flags ?? "w";
        this.mode = options.mode ?? 0o666;
        this.start = options.start;
        this.pos = this.start;
        this.bytesWritten = 0;
        this.autoClose = options.autoClose !== false;
        this.pending = this.fd === null;
        if (this.fd === null) {
            try { this.fd = openSync(this.path, this.flags, this.mode); this.pending = false; loop.nextTick(() => { this.emit("open", this.fd); this.emit("ready"); }); }
            catch (e) { loop.nextTick(() => this.destroy(e)); }
        }
    }
    _write(chunk, enc, cb) {
        try {
            const n = writeSync(this.fd, chunk, 0, chunk.length, this.pos === undefined ? null : this.pos);
            if (this.pos !== undefined) this.pos += n;
            this.bytesWritten += n;
            cb();
        } catch (e) { cb(e); }
    }
    _destroy(err, cb) {
        if (this.fd !== null && this.autoClose) { try { closeSync(this.fd); } catch (_) { /* ignore */ } this.fd = null; }
        cb(err);
    }
    close(cb) { if (cb) this.once("close", cb); this.end(); }
    destroySoon() { this.end(); }
}
WriteStream.prototype = WriteStreamImpl.prototype;

export function createReadStream(path, options) { return new ReadStreamImpl(path, options); }
export function createWriteStream(path, options) { return new WriteStreamImpl(path, options); }

// ---------------- watching (polling) ----------------
function snapshot(path, recursive) {
    const map = new Map();
    const walk = (p, rel, depth) => {
        const [st, err] = os.stat(osPath(p));
        if (err) return;
        map.set(rel, `${st.mtime}:${st.size}:${st.mode}`);
        if ((st.mode & S_IFMT) === S_IFDIR && (depth === 0 || recursive)) {
            const [names] = os.readdir(osPath(p));
            for (const n of names || []) if (n !== "." && n !== "..") walk(p + "/" + n, rel ? rel + "/" + n : n, depth + 1);
        }
    };
    walk(path, "", 0);
    return map;
}

export class FSWatcher extends EventEmitter {
    constructor(path, options, listener) {
        super();
        this._path = path;
        this._recursive = !!options.recursive;
        this._snap = snapshot(path, this._recursive);
        this._enc = options.encoding;
        if (listener) this.on("change", listener);
        this._timer = loop.setInterval(() => this._poll(), options.interval || 200);
        if (options.persistent === false) this._timer.unref();
    }
    _poll() {
        const next = snapshot(this._path, this._recursive);
        if (!next.has("") && this._snap.has("")) { this.close(); return; }
        for (const [k, v] of next) {
            const before = this._snap.get(k);
            if (before === undefined) this.emit("change", "rename", k || pathMod.basename(this._path));
            else if (before !== v && k !== "") this.emit("change", "change", k);
            else if (before !== v && k === "" && !next.size) this.emit("change", "change", pathMod.basename(this._path));
        }
        for (const k of this._snap.keys()) if (!next.has(k)) this.emit("change", "rename", k || pathMod.basename(this._path));
        if (next.size === 1 && this._snap.size === 1 && next.get("") !== this._snap.get("")) this.emit("change", "change", pathMod.basename(this._path));
        this._snap = next;
    }
    close() { if (this._timer) { this._timer.close(); this._timer = null; this.emit("close"); } }
    ref() { if (this._timer) this._timer.ref(); return this; }
    unref() { if (this._timer) this._timer.unref(); return this; }
}

export function watch(filename, options, listener) {
    if (typeof options === "function") { listener = options; options = {}; }
    if (typeof options === "string") options = { encoding: options };
    const path = toPath(filename);
    if (!existsSync(path)) throw uvError(2, "watch", path);
    return new FSWatcher(path, options || {}, listener);
}

export class StatWatcher extends EventEmitter {
    constructor(path, interval, persistent) {
        super();
        this._path = path;
        this._prev = this._stat();
        this._timer = loop.setInterval(() => {
            const cur = this._stat();
            if (cur.mtimeMs !== this._prev.mtimeMs || cur.size !== this._prev.size || cur.ino !== this._prev.ino) {
                const prev = this._prev;
                this._prev = cur;
                this.emit("change", cur, prev);
            }
        }, interval);
        if (!persistent) this._timer.unref();
    }
    _stat() { return statSync(this._path, { throwIfNoEntry: false }) || new Stats({ dev: 0, mode: 0, nlink: 0, uid: 0, gid: 0, rdev: 0, ino: 0, size: 0, blocks: 0, atime: 0, mtime: 0, ctime: 0 }); }
    stop() { if (this._timer) { this._timer.close(); this._timer = null; this.emit("stop"); } }
    ref() { this._timer && this._timer.ref(); return this; }
    unref() { this._timer && this._timer.unref(); return this; }
}
const statWatchers = new Map();
export function watchFile(filename, options, listener) {
    if (typeof options === "function") { listener = options; options = {}; }
    const path = toPath(filename);
    let w = statWatchers.get(path);
    if (!w) { w = new StatWatcher(path, (options && options.interval) || 5007, !(options && options.persistent === false)); statWatchers.set(path, w); }
    w.on("change", listener);
    return w;
}
export function unwatchFile(filename, listener) {
    const path = toPath(filename);
    const w = statWatchers.get(path);
    if (!w) return;
    if (listener) w.removeListener("change", listener); else w.removeAllListeners("change");
    if (w.listenerCount("change") === 0) { w.stop(); statWatchers.delete(path); }
}

// ---------------- promises ----------------
export class FileHandle extends EventEmitter {
    constructor(fd) { super(); this.fd = fd; }
    getAsyncId() { return this.fd; }
    async read(buffer, offset, length, position) {
        if (buffer === undefined || (buffer && !ArrayBuffer.isView(buffer) && typeof buffer === "object")) {
            const o = buffer || {};
            buffer = o.buffer || Buffer.alloc(16384); offset = o.offset || 0; length = o.length ?? buffer.byteLength - offset; position = o.position ?? null;
        }
        const bytesRead = readSync(this.fd, buffer, offset ?? 0, length ?? buffer.byteLength - (offset ?? 0), position ?? null);
        return { bytesRead, buffer };
    }
    async write(data, ...rest) { const bytesWritten = writeSync(this.fd, data, ...rest); return { bytesWritten, buffer: data }; }
    async readFile(options) { return readFileSync(this.fd, options); }
    async writeFile(data, options) { writeFileSync(this.fd, data, options); }
    async appendFile(data, options) { writeFileSync(this.fd, data, options); }
    async stat(options) { return fstatSync(this.fd, options); }
    async truncate(len) { ftruncateSync(this.fd, len); }
    async sync() {}
    async datasync() {}
    async chmod(mode) { fchmodSync(this.fd, mode); }
    async chown(u, g) { fchownSync(this.fd, u, g); }
    async utimes(a, m) { futimesSync(this.fd, a, m); }
    async readv(buffers, position) { return { bytesRead: readvSync(this.fd, buffers, position), buffers }; }
    async writev(buffers, position) { return { bytesWritten: writevSync(this.fd, buffers, position), buffers }; }
    async close() { if (this.fd !== -1) { closeSync(this.fd); this.fd = -1; this.emit("close"); } }
    async [Symbol.asyncDispose]() { return this.close(); }
    createReadStream(options) { return createReadStream(null, { ...options, fd: this.fd }); }
    createWriteStream(options) { return createWriteStream(null, { ...options, fd: this.fd }); }
    async *readLines() { const text = readFileSync(this.fd, "utf8"); for (const l of text.split(/\r?\n/)) yield l; }
    readableWebStream() { throw unsupported("FileHandle.readableWebStream"); }
}

const P = (fn) => async (...args) => fn(...args);
export const promises = {
    access: P(accessSync), appendFile: P((p, d, o) => (p instanceof FileHandle ? p.appendFile(d, o) : appendFileSync(p, d, o))),
    chmod: P(chmodSync), chown: P(chownSync), copyFile: P(copyFileSync), cp: P(cpSync), lchmod: P(chmodSync), lchown: P(chownSync),
    link: P(linkSync), lstat: P(lstatSync), lutimes: P(utimesSync), mkdir: P(mkdirSync), mkdtemp: P(mkdtempSync),
    open: P((p, flags, mode) => new FileHandle(openSync(p, flags, mode))), opendir: P(opendirSync),
    readdir: P(readdirSync), readFile: P((p, o) => (p instanceof FileHandle ? p.readFile(o) : readFileSync(p, o))), readlink: P(readlinkSync),
    realpath: P(realpathSync), rename: P(renameSync), rm: P(rmSync), rmdir: P(rmdirSync), stat: P(statSync), statfs: P(statfsSync),
    symlink: P(symlinkSync), truncate: P(truncateSync), unlink: P(unlinkSync), utimes: P(utimesSync),
    writeFile: P((p, d, o) => (p instanceof FileHandle ? p.writeFile(d, o) : writeFileSync(p, d, o))),
    watch(filename, options = {}) {
        const w = watch(filename, options);
        const queue = [], waiters = [];
        w.on("change", (eventType, filename) => { const ev = { eventType, filename }; const r = waiters.shift(); if (r) r({ value: ev, done: false }); else queue.push(ev); });
        if (options.signal) options.signal.addEventListener("abort", () => { w.close(); for (const r of waiters.splice(0)) r({ value: undefined, done: true }); }, { once: true });
        return {
            next: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise((r) => waiters.push(r))),
            return: () => { w.close(); return Promise.resolve({ value: undefined, done: true }); },
            [Symbol.asyncIterator]() { return this; },
        };
    },
    constants,
    FileHandle,
};

export function openAsBlob(p) { return Promise.resolve(new globalThis.Blob([readFileSync(p)])); }

const fs = {
    constants, F_OK, R_OK, W_OK, X_OK, Stats, Dirent, Dir, FSWatcher, StatWatcher, ReadStream, WriteStream, FileHandle,
    statSync, lstatSync, fstatSync, existsSync, accessSync, openSync, closeSync, readSync, writeSync, fsyncSync, fdatasyncSync,
    readFileSync, writeFileSync, appendFileSync, readdirSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync, rmSync, renameSync,
    copyFileSync, cpSync, realpathSync, readlinkSync, symlinkSync, linkSync, chmodSync, lchmodSync, fchmodSync, chownSync,
    lchownSync, fchownSync, utimesSync, lutimesSync, futimesSync, truncateSync, ftruncateSync, readvSync, writevSync,
    statfsSync, opendirSync,
    stat, lstat, fstat, access, open, close, readFile, writeFile, appendFile, readdir, mkdir, mkdtemp, rmdir, rm, unlink,
    rename, copyFile, cp, realpath, readlink, symlink, link, chmod, lchmod, fchmod, chown, lchown, fchown, utimes, lutimes,
    futimes, truncate, ftruncate, fsync, fdatasync, statfs, opendir, readv, writev, read, write, exists,
    createReadStream, createWriteStream, watch, watchFile, unwatchFile, openAsBlob, promises,
};
export default fs;
