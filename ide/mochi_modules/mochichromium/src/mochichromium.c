/*
 * mochichromium_cdp.c — mbjs plugin bindings for the mochichromium_cdp core.
 *
 * This translation unit is the ONLY one that knows about the engine. It pulls
 * the pure C99 core (mochichromium_base.c + mochichromium_ws.c) in behind the
 * single exported entry point the module loader looks for:
 *
 *     mbjs_init_module(MBJSContext *ctx, const char *name)
 *
 * Everything the engine needs (NewCModule, NewStringLen, ThrowTypeError, ...)
 * resolves at load time through mbjs_runtime_resolve() from the HOST image, so
 * this .dll/.so is never linked against mbjs.exe and never creates a second
 * JSContext / atom table.
 *
 * JS surface exported into the module namespace:
 *   connect(wsUrl)          -> opaque handle (double) or throws
 *   send(handle, json)      -> id-independent; 1 ok / 0 fail
 *   recv(handle, timeoutMs) -> message object {json, isEvent} | null | throws
 *   nextId(handle)          -> monotonically increasing int
 *   close(handle)           -> undefined
 *   isOpen(handle)          -> bool
 *   httpGet(host, port, path) -> body string (target discovery: /json/list)
 *
 * Sessions live in a tiny handle table because JS holds them as numbers
 * (a pointer crossing into JS as a raw integer would be unsafe to GC-pin and
 * impossible to validate). The table is fixed-size and never reallocates, so
 * a handle stays valid for the life of the process.
 */
#include "mbjs_runtime.h"
#include "mochichromium_cdp.h"
#include "mochichromium_cxxabi.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static MBJSRuntime rt;

/* Flat-argument helpers for the C++ bridge bindings. They read one positional
 * arg as a number, defaulting on absence / type failure so a short call never
 * throws (the rich validation lives on the JS side). */
static double mbjs_arg_double(MBJSContext *ctx, int argc, MBJSValueConst *argv,
                              int idx, double dflt)
{
    double d = dflt;
    if (!rt.ready || idx < 0 || idx >= argc)
        return dflt;
    if (rt.ToFloat64(ctx, &d, argv[idx]) < 0)
        return dflt;
    return d;
}

static int mbjs_arg_int(MBJSContext *ctx, int argc, MBJSValueConst *argv,
                        int idx, int dflt)
{
    return (int)mbjs_arg_double(ctx, argc, argv, idx, (double)dflt);
}

/* ------------------------------------------------------------------ */
/* session handle table                                                */
/* ------------------------------------------------------------------ */

#define MCR_MAX_SESSIONS 16

static struct {
    McrSession *sess;
    int used;
} g_sessions[MCR_MAX_SESSIONS];

static int handle_alloc(McrSession *s)
{
    int i;
    for (i = 0; i < MCR_MAX_SESSIONS; i++) {
        if (!g_sessions[i].used) {
            g_sessions[i].used = 1;
            g_sessions[i].sess = s;
            return i;
        }
    }
    return -1;
}

static McrSession *handle_get(MBJSContext *ctx, MBJSValueConst v)
{
    double d = 0;
    int h;
    if (!rt.ready)
        return NULL;
    if (rt.ToFloat64(ctx, &d, v) < 0)
        return NULL;
    h = (int)d;
    if (h < 0 || h >= MCR_MAX_SESSIONS || !g_sessions[h].used)
        return NULL;
    return g_sessions[h].sess;
}

static void handle_free(int h)
{
    if (h >= 0 && h < MCR_MAX_SESSIONS) {
        g_sessions[h].used = 0;
        g_sessions[h].sess = NULL;
    }
}

/* ------------------------------------------------------------------ */
/* module functions                                                    */
/* ------------------------------------------------------------------ */

