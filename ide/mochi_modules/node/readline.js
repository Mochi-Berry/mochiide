// node:readline — line splitting over a readable stream, question(), async iteration.
import { EventEmitter } from "./events.js";
import { StringDecoder } from "./string_decoder.js";

export function Interface(input, output, completer, terminal) {
    if (!(this instanceof Interface)) return new Interface(input, output, completer, terminal);
    EventEmitter.call(this);
    let opts = input;
    if (!input || typeof input.on === "function") opts = { input, output, completer, terminal };
    this.input = opts.input; this.output = opts.output;
    this.terminal = !!(opts.terminal ?? (this.output && this.output.isTTY));
    this.line = ""; this.cursor = 0; this.history = [];
    this.crlfDelay = Math.max(100, opts.crlfDelay || 100);
    this._prompt = opts.prompt ?? "> ";
    this.closed = false; this._paused = false; this._questionCb = null;
    const dec = new StringDecoder("utf8");
    let buf = "", lastCR = false;
    this._onData = (chunk) => {
        buf += typeof chunk === "string" ? chunk : dec.write(chunk);
        let i;
        while ((i = buf.search(/\r\n|\r|\n/)) >= 0) {
            const nlLen = buf[i] === "\r" && buf[i + 1] === "\n" ? 2 : 1;
            if (lastCR && i === 0 && buf[0] === "\n") { buf = buf.slice(1); lastCR = false; continue; }
            lastCR = buf[i] === "\r" && nlLen === 1;
            const line = buf.slice(0, i);
            buf = buf.slice(i + nlLen);
            this._line(line);
        }
    };
    this._onEnd = () => { const rest = buf + dec.end(); buf = ""; if (rest) this._line(rest); this.close(); };
    if (this.input) { this.input.on("data", this._onData); this.input.on("end", this._onEnd); if (this.input.resume) this.input.resume(); }
}
Object.setPrototypeOf(Interface.prototype, EventEmitter.prototype);
Object.assign(Interface.prototype, {
    _line(line) {
        if (this._questionCb) { const cb = this._questionCb; this._questionCb = null; cb(line); return; }
        this.history.unshift(line);
        this.emit("line", line);
    },
    setPrompt(p) { this._prompt = p; },
    getPrompt() { return this._prompt; },
    prompt() { if (this.output) this.output.write(this._prompt); },
    question(query, options, cb) {
        if (typeof options === "function") { cb = options; options = {}; }
        if (this.closed) { const e = new Error("readline was closed"); e.code = "ERR_USE_AFTER_CLOSE"; throw e; }
        if (this.output) this.output.write(query);
        this._questionCb = cb;
        if (options && options.signal) options.signal.addEventListener("abort", () => { this._questionCb = null; }, { once: true });
    },
    write(d) { if (typeof d === "string") this._onData(d); },
    pause() { if (!this._paused) { this._paused = true; if (this.input && this.input.pause) this.input.pause(); this.emit("pause"); } return this; },
    resume() { if (this._paused) { this._paused = false; if (this.input && this.input.resume) this.input.resume(); this.emit("resume"); } return this; },
    close() {
        if (this.closed) return;
        this.closed = true;
        if (this.input) { this.input.removeListener("data", this._onData); this.input.removeListener("end", this._onEnd); if (this.input.pause) this.input.pause(); }
        this.emit("close");
    },
    getCursorPos() { return { rows: 0, cols: this.cursor }; },
    [Symbol.asyncIterator]() {
        const queue = [], waiters = [];
        let done = false;
        this.on("line", (l) => { const w = waiters.shift(); if (w) w({ value: l, done: false }); else queue.push(l); });
        this.on("close", () => { done = true; for (const w of waiters.splice(0)) w({ value: undefined, done: true }); });
        return {
            next: () => (queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : done ? Promise.resolve({ value: undefined, done: true }) : new Promise((r) => waiters.push(r))),
            return: () => { this.close(); return Promise.resolve({ value: undefined, done: true }); },
            [Symbol.asyncIterator]() { return this; },
        };
    },
});
if (Symbol.dispose) Interface.prototype[Symbol.dispose] = function () { this.close(); };

export function createInterface(input, output, completer, terminal) { return new Interface(input, output, completer, terminal); }
export function clearLine(stream, dir, cb) { stream.write(dir < 0 ? "\x1b[1K" : dir > 0 ? "\x1b[0K" : "\x1b[2K"); if (cb) queueMicrotask(cb); return true; }
export function clearScreenDown(stream, cb) { stream.write("\x1b[0J"); if (cb) queueMicrotask(cb); return true; }
export function cursorTo(stream, x, y, cb) { if (typeof y === "function") { cb = y; y = undefined; } stream.write(y === undefined ? `\x1b[${x + 1}G` : `\x1b[${y + 1};${x + 1}H`); if (cb) queueMicrotask(cb); return true; }
export function moveCursor(stream, dx, dy, cb) {
    let s = "";
    if (dx < 0) s += `\x1b[${-dx}D`; else if (dx > 0) s += `\x1b[${dx}C`;
    if (dy < 0) s += `\x1b[${-dy}A`; else if (dy > 0) s += `\x1b[${dy}B`;
    if (s) stream.write(s);
    if (cb) queueMicrotask(cb);
    return true;
}
export function emitKeypressEvents(stream) {
    if (stream._mochiKeypress) return;
    stream._mochiKeypress = true;
    stream.on("data", (d) => {
        const s = typeof d === "string" ? d : d.toString();
        for (const ch of s) {
            const key = { sequence: ch, name: ch === "\r" ? "return" : ch === "\x7f" ? "backspace" : ch === "\x1b" ? "escape" : ch.toLowerCase(), ctrl: ch.charCodeAt(0) < 27, meta: false, shift: ch !== ch.toLowerCase() };
            if (key.ctrl && ch.charCodeAt(0) >= 1) key.name = String.fromCharCode(ch.charCodeAt(0) + 96);
            stream.emit("keypress", ch, key);
        }
    });
}
import * as promises from "./readline/promises.js";
export { promises };
export default { Interface, createInterface, clearLine, clearScreenDown, cursorTo, moveCursor, emitKeypressEvents, promises };
