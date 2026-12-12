/*
 * devtoolsService.js — Chrome DevTools capabilities for the MochiBerry stack.
 *
 * This is the server half of mochichromium_cdp. It attaches to a running
 * Chromium/Edge/WebView2 through the native C99 connector (mochi_modules/
 * mochichromium_cdp) and exposes the engine-level inspections that a pure in-page
 * script physically cannot reach — the exact gap between MochiCode Inspector
 * and Chrome DevTools:
 *
 *   Network waterfall   Network.* domain events (DNS/TCP/TLS/TTFB, priorities,
 *                       WebSocket frames) — invisible to page-level fetch hooks.
 *   CPU profile         Profiler.start/stop sampled by V8 (C++/JS frames) —
 *                       a real flamegraph, not performance.now() around a fn.
 *   Heap snapshot       HeapProfiler.takeHeapSnapshot (object graph + retainers)
 *                       — unreachable from JS, which can't see the GC heap.
 *
 * The workbench frontend (mochicodeShell.js) keeps the visual half — element
 * picker, box-model overlay, CSS cascade — in-page, where the DOM already is.
 * The two halves meet in mochi.devtools.*.
 *
 * LIFECYCLE / SINGLE-THREAD
 *   The engine owns one JSContext, so the native connector is blocking and
 *   single-owner (see mochichromium/index.js, module mochichromium_cdp). We hold ONE lazy Cdp session to
 *   ONE page target, enable the domains once, and drain its socket from a
 *   repeating timer (mochitimers.setInterval). The drain is cooperative — it
 *   runs between engine ticks and never blocks a route handler. If no browser
 *   is reachable, every call degrades to { ok:false, reason } so the IDE keeps
 *   working and mochicode just reports the tool as unavailable.
 */
import * as std from "mbjs:std";
import { setInterval as loopSetInterval, clearInterval as loopClearInterval } from "../../mochi_modules/node/timers.js";

let Chromium = null;      // the native-backed helper module (mochichromium/index.js, module id mochichromium_cdp)
let chromiumError = null;

async function loadHelper() {
    if (Chromium) return Chromium;
    if (chromiumError) throw chromiumError;
    try {
        // Directory is mochichromium/, but the native module id it registers
        // is "mochichromium_cdp" (distinct from the facade at src/native/).
        Chromium = await import("../../mochi_modules/mochichromium/index.js");
        return Chromium;
    } catch (e) {
        chromiumError = e;
        throw e;
    }
}

/* ------------------------------------------------------------------ */
/* connection discovery                                                */
/* ------------------------------------------------------------------ */

/* Where the host browser's CDP HTTP endpoint lives. Overridable so a user can
 * point the IDE at any Chromium (or an adb-forwarded Android WebView):
 *   MOCHI_CDP_PORT / MOCHI_CDP_HOST   explicit endpoint
 *   MOCHI_CDP_URL                     full webSocketDebuggerUrl (page target)  */
function cdpEndpoint() {
    const env = std.getenv;
    const host = String(env("MOCHI_CDP_HOST") || "127.0.0.1");
    const port = Number(env("MOCHI_CDP_PORT") || 9222) || 9222;
    return { host, port };
}

/* Pick the best page target to inspect. Prefers a real page (type "page")
 * that is not the IDE's own workbench tab, so profiling the IDE doesn't
 * profile itself; falls back to whatever page exists. */
function pickTarget(targets) {
    if (!Array.isArray(targets) || !targets.length) return null;
    const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pages.length) return null;
    const notSelf = pages.filter((t) => !/localhost:80(8[0-9]|99)|127\.0\.0\.1:80(8[0-9]|99)/.test(t.url || ""));
    return (notSelf[0] || pages[0]) || null;
}

/* ------------------------------------------------------------------ */
/* lazy session                                                        */
/* ------------------------------------------------------------------ */

let cdp = null;            // active Cdp instance
let cdpOpening = null;     // in-flight open promise (dedupe concurrent routes)
let stopPump = null;
let domainsEnabled = false;

/* Ring buffers of domain events, filled by the pump. */
const networkLog = [];     // { phase, ... } entries, capped
const NETWORK_CAP = 800;

function noteNetwork(entry) {
    networkLog.push(entry);
    if (networkLog.length > NETWORK_CAP) networkLog.splice(0, networkLog.length - NETWORK_CAP);
}

