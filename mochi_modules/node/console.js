// node:console — a Console bound to process.stdout/stderr (or any writable streams).
import { formatWithOptions, inspect } from "./util.js";
import * as loop from "./_internal/loop.js";

export function Console(stdout, stderr, ignoreErrors) {
    if (!(this instanceof Console)) return new Console(stdout, stderr, ignoreErrors);
    let opts = stdout;
    if (!opts || typeof opts.write === "function") opts = { stdout, stderr, ignoreErrors };
    const out = opts.stdout, err = opts.stderr || out;
    const colorMode = opts.colorMode ?? "auto";
    const colors = (s) => (colorMode === true || (colorMode === "auto" && s && s.isTTY && (!s.hasColors || s.hasColors())));
    let indent = "";
    const counts = new Map(), timers = new Map();
    const write = (stream, args) => {
        let s = formatWithOptions({ colors: colors(stream), ...(opts.inspectOptions || {}) }, ...args);
        if (indent) s = s.split("\n").map((l) => indent + l).join("\n");
        try { stream.write(s + "\n"); } catch (e) { if (opts.ignoreErrors === false) throw e; }
    };
    const self = this;
    Object.assign(self, {
        log: (...a) => write(out, a), info: (...a) => write(out, a), debug: (...a) => write(out, a),
        warn: (...a) => write(err, a), error: (...a) => write(err, a),
        trace: (...a) => { const e = new Error(formatWithOptions({}, ...a)); e.name = "Trace"; write(err, [e.stack]); },
        dir: (o, options) => write(out, [inspect(o, { colors: colors(out), ...options })]),
        dirxml: (...a) => write(out, a),
        assert: (v, ...a) => { if (!v) write(err, a.length ? ["Assertion failed:", ...a] : ["Assertion failed"]); },
        count: (label = "default") => { const n = (counts.get(label) || 0) + 1; counts.set(label, n); write(out, [`${label}: ${n}`]); },
        countReset: (label = "default") => counts.delete(label),
        group: (...a) => { if (a.length) write(out, a); indent += "  "; },
        groupEnd: () => { indent = indent.slice(2); },
        time: (label = "default") => timers.set(label, loop.nowMs()),
        timeEnd: (label = "default") => { const t = timers.get(label); if (t === undefined) return; timers.delete(label); write(out, [`${label}: ${fmtMs(loop.nowMs() - t)}`]); },
        timeLog: (label = "default", ...a) => { const t = timers.get(label); if (t === undefined) return; write(out, [`${label}: ${fmtMs(loop.nowMs() - t)}`, ...a]); },
        table: (data) => write(out, [inspect(data)]),
        clear: () => { if (out.isTTY) out.write("\x1b[1;1H\x1b[0J"); },
        profile() {}, profileEnd() {}, timeStamp() {}, context() { return self; },
    });
    self.groupCollapsed = self.group;
}
function fmtMs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(3) + "s" : ms.toFixed(3) + "ms"; }

let defaultConsole;
function getDefault() {
    if (!defaultConsole) {
        const p = globalThis.process;
        defaultConsole = p && p.stdout ? new Console({ stdout: p.stdout, stderr: p.stderr }) : globalThis.console;
    }
    return defaultConsole;
}
const proxy = new Proxy({}, {
    get(_t, k) { if (k === "Console") return Console; const c = getDefault(); const v = c[k]; return typeof v === "function" ? v.bind(c) : v; },
});
export const log = (...a) => getDefault().log(...a);
export const info = (...a) => getDefault().info(...a);
export const warn = (...a) => getDefault().warn(...a);
export const error = (...a) => getDefault().error(...a);
export const debug = (...a) => getDefault().debug(...a);
export const trace = (...a) => getDefault().trace(...a);
export const dir = (...a) => getDefault().dir(...a);
export const time = (...a) => getDefault().time(...a);
export const timeEnd = (...a) => getDefault().timeEnd(...a);
export const timeLog = (...a) => getDefault().timeLog(...a);
export const table = (...a) => getDefault().table(...a);
export const group = (...a) => getDefault().group(...a);
export const groupEnd = (...a) => getDefault().groupEnd(...a);
export const count = (...a) => getDefault().count(...a);
export const assert = (...a) => getDefault().assert(...a);
export default proxy;
