/*
 * mc_facade.c — implementation of the public mochichromium.h entry points.
 *
 * Every call is forwarded through the backend vtable chosen at link time
 * (mc_backend_select). The facade owns no Chromium state itself; it only
 * validates handles and translates results into the public mc_status_t.
 */
#include "mochichromium.h"
#include "mc_backend_internal.h"

#include <string.h>
#include <stdlib.h>

mc_engine_t *mc_engine_create(const char *cache_dir, const char **error_out)
{
    const mc_backend_t *b = mc_backend_select();
    mc_engine_t *eng = NULL;
    mc_status_t st;

    if (error_out) *error_out = NULL;
    if (!b || !b->engine_create) {
        if (error_out) *error_out = "no backend compiled into this build";
        return NULL;
    }
    st = b->engine_create(&eng, cache_dir);
    if (st != MC_OK) {
        if (error_out) *error_out = "backend failed to initialize the embedder";
        return NULL;
    }
    return eng;
}

void mc_engine_destroy(mc_engine_t *engine)
{
    const mc_backend_t *b = mc_backend_select();
    if (b && b->engine_destroy) b->engine_destroy(engine);
}

const char *mc_backend_name(void)
{
    const mc_backend_t *b = mc_backend_select();
    return (b && b->name) ? b->name : "none";
}

int mc_abi_version(void)
{
    return MOCHICHROMIUM_ABI_VERSION;
}

mc_view_t *mc_view_create(mc_engine_t *engine, const mc_view_config_t *cfg)
{
    const mc_backend_t *b = mc_backend_select();
    mc_view_t *view = NULL;
    if (!engine || !cfg || !b || !b->view_create) return NULL;
    if (b->view_create(engine, cfg, &view) != MC_OK) return NULL;
    return view;
}

void mc_view_destroy(mc_view_t *view)
{
    const mc_backend_t *b = mc_backend_select();
    if (b && b->view_destroy) b->view_destroy(view);
}

mc_status_t mc_view_load_url(mc_view_t *view, const char *url)
{
    const mc_backend_t *b = mc_backend_select();
    if (!view) return MC_ERR_NO_VIEW;
    if (!b || !b->view_load_url) return MC_ERR_BACKEND;
    return b->view_load_url(view, url ? url : "about:blank");
}

mc_status_t mc_view_resize(mc_view_t *view, int width, int height)
{
    const mc_backend_t *b = mc_backend_select();
    if (!view) return MC_ERR_NO_VIEW;
    if (!b || !b->view_resize) return MC_ERR_BACKEND;
    if (width <= 0 || height <= 0) return MC_ERR_UNSUPPORTED;
    return b->view_resize(view, width, height);
}

mc_status_t mc_view_set_zoom(mc_view_t *view, float zoom)
{
    const mc_backend_t *b = mc_backend_select();
    if (!view) return MC_ERR_NO_VIEW;
    if (!b || !b->view_set_zoom) return MC_ERR_BACKEND;
    if (!(zoom > 0.05f) || !(zoom < 8.0f)) return MC_ERR_UNSUPPORTED;
    return b->view_set_zoom(view, zoom);
}

int mc_view_cdp_call(mc_view_t *view, const char *method,
                     const char *params_json, char **response_out)
{
    const mc_backend_t *b = mc_backend_select();
    if (response_out) *response_out = NULL;
    if (!view) return MC_ERR_NO_VIEW;
    if (!method || !*method) return MC_ERR_CDP;
    if (!b || !b->view_cdp_call) return MC_ERR_BACKEND;
    return b->view_cdp_call(view, method, params_json ? params_json : "{}", response_out);
}

mc_status_t mc_view_poll(mc_view_t *view, int budget_ms)
{
    const mc_backend_t *b = mc_backend_select();
    if (!view) return MC_ERR_NO_VIEW;
    if (!b || !b->view_poll) return MC_ERR_BACKEND;
    if (budget_ms < 0) budget_ms = 0;
    return b->view_poll(view, budget_ms);
}

void mc_free(void *ptr)
{
    const mc_backend_t *b = mc_backend_select();
    if (!ptr) return;
    if (b && b->free) b->free(ptr);
    else free(ptr);
}