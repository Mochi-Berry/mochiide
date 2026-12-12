/*
 * mc_mbjs_module.c — mbjs native-module wrapper around the mochichromium facade.
 *
 * This is the ONLY translation unit that touches the mbjs runtime ABI. The
 * facade (mochichromium.h) stays a portable C99 library that any host can load;
 * this wrapper is what makes it a first-class `import "mochichromium.dll"` module
 * inside the mbjs engine, following exactly the mochiproc.c convention:
 *
 *   - resolve the handful of engine entry points from the HOST image at load
 *     time (mbjs_runtime.h) so no second JSContext / atom table is created;
 *   - export a fixed `mbjs_init_module(ctx, name)` symbol the engine's loader
 *     looks up after LoadLibraryA / dlopen;
 *   - register the module's JS functions through the engine's C-module table.
 *
 * BUILD (the facade + this wrapper in one .dll/.so):
 *   Windows (MinGW, pure C99):
 *     gcc -shared -O2 -o mochichromium.dll \
 *       src/mc_facade.c src/mc_backend.c src/backends/mc_backend_remote_cdp.c \
 *       src/mc_mbjs_module.c \
 *       -Iinclude -I<mbjs_runtime_dir> \
 *       -DMOCHICHROMIUM_BACKEND_REMOTE_CDP -lwinmm -Wl,--gc-sections
 *   POSIX:
 *     cc -shared -fPIC -O2 -o mochichromium.so <same sources> \
 *       -Iinclude -I<mbjs_runtime_dir> -DMOCHICHROMIUM_BACKEND_REMOTE_CDP
 *
 * JS SURFACE (import "mochichromium.dll" as mc;)
 *   mc.backend()      -> "remote-cdp" | "webview2" | "none"
 *   mc.abi()          -> MOCHICHROMIUM_ABI_VERSION
 *   mc.engine(spec)   -> engine handle (number)   spec "<exe>|<profile>|<extra>"
 *   mc.view(eng, cfg) -> view handle  cfg { url, width, height, zoom, spec }
 *   mc.load(view,url) mc.resize(view,w,h)  mc.zoom(view,z)
 *   mc.cdp(view,method,params) -> parsed JSON result (blocking)
 *   mc.poll(view)     -> pump CDP events; with a handler installed they are
 *                        delivered to mc.onEvent(fn).
 *   mc.free(ptr)
 */
#include "mbjs_runtime.h"
#include "mochichromium.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static MBJSRuntime rt;

/* The engine's JSON parse, resolved from the host like every other ABI symbol,
 * turns CDP reply text into a real JS object for the caller. */
typedef MBJSValue (*MBJS_ParseJSONFn)(MBJSContext *, const char *, size_t, const char *);
typedef MBJSValue (*MBJS_JSONStringifyFn)(MBJSContext *, MBJSValueConst, MBJSValueConst, MBJSValueConst);
typedef MBJSValue (*MBJS_GetPropertyStrFn)(MBJSContext *, MBJSValueConst, const char *);
typedef MBJSValue (*MBJS_CallFn)(MBJSContext *, MBJSValueConst, MBJSValueConst, int, MBJSValueConst *);
typedef MBJSValue (*MBJS_DupValueFn)(MBJSContext *, MBJSValueConst);
static MBJS_ParseJSONFn     g_json_parse;
static MBJS_JSONStringifyFn g_json_stringify;
static MBJS_GetPropertyStrFn g_get_prop;
static MBJS_CallFn          g_call;
static MBJS_DupValueFn      g_dup;

static void cdp_event_trampoline(const char *method, const char *params, void *userdata);

/* ---- handle boxes: wrap the opaque pointers as JS numbers ---- */
static MBJSValue box_ptr(MBJSContext *ctx, void *p)
{
    return MBJS_NewInt64(ctx, (int64_t)(intptr_t)p);
}
static void *unbox_ptr(MBJSContext *ctx, MBJSValueConst v)
{
    int64_t n = 0;
    if (rt.ToBigInt64) rt.ToBigInt64(ctx, &n, v);
    else if (rt.ToFloat64) { double d = 0; if (rt.ToFloat64(ctx, &d, v) == 0) n = (int64_t)d; }
    return (void *)(intptr_t)n;
}

/* The registered JS event handler (a function value held for the page lifetime). */
static MBJSValue g_event_fn = MBJS_UNDEFINED;
static MBJSContext *g_event_ctx;

static void cdp_event_trampoline(const char *method, const char *params, void *userdata)
{
    (void)userdata;
    if (MBJS_IsUndefined(g_event_fn) || !g_event_ctx || !rt.NewStringLen || !g_call) return;
    MBJSValueConst argv[2];
    argv[0] = rt.NewStringLen(g_event_ctx, method ? method : "", method ? strlen(method) : 0);
    argv[1] = rt.NewStringLen(g_event_ctx, params ? params : "{}", params ? strlen(params) : 0);
    /* Call the JS handler: g_event_fn(method, params). */
    MBJSValue rv = g_call(g_event_ctx, g_event_fn, MBJS_UNDEFINED, 2, argv);
    (void)rv;
}

