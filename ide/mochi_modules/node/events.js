// node:events for MochiBerry.
const kCapture = Symbol("kCapture");
export const errorMonitor = Symbol("events.errorMonitor");
export const captureRejectionSymbol = Symbol.for("nodejs.rejection");
let defaultMaxListeners = 10;

function checkListener(l) {
    if (typeof l !== "function") {
        const e = new TypeError(`The "listener" argument must be of type function. Received ${l === null ? "null" : typeof l}`);
        e.code = "ERR_INVALID_ARG_TYPE";
        throw e;
    }
}

class EventEmitterBase {
    static init(opts) {
        if (this._events === undefined || this._events === Object.getPrototypeOf(this)._events) {
            this._events = Object.create(null);
            this._eventsCount = 0;
        }
        this._maxListeners = this._maxListeners || undefined;
        if (opts && opts.captureRejections) this[kCapture] = true;
    }

    setMaxListeners(n) { this._maxListeners = n; return this; }
    getMaxListeners() { return this._maxListeners === undefined ? defaultMaxListeners : this._maxListeners; }

    emit(type, ...args) {
        const events = this._events;
        if (type === "error" && events && events[errorMonitor] !== undefined) this.emit(errorMonitor, ...args);
        const handler = events ? events[type] : undefined;
        if (handler === undefined) {
            if (type === "error") {
                const er = args[0];
                if (er instanceof Error) throw er;
                const e = new Error("Unhandled error." + (er === undefined ? "" : ` (${String(er)})`));
                e.code = "ERR_UNHANDLED_ERROR";
                e.context = er;
                throw e;
            }
            return false;
        }
        if (typeof handler === "function") {
            this._call(handler, args);
        } else {
            const list = handler.slice();
            for (let i = 0; i < list.length; i++) this._call(list[i], args);
        }
        return true;
    }

    _call(fn, args) {
        const r = fn.apply(this, args);
        if (this[kCapture] && r && typeof r.then === "function") {
            r.then(undefined, (err) => {
                queueMicrotask(() => {
                    if (typeof this[captureRejectionSymbol] === "function") this[captureRejectionSymbol](err, ...args);
                    else this.emit("error", err);
                });
            });
        }
    }

    _add(type, listener, prepend) {
        checkListener(listener);
        let events = this._events;
        if (events === undefined) { events = this._events = Object.create(null); this._eventsCount = 0; }
        if (events.newListener !== undefined) {
            this.emit("newListener", type, listener.listener ? listener.listener : listener);
            events = this._events;
        }
        const existing = events[type];
        if (existing === undefined) {
            events[type] = listener;
            this._eventsCount++;
        } else {
            const list = typeof existing === "function" ? (events[type] = prepend ? [listener, existing] : [existing, listener])
                : (prepend ? (existing.unshift(listener), existing) : (existing.push(listener), existing));
            const m = this.getMaxListeners();
            if (m > 0 && list.length > m && !list.warned) {
                list.warned = true;
                const w = new Error(`Possible EventEmitter memory leak detected. ${list.length} ${String(type)} listeners added. Use emitter.setMaxListeners() to increase limit`);
                w.name = "MaxListenersExceededWarning";
                if (globalThis.process && typeof globalThis.process.emitWarning === "function") globalThis.process.emitWarning(w);
            }
        }
        return this;
    }

    on(type, listener) { return this._add(type, listener, false); }
    addListener(type, listener) { return this._add(type, listener, false); }
    prependListener(type, listener) { return this._add(type, listener, true); }

    _onceWrap(type, listener) {
        const state = { fired: false, target: this, type, listener };
        const wrapped = function (...args) {
            if (!state.fired) {
                state.target.removeListener(state.type, wrapped);
                state.fired = true;
                return state.listener.apply(state.target, args);
            }
        };
        wrapped.listener = listener;
        return wrapped;
    }
    once(type, listener) { checkListener(listener); return this.on(type, this._onceWrap(type, listener)); }
    prependOnceListener(type, listener) { checkListener(listener); return this.prependListener(type, this._onceWrap(type, listener)); }

    removeListener(type, listener) {
        checkListener(listener);
        const events = this._events;
        if (events === undefined) return this;
        const list = events[type];
        if (list === undefined) return this;
        if (list === listener || list.listener === listener) {
            if (--this._eventsCount === 0) this._events = Object.create(null);
            else delete events[type];
            if (events.removeListener) this.emit("removeListener", type, list.listener || listener);
        } else if (typeof list !== "function") {
            for (let i = list.length - 1; i >= 0; i--) {
                if (list[i] === listener || list[i].listener === listener) {
                    const orig = list[i].listener || list[i];
                    list.splice(i, 1);
                    if (list.length === 1) events[type] = list[0];
                    if (events.removeListener !== undefined) this.emit("removeListener", type, orig);
                    break;
                }
            }
        }
        return this;
    }
    off(type, listener) { return this.removeListener(type, listener); }

