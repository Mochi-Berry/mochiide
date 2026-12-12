#ifndef MB_MOCHICHROMIUM_CDP_H
#define MB_MOCHICHROMIUM_CDP_H
/*
 * mochichromium_cdp — Chromium CDP CONNECTOR for the MochiBerry stack.
 *
 * This is a C99 SHIM + CONNECTOR, not a browser. It does not embed or vendor
 * Chromium; it *attaches* to a running Chromium/Chrome/Edge/WebView2 instance
 * through the Chrome DevTools Protocol (CDP) — the same JSON-RPC channel the
 * browser's own DevTools frontend speaks. That makes the whole MochiBerry
 * stack (mbjs, MochiIDE, MochiCode Inspector) a first-class CDP client:
 * DOM/CSS inspection, Network waterfall, CPU profiling and Heap snapshots all
 * become native calls instead of something only a desktop browser can do.
 *
 * RELATIONSHIP TO THE mochichromium FACADE (do not confuse the two):
 *   src/native/mochichromium/ is the full facade — a C99 ABI with pluggable
 *   backends (webview2 / cef EMBED a Chromium compositor; remote-cdp LAUNCHES
 *   a browser over --remote-debugging-pipe). THIS module, mochichromium_cdp,
 *   is a focused sibling: it ATTACHES to an already-running browser over the
 *   WebSocket endpoint (port 9222 / /json/list) instead of launching or
 *   embedding one. That is the only mode that works for the MochiCode Inspector
 *   on Android/tablet, where the workbench WebView is already live and you
 *   cannot spawn a child browser with inherited pipe fds. It registers its own
 *   "mochichromium_cdp" module id so the two never collide in the loader.
 *
 * LAYERING (deliberate, mirrors libcef / Content Embedder shape):
 *
 *   mochichromium_cdp.h / mochichromium_cdp_base.c / mochichromium_cdp_ws.c
 *       pure C99, no engine, no mbjs. A reusable static core: WebSocket client
 *       (RFC 6455) + CDP JSON-RPC framing + a growable buffer + the SHA-1/
 *       base64 the WS handshake needs. Compiles standalone (unit-testable on
 *       any host, no GC / atom table).
 *
 *   mochichromium_cdp.c                     thin mbjs plugin bindings.
 *       Exposes the single engine entry point mbjs_init_module() and maps the
 *       core onto JS-callable functions. All engine symbols (MBJS_*) resolve
 *       at load time through mbjs_runtime_resolve(); the module is never
 *       linked against mbjs.exe.
 *
 * SINGLE-THREAD MODEL
 *   The engine's JSContext owns its atom table and GC (see mbjs_runtime.h), so
 *   this connector is deliberately blocking / single-owner — one CDP session
 *   at a time, driven by a JS loop calling send()/recv(). No background
 *   threads, no cross-thread callbacks, no GC races.
 *
 * ABI CONTRACT (mochiberry/module-loader-contract):
 *   - exports the single entry point mbjs_init_module(MBJSContext*, const char*)
 *   - C functions that throw MUST return MBJS_EXCEPTION (never MBJS_UNDEFINED)
 */
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Opaque CDP session. One connector == one WebSocket to one browser target. */
typedef struct McrSession McrSession;

/* A single incoming CDP message (a command response or a domain event). */
typedef struct {
    char *json;      /* NUL-terminated UTF-8 payload (malloc'd; caller frees) */
    size_t len;      /* byte length of json, excluding the NUL */
    int is_event;    /* 1 = domain event (has "method"), 0 = command response */
} McrMessage;

/* ---- lifecycle ------------------------------------------------------- */

/*
 * Connect to a CDP WebSocket endpoint, e.g.
 *   ws://127.0.0.1:9222/devtools/page/<TARGET_ID>
 * or the browser-wide endpoint ws://127.0.0.1:9222/devtools/browser/<ID>.
 * Returns NULL on failure. `err` (optional) receives a static diagnostic.
 */
McrSession *mcr_connect(const char *ws_url, const char **err);

/* Close the session and release every buffer. NULL is allowed. */
void mcr_close(McrSession *s);

/* 1 when the underlying socket is still open. */
int mcr_is_open(const McrSession *s);

/* ---- CDP messaging --------------------------------------------------- */

/*
 * Send one CDP command as a complete JSON-RPC text frame, e.g.
 *   {"id":1,"method":"DOM.getDocument","params":{"depth":-1}}
 * The payload is sent verbatim (it must already carry its own "id" so the
 * caller can match the response). Returns 0 on success, -1 on error.
 */
int mcr_send(McrSession *s, const char *json, size_t len);

/*
 * Receive the next complete CDP message (blocking up to `timeout_ms`; 0 =
 * poll). Interleaves RFC 6455 fragmentation and answers ping/pong/close
 * control frames transparently. Returns:
 *    1  *out filled — caller owns out->json and must free() it
 *    0  timeout elapsed, nothing complete yet (call again)
 *   -1  connection closed or error
 */
int mcr_recv(McrSession *s, McrMessage *out, int timeout_ms);

/* Monotonic id helper so JS callers don't roll their own counter. */
int mcr_next_id(McrSession *s);

/* ---- one-shot HTTP helper (target discovery) ------------------------- */

/*
 * GET http://<host>:<port>/json/list (and /json/version) and return the raw
 * response body as a malloc'd NUL-terminated string. This is how a client
 * discovers target ids before opening a CDP WebSocket. Returns NULL on error.
 */
char *mcr_http_get(const char *host, int port, const char *path, size_t *out_len);

#ifdef __cplusplus
}
#endif
#endif /* MB_MOCHICHROMIUM_H */