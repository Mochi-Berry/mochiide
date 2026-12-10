// node:stream for MochiBerry — a compact implementation of Node's stream semantics
// (flowing/paused modes, backpressure, objectMode, destroy, async iteration, pipeline).
// Constructors are plain functions so legacy code can call Readable.call(this, opts).
import { EventEmitter } from "./events.js";
import { Buffer } from "./buffer.js";
import { nextTick } from "./_internal/loop.js";

function toChunk(chunk, encoding, objectMode) {
    if (objectMode) return chunk;
    if (typeof chunk === "string") return Buffer.from(chunk, encoding);
    if (chunk instanceof Buffer) return chunk;
    if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const e = new TypeError('The "chunk" argument must be of type string or an instance of Buffer or Uint8Array');
    e.code = "ERR_INVALID_ARG_TYPE";
    throw e;
}
const chunkLen = (c, objectMode) => (objectMode ? 1 : c.length);

function inherit(Ctor, Base) {
    Object.setPrototypeOf(Ctor.prototype, Base.prototype);
    Object.setPrototypeOf(Ctor, Base);
}

// ---------------- Stream (legacy base) ----------------
export function Stream(opts) { EventEmitter.call(this, opts); }
inherit(Stream, EventEmitter);
Stream.prototype.pipe = function (dest, options) {
    const source = this;
    source.on("data", (chunk) => { if (dest.writable && dest.write(chunk) === false && source.pause) source.pause(); });
    dest.on("drain", () => { if (source.readable && source.resume) source.resume(); });
    if (!options || options.end !== false) source.on("end", () => dest.end());
    dest.emit("pipe", source);
    return dest;
};

// ---------------- Readable ----------------
export function Readable(options = {}) {
    if (!(this instanceof Readable)) return new Readable(options);
    Stream.call(this, options);
    const objectMode = !!(options.objectMode || options.readableObjectMode);
    this._readableState = {
        objectMode,
        highWaterMark: options.highWaterMark ?? options.readableHighWaterMark ?? (objectMode ? 16 : 65536),
        buffer: [], length: 0, flowing: null, ended: false, endEmitted: false, reading: false,
        sync: false, needReadable: false, emittedReadable: false, encoding: null, decoder: null,
        destroyed: false, errored: null, closed: false, pipes: [], readingMore: false, dataEmitted: false,
        autoDestroy: options.autoDestroy !== false, emitClose: options.emitClose !== false, constructed: true,
    };
    if (options.encoding) this.setEncoding(options.encoding);
    if (typeof options.read === "function") this._read = options.read;
    if (typeof options.destroy === "function") this._destroy = options.destroy;
    if (typeof options.construct === "function") this._construct = options.construct;
    if (options.signal) addAbortSignal(options.signal, this);
    this.readable = true;
    if (typeof this._construct === "function") constructStream(this);
}
inherit(Readable, Stream);

function constructStream(stream) {
    const rs = stream._readableState, ws = stream._writableState;
    if (rs) rs.constructed = false;
    if (ws) ws.constructed = false;
    nextTick(() => {
        stream._construct((err) => {
            if (rs) rs.constructed = true;
            if (ws) ws.constructed = true;
            if (err) { stream.destroy(err); return; }
            if (rs && (rs.needReadable || rs.flowing)) maybeRead(stream);
            if (ws) clearBuffer(stream, ws);
        });
    });
}

Object.defineProperties(Readable.prototype, {
    readableLength: { get() { return this._readableState.length; } },
    readableHighWaterMark: { get() { return this._readableState.highWaterMark; } },
    readableObjectMode: { get() { return this._readableState.objectMode; } },
    readableEnded: { get() { return this._readableState.endEmitted; } },
    readableFlowing: { get() { return this._readableState.flowing; }, set(v) { this._readableState.flowing = v; } },
    readableEncoding: { get() { return this._readableState.encoding; } },
    readableAborted: { get() { const s = this._readableState; return (s.destroyed || !!s.errored) && !s.endEmitted; } },
    readableDidRead: { get() { return this._readableState.dataEmitted; } },
    destroyed: {
        get() { return (this._readableState || this._writableState).destroyed; },
        set(v) { if (this._readableState) this._readableState.destroyed = v; if (this._writableState) this._writableState.destroyed = v; },
    },
    errored: { get() { return (this._readableState || this._writableState).errored; } },
    closed: { get() { return (this._readableState || this._writableState).closed; } },
});

Readable.prototype._read = function () {
    const e = new Error("The _read() method is not implemented");
    e.code = "ERR_METHOD_NOT_IMPLEMENTED";
    this.destroy(e);
};

Readable.prototype.push = function (chunk, encoding) { return readableAdd(this, chunk, encoding, false); };
Readable.prototype.unshift = function (chunk, encoding) { return readableAdd(this, chunk, encoding, true); };