    removeAllListeners(type) {
        const events = this._events;
        if (events === undefined) return this;
        if (events.removeListener === undefined) {
            if (arguments.length === 0) { this._events = Object.create(null); this._eventsCount = 0; }
            else if (events[type] !== undefined) {
                if (--this._eventsCount === 0) this._events = Object.create(null);
                else delete events[type];
            }
            return this;
        }
        if (arguments.length === 0) {
            for (const key of Reflect.ownKeys(events)) if (key !== "removeListener") this.removeAllListeners(key);
            this.removeAllListeners("removeListener");
            this._events = Object.create(null);
            this._eventsCount = 0;
            return this;
        }
        const listeners = events[type];
        if (typeof listeners === "function") this.removeListener(type, listeners);
        else if (listeners !== undefined) for (let i = listeners.length - 1; i >= 0; i--) this.removeListener(type, listeners[i]);
        return this;
    }

    listeners(type) {
        const l = this._events ? this._events[type] : undefined;
        if (l === undefined) return [];
        if (typeof l === "function") return [l.listener || l];
        return l.map((x) => x.listener || x);
    }
    rawListeners(type) {
        const l = this._events ? this._events[type] : undefined;
        if (l === undefined) return [];
        return typeof l === "function" ? [l] : l.slice();
    }
    listenerCount(type, listener) {
        const l = this._events ? this._events[type] : undefined;
        if (l === undefined) return 0;
        if (typeof l === "function") return listener === undefined || l === listener || l.listener === listener ? 1 : 0;
        if (listener === undefined) return l.length;
        return l.filter((x) => x === listener || x.listener === listener).length;
    }
    eventNames() { return this._eventsCount > 0 ? Reflect.ownKeys(this._events) : []; }

}

/* a plain function, so legacy code can do EventEmitter.call(this) and util.inherits() */
export function EventEmitter(opts) { EventEmitter.init.call(this, opts); }
EventEmitter.prototype = EventEmitterBase.prototype;
Object.defineProperty(EventEmitterBase.prototype, "constructor", { value: EventEmitter, writable: true, configurable: true });
EventEmitter.init = EventEmitterBase.init;
Object.defineProperty(EventEmitter, "defaultMaxListeners", { get() { return defaultMaxListeners; }, set(n) { defaultMaxListeners = n; }, enumerable: true });

EventEmitter.prototype._events = undefined;
EventEmitter.prototype._eventsCount = 0;
EventEmitter.prototype._maxListeners = undefined;
EventEmitter.EventEmitter = EventEmitter;
EventEmitter.errorMonitor = errorMonitor;
EventEmitter.captureRejectionSymbol = captureRejectionSymbol;
EventEmitter.captureRejections = false;
EventEmitter.usingDomains = false;

export function once(emitter, name, options) {
    return new Promise((resolve, reject) => {
        const signal = options && options.signal;
        if (signal && signal.aborted) { reject(abortError(signal.reason)); return; }
        if (typeof emitter.addEventListener === "function" && typeof emitter.on !== "function") {
            emitter.addEventListener(name, (...a) => resolve(a), { once: true });
            return;
        }
        const onErr = (err) => { emitter.removeListener(name, onEvt); reject(err); };
        const onEvt = (...args) => { if (name !== "error") emitter.removeListener("error", onErr); resolve(args); };
        emitter.once(name, onEvt);
        if (name !== "error") emitter.once("error", onErr);
        if (signal) signal.addEventListener("abort", () => { emitter.removeListener(name, onEvt); emitter.removeListener("error", onErr); reject(abortError(signal.reason)); }, { once: true });
    });
}

function abortError(cause) {
    const e = new Error("The operation was aborted");
    e.name = "AbortError";
    e.code = "ABORT_ERR";
    if (cause !== undefined) e.cause = cause;
    return e;
}

export function on(emitter, event, options) {
    const queue = [], waiters = [];
    let error = null, done = false;
    const handler = (...args) => { const w = waiters.shift(); if (w) w.resolve({ value: args, done: false }); else queue.push(args); };
    const onError = (err) => { done = true; const w = waiters.shift(); if (w) w.reject(err); else error = err; };
    emitter.on(event, handler);
    if (event !== "error") emitter.on("error", onError);
    const cleanup = () => { emitter.removeListener(event, handler); emitter.removeListener("error", onError); };
    const signal = options && options.signal;
    if (signal) signal.addEventListener("abort", () => { onError(abortError(signal.reason)); cleanup(); }, { once: true });
    return {
        next() {
            if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
            if (error) { const e = error; error = null; return Promise.reject(e); }
            if (done) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
        },
        return() { done = true; cleanup(); for (const w of waiters.splice(0)) w.resolve({ value: undefined, done: true }); return Promise.resolve({ value: undefined, done: true }); },
        throw(err) { error = err; cleanup(); return Promise.reject(err); },
        [Symbol.asyncIterator]() { return this; },
    };
}

