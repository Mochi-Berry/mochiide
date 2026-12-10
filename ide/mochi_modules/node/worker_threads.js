// node:worker_threads — main-thread only. MessageChannel/MessagePort work in-process
// (structured clone + async delivery); Worker threads are not provided.
import { EventEmitter } from "./events.js";
import * as loop from "./_internal/loop.js";
import { unsupported } from "./_internal/errors.js";

const clone = (v) => (typeof structuredClone === "function" ? structuredClone(v) : v);
const kQueue = Symbol("queue");

export class MessagePort extends EventEmitter {
    constructor() {
        super();
        this[kQueue] = []; this._other = null; this._started = false; this._closed = false; this._ref = false;
        this.on("newListener", (ev) => { if (ev === "message") { this.start(); this.ref(); } });
        this.on("removeListener", (ev) => { if (ev === "message" && this.listenerCount("message") === 0) this.unref(); });
    }
    postMessage(value) {
        const o = this._other;
        if (!o || o._closed || this._closed) return;
        o[kQueue].push(clone(value));
        if (o._started) o._schedule();
    }
    _schedule() {
        if (this._pending) return;
        this._pending = true;
        loop.setImmediate(() => {
            this._pending = false;
            while (this[kQueue].length && this._started) {
                const data = this[kQueue].shift();
                this.emit("message", data);
                if (typeof this.onmessage === "function") this.onmessage({ data, target: this });
            }
        });
    }
    start() { if (!this._started) { this._started = true; if (this[kQueue].length) this._schedule(); } }
    close() {
        if (this._closed) return;
        this._closed = true; this.unref();
        loop.nextTick(() => this.emit("close"));
        if (this._other && !this._other._closed) this._other.close();
    }
    ref() { if (!this._ref && !this._closed) { this._ref = true; loop.refHandle(); } return this; }
    unref() { if (this._ref) { this._ref = false; loop.unrefHandle(); } return this; }
    hasRef() { return this._ref; }
    addEventListener(t, fn) { this.on(t, (data) => fn({ data, target: this })); }
    removeEventListener() {}
}

export class MessageChannel {
    constructor() {
        this.port1 = new MessagePort(); this.port2 = new MessagePort();
        this.port1._other = this.port2; this.port2._other = this.port1;
    }
}

export class BroadcastChannel extends EventEmitter {
    constructor(name) { super(); this.name = name; }
    postMessage() {}
    close() {}
    ref() { return this; }
    unref() { return this; }
}

export function receiveMessageOnPort(port) {
    if (!port[kQueue].length) return undefined;
    return { message: port[kQueue].shift() };
}

export class Worker extends EventEmitter {
    constructor() { super(); throw unsupported("worker_threads.Worker", "MochiBerry's Node layer runs on one thread"); }
}

export const isMainThread = true;
export const isInternalThread = false;
export const parentPort = null;
export const threadId = 0;
export const resourceLimits = {};
export const SHARE_ENV = Symbol.for("nodejs.worker_threads.SHARE_ENV");
let workerDataValue = null;
export { workerDataValue as workerData };
const envData = new Map();
export function getEnvironmentData(k) { return envData.get(k); }
export function setEnvironmentData(k, v) { if (v === undefined) envData.delete(k); else envData.set(k, v); }
export function markAsUntransferable() {}
export function isMarkedAsUntransferable() { return false; }
export function markAsUncloneable() {}
export function moveMessagePortToContext(p) { return p; }
export function postMessageToThread() { return Promise.reject(unsupported("worker_threads.postMessageToThread")); }
export default {
    MessagePort, MessageChannel, BroadcastChannel, receiveMessageOnPort, Worker, isMainThread, isInternalThread, parentPort,
    threadId, resourceLimits, SHARE_ENV, workerData: null, getEnvironmentData, setEnvironmentData, markAsUntransferable,
    isMarkedAsUntransferable, markAsUncloneable, moveMessagePortToContext, postMessageToThread,
};