/* ---- exported JS functions ---- */

static MBJSValue js_backend(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    return rt.NewStringLen(ctx, mc_backend_name(), strlen(mc_backend_name()));
}

static MBJSValue js_abi(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    return MBJS_NewInt32(ctx, mc_abi_version());
}

static MBJSValue js_engine_create_js(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    const char *spec = "";
    if (argc >= 1) { size_t n; const char *s = rt.ToCStringLen(ctx, &n, argv[0]); if (s) spec = s; }
    const char *err = NULL;
    mc_engine_t *eng = mc_engine_create(spec, &err);
    if (!eng) return MBJS_EXCEPTION;   /* engine surfaces null as an exception */
    return box_ptr(ctx, eng);
}

static MBJSValue js_engine_destroy_js(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    if (argc >= 1) mc_engine_destroy((mc_engine_t *)unbox_ptr(ctx, argv[0]));
    return MBJS_UNDEFINED;
}

static MBJSValue js_view_create_js(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 2) return rt.ThrowTypeError(ctx, "view(engine, cfg) needs an engine and a config object");
    mc_engine_t *eng = (mc_engine_t *)unbox_ptr(ctx, argv[0]);
    mc_view_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.width = 1400; cfg.height = 900; cfg.locked_zoom = 1.0f;
    cfg.on_cdp_event = cdp_event_trampoline;

    /* Pull a few well-known fields out of the config object with
     * MBJS_GetPropertyStr(ctx, obj, "name") — no full JSON walk needed. */
    if (g_get_prop) {
        MBJSValueConst obj = argv[1];
        MBJSValue v;
        v = g_get_prop(ctx, obj, "url");
        if (!MBJS_IsUndefined(v) && !MBJS_IsNull(v)) { size_t n; const char *s = rt.ToCStringLen(ctx, &n, v); if (s) cfg.initial_url = s; }
        v = g_get_prop(ctx, obj, "spec");
        if (!MBJS_IsUndefined(v) && !MBJS_IsNull(v)) { size_t n; const char *s = rt.ToCStringLen(ctx, &n, v); if (s) cfg.user_data_dir = s; }
        double num = 0;
        v = g_get_prop(ctx, obj, "width");
        if (!MBJS_IsUndefined(v) && rt.ToFloat64(ctx, &num, v) == 0) cfg.width = (int)num;
        v = g_get_prop(ctx, obj, "height");
        if (!MBJS_IsUndefined(v) && rt.ToFloat64(ctx, &num, v) == 0) cfg.height = (int)num;
        v = g_get_prop(ctx, obj, "zoom");
        if (!MBJS_IsUndefined(v) && rt.ToFloat64(ctx, &num, v) == 0) cfg.locked_zoom = (float)num;
    }
    mc_view_t *view = mc_view_create(eng, &cfg);
    if (!view) return MBJS_EXCEPTION;
    return box_ptr(ctx, view);
}

static MBJSValue js_view_destroy_js(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    if (argc >= 1) mc_view_destroy((mc_view_t *)unbox_ptr(ctx, argv[0]));
    return MBJS_UNDEFINED;
}

static MBJSValue js_load_url(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    if (argc < 2) return MBJS_UNDEFINED;
    const char *url = "";
    if (argc >= 2) { size_t n; const char *s = rt.ToCStringLen(ctx, &n, argv[1]); if (s) url = s; }
    mc_view_load_url((mc_view_t *)unbox_ptr(ctx, argv[0]), url);
    return MBJS_UNDEFINED;
}

static MBJSValue js_resize(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    double w = 0, h = 0;
    if (argc >= 3) { rt.ToFloat64(ctx, &w, argv[1]); rt.ToFloat64(ctx, &h, argv[2]); }
    mc_view_resize((mc_view_t *)unbox_ptr(ctx, argv[0]), (int)w, (int)h);
    return MBJS_UNDEFINED;
}

static MBJSValue js_zoom(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    double z = 1.0;
    if (argc >= 2) rt.ToFloat64(ctx, &z, argv[1]);
    mc_view_set_zoom((mc_view_t *)unbox_ptr(ctx, argv[0]), (float)z);
    return MBJS_UNDEFINED;
}

static MBJSValue js_poll(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    if (argc >= 1) mc_view_poll((mc_view_t *)unbox_ptr(ctx, argv[0]), 0);
    return MBJS_UNDEFINED;
}

static MBJSValue js_on_event(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc >= 1 && g_dup) {
        g_event_fn = g_dup(ctx, argv[0]);   /* keep the function alive across calls */
        g_event_ctx = ctx;
    }
    return MBJS_UNDEFINED;
}