function readableAdd(stream, chunk, encoding, front) {
    const s = stream._readableState;
    if (chunk === null) {
        s.reading = false;
        if (!s.ended) {
            s.ended = true;
            if (s.decoder) {
                const rest = s.decoder.end();
                if (rest) { s.buffer.push(rest); s.length += s.objectMode ? 1 : rest.length; }
            }
            emitReadable(stream);
        }
        return false;
    }
    if (s.destroyed) return false;
    if (s.ended && !front) {
        const e = new Error("stream.push() after EOF");
        e.code = "ERR_STREAM_PUSH_AFTER_EOF";
        stream.destroy(e);
        return false;
    }
    if (!s.objectMode) {
        chunk = typeof chunk === "string" ? Buffer.from(chunk, encoding || "utf8") : toChunk(chunk, encoding, false);
        if (s.decoder) chunk = s.decoder.write(chunk);
    }
    s.reading = false;
    if (!s.objectMode && chunk.length === 0) return s.length < s.highWaterMark;
    if (s.flowing && s.length === 0 && !s.sync && stream.listenerCount("data") > 0) {
        s.dataEmitted = true;
        stream.emit("data", chunk);
    } else {
        s.length += chunkLen(chunk, s.objectMode);
        if (front) s.buffer.unshift(chunk); else s.buffer.push(chunk);
        if (s.needReadable) emitReadable(stream);
    }
    maybeReadMore(stream);
    return s.length < s.highWaterMark;
}

function emitReadable(stream) {
    const s = stream._readableState;
    s.needReadable = false;
    if (!s.emittedReadable) {
        s.emittedReadable = true;
        nextTick(() => {
            if (!s.destroyed && (s.length || s.ended)) {
                stream.emit("readable");
                s.emittedReadable = false;
            } else s.emittedReadable = false;
            s.needReadable = !s.flowing && !s.ended && s.length <= s.highWaterMark;
            flow(stream);
        });
    }
}

function maybeReadMore(stream) {
    const s = stream._readableState;
    if (s.readingMore || !s.constructed) return;
    s.readingMore = true;
    nextTick(() => {
        while (!s.reading && !s.ended && !s.destroyed && (s.length < s.highWaterMark || (s.flowing && s.length === 0))) {
            const len = s.length;
            stream.read(0);
            if (len === s.length) break;
        }
        s.readingMore = false;
    });
}

function maybeRead(stream) {
    const s = stream._readableState;
    if (!s.reading && !s.ended && s.constructed && !s.destroyed) {
        s.reading = true;
        s.sync = true;
        stream._read(s.highWaterMark);
        s.sync = false;
    }
}

function takeChunk(s, n) {
    if (s.objectMode || n >= s.length || n === undefined) {
        let ret;
        if (s.objectMode) ret = s.buffer.shift();
        else if (s.decoder || typeof s.buffer[0] === "string") ret = s.buffer.join("");
        else ret = s.buffer.length === 1 ? s.buffer[0] : Buffer.concat(s.buffer, s.length);
        if (s.objectMode) s.length -= 1;
        else { s.buffer = []; s.length = 0; }
        return ret;
    }
    // partial read of n bytes/chars
    let out = typeof s.buffer[0] === "string" ? "" : [];
    let need = n;
    while (need > 0) {
        const head = s.buffer[0];
        if (head.length <= need) {
            if (typeof out === "string") out += head; else out.push(head);
            need -= head.length;
            s.buffer.shift();
        } else {
            if (typeof out === "string") out += head.slice(0, need); else out.push(head.subarray(0, need));
            s.buffer[0] = typeof head === "string" ? head.slice(need) : head.subarray(need);
            need = 0;
        }
    }
    s.length -= n;
    return typeof out === "string" ? out : Buffer.concat(out, n);
}

Readable.prototype.read = function (n) {
    const s = this._readableState;
    if (n !== undefined && typeof n !== "number") n = parseInt(n, 10);
    const n0 = n;
    if (n === 0 && s.needReadable && ((s.highWaterMark !== 0 ? s.length >= s.highWaterMark : s.length > 0) || s.ended)) {
        if (s.length === 0 && s.ended) endReadable(this); else emitReadable(this);
        return null;
    }
    if (n === undefined || Number.isNaN(n)) n = s.objectMode ? 1 : s.length;
    if (s.ended && s.length === 0) { endReadable(this); return null; }
    let doRead = s.needReadable || s.length === 0 || s.length - n < s.highWaterMark;
    if (s.ended || s.reading || s.destroyed || s.errored || !s.constructed) doRead = false;
    if (doRead) {
        s.reading = true;
        s.sync = true;
        if (s.length === 0) s.needReadable = true;
        try { this._read(s.highWaterMark); } catch (e) { this.destroy(e); }
        s.sync = false;
        if (!s.reading) n = n0 === undefined || Number.isNaN(n0) ? (s.objectMode ? 1 : s.length) : n0;
    }
    let ret = null;
    if (s.length > 0 && (n0 === undefined || s.objectMode || n <= s.length) && n !== 0) ret = takeChunk(s, s.objectMode ? undefined : (n0 === undefined ? undefined : n));
    if (ret === null) {
        s.needReadable = s.length <= s.highWaterMark;
    }
    if (s.length === 0) {
        if (!s.ended) s.needReadable = true;
        if (n0 !== n && s.ended) endReadable(this);
    }
    if (ret !== null) {
        s.dataEmitted = true;
        this.emit("data", ret);
    }
    return ret;
};

