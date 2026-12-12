/*
 * mc_dynalib.c — dynalib() entry point for mbjs.
 *
 * When mochichromium is built as a shared library (.so/.dll), mbjs loads it
 * with:
 *
 *   const mc = dynalib("mochichromium", 0, "mochichromium_module");
 *
 * libdynalib resolves the single exported symbol mochichromium_module and
 * calls it once to obtain a static table of {name, fn} pairs. mbjs then
 * binds each name as a function. Every C99 function in the public ABI is
 * listed here, so JS sees the whole surface without any C++ name mangling.
 *
 * String returns: the functions that fill a caller buffer (e.g.
 * mc_view_eval_js) take (out, cap) — the JS wrapper passes a preallocated
 * ArrayBuffer and reads the NUL-terminated result. This keeps ownership on
 * the JS side and avoids cross-allocator frees.
 */
#include "mochichromium.h"

#include <stddef.h>

/* Forward declarations of every exported function (defined in mc_core.c). */
mc_engine_t   *mc_engine_create(const char *chromium_path, const char *cache_dir);
void           mc_engine_destroy(mc_engine_t *eng);
void           mc_view_config_defaults(mc_view_config_t *cfg);
mc_view_t     *mc_view_create(mc_engine_t *eng, const mc_view_config_t *cfg);
void           mc_view_destroy(mc_view_t *view);
McStatus       mc_view_target_id(const mc_view_t *view, char *out, size_t cap);
McStatus       mc_view_load_url(mc_view_t *view, const char *url);
McStatus       mc_view_eval_js(mc_view_t *view, const char *js,
                               char *result_json, size_t cap);
McStatus       mc_view_resize(mc_view_t *view, int width, int height);
McStatus       mc_view_set_zoom(mc_view_t *view, float zoom);
McStatus       mc_view_cdp_call(mc_view_t *view, const char *method,
                                const char *params_json,
                                char *result_json, size_t cap,
                                uint32_t timeout_ms);
McStatus       mc_view_inspect_enable(mc_view_t *view, bool enable);
McStatus       mc_view_inspect_pick(mc_view_t *view, bool enable);
mc_inspector_t *mc_inspector_create(mc_view_t *view);
void            mc_inspector_destroy(mc_inspector_t *ins);
McStatus        mc_inspector_show(mc_inspector_t *ins, bool show);
McStatus        mc_inspector_set_pane(mc_inspector_t *ins, McInspectorPane pane);
McStatus        mc_inspector_invalidate(mc_inspector_t *ins);
McStatus        mc_view_pump(mc_view_t *view, uint32_t timeout_ms);
const char     *mc_status_string(McStatus st);

/*
 * The table. Terminated by a NULL name so libdynalib / mbjs knows where it
 * ends. Kept in one place so adding a public function is a one-line change.
 */
static const mc_module_export_t g_exports[] = {
    { "mc_status_string",      (void *)mc_status_string },
    { "mc_engine_create",      (void *)mc_engine_create },
    { "mc_engine_destroy",     (void *)mc_engine_destroy },
    { "mc_view_config_defaults", (void *)mc_view_config_defaults },
    { "mc_view_create",        (void *)mc_view_create },
    { "mc_view_destroy",       (void *)mc_view_destroy },
    { "mc_view_target_id",     (void *)mc_view_target_id },
    { "mc_view_load_url",      (void *)mc_view_load_url },
    { "mc_view_eval_js",       (void *)mc_view_eval_js },
    { "mc_view_resize",        (void *)mc_view_resize },
    { "mc_view_set_zoom",      (void *)mc_view_set_zoom },
    { "mc_view_cdp_call",      (void *)mc_view_cdp_call },
    { "mc_view_inspect_enable",  (void *)mc_view_inspect_enable },
    { "mc_view_inspect_pick",    (void *)mc_view_inspect_pick },
    { "mc_inspector_create",   (void *)mc_inspector_create },
    { "mc_inspector_destroy",  (void *)mc_inspector_destroy },
    { "mc_inspector_show",     (void *)mc_inspector_show },
    { "mc_inspector_set_pane", (void *)mc_inspector_set_pane },
    { "mc_inspector_invalidate", (void *)mc_inspector_invalidate },
    { "mc_view_pump",          (void *)mc_view_pump },
    { NULL, NULL }
};

const mc_module_export_t *mochichromium_module(void)
{
    return g_exports;
}