export function getEventListeners(emitter, name) {
    if (typeof emitter.listeners === "function") return emitter.listeners(name);
    return [];
}
export function getMaxListeners(emitter) { return typeof emitter.getMaxListeners === "function" ? emitter.getMaxListeners() : defaultMaxListeners; }
export function setMaxListeners(n = defaultMaxListeners, ...targets) {
    if (targets.length === 0) defaultMaxListeners = n;
    else for (const t of targets) if (typeof t.setMaxListeners === "function") t.setMaxListeners(n);
}
export function listenerCount(emitter, type) { return emitter.listenerCount(type); }
export function addAbortListener(signal, listener) {
    signal.addEventListener("abort", listener, { once: true });
    return { [Symbol.dispose]() { signal.removeEventListener("abort", listener); } };
}

// ---- EventTarget / Event / AbortController (web globals Node also exports) ----
export class Event {
    constructor(type, init = {}) {
        this.type = String(type);
        this.bubbles = !!init.bubbles;
        this.cancelable = !!init.cancelable;
        this.composed = !!init.composed;
        this.defaultPrevented = false;
        this.timeStamp = Date.now();
        this.target = null;
        this.currentTarget = null;
        this._stop = false;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    stopPropagation() {}
    stopImmediatePropagation() { this._stop = true; }
    composedPath() { return this.target ? [this.target] : []; }
}

export class CustomEvent extends Event {
    constructor(type, init = {}) { super(type, init); this.detail = init.detail ?? null; }
}

export class EventTarget {
    constructor() { Object.defineProperty(this, "_listeners", { value: new Map(), enumerable: false }); }
    addEventListener(type, listener, options) {
        if (!listener) return;
        const once = typeof options === "object" && options !== null && !!options.once;
        let list = this._listeners.get(type);
        if (!list) this._listeners.set(type, (list = []));
        if (list.some((l) => l.listener === listener)) return;
        const entry = { listener, once };
        list.push(entry);
        const signal = typeof options === "object" && options ? options.signal : undefined;
        if (signal) signal.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
    }
    removeEventListener(type, listener) {
        const list = this._listeners.get(type);
        if (!list) return;
        const i = list.findIndex((l) => l.listener === listener);
        if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(event) {
        const list = this._listeners.get(event.type);
        try { event.target = this; } catch (_) { /* readonly target */ }
        event.currentTarget = this;
        const handlerProp = this["on" + event.type];
        if (typeof handlerProp === "function") handlerProp.call(this, event);
        if (list) {
            for (const entry of list.slice()) {
                if (entry.once) this.removeEventListener(event.type, entry.listener);
                const l = entry.listener;
                if (typeof l === "function") l.call(this, event);
                else if (l && typeof l.handleEvent === "function") l.handleEvent(event);
                if (event._stop) break;
            }
        }
        return !event.defaultPrevented;
    }
}

export class AbortSignal extends EventTarget {
    constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; }
    throwIfAborted() { if (this.aborted) throw this.reason; }
    static abort(reason) { const c = new AbortController(); c.abort(reason); return c.signal; }
    static timeout(ms) {
        const c = new AbortController();
        const t = setTimeout(() => { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; e.code = 23; c.abort(e); }, ms);
        if (t && typeof t.unref === "function") t.unref();
        return c.signal;
    }
    static any(signals) {
        const c = new AbortController();
        for (const s of signals) {
            if (s.aborted) { c.abort(s.reason); break; }
            s.addEventListener("abort", () => c.abort(s.reason), { once: true });
        }
        return c.signal;
    }
}

export class AbortController {
    constructor() { this.signal = new AbortSignal(); }
    abort(reason) {
        const s = this.signal;
        if (s.aborted) return;
        s.aborted = true;
        if (reason === undefined) {
            reason = new Error("This operation was aborted");
            reason.name = "AbortError";
            reason.code = 20;
        }
        s.reason = reason;
        s.dispatchEvent(new Event("abort"));
    }
}

EventEmitter.once = once;
EventEmitter.on = on;
EventEmitter.getEventListeners = getEventListeners;
EventEmitter.getMaxListeners = getMaxListeners;
EventEmitter.setMaxListeners = setMaxListeners;
EventEmitter.listenerCount = listenerCount;
EventEmitter.addAbortListener = addAbortListener;
EventEmitter.EventTarget = EventTarget;
EventEmitter.Event = Event;

export default EventEmitter;
