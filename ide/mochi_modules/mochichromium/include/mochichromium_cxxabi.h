#ifndef MB_MOCHICHROMIUM_CXXABI_H
#define MB_MOCHICHROMIUM_CXXABI_H
/*
 * mochichromium_cxxabi.h — the C ABI over the "lem terkuat" C++ bridge.
 *
 * WHY THIS EXISTS
 * ---------------
 * The mochichromium_cdp core is deliberately C99: portable, unit-testable on
 * any host, free of name mangling and the C++ runtime. But some of Chromium's
 * strongest logic lives in C++ classes — blink::WebMouseWheelEvent coalescing,
 * ui::ColorMixer / ColorProvider blending, scroll-granularity decisions. This
 * header is the seam that lets the C99 core (and the JS bindings above it)
 * pull those in selectively, without ever seeing a C++ symbol.
 *
 * CONTRACT
 * --------
 *   - This header is pure C (compilable as C99 and as C++). Every function is
 *     extern "C", so the C99 core links against it with no mangling.
 *   - The implementation (mochichromium_cxxabi.cc) has two builds:
 *       MCR_HAVE_CHROMIUM=1  -> wraps the real Chromium C++ classes.
 *       otherwise            -> pure-C99 fallbacks with identical semantics,
 *                               so the module always loads and the CDP path
 *                               never hard-depends on a Chromium checkout.
 *   - mcr_cxx_available() reports which build is live (1 = real C++ classes,
 *     0 = fallback). Callers use it to label results, never to branch logic:
 *     both builds return the same answers for the same inputs.
 *
 * OWNERSHIP
 * ---------
 *   Every function is flat and non-owning: no allocation crosses this ABI, no
 *   handle stays valid across calls unless the signature says so (currently
 *   none does). This keeps the bridge free of cross-boundary ownership bugs.
 */
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- build probe ----------------------------------------------------- */

/* 1 when the real Chromium C++ classes are wired in, 0 for the C99 fallback. */
int mcr_cxx_available(void);

/* Human-readable bridge version string (static; never NULL). */
const char *mcr_cxx_version(void);

/* ---- blink::WebMouseWheelEvent --------------------------------------- */

/* A flattened, C-safe view of a mouse-wheel event. Mirrors the fields the
 * coalescing / acceleration / default-action logic actually reads. */
typedef struct McrWheelEvent {
    float delta_x;
    float delta_y;
    float wheel_ticks_x;
    float wheel_ticks_y;
    float movement_x;
    float movement_y;
    float acceleration_ratio_x;
    float acceleration_ratio_y;
    float frame_scale;
    int   delta_units;        /* ui::ScrollGranularity value */
    int   modifiers;          /* blink::WebInputEvent::Modifiers bits        */
    int   phase;              /* blink::WebMouseWheelEvent::Phase            */
    int   momentum_phase;     /* blink::WebMouseWheelEvent::Phase            */
    int   has_synthetic_phase;
    int   rails_mode;         /* blink::WebInputEvent::RailsMode             */
    int   dispatch_type;      /* blink::WebInputEvent::DispatchType          */
} McrWheelEvent;

/* Result of the platform default-action decision. */
enum {
    MCR_WHEEL_ACTION_SCROLL            = 0,
    MCR_WHEEL_ACTION_SCROLL_HORIZONTAL = 1,
    MCR_WHEEL_ACTION_SCROLL_VERTICAL   = 2,
    MCR_WHEEL_ACTION_PAGE_ZOOM         = 3
};

/* Coalesce `add` into `base` (base is mutated, as WebMouseWheelEvent::Coalesce
 * does). Returns 1 if the two were coalesced, 0 if they were not coalescable
 * (different modifiers / delta_units / inconsistent phase). Both builds share
 * the exact Chromium algorithm. */
int mcr_wheel_coalesce(McrWheelEvent *base, const McrWheelEvent *add);

/* 1 when `a` and `b` can be coalesced (CanCoalesce), 0 otherwise. */
int mcr_wheel_can_coalesce(const McrWheelEvent *a, const McrWheelEvent *b);

/* The platform-specific default event action for a wheel event (see the enum
 * above). Encapsulates the USE_AURA / Android control- and shift-key special
 * cases and the rails-mode fallbacks. */
int mcr_wheel_default_action(const McrWheelEvent *e);

/* Unaccelerated delta for one axis given the accelerated delta and the ratio. */
float mcr_wheel_unaccelerated_delta(float accelerated_delta,
                                    float acceleration_ratio);

/* Delta expressed in the root frame (delta / frame_scale). */
float mcr_wheel_delta_in_root_frame(float delta, float frame_scale);

/* ---- ui::ColorMixer / ColorProvider ---------------------------------- */

/* An RGBA color, all channels 0-255. */
typedef struct McrColor {
    uint8_t r, g, b, a;
} McrColor;

/* Blend `src` over `dst` using `alpha` in [0,100] (Chromium's
 * ColorTransform::BlendForMinContrast / simple alpha blend semantics). With
 * alpha=100 the result is exactly `src`; alpha=0 yields `dst`. */
McrColor mcr_color_blend(McrColor dst, McrColor src, int alpha);

/* Set the alpha channel, preserving RGB (ColorSetA). */
McrColor mcr_color_set_alpha(McrColor c, uint8_t a);

/* Relative-luminance contrast ratio between two colors (WCAG), scaled by 100
 * and rounded — matches the min-contrast blend target. */
int mcr_color_contrast_ratio(McrColor a, McrColor b);

/* ---- ui scroll granularity ------------------------------------------- */

enum {
    MCR_SCROLL_BY_PRECISE_PIXEL = 0,  /* ui::ScrollGranularity::kScrollByPrecisePixel */
    MCR_SCROLL_BY_PIXEL         = 1,  /* ui::ScrollGranularity::kScrollByPixel         */
    MCR_SCROLL_BY_LINE          = 2,  /* ui::ScrollGranularity::kScrollByLine          */
    MCR_SCROLL_BY_PAGE          = 3,  /* ui::ScrollGranularity::kScrollByPage          */
    MCR_SCROLL_BY_DOCUMENT      = 4   /* ui::ScrollGranularity::kScrollByDocument      */
};

/* Name of a scroll-granularity value (static; never NULL). Useful for
 * surfacing CDP Input.dispatchMouseEvent / synthesis diagnostics. */
const char *mcr_scroll_granularity_name(int units);

#ifdef __cplusplus
} /* extern "C" */
#endif
#endif /* MB_MOCHICHROMIUM_CXXABI_H */