function endReadable(stream) {
    const s = stream._readableState;
    if (!s.endEmitted) {
        s.ended = true;
        nextTick(() => {
            if (!s.errored && !s.closeEmitted && !s.endEmitted && s.length === 0) {
                s.endEmitted = true;
                stream.readable = false;
                stream.emit("end");
                const ws = stream._writableState;
                if (s.autoDestroy && (!ws || (ws.autoDestroy && (ws.finished || ws.writable === false)))) stream.destroy();
                else if (stream.allowHalfOpen === false && ws && !ws.ending) stream.end();
            }
        });
    }
}

function flow(stream) {
    const s = stream._readableState;
    while (s.flowing && stream.read() !== null);
}

Readable.prototype.on = function (ev, fn) {
    const res = Stream.prototype.on.call(this, ev, fn);
    const s = this._readableState;
    if (ev === "data") {
        if (s.flowing !== false) this.resume();
    } else if (ev === "readable") {
        if (!s.endEmitted && !s.readableListening) {
            s.readableListening = s.needReadable = true;
            s.flowing = false;
            s.emittedReadable = false;
            if (s.length) emitReadable(this);
            else if (!s.reading) nextTick(() => this.read(0));
        }
    }
    return res;
};
Readable.prototype.addListener = Readable.prototype.on;

Readable.prototype.resume = function () {
    const s = this._readableState;
    if (!s.flowing) {
        s.flowing = !s.readableListening;
        if (!s.resumeScheduled) {
            s.resumeScheduled = true;
            nextTick(() => {
                s.resumeScheduled = false;
                if (!s.reading) this.read(0);
                this.emit("resume");
                flow(this);
                if (s.flowing && !s.reading) this.read(0);
            });
        }
    }
    s.paused = false;
    return this;
};
Readable.prototype.pause = function () {
    const s = this._readableState;
    if (s.flowing !== false) { s.flowing = false; this.emit("pause"); }
    s.paused = true;
    return this;
};
Readable.prototype.isPaused = function () { return this._readableState.paused === true || this._readableState.flowing === false; };
Readable.prototype.setEncoding = function (enc) {
    const s = this._readableState;
    s.decoder = new SimpleDecoder(enc);
    s.encoding = s.decoder.encoding;
    const content = s.buffer.map((b) => (typeof b === "string" ? b : s.decoder.write(b))).join("");
    s.buffer = content ? [content] : [];
    s.length = content.length;
    return this;
};

Readable.prototype.pipe = function (dest, options = {}) {
    const src = this, s = this._readableState;
    s.pipes.push(dest);
    const doEnd = options.end !== false && dest !== globalThis.process?.stdout && dest !== globalThis.process?.stderr;
    const ondata = (chunk) => {
        const ok = dest.write(chunk);
        if (ok === false) src.pause();
    };
    const ondrain = () => { if (src.isPaused()) src.resume(); };
    const onend = () => { if (doEnd) dest.end(); };
    const onerror = (er) => { unpipe(); if (dest.listenerCount("error") === 0) dest.destroy ? dest.destroy(er) : dest.emit("error", er); };
    const onclose = () => { dest.removeListener("finish", onfinish); unpipe(); };
    const onfinish = () => { dest.removeListener("close", onclose); unpipe(); };
    const unpipe = () => src.unpipe(dest);
    src.on("data", ondata);
    dest.on("drain", ondrain);
    if (doEnd) src.once("end", onend);
    dest.prependListener ? dest.prependListener("error", onerror) : dest.on("error", onerror);
    dest.once("close", onclose);
    dest.once("finish", onfinish);
    dest._pipeCleanup = () => {
        src.removeListener("data", ondata); dest.removeListener("drain", ondrain); src.removeListener("end", onend);
        dest.removeListener("error", onerror); dest.removeListener("close", onclose); dest.removeListener("finish", onfinish);
    };
    dest.emit("pipe", src);
    if (!s.flowing) this.resume();
    return dest;
};
Readable.prototype.unpipe = function (dest) {
    const s = this._readableState;
    const list = dest ? [dest] : s.pipes.slice();
    for (const d of list) {
        const i = s.pipes.indexOf(d);
        if (i < 0) continue;
        s.pipes.splice(i, 1);
        if (d._pipeCleanup) d._pipeCleanup();
        d.emit("unpipe", this);
    }
    if (s.pipes.length === 0) this.pause();
    return this;
};
Readable.prototype.wrap = function (stream) {
    stream.on("data", (c) => { if (!this.push(c)) stream.pause && stream.pause(); });
    stream.on("end", () => this.push(null));
    stream.on("error", (e) => this.destroy(e));
    this._read = () => stream.resume && stream.resume();
    return this;
};

Readable.prototype[Symbol.asyncIterator] = function () {
    const stream = this;
    const queue = [];
    let waiting = null, error = null, done = false;
    const push = () => { if (waiting) { const w = waiting; waiting = null; w(); } };
    stream.on("readable", push);
    stream.on("end", () => { done = true; push(); });
    stream.on("error", (e) => { error = e; push(); });
    stream.on("close", () => { done = true; push(); });
    return {
        async next() {
            for (;;) {
                if (error) throw error;
                const chunk = stream.destroyed ? null : stream.read();
                if (chunk !== null) return { value: chunk, done: false };
                if (done || stream._readableState.endEmitted) return { value: undefined, done: true };
                await new Promise((r) => { waiting = r; });
            }
        },
        async return() { stream.destroy(); return { value: undefined, done: true }; },
        [Symbol.asyncIterator]() { return this; },
    };
};
Readable.prototype.iterator = function () { return this[Symbol.asyncIterator](); };

