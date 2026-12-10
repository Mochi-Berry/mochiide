// node:async_hooks — AsyncLocalStorage propagated through promises/timers by wrapping
// continuation entry points (then/catch/finally, queueMicrotask, timers) while a store is active.
let current = new Map();   // ALS instance -> store
let installed = false;

function bind(fn) {
    if (typeof fn !== "function") return fn;
    const snap = current;
    if (snap.size === 0) return fn;
    return function (...args) {
        const prev = current;
        current = snap;
        try { return fn.apply(this, args); } finally { current = prev; }
    };
}

function install() {
    if (installed) return;
    installed = true;
    const P = Promise.prototype;
    const then = P.then;
    P.then = function (a, b) { return then.call(this, bind(a), bind(b)); };
    const qm = globalThis.queueMicrotask;
    if (qm) globalThis.queueMicrotask = (cb) => qm(bind(cb));
    for (const k of ["setTimeout", "setInterval", "setImmediate"]) {
        const f = globalThis[k];
        if (typeof f === "function") globalThis[k] = (cb, ...rest) => f(bind(cb), ...rest);
    }
}

export class AsyncLocalStorage {
    constructor() { this._enabled = false; }
    static bind(fn) { install(); return bind(fn); }
    static snapshot() { install(); const snap = current; return (fn, ...args) => { const prev = current; current = snap; try { return fn(...args); } finally { current = prev; } }; }
    getStore() { return current.get(this); }
    enterWith(store) { install(); const next = new Map(current); next.set(this, store); current = next; }
    run(store, fn, ...args) {
        install();
        const prev = current;
        const next = new Map(prev);
        next.set(this, store);
        current = next;
        try { return fn(...args); } finally { current = prev; }
    }
    exit(fn, ...args) {
        const prev = current;
        const next = new Map(prev);
        next.delete(this);
        current = next;
        try { return fn(...args); } finally { current = prev; }
    }
    disable() { const next = new Map(current); next.delete(this); current = next; }
}

let nextId = 1;
export class AsyncResource {
    constructor(type, opts) { this.type = type; this._snap = current; this._id = nextId++; this._trigger = (opts && opts.triggerAsyncId) || 0; install(); }
    runInAsyncScope(fn, thisArg, ...args) { const prev = current; current = this._snap; try { return fn.apply(thisArg, args); } finally { current = prev; } }
    bind(fn, thisArg) { return (...a) => this.runInAsyncScope(fn, thisArg, ...a); }
    static bind(fn, type, thisArg) { return new AsyncResource(type || "bound-anonymous-fn").bind(fn, thisArg); }
    emitDestroy() { return this; }
    asyncId() { return this._id; }
    triggerAsyncId() { return this._trigger; }
}
export function createHook() { return { enable() { return this; }, disable() { return this; } }; }
export function executionAsyncId() { return 1; }
export function triggerAsyncId() { return 0; }
export function executionAsyncResource() { return {}; }
export const asyncWrapProviders = {};
export default { AsyncLocalStorage, AsyncResource, createHook, executionAsyncId, triggerAsyncId, executionAsyncResource, asyncWrapProviders };
