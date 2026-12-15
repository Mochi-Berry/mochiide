/*
 * mochi_modules/mochichromium (module mochichromium_cdp) — JS helper over the native Chromium connector.
 *
 * The C99 core (src/mochichromium_*.c) speaks RFC 6455 WebSocket + the Chrome
 * DevTools Protocol. This module is the thin, friendly layer on top:
 *
 *   import { Cdp, listTargets } from ".../mochi_modules/mochichromium/index.js";  // module id: mochichromium_cdp
 *
 *   const targets = listTargets({ port: 9222 });          // GET /json/list
 *   const cdp = new Cdp(targets[0].webSocketDebuggerUrl); // attach to a page
 *   await cdp.send("Runtime.enable");
 *   const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
 *   for await (const ev of cdp.events("Network.requestWillBeSent")) { ... }
 *
 * WHY A HELPER AT ALL
 *   The native recv() returns a raw JSON string (the runtime struct exposes no
 *   object/atom builders, by design — see mochichromium_cdp.c). The helper owns the
 *   parts that belong in JS anyway: JSON.parse, correlating responses to the
 *   command id that sent them, routing domain events to listeners, and turning
 *   the blocking single-thread recv loop into async/await + async-iterator
 *   shapes the rest of MochiBerry code expects.
 *
 * SINGLE-THREAD NOTE
 *   The native connector is blocking and single-owner (one JSContext owns its
 *   atom table / GC). One Cdp == one WebSocket == one target. Draining events
 *   is cooperative: call pump()/drain() from a timer (see pumpForever) so the
 *   engine's loop stays responsive while responses and events flow.
 */
import * as os from "mbjs:os";
import * as std from "mbjs:std";

const SELF_DIR = (() => {
    // import.meta.url is a file:// URL in browsers but a plain path in mbjs ("E:/x/index.js").
    let p = decodeURIComponent(String(import.meta.url)).replace(/^file:\/\//, "");
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);           // file:///E:/x -> /E:/x -> E:/x
    return p.slice(0, p.lastIndexOf("/"));
})();

const PLATFORM = os.platform;
const EXT = PLATFORM === "win32" ? ".dll" : ".so";

function hostArch() {
    const env = std.getenv("MOCHI_ARCH");
    if (env) return env;
    if (PLATFORM === "win32") {
        const a = (std.getenv("PROCESSOR_ARCHITECTURE") || "").toLowerCase();
        return a === "arm64" ? "aarch64" : "x86_64";
    }
    try {
        const f = std.popen("uname -m 2>/dev/null", "r");
        const m = (f.getline() || "").trim();
        f.close();
        if (m === "arm64") return "aarch64";
        if (m === "amd64") return "x86_64";
        if (m) return m;
    } catch (_) { /* fall through */ }
    return "x86_64";
}

export const arch = hostArch();

function exists(p) {
    const [st, err] = os.stat(p);
    return err === 0 && st && (st.mode & os.S_IFMT) === os.S_IFREG;
}

/* Where the native connector lives: $MOCHICHROMIUM_PATH, then lib/<name>_<arch>,
 * then lib/<name>, then the system mochiberry dir. Same layout as mochinapi. */
export function nativePath() {
    const env = std.getenv("MOCHICHROMIUM_PATH");
    if (env && exists(env)) return env;
    const tries = [
        `${SELF_DIR}/lib/mochichromium_cdp_${arch}${EXT}`,
        `${SELF_DIR}/lib/mochichromium_cdp${EXT}`,
        `/usr/lib/mochiberry/mochichromium_cdp${EXT}`,
    ];
    for (const t of tries) if (exists(t)) return t;
    return null;
}

let nativeP = null;
let nativeFailure = null;
let nativeSync = null;   // set once native() resolves; lets sync httpGet work

async function native() {
    if (!nativeP) {
        nativeP = (async () => {
            const p = nativePath();
            if (!p) {
                throw new Error(
                    `mochichromium_cdp: mochichromium_cdp_${arch}${EXT} is not built ` +
                    `(run mochi_modules/build-native.sh, or build via mochiberry/build.sh on Windows)`);
            }
            const m = await import(p);
            nativeSync = m;
            return m;
        })().catch((e) => { nativeFailure = e; throw e; });
    }
    return nativeP;
}

