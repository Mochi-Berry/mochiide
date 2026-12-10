// node:stream/web — a compact WHATWG streams implementation (used when the engine has none).
const G = globalThis;

class ReadableStreamDefaultReader {
    constructor(stream) {
        if (stream._reader) throw new TypeError("ReadableStream is locked");
        this._s = stream; stream._reader = this;
        this.closed = new Promise((r, j) => { this._closedRes = r; this._closedRej = j; });
        this.closed.catch(() => {});
        if (stream._state === "closed") this._closedRes();
        if (stream._state === "errored") this._closedRej(stream._err);
    }
    read() {
        const s = this._s;
        if (!s) return Promise.reject(new TypeError("reader released"));
        if (s._queue.length) { const v = s._queue.shift(); s._pull(); return Promise.resolve({ value: v, done: false }); }
        if (s._state === "closed") return Promise.resolve({ value: undefined, done: true });
        if (s._state === "errored") return Promise.reject(s._err);
        return new Promise((res, rej) => { s._waiters.push({ res, rej }); s._pull(); });
    }
    releaseLock() { if (this._s) { this._s._reader = null; this._s = null; } }
    cancel(reason) { return this._s ? this._s.cancel(reason, true) : Promise.resolve(); }
}

export class ReadableStream {
    constructor(source = {}, strategy = {}) {
        this._queue = []; this._waiters = []; this._state = "readable"; this._reader = null; this._source = source;
        this._hwm = strategy.highWaterMark ?? 1; this._pulling = false; this._started = false;
        const controller = this._controller = {
            enqueue: (chunk) => {
                if (this._state !== "readable") throw new TypeError("Cannot enqueue into a closed stream");
                const w = this._waiters.shift();
                if (w) w.res({ value: chunk, done: false }); else this._queue.push(chunk);
            },
            close: () => {
                if (this._state !== "readable") return;
                this._state = "closed";
                if (!this._queue.length) for (const w of this._waiters.splice(0)) w.res({ value: undefined, done: true });
                if (this._reader) this._reader._closedRes();
            },
            error: (e) => {
                if (this._state !== "readable") return;
                this._state = "errored"; this._err = e; this._queue = [];
                for (const w of this._waiters.splice(0)) w.rej(e);
                if (this._reader) this._reader._closedRej(e);
            },
            get desiredSize() { return 1; },
            byobRequest: null,
        };
        Promise.resolve(source.start ? source.start(controller) : undefined).then(() => { this._started = true; this._pull(); }, (e) => controller.error(e));
    }
    _pull() {
        if (!this._started || this._pulling || this._state !== "readable" || !this._source.pull) return;
        if (this._queue.length >= this._hwm && !this._waiters.length) return;
        this._pulling = true;
        Promise.resolve(this._source.pull(this._controller)).then(() => { this._pulling = false; if (this._waiters.length || this._queue.length < this._hwm) this._pull(); }, (e) => this._controller.error(e));
    }
    get locked() { return !!this._reader; }
    getReader() { return new ReadableStreamDefaultReader(this); }
    cancel(reason) {
        this._queue = [];
        if (this._state === "readable") { this._state = "closed"; for (const w of this._waiters.splice(0)) w.res({ value: undefined, done: true }); if (this._reader) this._reader._closedRes(); }
        return Promise.resolve(this._source.cancel ? this._source.cancel(reason) : undefined).then(() => undefined);
    }
    async pipeTo(dest, opts = {}) {
        const r = this.getReader(), w = dest.getWriter();
        try {
            for (;;) {
                if (opts.signal && opts.signal.aborted) throw opts.signal.reason ?? new Error("aborted");
                const { value, done } = await r.read();
                if (done) break;
                await w.write(value);
            }
            if (!opts.preventClose) await w.close();
        } catch (e) { if (!opts.preventAbort) await w.abort(e); throw e; }
        finally { r.releaseLock(); w.releaseLock(); }
    }
    pipeThrough(t, opts) { this.pipeTo(t.writable, opts).catch(() => {}); return t.readable; }
    tee() {
        const r = this.getReader();
        let ca, cb;
        const a = new ReadableStream({ start: (c) => { ca = c; } }), b = new ReadableStream({ start: (c) => { cb = c; } });
        (async () => { try { for (;;) { const { value, done } = await r.read(); if (done) { ca.close(); cb.close(); return; } ca.enqueue(value); cb.enqueue(value); } } catch (e) { ca.error(e); cb.error(e); } })();
        return [a, b];
    }
    async *values(opts = {}) {
        const r = this.getReader();
        try { for (;;) { const { value, done } = await r.read(); if (done) return; yield value; } }
        finally { if (!opts.preventCancel) await r.cancel(); r.releaseLock(); }
    }
    [Symbol.asyncIterator](opts) { return this.values(opts); }
    static from(iterable) {
        const it = iterable[Symbol.asyncIterator] ? iterable[Symbol.asyncIterator]() : iterable[Symbol.iterator]();
        return new ReadableStream({ async pull(c) { const { value, done } = await it.next(); if (done) c.close(); else c.enqueue(value); }, async cancel(r) { if (it.return) await it.return(r); } });
    }
}