function wireEvents(instance) {
    const reqs = new Map(); // requestId -> request meta (url, method, timing)
    instance.on("Network.requestWillBeSent", (p) => {
        if (!p || !p.request) return;
        reqs.set(p.requestId, {
            url: p.request.url,
            method: p.request.method,
            type: p.type || null,
            start: p.timestamp,
            wallTime: p.wallTime || null,
            redirectCount: p.redirectCount || 0,
        });
        noteNetwork({ phase: "request", requestId: p.requestId, url: p.request.url, method: p.request.method, type: p.type || null, ts: p.timestamp });
    });
    instance.on("Network.responseReceived", (p) => {
        if (!p || !p.response) return;
        const r = reqs.get(p.requestId);
        noteNetwork({
            phase: "response", requestId: p.requestId,
            url: p.response.url, status: p.response.status,
            mimeType: p.response.mimeType || null,
            protocol: p.response.protocol || null,
            fromDiskCache: p.response.fromDiskCache || false,
            timing: p.response.timing || null,   // DNS/TCP/TLS/TTFB breakdown
            remoteIPAddress: p.response.remoteIPAddress || null,
            ts: p.timestamp,
        });
        if (r) r.response = p.response;
    });
    instance.on("Network.loadingFinished", (p) => {
        noteNetwork({ phase: "finished", requestId: p.requestId, encodedDataLength: p.encodedDataLength, ts: p.timestamp });
    });
    instance.on("Network.loadingFailed", (p) => {
        noteNetwork({ phase: "failed", requestId: p.requestId, errorText: p.errorText, canceled: p.canceled, ts: p.timestamp });
    });
}

async function ensureDomains(instance) {
    if (domainsEnabled) return;
    // Network is the streaming domain we buffer; the others are on-demand.
    await instance.send("Network.enable", { maxPostDataSize: 0 });
    domainsEnabled = true;
}

async function ensureCdp() {
    if (cdp && cdp.isOpen) return cdp;
    if (cdpOpening) return cdpOpening;

    cdpOpening = (async () => {
        const C = await loadHelper();
        const ok = await C.ready();
        if (!ok) throw new Error(`mochichromium_cdp native unavailable: ${C.nativeError()?.message || "not built"}`);

        const forced = String(std.getenv("MOCHI_CDP_URL") || "");
        let wsUrl = forced;
        if (!wsUrl) {
            const { host, port } = cdpEndpoint();
            const targets = C.listTargets({ host, port }); // sync HTTP /json/list
            const t = pickTarget(targets);
            if (!t) throw new Error(`no debuggable page target on ${host}:${port} (launch the browser with --remote-debugging-port=${port})`);
            wsUrl = t.webSocketDebuggerUrl;
        }
        const instance = new C.Cdp(wsUrl);
        await instance.open();
        wireEvents(instance);
        await ensureDomains(instance);

        // Drain the socket cooperatively so Network events land in the buffer
        // and pending commands resolve, without any route handler blocking.
        stopPump = instance.pumpForever(20);

        cdp = instance;
        return instance;
    })();

    try {
        return await cdpOpening;
    } finally {
        cdpOpening = null;
    }
}

function dropCdp() {
    if (stopPump) { try { stopPump(); } catch (_) {} stopPump = null; }
    if (cdp) { try { cdp.close(); } catch (_) {} cdp = null; }
    domainsEnabled = false;
}

/* ------------------------------------------------------------------ */
/* public API (called by /api/devtools/* routes)                       */
/* ------------------------------------------------------------------ */

/* Status + the target we'd inspect, without opening a socket. */
async function devtoolsStatus() {
    const C = await loadHelper().catch(() => null);
    const nativeReady = C ? await C.ready() : false;
    const { host, port } = cdpEndpoint();
    let targets = [];
    let target = null;
    let reachable = false;
    if (nativeReady) {
        try {
            targets = C.listTargets({ host, port });
            target = pickTarget(targets);
            reachable = !!target;
        } catch (_) { reachable = false; }
    }
    return {
        ok: true,
        nativeReady,
        nativeError: C?.nativeError()?.message || (chromiumError?.message) || null,
        endpoint: { host, port },
        connected: !!(cdp && cdp.isOpen),
        reachable,
        target: target ? { id: target.id, title: target.title, url: target.url, type: target.type } : null,
        targetCount: Array.isArray(targets) ? targets.length : 0,
        networkBuffered: networkLog.length,
    };
}

/* List every debuggable target. */
async function devtoolsTargets() {
    const C = await loadHelper();
    if (!(await C.ready())) throw new Error("mochichromium_cdp native unavailable");
    const { host, port } = cdpEndpoint();
    const targets = C.listTargets({ host, port });
    return {
        ok: true,
        endpoint: cdpEndpoint(),
        targets: (Array.isArray(targets) ? targets : []).map((t) => ({
            id: t.id, title: t.title, url: t.url, type: t.type,
            description: t.description || null,
            devtoolsFrontendUrl: t.devtoolsFrontendUrl || null,
            webSocketDebuggerUrl: t.webSocketDebuggerUrl || null,
        })),
    };
}