/* connect(wsUrl) -> handle */
static MBJSValue mcr_connect_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                int argc, MBJSValueConst *argv)
{
    const char *url;
    const char *err = NULL;
    McrSession *s;
    int h;
    char msg[512];

    (void)this_val;
    if (argc < 1) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.connect(url) requires a ws:// url");
        return MBJS_EXCEPTION;
    }
    url = rt.ToCStringLen(ctx, NULL, argv[0]);
    if (!url) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.connect: bad url");
        return MBJS_EXCEPTION;
    }
    s = mcr_connect(url, &err);
    rt.FreeCString(ctx, url);
    if (!s) {
        snprintf(msg, sizeof(msg), "mochichromium_cdp.connect failed: %s",
                 err ? err : "unknown error");
        rt.ThrowTypeError(ctx, msg);
        return MBJS_EXCEPTION;
    }
    h = handle_alloc(s);
    if (h < 0) {
        mcr_close(s);
        rt.ThrowTypeError(ctx, "mochichromium_cdp: too many open sessions");
        return MBJS_EXCEPTION;
    }
    return MBJS_NewInt32(ctx, h);
}

/* send(handle, json) -> 1/0 */
static MBJSValue mcr_send_fn(MBJSContext *ctx, MBJSValueConst this_val,
                             int argc, MBJSValueConst *argv)
{
    McrSession *s;
    const char *json;
    size_t len = 0;
    int rc;

    (void)this_val;
    if (argc < 2 || !(s = handle_get(ctx, argv[0]))) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.send(handle, json): bad handle");
        return MBJS_EXCEPTION;
    }
    json = rt.ToCStringLen(ctx, &len, argv[1]);
    if (!json) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.send: bad json payload");
        return MBJS_EXCEPTION;
    }
    rc = mcr_send(s, json, len);
    rt.FreeCString(ctx, json);
    return MBJS_NewInt32(ctx, rc == 0 ? 1 : 0);
}

/* recv(handle, timeoutMs) -> json string of the next message | null (timeout)
 *   The engine runtime struct deliberately exposes no object/atom builders, so
 *   the bindings hand the raw CDP JSON back and let the JS helper JSON.parse it
 *   and split events from responses. This keeps the module free of any host
 *   symbol beyond the handful mbjs_runtime_resolve() guarantees. */
static MBJSValue mcr_recv_fn(MBJSContext *ctx, MBJSValueConst this_val,
                             int argc, MBJSValueConst *argv)
{
    McrSession *s;
    double tmo = 1000;
    McrMessage msg;
    int rc;

    (void)this_val;
    if (argc < 1 || !(s = handle_get(ctx, argv[0]))) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.recv(handle, timeoutMs): bad handle");
        return MBJS_EXCEPTION;
    }
    if (argc >= 2 && rt.ToFloat64(ctx, &tmo, argv[1]) < 0)
        tmo = 1000;
    if (tmo < 0)
        tmo = 0;

    rc = mcr_recv(s, &msg, (int)tmo);
    if (rc == 0)
        return MBJS_NULL;        /* nothing yet within the deadline */
    if (rc < 0)
        return MBJS_UNDEFINED;   /* closed / error */

    {
        MBJSValue jstr = rt.NewStringLen(ctx, msg.json, msg.len);
        free(msg.json);
        return jstr;
    }
}

/* nextId(handle) -> int */
static MBJSValue mcr_nextid_fn(MBJSContext *ctx, MBJSValueConst this_val,
                               int argc, MBJSValueConst *argv)
{
    McrSession *s;
    (void)this_val;
    if (argc < 1 || !(s = handle_get(ctx, argv[0])))
        return MBJS_NewInt32(ctx, 0);
    return MBJS_NewInt32(ctx, mcr_next_id(s));
}

/* close(handle) -> undefined */
static MBJSValue mcr_close_fn(MBJSContext *ctx, MBJSValueConst this_val,
                              int argc, MBJSValueConst *argv)
{
    McrSession *s;
    double d = 0;
    (void)this_val;
    if (argc >= 1 && rt.ToFloat64(ctx, &d, argv[0]) >= 0) {
        int h = (int)d;
        if (h >= 0 && h < MCR_MAX_SESSIONS && g_sessions[h].used) {
            s = g_sessions[h].sess;
            mcr_close(s);
            handle_free(h);
        }
    }
    return MBJS_UNDEFINED;
}

