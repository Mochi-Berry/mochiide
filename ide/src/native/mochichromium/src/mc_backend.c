/*
 * mc_backend.c — picks the ONE connector backend linked into this build.
 *
 * The active backend is chosen at compile time via MOCHICHROMIUM_BACKEND
 * (see build/mochichromium.gn / the per-backend build lines in
 * docs/MOCHICHROMIUM.md). Exactly one src/backends/* implementation of
 * mc_backend_t is linked in; this translation unit only references it, so the
 * linker's --gc-sections can drop every Chromium symbol the unused backends
 * would otherwise drag along (the "sunat compile" amputation).
 *
 * The "none" backend is always available as the fallback so the DLL/shlib
 * loads even when no Chromium connector was compiled in — callers then get
 * MC_ERR_BACKEND instead of a missing-symbol load failure.
 */
#include "mc_backend_internal.h"

#if defined(MOCHICHROMIUM_BACKEND_WEBVIEW2)
#  include "backends/mc_backend_webview2.h"
#  define MC_BACKEND_TBL mc_backend_webview2
#elif defined(MOCHICHROMIUM_BACKEND_REMOTE_CDP)
#  include "backends/mc_backend_remote_cdp.h"
#  define MC_BACKEND_TBL mc_backend_remote_cdp
#else
#  include "backends/mc_backend_none.h"
#  define MC_BACKEND_TBL mc_backend_none
#endif

extern const mc_backend_t MC_BACKEND_TBL;

const mc_backend_t *mc_backend_select(void)
{
    return &MC_BACKEND_TBL;
}