// functional helpers (Node 17+)
Readable.prototype.map = function (fn, opts) {
    const src = this;
    return Readable.from((async function* () { for await (const c of src) yield await fn(c, opts); })(), { objectMode: true });
};
Readable.prototype.filter = function (fn, opts) {
    const src = this;
    return Readable.from((async function* () { for await (const c of src) if (await fn(c, opts)) yield c; })(), { objectMode: true });
};
Readable.prototype.forEach = async function (fn, opts) { for await (const c of this) await fn(c, opts); };
Readable.prototype.toArray = async function () { const out = []; for await (const c of this) out.push(c); return out; };
Readable.prototype.reduce = async function (fn, initial) { let acc = initial, first = arguments.length < 2; for await (const c of this) { if (first) { acc = c; first = false; } else acc = await fn(acc, c); } return acc; };
Readable.prototype.some = async function (fn) { for await (const c of this) if (await fn(c)) { this.destroy(); return true; } return false; };
Readable.prototype.every = async function (fn) { for await (const c of this) if (!(await fn(c))) { this.destroy(); return false; } return true; };
Readable.prototype.find = async function (fn) { for await (const c of this) if (await fn(c)) { this.destroy(); return c; } return undefined; };
Readable.prototype.take = function (n) { const src = this; return Readable.from((async function* () { let i = 0; if (n <= 0) return; for await (const c of src) { yield c; if (++i >= n) { src.destroy(); return; } } })(), { objectMode: true }); };
Readable.prototype.drop = function (n) { const src = this; return Readable.from((async function* () { let i = 0; for await (const c of src) if (i++ >= n) yield c; })(), { objectMode: true }); };
Readable.prototype.flatMap = function (fn) { const src = this; return Readable.from((async function* () { for await (const c of src) yield* await fn(c); })(), { objectMode: true }); };

Readable.from = function (iterable, opts = {}) {
    if (typeof iterable === "string" || iterable instanceof Uint8Array) {
        return new Readable({ objectMode: true, ...opts, read() { this.push(iterable); this.push(null); } });
    }
    const it = iterable[Symbol.asyncIterator] ? iterable[Symbol.asyncIterator]() : iterable[Symbol.iterator]();
    let reading = false;
    const r = new Readable({
        objectMode: true, highWaterMark: 1, ...opts,
        async read() {
            if (reading) return;
            reading = true;
            try {
                for (;;) {
                    const { value, done } = await it.next();
                    if (done) { this.push(null); break; }
                    const v = await value;
                    if (v === null) { const e = new TypeError("May not write null values to stream"); e.code = "ERR_STREAM_NULL_VALUES"; throw e; }
                    if (!this.push(v)) break;
                }
            } catch (e) { this.destroy(e); }
            reading = false;
        },
        destroy(err, cb) { Promise.resolve(it.return && it.return()).then(() => cb(err), cb); },
    });
    return r;
};
Readable.fromWeb = function (rs, opts) {
    const reader = rs.getReader();
    return new Readable({ ...opts, async read() { const { value, done } = await reader.read(); this.push(done ? null : value); } });
};
Readable.isDisturbed = (s) => !!(s._readableState && (s._readableState.dataEmitted || s._readableState.endEmitted));
Readable.isErrored = (s) => !!(s._readableState || s._writableState || {}).errored;

// ---------------- Writable ----------------
export function Writable(options = {}) {
    if (!(this instanceof Writable) && !(this instanceof Duplex)) return new Writable(options);
    Stream.call(this, options);
    const objectMode = !!(options.objectMode || options.writableObjectMode);
    this._writableState = {
        objectMode,
        highWaterMark: options.highWaterMark ?? options.writableHighWaterMark ?? (objectMode ? 16 : 65536),
        decodeStrings: options.decodeStrings !== false, defaultEncoding: options.defaultEncoding || "utf8",
        length: 0, writing: false, corked: 0, buffered: [], ending: false, ended: false, finished: false,
        destroyed: false, errored: null, closed: false, needDrain: false, pendingcb: 0, prefinished: false,
        finalCalled: false, autoDestroy: options.autoDestroy !== false, emitClose: options.emitClose !== false, constructed: true,
        writable: true,
    };
    if (typeof options.write === "function") this._write = options.write;
    if (typeof options.writev === "function") this._writev = options.writev;
    if (typeof options.final === "function") this._final = options.final;
    if (typeof options.destroy === "function") this._destroy = options.destroy;
    if (typeof options.construct === "function") this._construct = options.construct;
    if (options.signal) addAbortSignal(options.signal, this);
    this.writable = true;
    if (typeof this._construct === "function" && !(this instanceof Duplex)) constructStream(this);
}
inherit(Writable, Stream);