/* true once the native connector is confirmed loadable */
export async function ready() {
    try { await native(); nativeFailure = null; return true; }
    catch (e) { nativeFailure = e; return false; }
}
export const isNativeReady = () => !!nativeSync;
export const nativeError = () => nativeFailure;

/* ------------------------------------------------------------------ */
/* target discovery (HTTP /json/list, no WebSocket needed)             */
/* ------------------------------------------------------------------ */

/*
 * List the debuggable targets of a running Chromium. `opts`:
 *   port (default 9222), host (default 127.0.0.1), path (default /json/list).
 * Returns the parsed array of target descriptors; each has a
 * webSocketDebuggerUrl you can hand to new Cdp(...).
 */
export function listTargets(opts = {}) {
    const port = Number(opts.port ?? 9222) || 9222;
    const host = String(opts.host || "127.0.0.1");
    const path = String(opts.path || "/json/list");
    // loadNative returns the module namespace; httpGet is sync on the core.
    const m = nativeSync || null;
    if (!m) throw new Error("mochichromium_cdp: native connector not loaded (await ready() first, or use listTargetsAsync)");
    const raw = String(m.httpGet(host, port, path));
    try { return JSON.parse(raw); } catch { return []; }
}

export async function listTargetsAsync(opts = {}) {
    await native();
    return listTargets(opts);
}

/* ------------------------------------------------------------------ */
/* Cdp — one WebSocket to one target                                   */
/* ------------------------------------------------------------------ */

export class Cdp {
    constructor(url) {
        this.url = String(url);
        this._native = null;
        this._handle = null;
        this._nextId = 1;
        this._pending = new Map();   // id -> { resolve, reject }
        this._listeners = new Map(); // method -> Set<fn>
        this._closed = false;
    }

    async open() {
        const m = await native();
        this._native = m;
        this._handle = Number(m.connect(this.url));
        return this;
    }

    /* Send a CDP command; resolves with its `result` (or rejects on `error`). */
    send(method, params = undefined, sessionId = undefined) {
        if (this._closed) return Promise.reject(new Error("mochichromium_cdp: session closed"));
        if (!this._native || this._handle === null)
            return Promise.reject(new Error("mochichromium_cdp: session not opened (await cdp.open())"));
        const id = this._nextId++;
        const msg = { id, method };
        if (params !== undefined) msg.params = params;
        if (sessionId) msg.sessionId = sessionId;
        const payload = JSON.stringify(msg);
        const rc = Number(this._native.send(this._handle, payload));
        if (rc !== 1) {
            return Promise.reject(new Error(`mochichromium_cdp: send failed for ${method}`));
        }
        return new Promise((resolve, reject) => {
            this._pending.set(id, { resolve, reject, method });
        });
    }


    /* ---- CDP domain helpers (render / inspect / runtime / network) ------- */
    /* Thin, awaited shorthands over send(). Each resolves with the CDP
     * `result` object. They exist so MochiCode Inspector / MochiIDE can drive
     * a page without hand-rolling method strings; the underlying session is
     * still the single blocking WebSocket owned by this Cdp. */

    /* Page.captureScreenshot -> { data } where data is base64 PNG/JPEG. opts:
     *   format ("png"|"jpeg"), quality (jpeg 0-100), clip {x,y,width,height,scale},
     *   captureBeyondViewport, fromSurface. */
    async screenshot(opts = {}) {
        const params = {};
        if (opts.format) params.format = opts.format;
        if (opts.quality != null) params.quality = opts.quality;
        if (opts.clip) params.clip = opts.clip;
        if (opts.captureBeyondViewport != null)
            params.captureBeyondViewport = !!opts.captureBeyondViewport;
        if (opts.fromSurface != null) params.fromSurface = !!opts.fromSurface;
        await this.send("Page.enable").catch(() => {});
        return this.send("Page.captureScreenshot", params);
    }

    /* DOM.getDocument + optional CSS box-model for one node. Returns the root
     * node (depth-traversed). This is the inspect entry point. */
    async document(depth = -1, pierce = false) {
        const { root } = await this.send("DOM.getDocument", { depth, pierce });
        return root;
    }

    /* DOM.describeNode / box model for a nodeId — the CSS box-model gap vs
     * Chrome DevTools. */
    async boxModel(nodeId) {
        return this.send("DOM.getBoxModel", { nodeId });
    }