/* isOpen(handle) -> bool */
static MBJSValue mcr_isopen_fn(MBJSContext *ctx, MBJSValueConst this_val,
                               int argc, MBJSValueConst *argv)
{
    McrSession *s;
    (void)this_val;
    if (argc < 1 || !(s = handle_get(ctx, argv[0])))
        return MBJS_NewBool(ctx, 0);
    return MBJS_NewBool(ctx, mcr_is_open(s) ? 1 : 0);
}

/* httpGet(host, port, path) -> body string (throws on failure) */
static MBJSValue mcr_httpget_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                int argc, MBJSValueConst *argv)
{
    const char *host;
    const char *path;
    double dport = 9222;
    int port;
    size_t blen = 0;
    char *body;
    MBJSValue out;

    (void)this_val;
    if (argc < 2) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.httpGet(host, port, path)");
        return MBJS_EXCEPTION;
    }
    host = rt.ToCStringLen(ctx, NULL, argv[0]);
    if (rt.ToFloat64(ctx, &dport, argv[1]) < 0)
        dport = 9222;
    port = (int)dport;
    path = argc >= 3 ? rt.ToCStringLen(ctx, NULL, argv[2]) : NULL;

    body = mcr_http_get(host ? host : "127.0.0.1", port,
                        path && path[0] ? path : "/json/list", &blen);
    if (host)
        rt.FreeCString(ctx, host);
    if (path)
        rt.FreeCString(ctx, path);

    if (!body) {
        rt.ThrowTypeError(ctx, "mochichromium_cdp.httpGet failed");
        return MBJS_EXCEPTION;
    }
    out = rt.NewStringLen(ctx, body, blen);
    free(body);
    return out;
}

/* ------------------------------------------------------------------ */
/* selective C++ bridge ("lem terkuat") — mochichromium_cxxabi         */
/* ------------------------------------------------------------------ */

/*
 * Thin, allocation-free wrappers over the C++ Chromium bridge. Each one pulls
 * a single C++ capability across the extern "C" seam so JS can use it without
 * any C++ on its side.
 *
 * FLAT-ARGUMENT STYLE (deliberate): the engine runtime struct exposes no
 * object/property builders (see the recv() note above), so these bindings take
 * and return plain numbers / strings / bools only. The JS helper (index.js)
 * owns the rich object shapes — it packs a wheel event / color into positional
 * args here and unpacks the result. This keeps the native module free of any
 * host symbol beyond the handful mbjs_runtime_resolve() guarantees.
 *
 * cxxAvailable() reports which bridge build is live:
 *   1 = real Chromium C++ classes (blink::WebMouseWheelEvent, ui::ColorMixer)
 *   0 = C99 fallback with identical semantics
 * Callers label results with it; both builds answer identically.
 */

/* cxxAvailable() -> bool */
static MBJSValue mcr_cxx_available_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                      int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    return MBJS_NewBool(ctx, mcr_cxx_available() ? 1 : 0);
}

/* cxxVersion() -> string */
static MBJSValue mcr_cxx_version_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                    int argc, MBJSValueConst *argv)
{
    const char *v;
    (void)this_val; (void)argc; (void)argv;
    v = mcr_cxx_version();
    return rt.NewStringLen(ctx, v, strlen(v));
}

/* wheelCanCoalesce(...) -> bool. Takes one event as 16 positional numbers:
 *   dx, dy, ticksX, ticksY, moveX, moveY, accX, accY, frameScale,
 *   deltaUnits, modifiers, phase, momentumPhase, synthetic, rails, dispatch
 * (two events = 32 numbers). Flat by design — see the note above. */
#define MCR_WHEEL_NFIELDS 16