Object.defineProperties(Writable.prototype, {
    writableLength: { get() { return this._writableState.length; } },
    writableHighWaterMark: { get() { return this._writableState.highWaterMark; } },
    writableObjectMode: { get() { return this._writableState.objectMode; } },
    writableEnded: { get() { return this._writableState.ending; } },
    writableFinished: { get() { return this._writableState.finished; } },
    writableCorked: { get() { return this._writableState.corked; } },
    writableNeedDrain: { get() { const s = this._writableState; return !s.destroyed && !s.ending && s.needDrain; } },
    writableAborted: { get() { const s = this._writableState; return (s.destroyed || !!s.errored) && !s.finished; } },
    destroyed: {
        get() { return this._writableState.destroyed; },
        set(v) { this._writableState.destroyed = v; },
    },
    errored: { get() { return this._writableState.errored; } },
    closed: { get() { return this._writableState.closed; } },
});

Writable.prototype._write = function (chunk, enc, cb) {
    if (this._writev) this._writev([{ chunk, encoding: enc }], cb);
    else { const e = new Error("The _write() method is not implemented"); e.code = "ERR_METHOD_NOT_IMPLEMENTED"; cb(e); }
};

Writable.prototype.write = function (chunk, encoding, cb) {
    const s = this._writableState;
    if (typeof encoding === "function") { cb = encoding; encoding = null; }
    if (!encoding) encoding = s.defaultEncoding;
    if (chunk === null) { const e = new TypeError("May not write null values to stream"); e.code = "ERR_STREAM_NULL_VALUES"; throw e; }
    let err;
    if (s.ending) { err = new Error("write after end"); err.code = "ERR_STREAM_WRITE_AFTER_END"; }
    else if (s.destroyed) { err = new Error("Cannot call write after a stream was destroyed"); err.code = "ERR_STREAM_DESTROYED"; }
    if (err) {
        nextTick(() => { if (cb) cb(err); });
        if (!s.destroyed) this.destroy(err);
        return false;
    }
    if (!s.objectMode) {
        if (typeof chunk === "string") { if (s.decodeStrings !== false) { chunk = Buffer.from(chunk, encoding); encoding = "buffer"; } }
        else { chunk = toChunk(chunk, encoding, false); encoding = "buffer"; }
    }
    const len = s.objectMode ? 1 : chunk.length;
    s.length += len;
    const ret = s.length < s.highWaterMark;
    if (!ret) s.needDrain = true;
    if (s.writing || s.corked || s.errored || !s.constructed) s.buffered.push({ chunk, encoding, callback: cb || noop });
    else doWrite(this, s, chunk, encoding, cb || noop, len);
    return ret && !s.errored && !s.destroyed;
};
function noop() {}

function doWrite(stream, s, chunk, encoding, cb, len) {
    s.writing = true;
    s.sync = true;
    s.pendingcb++;
    let called = false;
    const onwrite = (er) => {
        if (called) return;
        called = true;
        s.writing = false;
        s.length -= len;
        s.pendingcb--;
        if (er) {
            s.errored = s.errored || er;
            nextTick(() => { cb(er); stream.destroy(er); });
            return;
        }
        const after = () => {
            if (s.needDrain && s.length === 0 && !s.ending && !s.destroyed) { s.needDrain = false; stream.emit("drain"); }
            cb(null);
            finishMaybe(stream, s);
        };
        if (s.buffered.length && !s.corked) clearBuffer(stream, s);
        if (s.sync) nextTick(after); else after();
    };
    try { stream._write(chunk, encoding, onwrite); } catch (e) { onwrite(e); }
    s.sync = false;
}

function clearBuffer(stream, s) {
    if (s.corked || s.writing || s.destroyed || !s.constructed || s.buffered.length === 0) return;
    if (stream._writev && s.buffered.length > 1 && stream._writev !== Writable.prototype._writev) {
        const items = s.buffered.splice(0);
        const total = items.reduce((n, it) => n + (s.objectMode ? 1 : it.chunk.length), 0);
        s.writing = true;
        s.pendingcb++;
        stream._writev(items.map((it) => ({ chunk: it.chunk, encoding: it.encoding })), (er) => {
            s.writing = false;
            s.length -= total;
            s.pendingcb--;
            for (const it of items) it.callback(er || null);
            if (er) { stream.destroy(er); return; }
            if (s.needDrain && s.length === 0 && !s.ending) { s.needDrain = false; stream.emit("drain"); }
            clearBuffer(stream, s);
            finishMaybe(stream, s);
        });
        return;
    }
    const it = s.buffered.shift();
    doWrite(stream, s, it.chunk, it.encoding, it.callback, s.objectMode ? 1 : it.chunk.length);
}

Writable.prototype.cork = function () { this._writableState.corked++; };
Writable.prototype.uncork = function () {
    const s = this._writableState;
    if (s.corked) { s.corked--; if (!s.writing) clearBuffer(this, s); }
};
Writable.prototype.setDefaultEncoding = function (enc) { this._writableState.defaultEncoding = enc; return this; };