    /* Runtime.evaluate an expression in the page. Returns the remote object. */
    async evaluate(expression, opts = {}) {
        const params = {
            expression,
            returnByValue: opts.returnByValue !== false,
            awaitPromise: !!opts.awaitPromise,
        };
        if (opts.contextId != null) params.contextId = opts.contextId;
        const { result, exceptionDetails } = await this.send("Runtime.evaluate", params);
        if (exceptionDetails) {
            const e = new Error(exceptionDetails.exception?.description ||
                                exceptionDetails.text || "Runtime.evaluate failed");
            e.details = exceptionDetails;
            throw e;
        }
        return result;
    }

    /* Evaluate and unwrap the JS value (returnByValue). */
    async evalValue(expression, opts = {}) {
        const r = await this.evaluate(expression, { returnByValue: true, ...opts });
        return r && r.value !== undefined ? r.value : r;
    }

    /* Global search across the page (Inspector "search all files" analog). */
    async search(query, caseSensitive = false, isRegex = false) {
        const { result } = await this.send("Page.searchInResourceGroup", { query })
            .catch(() => ({ result: null }));
        if (result) return result;
        // Fallback: DOM-based search via evaluate.
        const found = await this.evaluate(
            `(q)=>{const out=[];const w=document.createTreeWalker(document,NodeFilter.SHOW_TEXT);
             let n;while((n=w.nextNode())){if(n.textContent.includes(q))out.push(n.parentElement?n.parentElement.outerHTML.slice(0,200):n.textContent);}return out;}(` +
            JSON.stringify(query) + `)`,
            { returnByValue: true }).catch(() => []);
        return found;
    }

    /* Network waterfall: enable + collect events until `fn` says stop (or the
     * async iterator below). Enables the domain first. */
    async networkEnable() { await this.send("Network.enable"); }

    /* Navigate the target and resolve on load. */
    async navigate(url, opts = {}) {
        await this.send("Page.enable").catch(() => {});
        const load = this._waitForLoad(opts.timeoutMs || 30000);
        const res = await this.send("Page.navigate", {
            url: String(url),
            referrer: opts.referrer,
        });
        await load.catch(() => {});
        return res;
    }

    /* Resolve once Page.loadEventFired arrives (or reject on timeout). Also
     * answers frames the pump already buffered. */
    _waitForLoad(timeoutMs) {
        return new Promise((resolve, reject) => {
            let t = null;
            const off = this.on("Page.loadEventFired", () => {
                if (t) clearTimeout(t);
                off();
                resolve();
            });
            if (typeof setTimeout === "function")
                t = setTimeout(() => { off(); reject(new Error("mochichromium_cdp: load timeout")); }, timeoutMs);
        });
    }

    /* Dispatch a trusted mouse event at (x,y). type: "mousePressed"|"mouseReleased"
     * |"mouseMoved"|"mouseWheel". Uses Input.dispatchMouseEvent (trusted, unlike
     * DOM event synthesis). opts: button, clickCount, deltaX/deltaY (wheel),
     * modifiers (blink bitmask), timestamp. */
    async dispatchMouse(type, x, y, opts = {}) {
        await this.send("Input.enable").catch(() => {});
        const params = {
            type,
            x: Number(x) || 0,
            y: Number(y) || 0,
            button: opts.button || "none",
            clickCount: opts.clickCount == null ? (type === "mouseMoved" ? 0 : 1) : opts.clickCount,
            modifiers: opts.modifiers | 0,
        };
        if (opts.deltaX != null) params.deltaX = opts.deltaX;
        if (opts.deltaY != null) params.deltaY = opts.deltaY;
        if (opts.timestamp != null) params.timestamp = opts.timestamp;
        return this.send("Input.dispatchMouseEvent", params);
    }

    /* Click at (x,y): press then release. */
    async click(x, y, opts = {}) {
        await this.dispatchMouse("mousePressed", x, y, { button: opts.button || "left", ...opts });
        return this.dispatchMouse("mouseReleased", x, y, { button: opts.button || "left", ...opts });
    }

