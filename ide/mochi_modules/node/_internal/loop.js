// Event-loop bookkeeping for the Node layer on mbjs.
//
// mbjs keeps running while any os timer / fd handler exists. Node additionally lets a timer or
// handle be "unref'd" (it fires if the process is alive for other reasons, but never keeps it
// alive). We emulate that: ref'd things are always armed; unref'd timers are only armed while
// something else keeps the loop alive (a ref'd timer, an active handle, or an external source
// such as a pending Node-API promise).
import * as os from "mbjs:os";

// Exceptions thrown from os callbacks (timers, fd handlers): the engine would print and carry on;
// Node treats them as uncaught. The launcher installs the handler (process uncaughtException / exit 1).
export function guard(fn) {
    return function guarded(...a) {
        try { return fn.apply(this, a); }
        catch (e) { const h = globalThis.__mochiUncaught; if (h) h(e); else throw e; }
    };
}

let refHandles = 0;          // sockets, servers, child processes, stdin...
let external = 0;            // napi keep-alive and similar
let refTimers = 0;
const unrefTimers = new Set();

function alive() { return refHandles > 0 || external > 0 || refTimers > 0; }

function syncUnref() {
    const on = alive();
    if (!on) checkIdle();
    for (const t of unrefTimers) {
        if (on && t._os === null) t._arm();
        else if (!on && t._os !== null) t._disarm();
    }
}

export function refHandle() { refHandles++; if (refHandles === 1) syncUnref(); }
export function unrefHandle() { if (refHandles > 0) refHandles--; if (refHandles === 0) syncUnref(); }
export function setExternal(on) {
    external = Math.max(0, external + (on ? 1 : -1));
    syncUnref();
}
// ---- idle detection (process "beforeExit"/"exit" when the loop runs dry) ----
let idleFn = null, idleArmed = null;
export function onIdle(fn) { idleFn = fn; checkIdle(); }
function isIdle() { return !alive() && refImmediates === 0 && immediates.every((im) => im._done || !im._ref); }
function checkIdle() {
    if (!idleFn || idleArmed !== null) return;
    idleArmed = os.setTimeout(() => {
        idleArmed = null;
        if (idleFn && isIdle()) idleFn();
    }, 0);
}
export function stats() { return { refHandles, external, refTimers, unrefTimers: unrefTimers.size }; }

// ---- high-resolution clock (os.now() unit is calibrated once) ----
let scale = 0;               // ms per os.now() unit
function calibrate() {
    const a = os.now(), d = Date.now();
    let b = a, e = d;
    while ((e = Date.now()) - d < 3) b = os.now();
    b = os.now();
    const ratio = (b - a) / Math.max(1, e - d);
    scale = ratio > 100 ? (ratio > 100000 ? 1e-6 : 1e-3) : 1;
}
export function nowMs() {
    if (!scale) calibrate();
    return os.now() * scale;
}

// ---- timers ----
let nextId = 1;
const byId = new Map();

export class Timeout {
    constructor(cb, ms, args, repeat) {
        this._cb = cb;
        this._args = args;
        this._ms = Math.max(1, Number(ms) > 0 ? Math.min(Number(ms), 2147483647) : 1);
        this._repeat = repeat;
        this._ref = true;
        this._os = null;
        this._due = 0;
        this._id = nextId++;
        this._closed = false;
        byId.set(this._id, this);
        refTimers++;
        this._schedule();
    }
    _schedule() {
        this._due = nowMs() + this._ms;
        if (this._ref || alive()) this._arm();
    }
    _arm() {
        if (this._os !== null) os.clearTimeout(this._os);
        const left = Math.max(0, this._due - nowMs());
        this._os = os.setTimeout(guard(() => this._fire()), left);
    }
    _disarm() {
        if (this._os !== null) { os.clearTimeout(this._os); this._os = null; }
    }
    _fire() {
        this._os = null;
        if (this._closed) return;
        if (this._repeat) this._schedule();
        else this._finish();
        try {
            this._cb.apply(undefined, this._args);
        } finally {
            if (!this._repeat) syncUnref();
        }
    }
    _finish() {
        if (this._closed) return;
        this._closed = true;
        this._disarm();
        byId.delete(this._id);
        if (this._ref) refTimers--; else unrefTimers.delete(this);
    }
    ref() {
        if (!this._ref && !this._closed) {
            this._ref = true; unrefTimers.delete(this); refTimers++;
            if (this._os === null) this._arm();
            syncUnref();
        }
        return this;
    }
    unref() {
        if (this._ref && !this._closed) {
            this._ref = false; refTimers--; unrefTimers.add(this);
            syncUnref();
        }
        return this;
    }
    hasRef() { return this._ref && !this._closed; }
    refresh() { if (!this._closed) { this._disarm(); this._schedule(); } return this; }
    close() { this._finish(); syncUnref(); return this; }
    [Symbol.toPrimitive]() { return this._id; }
    [Symbol.dispose]() { this.close(); }
}

export function setTimeout(cb, ms, ...args) {
    if (typeof cb !== "function") throw new TypeError('The "callback" argument must be of type function');
    return new Timeout(cb, ms, args, false);
}
export function setInterval(cb, ms, ...args) {
    if (typeof cb !== "function") throw new TypeError('The "callback" argument must be of type function');
    return new Timeout(cb, ms, args, true);
}
export function clearTimeout(t) {
    if (t == null) return;
    const timer = t instanceof Timeout ? t : byId.get(Number(t));
    if (timer) timer.close();
}
export const clearInterval = clearTimeout;

// ---- immediates: FIFO, drained by one os timer ----
const immediates = [];
let immArmed = null;
let refImmediates = 0;

export class Immediate {
    constructor(cb, args) { this._cb = cb; this._args = args; this._ref = true; this._done = false; refImmediates++; }
    ref() { if (!this._ref && !this._done) { this._ref = true; refImmediates++; } return this; }
    unref() { if (this._ref && !this._done) { this._ref = false; refImmediates--; } return this; }
    hasRef() { return this._ref && !this._done; }
    [Symbol.dispose]() { clearImmediate(this); }
}

function drainImmediates() {
    immArmed = null;
    const batch = immediates.splice(0, immediates.length);
    for (const im of batch) {
        if (im._done) continue;
        im._done = true;
        if (im._ref) refImmediates--;
        try { im._cb.apply(undefined, im._args); }
        catch (e) { immediates.unshift(...batch.filter((x) => !x._done)); if (immediates.length) immArmed = os.setTimeout(drainGuarded, 0); throw e; }
    }
    if (immediates.length) immArmed = os.setTimeout(drainGuarded, 0);
    else checkIdle();
}
function drainGuarded() {
    try { drainImmediates(); }
    catch (e) { const h = globalThis.__mochiUncaught; if (h) h(e); else throw e; }
}

export function setImmediate(cb, ...args) {
    if (typeof cb !== "function") throw new TypeError('The "callback" argument must be of type function');
    const im = new Immediate(cb, args);
    immediates.push(im);
    if (immArmed === null) immArmed = os.setTimeout(drainGuarded, 0);
    return im;
}
export function clearImmediate(im) {
    if (!im || im._done) return;
    im._done = true;
    if (im._ref) refImmediates--;
}

// ---- nextTick: runs before promise jobs queued after it (approximation: microtask) ----
export function nextTick(cb, ...args) {
    if (typeof cb !== "function") throw new TypeError('The "callback" argument must be of type function');
    queueMicrotask(() => cb.apply(undefined, args));
}