static void wheel_from_argv(MBJSContext *ctx, int argc, MBJSValueConst *argv,
                            int base, McrWheelEvent *e)
{
    static const int ioff = 9; /* first integer field index in the tuple */
    double d;
    int k;
    memset(e, 0, sizeof(*e));
    if (!rt.ready)
        return;
    for (k = 0; k < MCR_WHEEL_NFIELDS; k++) {
        int idx = base + k;
        d = 0;
        if (idx >= argc || rt.ToFloat64(ctx, &d, argv[idx]) < 0)
            d = 0;
        if (k < ioff)
            (&e->delta_x)[k] = (float)d;
        else
            (&e->delta_units)[k - ioff] = (int)d;
    }
}

static MBJSValue mcr_wheel_can_coalesce_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                           int argc, MBJSValueConst *argv)
{
    McrWheelEvent a, b;
    (void)this_val;
    if (argc < 2 * MCR_WHEEL_NFIELDS)
        return MBJS_NewBool(ctx, 0);
    wheel_from_argv(ctx, argc, argv, 0, &a);
    wheel_from_argv(ctx, argc, argv, MCR_WHEEL_NFIELDS, &b);
    return MBJS_NewBool(ctx, mcr_wheel_can_coalesce(&a, &b) ? 1 : 0);
}

/* wheelCoalesce(...) -> bool (1 coalesced into event A, 0 not coalescable).
 * Event A is mutated in place conceptually; since we cannot hand back a struct
 * across the flat boundary, we return the 9 float fields of the coalesced A
 * packed as: retval bool, then JS reads deltas via wheelCoalesceFields below.
 * To stay single-call, this returns an int: 1 coalesced / 0 not. The coalesced
 * numeric fields are fetched by a second call wheelCoalesceResult(). */
static McrWheelEvent g_coalesced;

static MBJSValue mcr_wheel_coalesce_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                       int argc, MBJSValueConst *argv)
{
    McrWheelEvent a, b;
    (void)this_val;
    if (argc < 2 * MCR_WHEEL_NFIELDS)
        return MBJS_NewInt32(ctx, 0);
    wheel_from_argv(ctx, argc, argv, 0, &a);
    wheel_from_argv(ctx, argc, argv, MCR_WHEEL_NFIELDS, &b);
    if (!mcr_wheel_coalesce(&a, &b))
        return MBJS_NewInt32(ctx, 0);
    g_coalesced = a;
    return MBJS_NewInt32(ctx, 1);
}

/* wheelCoalesceResult() -> 9 floats of the last coalesced event A:
 *   dx, dy, ticksX, ticksY, moveX, moveY, accX, accY, frameScale */
static MBJSValue mcr_wheel_coalesce_result_fn(MBJSContext *ctx,
                                              MBJSValueConst this_val,
                                              int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    /* Return as a JSON array string; JS JSON.parse's it. Keeps the binding
     * free of array-builder engine symbols. */
    char buf[160];
    int n = snprintf(buf, sizeof(buf),
                     "[%.9g,%.9g,%.9g,%.9g,%.9g,%.9g,%.9g,%.9g,%.9g]",
                     g_coalesced.delta_x, g_coalesced.delta_y,
                     g_coalesced.wheel_ticks_x, g_coalesced.wheel_ticks_y,
                     g_coalesced.movement_x, g_coalesced.movement_y,
                     g_coalesced.acceleration_ratio_x,
                     g_coalesced.acceleration_ratio_y,
                     g_coalesced.frame_scale);
    if (n < 0)
        return rt.NewStringLen(ctx, "[]", 2);
    return rt.NewStringLen(ctx, buf, (size_t)n);
}

/* wheelDefaultAction(16 numbers) -> 0 scroll | 1 horizontal | 2 vertical | 3 zoom */
static MBJSValue mcr_wheel_default_action_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                             int argc, MBJSValueConst *argv)
{
    McrWheelEvent e;
    (void)this_val;
    wheel_from_argv(ctx, argc, argv, 0, &e);
    return MBJS_NewInt32(ctx, mcr_wheel_default_action(&e));
}