    /* Scroll wheel at (x,y). If a Cxx bridge is attached (opts.cxx), the wheel
     * is first run through Chromium's own coalescing + default-action logic so
     * a synthetic delta lands on the right axis (horizontal/vertical/zoom),
     * exactly as the browser would classify it. */
    async wheel(x, y, wheelEvent = {}, opts = {}) {
        const { cxx, ...rest } = opts;
        // Single source of truth for axis routing: use the C++ bridge's
        // wheelDispatchParams when present; otherwise pass the deltas through.
        const params = cxx
            ? cxx.wheelDispatchParams(x, y, wheelEvent)
            : { type: "mouseWheel", x: Number(x) || 0, y: Number(y) || 0,
                deltaX: wheelEvent.deltaX || 0, deltaY: wheelEvent.deltaY || 0,
                modifiers: wheelEvent.modifiers | 0 };
        const { _action, ...send } = params;
        return this.send("Input.dispatchMouseEvent", { ...send, ...rest });
    }

    /* Insert text as if typed (trusted). */
    async insertText(text) {
        await this.send("Input.insertText", { text: String(text) });
    }

    /* Dispatch a key event. type: "keyDown"|"keyUp"|"rawKeyDown"|"char". */
    async dispatchKey(type, opts = {}) {
        await this.send("Input.dispatchKeyEvent", {
            type,
            key: opts.key,
            code: opts.code,
            windowsVirtualKeyCode: opts.keyCode | 0,
            text: opts.text,
            modifiers: opts.modifiers | 0,
        });
    }

    /* Resize the viewport (Emulation). width/height in CSS px. */
    async setViewport(width, height, opts = {}) {
        return this.send("Emulation.setDeviceMetricsOverride", {
            width: Number(width) | 0,
            height: Number(height) | 0,
            deviceScaleFactor: opts.deviceScaleFactor == null ? 1 : opts.deviceScaleFactor,
            mobile: !!opts.mobile,
        });
    }

    /* Override the user agent (Emulation). */
    async setUserAgent(ua, opts = {}) {
        return this.send("Emulation.setUserAgentOverride", {
            userAgent: String(ua),
            acceptLanguage: opts.acceptLanguage,
            platform: opts.platform,
        });
    }

    /* Evaluate and return the page title + URL (quick identity probe). */
    async pageInfo() {
        return this.evalValue("({title: document.title, url: location.href, readyState: document.readyState})");
    }

    /* Async iterator over one CDP event type — see events(). */
    on(method, fn) {
        if (!this._listeners.has(method)) this._listeners.set(method, new Set());
        this._listeners.get(method).add(fn);
        return () => this.off(method, fn);
    }
    off(method, fn) {
        const set = this._listeners.get(method);
        if (set) set.delete(fn);
    }

    /* Async iterator over one event type:
     *   for await (const p of cdp.events("Network.responseReceived")) { ... } */
    events(method) {
        const queue = [];
        let wake = null;
        let done = false;
        const un = this.on(method, (params, msg) => {
            queue.push({ params, msg });
            if (wake) { const w = wake; wake = null; w(); }
        });
        return {
            [Symbol.asyncIterator]() {
                return {
                    next: () => {
                        if (done) return Promise.resolve({ done: true });
                        if (queue.length) {
                            const v = queue.shift();
                            return Promise.resolve({ value: v, done: false });
                        }
                        return new Promise((res) => {
                            wake = () => {
                                if (done) return res({ done: true });
                                const v = queue.shift();
                                res(v === undefined ? { done: true } : { value: v, done: false });
                            };
                        });
                    },
                    return: () => { done = true; un(); return Promise.resolve({ done: true }); }
                };
            }
        };
    }

    /*
     * Drain the socket once: route each complete message to its awaiting
     * command (by id) or its event listeners (by method). Safe to call from a
     * timer. Returns the number of messages handled.
     */
    pump(timeoutMs = 0) {
        if (!this._native || this._handle === null || this._closed) return 0;
        let handled = 0;
        // Drain greedily with a zero timeout so a burst of events is caught in
        // one go, then return so the engine loop is never starved.
        for (;;) {
            const raw = this._native.recv(this._handle, timeoutMs);
            if (raw === null || raw === undefined) break; // null=timeout, undefined=closed
            let msg;
            try { msg = JSON.parse(String(raw)); }
            catch { continue; }
            handled++;
            if (msg && typeof msg.id === "number") {
                const p = this._pending.get(msg.id);
                if (p) {
                    this._pending.delete(msg.id);
                    if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
                    else p.resolve(msg.result !== undefined ? msg.result : {});
                }
            } else if (msg && typeof msg.method === "string") {
                const set = this._listeners.get(msg.method);
                if (set) for (const fn of set) {
                    try { fn(msg.params, msg); } catch (_) {}
                }
            }
        }
        return handled;
    }

