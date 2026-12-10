// Installs the Node globals on mbjs and the builtin registry used by require()/getBuiltinModule().
// Importing this module is the whole setup: `import "<node lib>/_globals.js"`.
import "./_internal/compat.js";
import * as loop from "./_internal/loop.js";
import process from "./process.js";
import * as napi from "../napi/index.js";

import * as assert from "./assert.js";
import * as assert_strict from "./assert/strict.js";
import * as async_hooks from "./async_hooks.js";
import * as buffer from "./buffer.js";
import * as child_process from "./child_process.js";
import * as cluster from "./cluster.js";
import * as consoleMod from "./console.js";
import * as constants from "./constants.js";
import * as crypto from "./crypto.js";
import * as dgram from "./dgram.js";
import * as diagnostics_channel from "./diagnostics_channel.js";
import * as dns from "./dns.js";
import * as dns_promises from "./dns/promises.js";
import * as domain from "./domain.js";
import * as events from "./events.js";
import * as fs from "./fs.js";
import * as fs_promises from "./fs/promises.js";
import * as http from "./http.js";
import * as http2 from "./http2.js";
import * as https from "./https.js";
import * as inspector from "./inspector.js";
import * as inspector_promises from "./inspector/promises.js";
import * as moduleMod from "./module.js";
import * as net from "./net.js";
import * as os from "./os.js";
import * as path from "./path.js";
import * as path_posix from "./path/posix.js";
import * as path_win32 from "./path/win32.js";
import * as perf_hooks from "./perf_hooks.js";
import * as processMod from "./process.js";
import * as punycode from "./punycode.js";
import * as querystring from "./querystring.js";
import * as readline from "./readline.js";
import * as readline_promises from "./readline/promises.js";
import * as repl from "./repl.js";
import * as stream from "./stream.js";
import * as stream_consumers from "./stream/consumers.js";
import * as stream_promises from "./stream/promises.js";
import * as stream_web from "./stream/web.js";
import * as webfetch from "./_internal/fetch.js";
import * as string_decoder from "./string_decoder.js";
import * as sys from "./sys.js";
import * as timers from "./timers.js";
import * as timers_promises from "./timers/promises.js";
import * as tls from "./tls.js";
import * as trace_events from "./trace_events.js";
import * as tty from "./tty.js";
import * as url from "./url.js";
import * as util from "./util.js";
import * as util_types from "./util/types.js";
import * as v8 from "./v8.js";
import * as vm from "./vm.js";
import * as wasi from "./wasi.js";
import * as worker_threads from "./worker_threads.js";
import * as zlib from "./zlib.js";

const NS = {
    assert, "assert/strict": assert_strict, async_hooks, buffer, child_process, cluster, console: consoleMod, constants, crypto, dgram,
    diagnostics_channel, dns, "dns/promises": dns_promises, domain, events, fs, "fs/promises": fs_promises, http, http2, https, inspector,
    "inspector/promises": inspector_promises, module: moduleMod, net, os, path, "path/posix": path_posix, "path/win32": path_win32,
    perf_hooks, process: processMod, punycode, querystring, readline, "readline/promises": readline_promises, repl, stream,
    "stream/consumers": stream_consumers, "stream/promises": stream_promises, "stream/web": stream_web, string_decoder, sys, timers,
    // N-API for MochiBerry: `require("napi")` / `require("node-api")` resolve to mochi_modules/napi,
    // the loader behind dynalib's "napi" ABI (dynalib.napi / dynalib("x.node")) and mochinapi.
    napi, "node-api": napi,
    "timers/promises": timers_promises, tls, trace_events, tty, url, util, "util/types": util_types, v8, vm, wasi, worker_threads, zlib,
};