Writable.prototype.end = function (chunk, encoding, cb) {
    const s = this._writableState;
    if (typeof chunk === "function") { cb = chunk; chunk = null; encoding = null; }
    else if (typeof encoding === "function") { cb = encoding; encoding = null; }
    if (chunk !== null && chunk !== undefined) this.write(chunk, encoding);
    if (s.corked) { s.corked = 1; this.uncork(); }
    if (!s.ending) {
        s.ending = true;
        s.writable = false;
        this.writable = false;
        finishMaybe(this, s, true);
        s.ended = true;
    } else if (s.finished && cb) {
        nextTick(() => cb(null));
        return this;
    }
    if (cb) {
        if (s.finished) nextTick(() => cb(null));
        else {
            const onFinish = () => { this.removeListener("error", onError); cb(null); };
            const onError = (e) => { this.removeListener("finish", onFinish); cb(e); };
            this.once("finish", onFinish);
            this.once("error", onError);
        }
    }
    return this;
};

function finishMaybe(stream, s, sync) {
    if (!(s.ending && !s.finished && s.length === 0 && !s.writing && s.buffered.length === 0 && !s.errored && !s.destroyed)) return;
    if (!s.prefinished) {
        s.prefinished = true;
        if (typeof stream._final === "function" && !s.finalCalled) {
            s.finalCalled = true;
            s.pendingcb++;
            const done = (err) => {
                s.pendingcb--;
                if (err) { stream.destroy(err); return; }
                stream.emit("prefinish");
                emitFinish(stream, s);
            };
            nextTick(() => { try { stream._final(done); } catch (e) { done(e); } });
            return;
        }
        stream.emit("prefinish");
    }
    if (sync) nextTick(() => emitFinish(stream, s));
    else emitFinish(stream, s);
}

function emitFinish(stream, s) {
    if (s.finished || s.pendingcb > 0 || s.errored) return;
    s.finished = true;
    stream.emit("finish");
    if (s.autoDestroy) {
        const rs = stream._readableState;
        if (!rs || (rs.autoDestroy && (rs.endEmitted || rs.readable === false))) stream.destroy();
    }
}

// ---------------- destroy (shared) ----------------
function destroyImpl(err, cb) {
    const rs = this._readableState, ws = this._writableState;
    const s = ws || rs;
    if (s.destroyed) {
        if (typeof cb === "function") cb(err);
        return this;
    }
    if (err) {
        if (ws && !ws.errored) ws.errored = err;
        if (rs && !rs.errored) rs.errored = err;
    }
    if (ws) ws.destroyed = true;
    if (rs) rs.destroyed = true;
    const finish = (er) => {
        const e = er || err;
        if (e) {
            if (ws && !ws.errored) ws.errored = e;
            if (rs && !rs.errored) rs.errored = e;
        }
        nextTick(() => {
            if (e && !(s.errorEmitted)) { s.errorEmitted = true; if (ws) ws.errorEmitted = true; if (rs) rs.errorEmitted = true; this.emit("error", e); }
            if (ws) ws.closed = true;
            if (rs) rs.closed = true;
            if (rs) rs.closeEmitted = true;
            if (s.emitClose) this.emit("close");
        });
        if (typeof cb === "function") cb(e);
    };
    try { this._destroy(err || null, finish); } catch (e) { finish(e); }
    return this;
}
Readable.prototype.destroy = destroyImpl;
Writable.prototype.destroy = destroyImpl;
Readable.prototype._destroy = function (err, cb) { cb(err); };
Writable.prototype._destroy = function (err, cb) { cb(err); };
Readable.prototype[Symbol.asyncDispose] = function () { return new Promise((r) => { this.destroy(); finished(this, () => r()); }); };
Readable.prototype._undestroy = function () {
    const rs = this._readableState, ws = this._writableState;
    for (const s of [rs, ws]) if (s) { s.destroyed = false; s.closed = false; s.errored = null; s.errorEmitted = false; }
    if (rs) { rs.ended = rs.endEmitted = false; rs.reading = false; }
    if (ws) { ws.ending = ws.ended = ws.finished = false; ws.prefinished = false; ws.finalCalled = false; }
};
Writable.prototype._undestroy = Readable.prototype._undestroy;

// ---------------- Duplex / Transform / PassThrough ----------------
export function Duplex(options = {}) {
    if (!(this instanceof Duplex)) return new Duplex(options);
    Readable.call(this, options);
    Writable.call(this, options);
    this.allowHalfOpen = options.allowHalfOpen !== false;
    if (options.readable === false) { this.readable = false; this._readableState.ended = this._readableState.endEmitted = true; }
    if (options.writable === false) { this.writable = false; this._writableState.ending = this._writableState.ended = this._writableState.finished = true; }
    if (typeof this._construct === "function") constructStream(this);
}
inherit(Duplex, Readable);
for (const k of Object.getOwnPropertyNames(Writable.prototype)) {
    if (k === "constructor" || k === "destroy" || k === "_destroy" || k === "destroyed" || k === "errored" || k === "closed") continue;
    if (!Object.prototype.hasOwnProperty.call(Duplex.prototype, k)) Object.defineProperty(Duplex.prototype, k, Object.getOwnPropertyDescriptor(Writable.prototype, k));
}
Object.defineProperty(Duplex.prototype, "destroyed", {
    get() { return this._readableState.destroyed && this._writableState.destroyed; },
    set(v) { this._readableState.destroyed = v; this._writableState.destroyed = v; },
});
Duplex.from = function (body) {
    if (body instanceof Duplex) return body;
    if (body instanceof Readable) return body;
    if (typeof body === "function") {
        const pt = new PassThrough({ objectMode: true });
        const out = Readable.from(body(pt));
        return Duplex.fromPair ? Duplex.fromPair(pt, out) : out;
    }
    return Readable.from(body);
};
Duplex.fromWeb = (pair, opts) => Readable.fromWeb(pair.readable, opts);
Object.defineProperty(Writable, Symbol.hasInstance, {
    value(obj) {
        if (Function.prototype[Symbol.hasInstance].call(this, obj)) return true;
        if (this !== Writable) return false;
        return !!(obj && obj._writableState);
    },
});