/* colorBlend(dstR,dstG,dstB,dstA, srcR,srcG,srcB,srcA, alpha) -> packed ARGB int
 * Packed as (a<<24)|(r<<16)|(g<<8)|b so it crosses the flat boundary as one
 * number; JS unpacks. */
static MBJSValue mcr_color_blend_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                    int argc, MBJSValueConst *argv)
{
    McrColor dst, src, out;
    double d = 100;
    uint32_t packed;
    (void)this_val;
    if (argc < 9)
        return MBJS_NewInt32(ctx, 0);
    dst.r = (uint8_t)mbjs_arg_int(ctx, argc, argv, 0, 0);
    dst.g = (uint8_t)mbjs_arg_int(ctx, argc, argv, 1, 0);
    dst.b = (uint8_t)mbjs_arg_int(ctx, argc, argv, 2, 0);
    dst.a = (uint8_t)mbjs_arg_int(ctx, argc, argv, 3, 0);
    src.r = (uint8_t)mbjs_arg_int(ctx, argc, argv, 4, 0);
    src.g = (uint8_t)mbjs_arg_int(ctx, argc, argv, 5, 0);
    src.b = (uint8_t)mbjs_arg_int(ctx, argc, argv, 6, 0);
    src.a = (uint8_t)mbjs_arg_int(ctx, argc, argv, 7, 0);
    d = mbjs_arg_double(ctx, argc, argv, 8, 100);
    out = mcr_color_blend(dst, src, (int)d);
    packed = ((uint32_t)out.a << 24) | ((uint32_t)out.r << 16) |
             ((uint32_t)out.g << 8) | (uint32_t)out.b;
    return MBJS_NewInt32(ctx, (int32_t)packed);
}

/* colorContrast(aR,aG,aB,aA, bR,bG,bB,bA) -> int (WCAG ratio * 100) */
static MBJSValue mcr_color_contrast_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                       int argc, MBJSValueConst *argv)
{
    McrColor a, b;
    (void)this_val;
    if (argc < 8)
        return MBJS_NewInt32(ctx, 0);
    a.r = (uint8_t)mbjs_arg_int(ctx, argc, argv, 0, 0);
    a.g = (uint8_t)mbjs_arg_int(ctx, argc, argv, 1, 0);
    a.b = (uint8_t)mbjs_arg_int(ctx, argc, argv, 2, 0);
    a.a = (uint8_t)mbjs_arg_int(ctx, argc, argv, 3, 0);
    b.r = (uint8_t)mbjs_arg_int(ctx, argc, argv, 4, 0);
    b.g = (uint8_t)mbjs_arg_int(ctx, argc, argv, 5, 0);
    b.b = (uint8_t)mbjs_arg_int(ctx, argc, argv, 6, 0);
    b.a = (uint8_t)mbjs_arg_int(ctx, argc, argv, 7, 0);
    return MBJS_NewInt32(ctx, mcr_color_contrast_ratio(a, b));
}

/* scrollGranularity(units) -> name string */
static MBJSValue mcr_scroll_granularity_fn(MBJSContext *ctx, MBJSValueConst this_val,
                                           int argc, MBJSValueConst *argv)
{
    double u = 0;
    const char *n;
    (void)this_val;
    if (argc >= 1 && rt.ToFloat64(ctx, &u, argv[0]) < 0)
        u = 0;
    n = mcr_scroll_granularity_name((int)u);
    return rt.NewStringLen(ctx, n, strlen(n));
}

/* ------------------------------------------------------------------ */
/* module plumbing                                                     */
/* ------------------------------------------------------------------ */

#define MCR_EXPORT_COUNT 16

