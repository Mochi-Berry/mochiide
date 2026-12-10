// Node-style errors (err.code) and errno mapping for the mbjs Node layer.
import * as os from "mbjs:os";
import * as std from "mbjs:std";

export function codeError(Base, code, message) {
    const e = new Base(message);
    e.code = code;
    return e;
}

export class NodeError extends Error {
    constructor(code, message) { super(message); this.code = code; }
    get name() { return "Error"; }
}

export function invalidArgType(name, expected, actual) {
    const got = actual === null ? "null" : typeof actual === "object" ? `an instance of ${actual.constructor?.name || "Object"}` : `type ${typeof actual} (${String(actual).slice(0, 25)})`;
    return codeError(TypeError, "ERR_INVALID_ARG_TYPE", `The "${name}" argument must be ${expected}. Received ${got}`);
}

/* The capability is not available on this host: a clear, named error instead of a crash. */
export function unsupported(what, why) {
    const e = new Error(`${what} is not supported by MochiBerry's Node layer${why ? ` (${why})` : ""}`);
    e.code = "ERR_MOCHI_UNSUPPORTED";
    return e;
}

const PLATFORM = os.platform;

// errno numbers -> codes; the table differs between Linux, macOS/BSD and Windows' CRT
const LINUX = { 1: "EPERM", 2: "ENOENT", 3: "ESRCH", 4: "EINTR", 5: "EIO", 9: "EBADF", 10: "ECHILD", 11: "EAGAIN", 12: "ENOMEM", 13: "EACCES", 14: "EFAULT", 16: "EBUSY", 17: "EEXIST", 18: "EXDEV", 19: "ENODEV", 20: "ENOTDIR", 21: "EISDIR", 22: "EINVAL", 23: "ENFILE", 24: "EMFILE", 25: "ENOTTY", 26: "ETXTBSY", 27: "EFBIG", 28: "ENOSPC", 29: "ESPIPE", 30: "EROFS", 31: "EMLINK", 32: "EPIPE", 36: "ENAMETOOLONG", 38: "ENOSYS", 39: "ENOTEMPTY", 40: "ELOOP", 95: "ENOTSUP", 98: "EADDRINUSE", 99: "EADDRNOTAVAIL", 104: "ECONNRESET", 110: "ETIMEDOUT", 111: "ECONNREFUSED" };
const DARWIN = { ...LINUX, 11: "EDEADLK", 35: "EAGAIN", 36: "EINPROGRESS", 62: "ELOOP", 63: "ENAMETOOLONG", 66: "ENOTEMPTY", 78: "ENOSYS", 45: "ENOTSUP", 48: "EADDRINUSE", 49: "EADDRNOTAVAIL", 54: "ECONNRESET", 60: "ETIMEDOUT", 61: "ECONNREFUSED" };
const WIN = { 1: "EPERM", 2: "ENOENT", 3: "ESRCH", 4: "EINTR", 5: "EIO", 9: "EBADF", 11: "EAGAIN", 12: "ENOMEM", 13: "EACCES", 16: "EBUSY", 17: "EEXIST", 18: "EXDEV", 20: "ENOTDIR", 21: "EISDIR", 22: "EINVAL", 24: "EMFILE", 28: "ENOSPC", 32: "EPIPE", 38: "ENAMETOOLONG", 40: "ENOSYS", 41: "ENOTEMPTY" };
const TABLE = PLATFORM === "darwin" ? DARWIN : PLATFORM === "win32" ? WIN : LINUX;
const REVERSE = Object.fromEntries(Object.entries(TABLE).map(([n, c]) => [c, Number(n)]));

export function errnoCode(errno) { return TABLE[Math.abs(errno)] || "UNKNOWN"; }
export function errnoNumber(code) { return REVERSE[code] || 0; }

/* fs-style error: "ENOENT: no such file or directory, open '/x'" */
export function uvError(errno, syscall, path, dest) {
    errno = Math.abs(errno);
    const code = errnoCode(errno);
    const desc = (std.strerror(errno) || code).toLowerCase();
    let msg = `${code}: ${desc}, ${syscall}`;
    if (path !== undefined) msg += ` '${path}'`;
    if (dest !== undefined) msg += ` -> '${dest}'`;
    const e = new Error(msg);
    e.errno = -errno;
    e.code = code;
    e.syscall = syscall;
    if (path !== undefined) e.path = path;
    if (dest !== undefined) e.dest = dest;
    return e;
}
