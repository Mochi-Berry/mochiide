/*
 * mochichromium.h — public C99 ABI facade for the MochiIDE Chromium connector.
 *
 * WHAT THIS IS
 * ------------
 * mochichromium is NOT a browser and NOT Electron. It is a thin ADAPTER +
 * CONNECTOR ("shim") that exposes just enough of Chromium — a resizable view
 * that renders the MochiIDE workbench plus an in-process Chrome DevTools
 * Protocol (CDP) channel — through a pure C99 ABI built around opaque
 * pointers. It exists so the lightweight `mbjs` engine (QuickJS-ng / C99) can
 * host a real Chromium rendering surface and drive its inspector without
 * dragging in a second V8, Node.js, or any C++ ABI at its own call sites.
 *
 * DESIGN RULES (the "sunat compile" contract)
 * -------------------------------------------
 *  1. This header is 100% C99. No C++ types, no exceptions, no STL. It is
 *     safe to include from clang/gcc `-std=c99`, from mbjs' dynalib/FFI, and
 *     from Zig or any language that can call a C function.
 *  2. Every Chromium/C++ type (content::WebContents, DevToolsAgentHost,
 *     aura::Window, blink, viz, Skia...) is confined to the .cc connector
 *     backends behind src/mc_backend.c. It NEVER crosses this header.
 *  3. All handles are opaque. Callers only ever hold `mc_engine_t*` /
 *     `mc_view_t*` and pass them back; the layout is private to the backend.
 *  4. The connector links Chromium SELECTIVELY: only the Content embedder +
 *     Blink + Skia/Viz compositor + DevTools agent are pulled in. Consumer
 *     chrome features (Sync, autofill, password manager, Chrome extensions,
 *     Cast, WebRTC, PDFium, printing) are amputated at GN/link time (see
 *     build/mochichromium.gn + docs/MOCHICHROMIUM.md) and the linker's
 *     `--gc-sections` drops the dead code the shim never calls.
 *
 * THREADING
 * ---------
 * mochichromium is single-threaded by convention: create, load, call and
 * poll a view from the one thread that owns its native window (the mbjs
 * server / UI thread). `mc_view_poll()` pumps the embedder's message loop and
 * drains queued CDP events into the registered `mc_cdp_event_fn`. Backends
 * that must talk to Chromium on its own UI thread marshal internally.
 *
 * MEMORY OWNERSHIP
 * ----------------
 * Strings passed INTO mochichromium are borrowed for the duration of the call
 * only. Strings handed to callbacks (CDP method / params) are owned by the
 * backend and valid only inside the callback; copy them if you keep them.
 */
#ifndef MOCHICHROMIUM_H
#define MOCHICHROMIUM_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ABI revision of this facade. Bumped whenever a backend changes the meaning
 * of an existing call; hosts should assert on it at load time. */
#define MOCHICHROMIUM_ABI_VERSION 1

/* Opaque handles. Defined per-backend; never dereferenced by callers. */
typedef struct mc_engine mc_engine_t;
typedef struct mc_view   mc_view_t;

/* CDP readiness / call status. */
typedef enum mc_status {
    MC_OK            = 0,  /* call succeeded */
    MC_ERR_BACKEND   = -1, /* no backend compiled in / backend failed to start */
    MC_ERR_NO_VIEW   = -2, /* handle is NULL or already destroyed */
    MC_ERR_CDP       = -3, /* CDP dispatch failed (not connected / bad method) */
    MC_ERR_MEM       = -4, /* allocation failed */
    MC_ERR_UNSUPPORTED = -5 /* backend does not implement this entry point */
} mc_status_t;

/*
 * Chrome DevTools Protocol event callback.
 *
 * Registered per view via mc_view_config_t::on_cdp_event. The backend invokes
 * it from mc_view_poll() for every CDP event the agent emits (Overlay,
 * DOM, CSS, Network, Profiler, ...). `method` and `json_params` are UTF-8 and
 * owned by the backend — valid only for the duration of the callback.
 *
 *   method      — CDP domain.event, e.g. "Overlay.inspectNodeRequested"
 *   json_params — JSON object text of the event payload (never NULL)
 *   userdata    — the pointer supplied in mc_view_config_t::userdata
 */