    /* Install a repeating pump on the engine loop so events flow without the
     * caller driving it. Returns a stop() function. */
    pumpForever(intervalMs = 20) {
        let timer = null;
        const tick = () => { this.pump(0); };
        // mochitimers' setInterval returns an object with unref(); use it if present.
        const maybeSet = globalThis.setInterval || ((fn, ms) => {
            const h = { _fn: fn };
            return h;
        });
        timer = maybeSet(tick, intervalMs);
        if (timer && typeof timer.unref === "function") timer.unref();
        return () => {
            if (timer && typeof globalThis.clearInterval === "function")
                globalThis.clearInterval(timer);
            timer = null;
        };
    }

    get isOpen() {
        if (!this._native || this._handle === null) return false;
        return Number(this._native.isOpen(this._handle)) === 1;
    }

    close() {
        if (this._closed) return;
        this._closed = true;
        if (this._native && this._handle !== null) {
            try { this._native.close(this._handle); } catch (_) {}
        }
        this._handle = null;
        // reject anything still pending
        for (const [id, p] of this._pending) {
            p.reject(new Error(`mochichromium_cdp: session closed with ${p.method} outstanding`));
            this._pending.delete(id);
        }
    }
}

/* ------------------------------------------------------------------ */
/* Cxx — selective C++ bridge ("lem terkuat") over the native ABI      */
/* ------------------------------------------------------------------ */

/*
 * Wraps the flat, positional C++ ABI (see mochichromium_cxxabi.h) into rich JS
 * objects. The native side takes/returns plain numbers by design (the engine
 * runtime exposes no object builders to the module); this class owns the
 * packing/unpacking.
 *
 *   const cxx = new Cxx(nativeNamespace);
 *   cxx.available;                       // true = real Chromium C++ classes
 *   cxx.wheelDefaultAction(evt);         // "scroll" | "scrollHorizontal" | ...
 *   cxx.wheelCoalesce(a, b);             // coalesced event | null
 *   cxx.colorBlend(dst, src, 50);        // {r,g,b,a}
 *   cxx.colorContrast(a, b);             // WCAG ratio * 100
 *
 * `nativeNamespace` is the loaded module namespace (see nativePath/ready). The
 * wheel/color fields mirror McrWheelEvent / McrColor in the C++ ABI header.
 */

const _WHEEL_FLOAT_KEYS = [
    "deltaX", "deltaY", "wheelTicksX", "wheelTicksY", "movementX", "movementY",
    "accelerationRatioX", "accelerationRatioY", "frameScale",
];
const _WHEEL_INT_KEYS = [
    "deltaUnits", "modifiers", "phase", "momentumPhase",
    "hasSyntheticPhase", "railsMode", "dispatchType",
];
const _WHEEL_ALL_KEYS = [..._WHEEL_FLOAT_KEYS, ..._WHEEL_INT_KEYS];

/* Normalize any wheel-ish input into a full 16-field tuple in ABI order. */
function wheelTuple(e) {
    const src = e || {};
    return _WHEEL_ALL_KEYS.map((k) => {
        const v = src[k];
        return typeof v === "number" && Number.isFinite(v) ? v : 0;
    });
}

function wheelFromTuple(arr) {
    const o = {};
    _WHEEL_ALL_KEYS.forEach((k, i) => { o[k] = arr[i] ?? 0; });
    return o;
}

const _WHEEL_ACTION_NAMES = ["scroll", "scrollHorizontal", "scrollVertical", "pageZoom"];

export class Cxx {
    constructor(nativeNamespace) {
        this._m = nativeNamespace;
        this._version = null;
        this._available = null;
    }

    /* 1 = real Chromium C++ classes; 0 = C99 fallback (identical semantics). */
    get available() {
        if (this._available === null) {
            try { this._available = Number(this._m.cxxAvailable()) === 1; }
            catch (_) { this._available = false; }
        }
        return this._available;
    }

