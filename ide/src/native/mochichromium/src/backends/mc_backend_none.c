/*
 * mc_backend_none.c — fallback backend compiled when NO Chromium connector is
 * selected. It lets the module load and report a clean MC_ERR_BACKEND instead
 * of failing to resolve symbols, so hosts can probe availability with
 * mc_backend_name() / mc_abi_version() and degrade gracefully (e.g. fall back
 * to opening the system browser).
 */
#include "backends/mc_backend_none.h"

static mc_status_t none_fail(mc_engine_t **out, const char *cache_dir)
{ (void)out; (void)cache_dir; return MC_ERR_BACKEND; }
static void        none_void_engine(mc_engine_t *e) { (void)e; }
static mc_status_t none_view_create(mc_engine_t *e, const mc_view_config_t *c, mc_view_t **out)
{ (void)e; (void)c; (void)out; return MC_ERR_BACKEND; }
static void        none_void_view(mc_view_t *v) { (void)v; }
static mc_status_t none_view(mc_view_t *v, int a, int b)
{ (void)v; (void)a; (void)b; return MC_ERR_BACKEND; }
static mc_status_t none_view_url(mc_view_t *v, const char *u)
{ (void)v; (void)u; return MC_ERR_BACKEND; }
static mc_status_t none_view_zoom(mc_view_t *v, float z)
{ (void)v; (void)z; return MC_ERR_BACKEND; }
static int         none_cdp(mc_view_t *v, const char *m, const char *p, char **r)
{ (void)v; (void)m; (void)p; (void)r; return MC_ERR_BACKEND; }

const mc_backend_t mc_backend_none = {
    "none",
    none_fail,        /* engine_create */
    none_void_engine, /* engine_destroy */
    none_view_create, /* view_create */
    none_void_view,   /* view_destroy */
    none_view_url,    /* view_load_url */
    none_view,        /* view_resize */
    none_view_zoom,   /* view_set_zoom */
    none_cdp,         /* view_cdp_call */
    none_view,        /* view_poll (int budget) */
    NULL              /* free -> facade falls back to free() */
};