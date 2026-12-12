/*
 * mochichromium.h — public C99 ABI for the mochichromium shim + connector.
 *
 * mochichromium is NOT a browser. It is a thin C99 facade in front of a real
 * Chromium/WebView engine that exposes just enough surface for MochiIDE to:
 *
 *   - host the IDE frontend inside a native window we own (no second browser),
 *   - drive Chrome DevTools Protocol (CDP) in-process / over a private pipe,
 *   - render inspector views (box-model, network waterfall, flamegraph) in a
 *     2D canvas we own, outside the page's DOM,
 *   - be loaded by mbjs via dynalib() with no C++ ABI leakage.
 *
 * The single implementation seam is the engine backend. Two backends ship:
 *
 *   MC_BACKEND_PIPE   spawn Chromium with --remote-debugging-pipe and speak
 *                     JSON-RPC over fds 3/4 (or a WebSocket on 9222). Works on
 *                     every OS, keeps Chromium in a subprocess. (Default.)
 *   MC_BACKEND_INPROC link a CEF/WebView2 embedder and call its CDP entry
 *                     points directly. One process, no TCP. Enabled at build
 *                     time; the C99 surface below is identical either way.
 *
 * Every handle is an opaque pointer. Every string the caller passes in is
 * borrowed for the duration of the call only. Every string handed back is
 * owned by the engine and valid until the next call on the same object or
 * until the object is destroyed, unless a *_take variant is documented.
 *
 * All functions are thread-safe unless noted; the CDP pump and the window
 * run on their own threads internally and marshal events to the caller's
 * callback through a lock-free queue, so the callback is invoked on the
 * thread that called mc_*_pump(), never on a worker.
 *
 * Build-time "sunat compile": none of this header pulls Chromium headers.
 * The C++ that talks to Blink/content lives in src/mc_connector.cc behind
 * exactly this boundary, so the public lib compiles with -std=c99.
 */
#ifndef MOCHICHROMIUM_H
#define MOCHICHROMIUM_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ */
/* version                                                             */
/* ------------------------------------------------------------------ */

#define MOCHICHROMIUM_VERSION_MAJOR 0
#define MOCHICHROMIUM_VERSION_MINOR 0
#define MOCHICHROMIUM_VERSION_PATCH 1
#define MOCHICHROMIUM_VERSION_STRING "0.0.1"

/* ------------------------------------------------------------------ */
/* status codes                                                        */
/* ------------------------------------------------------------------ */

typedef enum {
    MC_OK                =  0,
    MC_ERR_ALLOC         = -1,  /* out of memory                          */
    MC_ERR_INVALID_ARG   = -2,  /* null handle / bad enum / empty string  */
    MC_ERR_BACKEND       = -3,  /* engine backend failed to start         */
    MC_ERR_CONNECT       = -4,  /* could not reach the CDP endpoint       */
    MC_ERR_TIMEOUT       = -5,  /* a synchronous CDP round-trip timed out */
    MC_ERR_PROTOCOL      = -6,  /* malformed JSON-RPC / CDP error reply   */
    MC_ERR_WINDOW        = -7,  /* native window could not be created     */
    MC_ERR_UNSUPPORTED   = -8,  /* backend lacks this capability          */
    MC_ERR_SHUTDOWN      = -9   /* engine shutting down, call ignored     */
} McStatus;

const char *mc_status_string(McStatus st);

/* ------------------------------------------------------------------ */
/* engine + view handles                                               */
/* ------------------------------------------------------------------ */

typedef struct mc_engine   mc_engine_t;   /* a running Chromium instance   */
typedef struct mc_view     mc_view_t;     /* one page/tab we render        */
typedef struct mc_inspector mc_inspector_t; /* native inspector window     */

/* Which engine wiring to use. */
typedef enum {
    MC_BACKEND_PIPE = 0,   /* subprocess + --remote-debugging-pipe (fd 3/4) */
    MC_BACKEND_WS   = 1,   /* subprocess + --remote-debugging-port=9222     */
    MC_BACKEND_INPROC = 2  /* CEF/WebView2 embedder linked in at build time */
} McBackend;

/* ------------------------------------------------------------------ */
/* CDP event callback                                                  */
/* ------------------------------------------------------------------ */

/*
 * Invoked for every asynchronous CDP event the engine emits for a view
 * (e.g. "Network.requestWillBeSent", "Overlay.inspectNodeRequested").
 *
 *   method      : NUL-terminated CDP method name, never NULL.
 *   json_params : NUL-terminated JSON object, may be "{}", never NULL.
 *   userdata    : the pointer given at view creation.
 *
 * The strings are only valid for the duration of the callback; copy them
 * if you need to keep them. Called on the thread that pumps the view.
 */
typedef void (*mc_cdp_event_fn)(const char *method, const char *json_params,
                                void *userdata);

/* ------------------------------------------------------------------ */
/* view configuration                                                  */
/* ------------------------------------------------------------------ */

