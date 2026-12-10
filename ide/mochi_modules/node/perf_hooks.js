// node:perf_hooks
import * as loop from "./_internal/loop.js";

const origin = Date.now() - loop.nowMs();
const marks = [];
class PerformanceEntry { constructor(name, entryType, startTime, duration, detail) { Object.assign(this, { name, entryType, startTime, duration, detail }); } toJSON() { return { ...this }; } }
export class PerformanceMark extends PerformanceEntry { constructor(name, opts = {}) { super(name, "mark", opts.startTime ?? loop.nowMs(), 0, opts.detail ?? null); } }
export class PerformanceMeasure extends PerformanceEntry {}
const observers = new Set();
const emit = (e) => { for (const o of observers) if (o._types.includes(e.entryType)) o._cb({ getEntries: () => [e], getEntriesByName: (n) => (e.name === n ? [e] : []), getEntriesByType: (t) => (e.entryType === t ? [e] : []) }, o); };

export const performance = {
    timeOrigin: origin,
    now: () => loop.nowMs(),
    mark(name, opts) { const m = new PerformanceMark(name, opts); marks.push(m); emit(m); return m; },
    measure(name, start, end) {
        let s = 0, e = loop.nowMs(), detail = null;
        const find = (n) => { const m = [...marks].reverse().find((x) => x.name === n); if (!m) throw new SyntaxError(`The "${n}" performance mark has not been set`); return m.startTime; };
        if (start && typeof start === "object") { detail = start.detail ?? null; if (start.start !== undefined) s = typeof start.start === "string" ? find(start.start) : start.start; if (start.end !== undefined) e = typeof start.end === "string" ? find(start.end) : start.end; if (start.duration !== undefined) e = s + start.duration; }
        else { if (start !== undefined) s = find(start); if (end !== undefined) e = find(end); }
        const m = new PerformanceMeasure(name, "measure", s, e - s, detail);
        marks.push(m); emit(m); return m;
    },
    getEntries: () => marks.slice(),
    getEntriesByName: (n, t) => marks.filter((m) => m.name === n && (!t || m.entryType === t)),
    getEntriesByType: (t) => marks.filter((m) => m.entryType === t),
    clearMarks(n) { for (let i = marks.length - 1; i >= 0; i--) if (marks[i].entryType === "mark" && (!n || marks[i].name === n)) marks.splice(i, 1); },
    clearMeasures(n) { for (let i = marks.length - 1; i >= 0; i--) if (marks[i].entryType === "measure" && (!n || marks[i].name === n)) marks.splice(i, 1); },
    clearResourceTimings() {},
    eventLoopUtilization: () => ({ idle: 0, active: 0, utilization: 0 }),
    timerify: (fn) => fn,
    nodeTiming: { name: "node", entryType: "node", startTime: 0, duration: 0, bootstrapComplete: 0, environment: 0, loopStart: 0, loopExit: -1, nodeStart: 0, v8Start: 0, idleTime: 0 },
    toJSON() { return { timeOrigin: origin, nodeTiming: this.nodeTiming }; },
};
export class PerformanceObserver {
    constructor(cb) { this._cb = cb; this._types = []; }
    observe(opts = {}) { this._types = opts.entryTypes || (opts.type ? [opts.type] : []); observers.add(this); }
    disconnect() { observers.delete(this); }
    takeRecords() { return []; }
    static get supportedEntryTypes() { return ["mark", "measure"]; }
}
export function monitorEventLoopDelay() {
    return { enable() { return true; }, disable() { return true; }, reset() {}, percentile: () => 0, min: 0, max: 0, mean: 0, stddev: 0, exceeds: 0, percentiles: new Map(), count: 0 };
}
export function createHistogram() { return monitorEventLoopDelay(); }
export const constants = { NODE_PERFORMANCE_GC_MAJOR: 4, NODE_PERFORMANCE_GC_MINOR: 1, NODE_PERFORMANCE_GC_INCREMENTAL: 8, NODE_PERFORMANCE_GC_WEAKCB: 16 };
export { PerformanceEntry };
export default { performance, PerformanceObserver, PerformanceEntry, PerformanceMark, PerformanceMeasure, monitorEventLoopDelay, createHistogram, constants };