    get version() {
        if (this._version === null) {
            try { this._version = String(this._m.cxxVersion()); }
            catch (_) { this._version = "unavailable"; }
        }
        return this._version;
    }

    /* blink::WebMouseWheelEvent::CanCoalesce */
    wheelCanCoalesce(a, b) {
        const t = [...wheelTuple(a), ...wheelTuple(b)];
        return Number(this._m.wheelCanCoalesce(...t)) === 1;
    }

    /* blink::WebMouseWheelEvent::Coalesce — returns the coalesced event, or
     * null when the two are not coalescable. */
    wheelCoalesce(a, b) {
        const t = [...wheelTuple(a), ...wheelTuple(b)];
        const rc = Number(this._m.wheelCoalesce(...t));
        if (rc !== 1) return null;
        // The native side stashes the coalesced event; fetch its float fields.
        const raw = String(this._m.wheelCoalesceResult()); // "[dx,dy,...,frameScale]"
        let fields = [];
        try { fields = JSON.parse(raw); } catch (_) { fields = []; }
        return wheelFromTuple(fields);
    }

    /* Platform default event action, as a name. */
    wheelDefaultAction(e) {
        const idx = Number(this._m.wheelDefaultAction(...wheelTuple(e)));
        return _WHEEL_ACTION_NAMES[idx] || "scroll";
    }

    /* ui::ColorMixer alpha blend. Colors are {r,g,b,a} 0-255. */
    colorBlend(dst, src, alpha = 100) {
        const packed = Number(this._m.colorBlend(
            dst.r | 0, dst.g | 0, dst.b | 0, dst.a == null ? 255 : dst.a | 0,
            src.r | 0, src.g | 0, src.b | 0, src.a == null ? 255 : src.a | 0,
            alpha | 0));
        return {
            a: (packed >>> 24) & 0xff,
            r: (packed >>> 16) & 0xff,
            g: (packed >>> 8) & 0xff,
            b: packed & 0xff,
        };
    }

    /* WCAG contrast ratio * 100 between two colors. */
    colorContrast(a, b) {
        return Number(this._m.colorContrast(
            a.r | 0, a.g | 0, a.b | 0, a.a == null ? 255 : a.a | 0,
            b.r | 0, b.g | 0, b.b | 0, b.a == null ? 255 : b.a | 0));
    }

    /* ui::ScrollGranularity name. */
    scrollGranularity(units) {
        return String(this._m.scrollGranularity(units | 0));
    }

    /* Build the Input.dispatchMouseEvent params for a wheel event, using the
     * bridge's platform default-action logic to route the delta to the right
     * axis (scroll / scrollHorizontal / scrollVertical / pageZoom) exactly as
     * the browser would. Feed the result straight to cdp.send(...). */
    wheelDispatchParams(x, y, e = {}) {
        const action = this.wheelDefaultAction(e);
        const dx = e.deltaX || 0;
        const dy = e.deltaY || 0;
        let pdx = dx;
        let pdy = dy;
        if (action === "scrollHorizontal" && dy !== 0 && dx === 0) {
            pdx = dy; pdy = 0;
        } else if (action === "scrollVertical" && dx !== 0 && dy === 0) {
            pdx = 0; pdy = dx;
        }
        return {
            type: "mouseWheel",
            x: Number(x) || 0,
            y: Number(y) || 0,
            deltaX: pdx,
            deltaY: pdy,
            modifiers: e.modifiers | 0,
            _action: action,
        };
    }
}

/* Convenience: open + enable a set of domains in one call. */
export async function attach(url, domains = []) {
    const cdp = new Cdp(url);
    await cdp.open();
    for (const d of domains) await cdp.send(`${d}.enable`);
    return cdp;
}

/* Convenience: attach + wrap the C++ bridge in one call.
 *   const { cdp, cxx } = await attachCxx(url, ["Runtime", "Page"]); */
export async function attachCxx(url, domains = []) {
    const m = await native();
    const cdp = await attach(url, domains);
    return { cdp, cxx: new Cxx(m) };
}

export default {
    arch, nativePath, ready, isNativeReady, nativeError,
    listTargets, listTargetsAsync, Cdp, Cxx, attach, attachCxx,
};