static int mcr_mod_init(MBJSContext *ctx, MBJSModuleDef *m)
{
    const MBJSCFunctionListEntry tab[MCR_EXPORT_COUNT] = {
        MBJS_CFUNC_DEF("connect", 1, mcr_connect_fn),
        MBJS_CFUNC_DEF("send", 2, mcr_send_fn),
        MBJS_CFUNC_DEF("recv", 2, mcr_recv_fn),
        MBJS_CFUNC_DEF("nextId", 1, mcr_nextid_fn),
        MBJS_CFUNC_DEF("close", 1, mcr_close_fn),
        MBJS_CFUNC_DEF("isOpen", 1, mcr_isopen_fn),
        MBJS_CFUNC_DEF("httpGet", 3, mcr_httpget_fn),
        MBJS_CFUNC_DEF("cxxAvailable", 0, mcr_cxx_available_fn),
        MBJS_CFUNC_DEF("cxxVersion", 0, mcr_cxx_version_fn),
        MBJS_CFUNC_DEF("wheelCanCoalesce", 32, mcr_wheel_can_coalesce_fn),
        MBJS_CFUNC_DEF("wheelCoalesce", 32, mcr_wheel_coalesce_fn),
        MBJS_CFUNC_DEF("wheelCoalesceResult", 0, mcr_wheel_coalesce_result_fn),
        MBJS_CFUNC_DEF("wheelDefaultAction", 16, mcr_wheel_default_action_fn),
        MBJS_CFUNC_DEF("colorBlend", 9, mcr_color_blend_fn),
        MBJS_CFUNC_DEF("colorContrast", 8, mcr_color_contrast_fn),
        MBJS_CFUNC_DEF("scrollGranularity", 1, mcr_scroll_granularity_fn),
    };
    return rt.SetModuleExportList(ctx, m, tab, MCR_EXPORT_COUNT);
}

MBJS_MODULE_EXTERN MBJSModuleDef *mbjs_init_module(MBJSContext *ctx,
                                                   const char *name)
{
    const MBJSCFunctionListEntry tab[MCR_EXPORT_COUNT] = {
        MBJS_CFUNC_DEF("connect", 1, mcr_connect_fn),
        MBJS_CFUNC_DEF("send", 2, mcr_send_fn),
        MBJS_CFUNC_DEF("recv", 2, mcr_recv_fn),
        MBJS_CFUNC_DEF("nextId", 1, mcr_nextid_fn),
        MBJS_CFUNC_DEF("close", 1, mcr_close_fn),
        MBJS_CFUNC_DEF("isOpen", 1, mcr_isopen_fn),
        MBJS_CFUNC_DEF("httpGet", 3, mcr_httpget_fn),
        MBJS_CFUNC_DEF("cxxAvailable", 0, mcr_cxx_available_fn),
        MBJS_CFUNC_DEF("cxxVersion", 0, mcr_cxx_version_fn),
        MBJS_CFUNC_DEF("wheelCanCoalesce", 32, mcr_wheel_can_coalesce_fn),
        MBJS_CFUNC_DEF("wheelCoalesce", 32, mcr_wheel_coalesce_fn),
        MBJS_CFUNC_DEF("wheelCoalesceResult", 0, mcr_wheel_coalesce_result_fn),
        MBJS_CFUNC_DEF("wheelDefaultAction", 16, mcr_wheel_default_action_fn),
        MBJS_CFUNC_DEF("colorBlend", 9, mcr_color_blend_fn),
        MBJS_CFUNC_DEF("colorContrast", 8, mcr_color_contrast_fn),
        MBJS_CFUNC_DEF("scrollGranularity", 1, mcr_scroll_granularity_fn),
    };
    const char *missing = mbjs_runtime_resolve(&rt);
    MBJSModuleDef *m;

    if (missing)
        return NULL;
    m = rt.NewCModule(ctx, name ? name : "mochichromium_cdp", mcr_mod_init);
    if (!m)
        return NULL;
    if (rt.AddModuleExportList(ctx, m, tab, MCR_EXPORT_COUNT) != 0)
        return NULL;
    return m;
}