/* Generic passthrough for the mochicode shell: run any CDP command. */
async function devtoolsCommand(method, params) {
    const instance = await ensureCdp();
    const result = await instance.send(String(method), params);
    return { ok: true, method, result };
}

/* Network waterfall assembled from the buffered domain events. */
async function devtoolsNetwork({ limit = 120 } = {}) {
    await ensureCdp();
    // Fold the flat event log into one row per requestId.
    const byId = new Map();
    for (const e of networkLog) {
        let row = byId.get(e.requestId);
        if (!row) { row = { requestId: e.requestId }; byId.set(e.requestId, row); }
        if (e.phase === "request") {
            Object.assign(row, { url: e.url, method: e.method, type: e.type, start: e.ts });
        } else if (e.phase === "response") {
            Object.assign(row, { url: e.url, status: e.status, mimeType: e.mimeType, protocol: e.protocol, fromDiskCache: e.fromDiskCache, timing: e.timing, remoteIPAddress: e.remoteIPAddress });
        } else if (e.phase === "finished") {
            row.encodedDataLength = e.encodedDataLength;
        } else if (e.phase === "failed") {
            row.errorText = e.errorText; row.canceled = e.canceled;
        }
    }
    const rows = [...byId.values()];
    // newest last; cap the tail the caller sees
    const tail = rows.slice(Math.max(0, rows.length - Math.max(1, limit)));
    return {
        ok: true,
        total: rows.length,
        shown: tail.length,
        requests: tail,
        note: "timing is Chrome's ResourceTiming (DNS/TCP/TLS/TTFB in `timing`); connect to a --remote-debugging-port browser to populate.",
    };
}

/* CPU profile between two calls. Profile lives server-side keyed by token. */
const profiles = new Map();
let profileSeq = 0;

async function devtoolsProfileStart() {
    const instance = await ensureCdp();
    await instance.send("Profiler.enable");
    await instance.send("Profiler.setSamplingInterval", { interval: 500 }); // microseconds
    await instance.send("Profiler.start");
    const token = `cpu-${++profileSeq}`;
    profiles.set(token, { startedAt: Date.now() });
    return { ok: true, token, note: "call /api/devtools/profile/stop with this token" };
}

async function devtoolsProfileStop(token) {
    const instance = await ensureCdp();
    const rec = profiles.get(String(token));
    const result = await instance.send("Profiler.stop");
    if (rec) profiles.delete(String(token));
    const profile = result?.profile || null;
    return {
        ok: true,
        token: String(token || ""),
        elapsedMs: rec ? Date.now() - rec.startedAt : null,
        // The raw V8 CPU profile: nodes (call frames + hit counts) + samples +
        // timeDeltas. The frontend renders it as a flamegraph.
        profile,
    };
}

/* Heap snapshot as a single JSON blob (V8 chunks reassembled). */
async function devtoolsHeapSnapshot() {
    const instance = await ensureCdp();
    const chunks = [];
    let expected = null;
    const off = instance.on("HeapProfiler.reportHeapSnapshotChunk", (p) => {
        if (typeof p?.chunkIndex === "number") chunks[p.chunkIndex] = p.chunk || "";
        if (typeof p?.totalChunks === "number") expected = p.totalChunks;
    });
    try {
        await instance.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
        // takeHeapSnapshot resolves only after all chunks were emitted, so the
        // stream is complete by the time we get here.
    } finally {
        off();
    }
    const json = chunks.filter((c) => typeof c === "string").join("");
    return {
        ok: true,
        chunks: chunks.filter((c) => typeof c === "string").length,
        bytes: json.length,
        snapshot: json, // caller JSON.parses; it's the raw V8 heap snapshot
    };
}

/* Release the socket (called on server shutdown / explicit reset). */
function devtoolsDisconnect() {
    dropCdp();
    return { ok: true, disconnected: true };
}

/* Wire a tiny repeating pump that also keeps memory bounded even when idle. */
loopSetInterval(() => {
    if (cdp && cdp.isOpen) cdp.pump(0);
}, 50);

export {
    devtoolsStatus,
    devtoolsTargets,
    devtoolsCommand,
    devtoolsNetwork,
    devtoolsProfileStart,
    devtoolsProfileStop,
    devtoolsHeapSnapshot,
    devtoolsDisconnect,
};

export default {
    devtoolsStatus, devtoolsTargets, devtoolsCommand,
    devtoolsNetwork, devtoolsProfileStart, devtoolsProfileStop,
    devtoolsHeapSnapshot, devtoolsDisconnect,
};