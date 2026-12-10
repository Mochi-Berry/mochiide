// Modules MochiBerry's Node layer provides only as shapes (calls that need the missing
// subsystem throw ERR_MOCHI_UNSUPPORTED).
import { EventEmitter } from "../events.js";
import { unsupported } from "./errors.js";
import * as std from "mbjs:std";
import * as os from "mbjs:os";

const no = (n, why) => () => { throw unsupported(n, why); };

export const dgram = {
    createSocket: no("dgram.createSocket", "UDP sockets are not available"),
    Socket: function Socket() { throw unsupported("dgram.Socket", "UDP sockets are not available"); },
};

class InspectorSession extends EventEmitter {
    connect() {} connectToMainThread() {} disconnect() {}
    post(method, params, cb) { if (typeof params === "function") cb = params; if (cb) queueMicrotask(() => cb(unsupported(`inspector ${method}`))); }
}
export const inspector = {
    Session: InspectorSession, open: () => ({ [Symbol.dispose]() {} }), close() {}, url: () => undefined, waitForDebugger: no("inspector.waitForDebugger"),
    console: globalThis.console, Network: { requestWillBeSent() {}, responseReceived() {}, loadingFinished() {}, loadingFailed() {} },
};

function heapStats() {
    const m = typeof os.memoryInfo === "function" ? os.memoryInfo() : {};
    const used = m.memory_used_size ?? m.malloc_size ?? 0;
    return {
        total_heap_size: used, total_heap_size_executable: 0, total_physical_size: used, total_available_size: 4 * 1024 ** 3,
        used_heap_size: used, heap_size_limit: 4 * 1024 ** 3, malloced_memory: m.malloc_size ?? 0, peak_malloced_memory: m.malloc_size ?? 0,
        does_zap_garbage: 0, number_of_native_contexts: 1, number_of_detached_contexts: 0, total_global_handles_size: 0, used_global_handles_size: 0, external_memory: 0,
    };
}
export const v8 = {
    getHeapStatistics: heapStats, getHeapSpaceStatistics: () => [], getHeapCodeStatistics: () => ({ code_and_metadata_size: 0, bytecode_and_metadata_size: 0, external_script_source_size: 0, cpu_profiler_metadata_size: 0 }),
    getHeapSnapshot: no("v8.getHeapSnapshot"), writeHeapSnapshot: no("v8.writeHeapSnapshot"), setFlagsFromString() {}, cachedDataVersionTag: () => 0,
    serialize: (v) => new TextEncoder().encode(JSON.stringify(v)), deserialize: (b) => JSON.parse(new TextDecoder().decode(b)),
    takeCoverage() {}, stopCoverage() {}, setHeapSnapshotNearHeapLimit() {}, isStringOneByteRepresentation: (s) => !/[^\x00-\xff]/.test(s),
    queryObjects: no("v8.queryObjects"),
    startupSnapshot: { isBuildingSnapshot: () => false, addSerializeCallback() {}, addDeserializeCallback() {}, setDeserializeMainFunction() {} },
    promiseHooks: { onInit: () => () => {}, onSettled: () => () => {}, onBefore: () => () => {}, onAfter: () => () => {}, createHook: () => () => {} },
    GCProfiler: class GCProfiler { start() {} stop() { return { version: 1, startTime: 0, endTime: 0, statistics: [] }; } },
};
v8.Serializer = class Serializer { writeHeader() {} writeValue(v) { this._v = v; } releaseBuffer() { return v8.serialize(this._v); } };
v8.Deserializer = class Deserializer { constructor(b) { this._b = b; } readHeader() { return true; } readValue() { return v8.deserialize(this._b); } };
v8.DefaultSerializer = v8.Serializer; v8.DefaultDeserializer = v8.Deserializer;

export const cluster = Object.assign(new EventEmitter(), {
    isPrimary: true, isMaster: true, isWorker: false, workers: {}, settings: {}, SCHED_NONE: 1, SCHED_RR: 2, schedulingPolicy: 2,
    fork: no("cluster.fork", "worker processes are not available"), setupPrimary() {}, setupMaster() {}, disconnect(cb) { if (cb) queueMicrotask(cb); },
});
cluster.Worker = class Worker extends EventEmitter {};

class Domain extends EventEmitter {
    constructor() { super(); this.members = []; }
    run(fn, ...a) { try { return fn(...a); } catch (e) { if (this.listenerCount("error")) this.emit("error", e); else throw e; } }
    add(ee) { this.members.push(ee); } remove(ee) { const i = this.members.indexOf(ee); if (i >= 0) this.members.splice(i, 1); }
    bind(fn) { return (...a) => this.run(fn, ...a); }
    intercept(fn) { return (err, ...a) => (err ? this.emit("error", err) : this.run(fn, ...a)); }
    enter() {} exit() {} dispose() {}
}
export const domain = { Domain, create: () => new Domain(), createDomain: () => new Domain(), active: null };

export const repl = { start: no("repl.start", "use mbjs directly for an interactive shell"), REPLServer: function REPLServer() { throw unsupported("repl.REPLServer"); }, REPL_MODE_SLOPPY: Symbol("repl-sloppy"), REPL_MODE_STRICT: Symbol("repl-strict"), builtinModules: [] };

export const trace_events = { createTracing: () => ({ enable() {}, disable() {}, enabled: false, categories: "" }), getEnabledCategories: () => undefined };

export const wasi = { WASI: function WASI() { throw unsupported("wasi.WASI"); } };

void std;
