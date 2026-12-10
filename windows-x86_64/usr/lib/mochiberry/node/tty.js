// node:tty
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { Readable, Writable } from "./stream.js";

export function isatty(fd) { try { return !!os.isatty(fd | 0); } catch (_) { return false; } }

function colorDepth(env = {}) {
    const e = { ...Object.fromEntries(["TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR", "CI", "TERM_PROGRAM"].map((k) => [k, std.getenv(k)])), ...env };
    if (e.FORCE_COLOR !== undefined) return { "": 4, 0: 1, 1: 4, 2: 8, 3: 24 }[e.FORCE_COLOR] ?? 4;
    if (e.NO_COLOR !== undefined) return 1;
    if (e.COLORTERM === "truecolor" || e.COLORTERM === "24bit") return 24;
    const t = e.TERM || "";
    if (t === "dumb") return 1;
    if (/256/.test(t)) return 8;
    if (t || e.CI || os.platform === "win32") return 4;
    return 1;
}

export function ReadStream(fd) {
    if (!(this instanceof ReadStream)) return new ReadStream(fd);
    Readable.call(this);
    this.fd = fd; this.isTTY = true; this.isRaw = false;
}
Object.setPrototypeOf(ReadStream.prototype, Readable.prototype);
ReadStream.prototype._read = function () {};
ReadStream.prototype.setRawMode = function (on) { try { os.ttySetRaw(this.fd); } catch (_) { /* ignore */ } this.isRaw = !!on; return this; };

export function WriteStream(fd) {
    if (!(this instanceof WriteStream)) return new WriteStream(fd);
    Writable.call(this);
    this.fd = fd; this.isTTY = true;
    const sz = this.getWindowSize();
    this.columns = sz[0]; this.rows = sz[1];
}
Object.setPrototypeOf(WriteStream.prototype, Writable.prototype);
WriteStream.prototype._write = function (chunk, _enc, cb) {
    const b = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    os.write(this.fd, b.buffer, b.byteOffset, b.byteLength);
    cb();
};
WriteStream.prototype.getWindowSize = function () { try { const r = os.ttyGetWinSize(this.fd); if (r) return [r[0], r[1]]; } catch (_) { /* ignore */ } return [80, 24]; };
WriteStream.prototype.getColorDepth = function (env) { return colorDepth(env); };
WriteStream.prototype.hasColors = function (count = 16, env) { if (typeof count === "object") { env = count; count = 16; } return 2 ** colorDepth(env) >= count; };
WriteStream.prototype.clearLine = function (dir = 0, cb) { this.write(dir < 0 ? "\x1b[1K" : dir > 0 ? "\x1b[0K" : "\x1b[2K", cb); return true; };
WriteStream.prototype.clearScreenDown = function (cb) { this.write("\x1b[0J", cb); return true; };
WriteStream.prototype.cursorTo = function (x, y, cb) { if (typeof y === "function") { cb = y; y = undefined; } this.write(y === undefined ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`, cb); return true; };
WriteStream.prototype.moveCursor = function (dx, dy, cb) {
    let s = "";
    if (dx < 0) s += `\x1b[${-dx}D`; else if (dx > 0) s += `\x1b[${dx}C`;
    if (dy < 0) s += `\x1b[${-dy}A`; else if (dy > 0) s += `\x1b[${dy}B`;
    this.write(s, cb); return true;
};
export const _colorDepth = colorDepth;
export default { isatty, ReadStream, WriteStream };