export function Transform(options = {}) {
    if (!(this instanceof Transform)) return new Transform(options);
    Duplex.call(this, options);
    this._readableState.sync = false;
    this._transformState = { callback: null };
    if (typeof options.transform === "function") this._transform = options.transform;
    if (typeof options.flush === "function") this._flush = options.flush;
}
inherit(Transform, Duplex);
Transform.prototype._transform = function () { const e = new Error("The _transform() method is not implemented"); e.code = "ERR_METHOD_NOT_IMPLEMENTED"; throw e; };
Transform.prototype._write = function (chunk, encoding, callback) {
    const rs = this._readableState;
    const length = rs.length;
    this._transform(chunk, encoding, (err, val) => {
        if (err) { callback(err); return; }
        if (val != null) this.push(val);
        if (rs.ended || length === rs.length || rs.length < rs.highWaterMark) callback();
        else this._transformState.callback = callback;
    });
};
Transform.prototype._read = function () {
    const cb = this._transformState.callback;
    if (cb) { this._transformState.callback = null; cb(); }
};
Transform.prototype._final = function (cb) {
    if (typeof this._flush === "function" && !this.destroyed) {
        this._flush((err, data) => {
            if (err) { cb(err); return; }
            if (data != null) this.push(data);
            this.push(null);
            cb();
        });
    } else {
        this.push(null);
        cb();
    }
};

export function PassThrough(options) {
    if (!(this instanceof PassThrough)) return new PassThrough(options);
    Transform.call(this, options);
}
inherit(PassThrough, Transform);
PassThrough.prototype._transform = function (chunk, enc, cb) { cb(null, chunk); };

// ---------------- finished / pipeline / addAbortSignal ----------------
export function finished(stream, opts, callback) {
    if (typeof opts === "function") { callback = opts; opts = {}; }
    opts = opts || {};
    let done = false;
    const rs = stream._readableState, ws = stream._writableState;
    const readable = opts.readable ?? (rs !== undefined && stream.readable !== false);
    const writable = opts.writable ?? (ws !== undefined && stream.writable !== false);
    let readableEnded = !!(rs && rs.endEmitted), writableFinished = !!(ws && ws.finished);
    const call = (err) => { if (done) return; done = true; cleanup(); callback.call(stream, err); };
    const onend = () => { readableEnded = true; if (!writable || writableFinished) call(); };
    const onfinish = () => { writableFinished = true; if (!readable || readableEnded) call(); };
    const onerror = (err) => call(err);
    const onclose = () => {
        if (readable && !readableEnded && !(rs && rs.endEmitted)) { const e = new Error("Premature close"); e.code = "ERR_STREAM_PREMATURE_CLOSE"; return call(e); }
        if (writable && !writableFinished && !(ws && ws.finished)) { const e = new Error("Premature close"); e.code = "ERR_STREAM_PREMATURE_CLOSE"; return call(e); }
        call();
    };
    const onrequest = () => stream.req && stream.req.on("finish", onfinish);
    stream.on("end", onend);
    stream.on("finish", onfinish);
    if (opts.error !== false) stream.on("error", onerror);
    stream.on("close", onclose);
    if (stream.req) onrequest();
    const cleanup = () => {
        stream.removeListener("end", onend); stream.removeListener("finish", onfinish);
        stream.removeListener("error", onerror); stream.removeListener("close", onclose);
    };
    const s = rs || ws;
    if (s && s.closed) nextTick(onclose);
    else if ((!readable || readableEnded) && (!writable || writableFinished) && (rs || ws)) nextTick(() => call());
    if (opts.signal) opts.signal.addEventListener("abort", () => { const e = new Error("The operation was aborted"); e.name = "AbortError"; e.code = "ABORT_ERR"; call(e); }, { once: true });
    return cleanup;
}

