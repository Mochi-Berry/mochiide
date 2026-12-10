import * as loop from "../_internal/loop.js";

function abortErr(signal) {
    const e = new Error("The operation was aborted");
    e.name = "AbortError"; e.code = "ABORT_ERR"; e.cause = signal && signal.reason;
    return e;
}

export function setTimeout(ms, value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) return Promise.reject(abortErr(signal));
    return new Promise((resolve, reject) => {
        const t = loop.setTimeout(() => { if (signal) signal.removeEventListener("abort", onAbort); resolve(value); }, ms);
        if (!ref) t.unref();
        function onAbort() { loop.clearTimeout(t); reject(abortErr(signal)); }
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
}

export function setImmediate(value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) return Promise.reject(abortErr(signal));
    return new Promise((resolve, reject) => {
        const im = loop.setImmediate(() => resolve(value));
        if (!ref && im.unref) im.unref();
        if (signal) signal.addEventListener("abort", () => { loop.clearImmediate(im); reject(abortErr(signal)); }, { once: true });
    });
}

export async function* setInterval(ms, value, options = {}) {
    const { signal, ref = true } = options;
    if (signal && signal.aborted) throw abortErr(signal);
    let pending = 0, wake = null;
    const t = loop.setInterval(() => { pending++; if (wake) { const w = wake; wake = null; w(); } }, ms);
    if (!ref) t.unref();
    let aborted = false;
    if (signal) signal.addEventListener("abort", () => { aborted = true; if (wake) { const w = wake; wake = null; w(); } }, { once: true });
    try {
        for (;;) {
            if (!pending && !aborted) await new Promise((r) => { wake = r; });
            if (aborted) throw abortErr(signal);
            pending--;
            yield value;
        }
    } finally { loop.clearInterval(t); }
}

export const scheduler = {
    wait: (ms, options) => setTimeout(ms, undefined, options),
    yield: () => setImmediate(),
};
export default { setTimeout, setImmediate, setInterval, scheduler };
