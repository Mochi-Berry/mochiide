/*
 * mc_backend_internal.h — INTERNAL backend vtable shared by the facade and the
 * per-connector implementations. NOT installed and NOT part of the public ABI.
 *
 * Everything Chromium/C++ lives behind these function pointers. src/mc_backend.c
 * picks exactly one backend at link time (mc_backend_select) and the facade only
 * ever calls through this table, so adding a connector means implementing this
 * struct in a new src/backends/*.c|cc and registering it — the public header and
 * every caller stay untouched.
 */
#ifndef MOCHICHROMIUM_BACKEND_INTERNAL_H
#define MOCHICHROMIUM_BACKEND_INTERNAL_H

#include "mochichromium.h"

typedef struct mc_backend mc_backend_t;

struct mc_backend {
    const char *name;      /* "webview2" | "cef" | "remote-cdp" | "none" */

    mc_status_t (*engine_create)(mc_engine_t **out, const char *cache_dir);
    void        (*engine_destroy)(mc_engine_t *engine);

    mc_status_t (*view_create)(mc_engine_t *engine, const mc_view_config_t *cfg,
                               mc_view_t **out);
    void        (*view_destroy)(mc_view_t *view);
    mc_status_t (*view_load_url)(mc_view_t *view, const char *url);
    mc_status_t (*view_resize)(mc_view_t *view, int w, int h);
    mc_status_t (*view_set_zoom)(mc_view_t *view, float zoom);
    int         (*view_cdp_call)(mc_view_t *view, const char *method,
                                 const char *params_json, char **response_out);
    mc_status_t (*view_poll)(mc_view_t *view, int budget_ms);

    void        (*free)(void *ptr);
};

/* Implemented once in src/mc_backend.c: returns the single backend linked into
 * this build. Never returns NULL — falls back to the "none" backend so the DLL
 * always loads and callers get MC_ERR_BACKEND instead of a crash. */
const mc_backend_t *mc_backend_select(void);

#endif /* MOCHICHROMIUM_BACKEND_INTERNAL_H */