export function pipeline(...streams) {
    let callback = typeof streams[streams.length - 1] === "function" ? streams.pop() : null;
    if (streams.length === 1 && Array.isArray(streams[0])) streams = streams[0];
    const opts = streams.length && !isStreamLike(streams[streams.length - 1]) && typeof streams[streams.length - 1] === "object" && streams[streams.length - 1] !== null && !streams[streams.length - 1][Symbol.asyncIterator] ? streams.pop() : {};
    if (streams.length < 2) { const e = new TypeError('The "streams" argument must be specified'); e.code = "ERR_MISSING_ARGS"; throw e; }
    // functions / async iterables become streams
    const resolved = [];
    for (let i = 0; i < streams.length; i++) {
        let s = streams[i];
        if (typeof s === "function") s = s(i === 0 ? undefined : resolved[i - 1], { signal: opts.signal });
        if (!isStreamLike(s)) {
            if (s && (s[Symbol.asyncIterator] || s[Symbol.iterator])) s = Readable.from(s);
            else if (s && typeof s.then === "function") { const p = s; s = new PassThrough(); p.then(() => s.end(), (e) => s.destroy(e)); }
        }
        resolved.push(s);
    }
    let error;
    let remaining = resolved.length;
    const destroys = [];
    const finish = (err) => {
        if (err && !error) { error = err; for (const d of destroys) d(err); }
        if (--remaining === 0 || err) {
            const cb = callback;
            callback = null;
            if (cb) nextTick(() => cb(error));
        }
    };
    for (let i = 0; i < resolved.length; i++) {
        const s = resolved[i];
        const last = i === resolved.length - 1;
        destroys.push((err) => { if (typeof s.destroy === "function" && !s.destroyed) s.destroy(err); });
        finished(s, { readable: !last, writable: i > 0 }, (err) => {
            if (err && err.code === "ERR_STREAM_PREMATURE_CLOSE" && last && s._writableState && s._writableState.finished) err = undefined;
            finish(err);
        });
        if (i > 0) resolved[i - 1].pipe(s, { end: opts.end !== false || !last });
    }
    if (opts.signal) opts.signal.addEventListener("abort", () => { const e = new Error("The operation was aborted"); e.name = "AbortError"; e.code = "ABORT_ERR"; finish(e); }, { once: true });
    return resolved[resolved.length - 1];
}

function isStreamLike(s) { return s && typeof s === "object" && (typeof s.pipe === "function" || typeof s.write === "function"); }

export function addAbortSignal(signal, stream) {
    const onAbort = () => { const e = new Error("The operation was aborted"); e.name = "AbortError"; e.code = "ABORT_ERR"; e.cause = signal.reason; stream.destroy(e); };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    return stream;
}

export function compose(...streams) {
    if (streams.length === 1) return streams[0];
    const first = streams[0], last = streams[streams.length - 1];
    pipeline(...streams, () => {});
    const d = new Duplex({
        objectMode: true,
        write(c, e, cb) { first.write(c, e, cb); },
        final(cb) { first.end(); cb(); },
        read() { last.resume(); },
    });
    last.on("data", (c) => { if (!d.push(c)) last.pause(); });
    last.on("end", () => d.push(null));
    return d;
}

export const isReadable = (s) => !!(s && s._readableState && !s._readableState.destroyed && !s._readableState.endEmitted);
export const isWritable = (s) => !!(s && s._writableState && !s._writableState.destroyed && !s._writableState.ending);
export const isErrored = (s) => !!(s && (s._readableState || s._writableState || {}).errored);
export const isDisturbed = Readable.isDisturbed;
export function getDefaultHighWaterMark(objectMode) { return objectMode ? 16 : 65536; }
export function setDefaultHighWaterMark() {}
export function duplexPair(options) {
    const a = new Duplex(options), b = new Duplex(options);
    a._write = (c, e, cb) => { b.push(c); cb(); }; a._final = (cb) => { b.push(null); cb(); }; a._read = () => {};
    b._write = (c, e, cb) => { a.push(c); cb(); }; b._final = (cb) => { a.push(null); cb(); }; b._read = () => {};
    return [a, b];
}

// minimal decoder for setEncoding (avoids a cycle with string_decoder)
class SimpleDecoder {
    constructor(enc) { this.encoding = String(enc || "utf8").toLowerCase().replace("-", ""); this.pending = null; if (this.encoding === "utf8") this.encoding = "utf8"; }
    write(buf) {
        if (this.encoding !== "utf8") return buf.toString(this.encoding);
        if (this.pending) { buf = Buffer.concat([this.pending, buf]); this.pending = null; }
        let end = buf.length, i = end - 1, k = 0;
        while (i >= 0 && k < 3 && (buf[i] & 0xc0) === 0x80) { i--; k++; }
        if (i >= 0) { const b = buf[i]; const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1; if (need > end - i) { this.pending = buf.subarray(i); end = i; } }
        return buf.toString("utf8", 0, end);
    }
    end() { const p = this.pending; this.pending = null; return p ? p.toString("utf8") : ""; }
}

export const promises = {
    pipeline: (...streams) => new Promise((resolve, reject) => pipeline(...streams, (err) => (err ? reject(err) : resolve()))),
    finished: (stream, opts) => new Promise((resolve, reject) => finished(stream, opts, (err) => (err ? reject(err) : resolve()))),
};

Stream.Stream = Stream;
Stream.Readable = Readable;
Stream.Writable = Writable;
Stream.Duplex = Duplex;
Stream.Transform = Transform;
Stream.PassThrough = PassThrough;
Stream.finished = finished;
Stream.pipeline = pipeline;
Stream.addAbortSignal = addAbortSignal;
Stream.compose = compose;
Stream.promises = promises;
Stream.isReadable = isReadable;
Stream.isWritable = isWritable;
Stream.isErrored = isErrored;
Stream.isDisturbed = isDisturbed;
Stream.getDefaultHighWaterMark = getDefaultHighWaterMark;
Stream.setDefaultHighWaterMark = setDefaultHighWaterMark;
Stream.duplexPair = duplexPair;
Stream._isUint8Array = (v) => v instanceof Uint8Array;
Stream._uint8ArrayToBuffer = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

export default Stream;