// The CommonJS view of a builtin: its default export, completed with any named export it lacks
// (require("fs").promises, require("events").once, ...).
const cjsCache = new Map();
function cjsView(name) {
    if (cjsCache.has(name)) return cjsCache.get(name);
    const ns = NS[name];
    if (!ns) return undefined;
    let v = ns.default;
    if (v === undefined || v === null || (typeof v !== "object" && typeof v !== "function")) v = { ...ns };
    else if (!Object.isFrozen(v)) {
        for (const k of Object.keys(ns)) {
            if (k === "default" || k in v) continue;
            try { v[k] = ns[k]; } catch (_) { /* read-only */ }
        }
    }
    cjsCache.set(name, v);
    return v;
}
const ALIASES = {
    _stream_readable: () => stream.Readable, _stream_writable: () => stream.Writable, _stream_duplex: () => stream.Duplex,
    _stream_transform: () => stream.Transform, _stream_passthrough: () => stream.PassThrough,
    _http_agent: () => http, _http_client: () => http, _http_common: () => http, _http_incoming: () => http,
    _http_outgoing: () => http, _http_server: () => http, _tls_common: () => tls, _tls_wrap: () => tls, _stream_wrap: () => stream,
};
function builtin(id) {
    const name = String(id).startsWith("node:") ? String(id).slice(5) : String(id);
    if (ALIASES[name]) return ALIASES[name]();
    return cjsView(name);
}

const define = (k, v, force) => {
    if (!force && globalThis[k] !== undefined) return;
    Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: false });
};

define("global", globalThis, true);
define("process", process, true);
define("Buffer", buffer.Buffer, true);
define("__mochiBuiltin", builtin, true);
define("__mochiLoop", loop, true);
define("__mochiNapi", napi, true);
for (const k of ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "setImmediate", "clearImmediate"]) define(k, timers[k], true);
define("URL", url.URL); define("URLSearchParams", url.URLSearchParams);
define("TextEncoder", buffer.TextEncoder); define("TextDecoder", buffer.TextDecoder);
define("Blob", buffer.Blob); define("File", buffer.File);
define("atob", buffer.atob); define("btoa", buffer.btoa);
define("Event", events.Event); define("EventTarget", events.EventTarget); define("CustomEvent", events.CustomEvent);
define("AbortController", events.AbortController); define("AbortSignal", events.AbortSignal);
define("MessageChannel", worker_threads.MessageChannel); define("MessagePort", worker_threads.MessagePort);
define("BroadcastChannel", worker_threads.BroadcastChannel);
for (const k of ["ReadableStream", "WritableStream", "TransformStream", "ReadableStreamDefaultReader", "WritableStreamDefaultWriter",
    "ByteLengthQueuingStrategy", "CountQueuingStrategy", "TextEncoderStream", "TextDecoderStream", "CompressionStream", "DecompressionStream"]) define(k, stream_web[k]);
define("fetch", webfetch.fetch); define("Headers", webfetch.Headers); define("Request", webfetch.Request); define("Response", webfetch.Response);
define("performance", perf_hooks.performance);
define("PerformanceObserver", perf_hooks.PerformanceObserver);
define("PerformanceMark", perf_hooks.PerformanceMark);
define("PerformanceMeasure", perf_hooks.PerformanceMeasure);
define("crypto", crypto.webcrypto);
if (!globalThis.navigator) define("navigator", { hardwareConcurrency: os.availableParallelism(), language: "en-US", platform: process.platform, userAgent: `Node.js/${process.version.slice(1, 3)}` });
else if (globalThis.navigator.hardwareConcurrency === undefined) { try { globalThis.navigator.hardwareConcurrency = os.availableParallelism(); } catch (_) { /* ignore */ } }
define("console", new consoleMod.Console({ stdout: process.stdout, stderr: process.stderr }), true);

process.dlopen = (module, filename) => napi.dlopen(module, filename);
process.getBuiltinModule = (id) => (moduleMod.isBuiltin(id) ? builtin(id) : undefined);


export { builtin, NS as builtinNamespaces };
export default builtin;