static MBJSValue js_cdp(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 2) return rt.ThrowTypeError(ctx, "cdp(view, method, params?) needs a view and a method");
    mc_view_t *view = (mc_view_t *)unbox_ptr(ctx, argv[0]);
    size_t mn = 0; const char *method = rt.ToCStringLen(ctx, &mn, argv[1]);
    const char *params = "{}";
    if (argc >= 3) {
        /* Accept either a JS object (stringify via JSON) or a raw JSON string. */
        if (g_json_stringify && !MBJS_IsString(argv[2])) {
            MBJSValue s = g_json_stringify(ctx, argv[2], MBJS_UNDEFINED, MBJS_UNDEFINED);
            size_t n; const char *str = rt.ToCStringLen(ctx, &n, s);
            if (str) params = str;
        } else {
            size_t n; const char *str = rt.ToCStringLen(ctx, &n, argv[2]);
            if (str) params = str;
        }
    }
    char *resp = NULL;
    int id = mc_view_cdp_call(view, method, params, &resp);
    if (id < 0) return MBJS_EXCEPTION;   /* negative mc_status_t -> JS exception */
    if (!resp) return MBJS_UNDEFINED;
    /* Prefer a real JS object: parse the JSON reply with the engine's parser. */
    if (g_json_parse) {
        MBJSValue parsed = g_json_parse(ctx, resp, strlen(resp), "<mochichromium-cdp>");
        mc_free(resp);
        return parsed;
    }
    /* Fallback: return the raw JSON text. */
    MBJSValue out = rt.NewStringLen(ctx, resp, strlen(resp));
    mc_free(resp);
    return out;
}

static MBJSValue js_free(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)ctx;
    if (argc >= 1) mc_free((void *)(intptr_t)unbox_ptr(ctx, argv[0]));
    return MBJS_UNDEFINED;
}

static int mc_mod_init(MBJSContext *ctx, MBJSModuleDef *m)
{
    const MBJSCFunctionListEntry tab[] = {
        MBJS_CFUNC_DEF("backend", 0, js_backend),
        MBJS_CFUNC_DEF("abi", 0, js_abi),
        MBJS_CFUNC_DEF("engine", 1, js_engine_create_js),
        MBJS_CFUNC_DEF("engineDestroy", 1, js_engine_destroy_js),
        MBJS_CFUNC_DEF("view", 2, js_view_create_js),
        MBJS_CFUNC_DEF("viewDestroy", 1, js_view_destroy_js),
        MBJS_CFUNC_DEF("load", 2, js_load_url),
        MBJS_CFUNC_DEF("resize", 3, js_resize),
        MBJS_CFUNC_DEF("zoom", 2, js_zoom),
        MBJS_CFUNC_DEF("cdp", 3, js_cdp),
        MBJS_CFUNC_DEF("poll", 1, js_poll),
        MBJS_CFUNC_DEF("onEvent", 1, js_on_event),
        MBJS_CFUNC_DEF("free", 1, js_free)
    };
    return rt.SetModuleExportList(ctx, m, tab, (int)(sizeof(tab) / sizeof(tab[0])));
}

MBJS_MODULE_EXTERN MBJSModuleDef *mbjs_init_module(MBJSContext *ctx, const char *name)
{
    const char *missing = mbjs_runtime_resolve(&rt);
    if (missing) return NULL;

    /* Resolve the optional JSON + call + property helpers the same way. */
    g_json_parse     = (MBJS_ParseJSONFn)mbjs_host_symbol("MBJS_ParseJSON");
    g_json_stringify = (MBJS_JSONStringifyFn)mbjs_host_symbol("MBJS_JSONStringify");
    g_get_prop       = (MBJS_GetPropertyStrFn)mbjs_host_symbol("MBJS_GetPropertyStr");
    g_call           = (MBJS_CallFn)mbjs_host_symbol("MBJS_Call");
    g_dup            = (MBJS_DupValueFn)mbjs_host_symbol("MBJS_DupValue");

    MBJSModuleDef *m = rt.NewCModule(ctx, name ? name : "mochichromium", mc_mod_init);
    if (!m) return NULL;
    const MBJSCFunctionListEntry tab[] = {
        MBJS_CFUNC_DEF("backend", 0, js_backend),
        MBJS_CFUNC_DEF("abi", 0, js_abi),
        MBJS_CFUNC_DEF("engine", 1, js_engine_create_js),
        MBJS_CFUNC_DEF("engineDestroy", 1, js_engine_destroy_js),
        MBJS_CFUNC_DEF("view", 2, js_view_create_js),
        MBJS_CFUNC_DEF("viewDestroy", 1, js_view_destroy_js),
        MBJS_CFUNC_DEF("load", 2, js_load_url),
        MBJS_CFUNC_DEF("resize", 3, js_resize),
        MBJS_CFUNC_DEF("zoom", 2, js_zoom),
        MBJS_CFUNC_DEF("cdp", 3, js_cdp),
        MBJS_CFUNC_DEF("poll", 1, js_poll),
        MBJS_CFUNC_DEF("onEvent", 1, js_on_event),
        MBJS_CFUNC_DEF("free", 1, js_free)
    };
    if (rt.AddModuleExportList(ctx, m, tab, (int)(sizeof(tab) / sizeof(tab[0]))) != 0)
        return NULL;
    return m;
}