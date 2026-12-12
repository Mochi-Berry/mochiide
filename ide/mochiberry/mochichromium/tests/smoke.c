/*
 * smoke.c — minimal ABI exercise for libmochichromium.
 *
 * This does NOT need a real Chromium: it checks that the C99 surface links,
 * that the export table resolves, and that the pure helpers (status strings,
 * config defaults) behave. It deliberately avoids creating an engine/view,
 * which would spawn a browser.
 */
#include "mochichromium.h"

#include <stdio.h>
#include <string.h>

static int failures = 0;
#define CHECK(cond, msg) do { \
    if (cond) printf("  ok   %s\n", (msg)); \
    else { printf("  FAIL %s\n", (msg)); failures++; } \
} while (0)

int main(void)
{
    printf("mochichromium %s smoke\n", MOCHICHROMIUM_VERSION_STRING);

    /* status strings for every code are non-NULL and distinct-ish */
    CHECK(mc_status_string(MC_OK) != NULL, "status MC_OK has a string");
    CHECK(strcmp(mc_status_string(MC_ERR_TIMEOUT), "timeout") == 0,
          "status MC_ERR_TIMEOUT reads 'timeout'");

    /* config defaults */
    mc_view_config_t cfg;
    mc_view_config_defaults(&cfg);
    CHECK(cfg.create_window == true,            "defaults create a window");
    CHECK(cfg.width == 1280 && cfg.height == 800, "defaults are 1280x800");
    CHECK(cfg.locked_zoom == 1.0f,              "defaults lock zoom at 100%");
    CHECK(cfg.pipe_read_fd == -1 && cfg.pipe_write_fd == -1,
          "defaults leave pipe fds unset");

    /* null-safety: calls with a NULL handle must not crash */
    CHECK(mc_view_load_url(NULL, "http://x") == MC_ERR_INVALID_ARG,
          "load_url(NULL) is rejected");
    CHECK(mc_view_cdp_call(NULL, "Page.navigate", "{}", NULL, 0, 0)
              == MC_ERR_INVALID_ARG, "cdp_call(NULL) is rejected");
    CHECK(mc_inspector_set_pane(NULL, MC_INSPECTOR_NETWORK)
              == MC_ERR_INVALID_ARG, "set_pane(NULL) is rejected");

    /* export table is present and terminated */
    {
        extern const mc_module_export_t *mochichromium_module(void);
        const mc_module_export_t *t = mochichromium_module();
        CHECK(t != NULL, "export table resolves");
        int n = 0;
        for (; t[n].name; n++) { /* count */ }
        CHECK(n >= 19, "export table has the full surface");
        int have_cdp = 0;
        for (int i = 0; t[i].name; i++)
            if (strcmp(t[i].name, "mc_view_cdp_call") == 0) have_cdp = 1;
        CHECK(have_cdp, "export table exposes mc_view_cdp_call");
    }

    if (failures == 0) {
        printf("all checks passed\n");
        return 0;
    }
    printf("%d check(s) failed\n", failures);
    return 1;
}