typedef struct {
    /* Native parent window to embed into, or NULL to let mochichromium
     * create its own top-level window. Type is platform-native:
     *   Windows  : HWND
     *   X11      : Window (cast)
     *   Wayland  : struct wl_surface* (cast)
     *   Android  : ANativeWindow* (cast)
     * When NULL and create_window is true, a plain top-level window is made. */
    void       *native_parent;

    bool        create_window;  /* make a top-level window when no parent   */
    int         width;          /* initial client-area size, pixels         */
    int         height;
    float       locked_zoom;    /* device scale held constant (1.0f = 100%) */

    const char *url;            /* initial URL to load, may be NULL         */
    const char *user_agent;     /* override UA, may be NULL                 */

    /* CDP event sink; may be NULL to ignore async events. */
    mc_cdp_event_fn on_cdp_event;
    void       *userdata;

    /* Private pipe fds for MC_BACKEND_PIPE, when the caller already spawned
     * Chromium and wants to hand us the fds instead of letting us spawn.
     * -1 means "spawn Chromium yourself". */
    int         pipe_read_fd;   /* Chromium -> us (fd 3 normally)           */
    int         pipe_write_fd;  /* us -> Chromium (fd 4 normally)           */
} mc_view_config_t;

/* Sensible defaults for a config struct. */
void mc_view_config_defaults(mc_view_config_t *cfg);

/* ------------------------------------------------------------------ */
/* engine lifecycle                                                    */
/* ------------------------------------------------------------------ */

/*
 * Create an engine. `chromium_path` is the executable (or CEF/WebView2
 * loader) to use; NULL picks a platform default or an env override
 * (MOCHICHROMIUM_CHROMIUM). `cache_dir` is where profile data lives; NULL
 * uses a temp dir scoped to the process.
 *
 * The engine does not spawn anything until the first view is created.
 */
mc_engine_t *mc_engine_create(const char *chromium_path, const char *cache_dir);
void         mc_engine_destroy(mc_engine_t *eng);

/* Fill a caller buffer with the CDP target id backing `view`, if known. */
McStatus mc_view_target_id(const mc_view_t *view, char *out, size_t cap);

/* ------------------------------------------------------------------ */
/* view lifecycle + navigation                                         */
/* ------------------------------------------------------------------ */

mc_view_t *mc_view_create(mc_engine_t *eng, const mc_view_config_t *cfg);
void       mc_view_destroy(mc_view_t *view);

McStatus mc_view_load_url(mc_view_t *view, const char *url);
McStatus mc_view_eval_js(mc_view_t *view, const char *js,
                         char *result_json, size_t cap);
McStatus mc_view_resize(mc_view_t *view, int width, int height);
McStatus mc_view_set_zoom(mc_view_t *view, float zoom);

/* ------------------------------------------------------------------ */
/* CDP command surface                                                 */
/* ------------------------------------------------------------------ */

/*
 * Send a CDP command and, if `result_json` is non-NULL, block up to
 * `timeout_ms` for the reply. Returns MC_OK and fills result_json on
 * success (result_json may be NULL to fire-and-forget).
 *
 * This is the same method namespace Chrome DevTools speaks: "DOM.*",
 * "CSS.*", "Network.*", "Overlay.*", "Profiler.*", "HeapProfiler.*", ...
 * The connector does not interpret the payload; it is a transparent pipe.
 */
McStatus mc_view_cdp_call(mc_view_t *view, const char *method,
                          const char *params_json,
                          char *result_json, size_t cap,
                          uint32_t timeout_ms);

/*
 * Domain shorthands that also update the built-in inspector model so the
 * native inspector window reflects state without the caller re-querying.
 */
McStatus mc_view_inspect_enable(mc_view_t *view, bool enable);
McStatus mc_view_inspect_pick(mc_view_t *view, bool enable);

/* ------------------------------------------------------------------ */
/* native inspector window                                             */
/* ------------------------------------------------------------------ */

typedef enum {
    MC_INSPECTOR_HIDDEN   = 0,
    MC_INSPECTOR_ELEMENTS = 1,  /* DOM tree + box-model + matched CSS       */
    MC_INSPECTOR_NETWORK  = 2,  /* request waterfall                        */
    MC_INSPECTOR_PROFILE  = 3   /* CPU flamegraph / heap summary            */
} McInspectorPane;

mc_inspector_t *mc_inspector_create(mc_view_t *view);
void            mc_inspector_destroy(mc_inspector_t *insp);
McStatus        mc_inspector_show(mc_inspector_t *insp, bool show);
McStatus        mc_inspector_set_pane(mc_inspector_t *insp,
                                      McInspectorPane pane);
McStatus        mc_inspector_invalidate(mc_inspector_t *insp);

/* Pump window + CDP events for `view` for up to `timeout_ms`. Returns
 * MC_OK normally; MC_ERR_SHUTDOWN once the view/engine is gone. Call this
 * from the thread that owns the UI, in a loop. */
McStatus mc_view_pump(mc_view_t *view, uint32_t timeout_ms);

/* ------------------------------------------------------------------ */
/* dynalib() entry point for mbjs                                      */
/* ------------------------------------------------------------------ */

/*
 * When built as a native module, mbjs calls this single symbol to obtain a
 * table of the functions above by name, so JS can do:
 *
 *   const mc = dynalib("mochichromium", 0, "mochichromium_module");
 *   mc.mc_engine_create(null, null);
 *
 * Returns a pointer to a static {name, fn} array terminated by a NULL name.
 */
typedef struct { const char *name; void *fn; } mc_module_export_t;
const mc_module_export_t *mochichromium_module(void);

#ifdef __cplusplus
}
#endif

#endif /* MOCHICHROMIUM_H */