class WritableStreamDefaultWriter {
    constructor(s) { if (s._writer) throw new TypeError("WritableStream is locked"); this._s = s; s._writer = this; this.ready = Promise.resolve(); this.closed = s._closedP; }
    get desiredSize() { return 1; }
    write(chunk) { return this._s._enqueue(() => this._s._sink.write ? this._s._sink.write(chunk, this._s._controller) : undefined); }
    close() { const s = this._s; return s._enqueue(() => (s._sink.close ? s._sink.close() : undefined)).then(() => { s._state = "closed"; s._closedRes(); }); }
    abort(reason) { const s = this._s; s._state = "errored"; return Promise.resolve(s._sink.abort ? s._sink.abort(reason) : undefined).then(() => s._closedRej(reason)); }
    releaseLock() { if (this._s) { this._s._writer = null; this._s = null; } }
}
export class WritableStream {
    constructor(sink = {}) {
        this._sink = sink; this._writer = null; this._state = "writable";
        this._closedP = new Promise((r, j) => { this._closedRes = r; this._closedRej = j; });
        this._closedP.catch(() => {});
        this._controller = { error: (e) => { this._state = "errored"; this._closedRej(e); }, signal: new G.AbortController().signal };
        this._chain = Promise.resolve(sink.start ? sink.start(this._controller) : undefined);
    }
    _enqueue(fn) { const p = this._chain.then(fn); this._chain = p.catch(() => {}); return p; }
    get locked() { return !!this._writer; }
    getWriter() { return new WritableStreamDefaultWriter(this); }
    close() { return this.getWriter().close(); }
    abort(r) { return this.getWriter().abort(r); }
}

export class TransformStream {
    constructor(transformer = {}) {
        let rc;
        this.readable = new ReadableStream({ start: (c) => { rc = c; } });
        const controller = { enqueue: (c) => rc.enqueue(c), error: (e) => rc.error(e), terminate: () => rc.close(), get desiredSize() { return 1; } };
        if (transformer.start) transformer.start(controller);
        this.writable = new WritableStream({
            write: (chunk) => (transformer.transform ? transformer.transform(chunk, controller) : controller.enqueue(chunk)),
            close: async () => { if (transformer.flush) await transformer.flush(controller); rc.close(); },
            abort: (e) => rc.error(e),
        });
    }
}
export class ByteLengthQueuingStrategy { constructor({ highWaterMark }) { this.highWaterMark = highWaterMark; } size(c) { return c.byteLength; } }
export class CountQueuingStrategy { constructor({ highWaterMark }) { this.highWaterMark = highWaterMark; } size() { return 1; } }
export class TextEncoderStream extends TransformStream { constructor() { const e = new G.TextEncoder(); super({ transform: (c, ctl) => ctl.enqueue(e.encode(String(c))) }); this.encoding = "utf-8"; } }
export class TextDecoderStream extends TransformStream {
    constructor(label = "utf-8", opts) { const d = new G.TextDecoder(label, opts); super({ transform: (c, ctl) => { const s = d.decode(c, { stream: true }); if (s) ctl.enqueue(s); }, flush: (ctl) => { const s = d.decode(); if (s) ctl.enqueue(s); } }); this.encoding = d.encoding; }
}
export class CompressionStream extends TransformStream { constructor() { super(); throw new TypeError("CompressionStream is not supported"); } }
export class DecompressionStream extends TransformStream { constructor() { super(); throw new TypeError("DecompressionStream is not supported"); } }
export { ReadableStreamDefaultReader, WritableStreamDefaultWriter };
export const ReadableStreamBYOBReader = ReadableStreamDefaultReader;
export default {
    ReadableStream, WritableStream, TransformStream, ReadableStreamDefaultReader, WritableStreamDefaultWriter, ReadableStreamBYOBReader,
    ByteLengthQueuingStrategy, CountQueuingStrategy, TextEncoderStream, TextDecoderStream, CompressionStream, DecompressionStream,
};