typedef void (*mc_cdp_event_fn)(const char *method, const char *json_params, void *userdata);

/*
 * View creation options.
 *
 * `native_window_handle` lets the host supply its own OS window to embed the
 * compositor into (HWND on Windows, X11 Window / Wayland surface on Linux, a
 * JNI ANativeWindow* on Android). When NULL the backend creates and owns a
 * top-level frameless app window sized `width` x `height`.
 *
 * `locked_zoom` pins the device scale / zoom factor (1.0f = 100%) so touch and
 * mouse coordinates stay exact regardless of the OS DPI or a user pinch-zoom —
 * this is what keeps mochicode's rect/pick math from drifting off-scale.
 */
typedef struct mc_view_config {
    void          *native_window_handle;
    int            width;
    int            height;
    float          locked_zoom;     /* 1.0f = 100%; 0 -> backend default (1.0f) */
    const char    *initial_url;     /* may be NULL; load later via mc_view_load_url */
    const char    *user_data_dir;   /* persistent profile dir; NULL -> ephemeral */
    mc_cdp_event_fn on_cdp_event;   /* may be NULL */
    void          *userdata;
} mc_view_config_t;

/* ---- engine (browser/embedder process) lifecycle ---- */

/*
 * Create the Chromium embedder. `cache_dir` is the HTTP cache + profile root;
 * it is created if missing. Returns NULL if no backend is available in this
 * build (see mc_backend_name) or the embedder failed to initialize.
 * `error_out` (optional) receives a static error string on failure.
 */
mc_engine_t *mc_engine_create(const char *cache_dir, const char **error_out);

/* Tear down the engine and every view it owns. Blocking; pumps until clean. */
void mc_engine_destroy(mc_engine_t *engine);

/* Static, backend-provided identity, e.g. "webview2", "cef", "remote-cdp",
 * "none". Never NULL; useful to report which connector is compiled in. */
const char *mc_backend_name(void);

/* MOCHICHROMIUM_ABI_VERSION the loaded backend was built against. */
int mc_abi_version(void);

/* ---- view (one compositor surface / one CDP target) lifecycle ---- */

mc_view_t   *mc_view_create(mc_engine_t *engine, const mc_view_config_t *cfg);
void         mc_view_destroy(mc_view_t *view);

/* Navigate the view. Returns MC_OK once the navigation is initiated (not
 * finished); page load progress arrives as CDP Page.* events. */
mc_status_t  mc_view_load_url(mc_view_t *view, const char *url);

/* Resize the view's compositor surface. Coordinates stay locked to
 * locked_zoom, so this is a pure surface resize, not a zoom change. */
mc_status_t  mc_view_resize(mc_view_t *view, int width, int height);

/* Lock the device-scale / zoom factor (see mc_view_config_t::locked_zoom). */
mc_status_t  mc_view_set_zoom(mc_view_t *view, float zoom);

/*
 * Send one CDP command to the view's DevTools agent and, if `response_out` is
 * non-NULL, block briefly for its JSON result (JSON-RPC "result" object text,
 * or an "error" object text). The integer return is the CDP call id (>=1) on
 * success, or a negative mc_status_t on failure. Fire-and-forget callers pass
 * response_out = NULL and read the outcome through on_cdp_event instead.
 *
 *   method       — e.g. "Overlay.setInspectMode", "DOM.getBoxModel"
 *   params_json  — JSON object text, or NULL for "{}"
 */
int          mc_view_cdp_call(mc_view_t *view, const char *method,
                              const char *params_json, char **response_out);

/*
 * Pump the embedder message loop and dispatch any queued CDP events to the
 * view's on_cdp_event callback. Call this from the owning thread's idle path
 * (for mbjs: once per server event-loop tick). `budget_ms` caps how long the
 * pump may block waiting for work (0 = non-blocking poll).
 */
mc_status_t  mc_view_poll(mc_view_t *view, int budget_ms);

/* Free a response string handed out by mc_view_cdp_call (backend-owned). */
void         mc_free(void *ptr);

#ifdef __cplusplus
} /* extern "C" */
#endif

#endif /* MOCHICHROMIUM_H */