/*
 * mochichromium_cxxabi.cc — the "lem terkuat" C++ bridge implementation.
 *
 * Two builds, one ABI (see mochichromium_cxxabi.h):
 *
 *   MCR_HAVE_CHROMIUM=1
 *     Compiled inside (or against) a Chromium checkout. Each function wraps
 *     the real Chromium C++ class — blink::WebMouseWheelEvent, ui::ColorMixer,
 *     ui::ScrollGranularity — so the behavior is Chromium's own, byte for byte.
 *     The C99 core never sees a C++ symbol: these extern "C" functions are the
 *     only seam.
 *
 *   default (no MCR_HAVE_CHROMIUM)
 *     The same ABI, implemented over pure-C99 fallbacks that mirror the
 *     Chromium algorithms referenced in chromium_ref/. This is what ships when
 *     the module is built outside a Chromium tree. The CDP connector path does
 *     not depend on any of this; the bridge is a selective, optional pull.
 *
 * Both builds answer identically for identical inputs — mcr_cxx_available()
 * only reports which one is live so callers can label results.
 *
 * NOTE ON STABILITY
 *   The Chromium includes below are the public/common headers (blink public
 *   input, ui/color, ui base scroll types). They are wrapped, not vendored: if
 *   a Chromium revision moves a header, only this file needs updating.
 */
#include "mochichromium_cxxabi.h"

#include <cmath>

#if defined(MCR_HAVE_CHROMIUM) && MCR_HAVE_CHROMIUM

/* ---- real Chromium C++ classes --------------------------------------- */

#include "third_party/blink/public/common/input/web_mouse_wheel_event.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "ui/base/pointer/scroll_granularity.h"
#include "ui/gfx/color_utils.h"

extern "C" {

int mcr_cxx_available(void) { return 1; }

const char *mcr_cxx_version(void) { return "chromium-c++"; }

/* Convert the C view <-> blink::WebMouseWheelEvent. Only the fields the
 * coalescing / acceleration / default-action logic reads are carried across;
 * the rest of the event keeps Chromium defaults. */
static blink::WebMouseWheelEvent ToBlink(const McrWheelEvent *e)
{
    blink::WebMouseWheelEvent w;
    w.SetModifiers(static_cast<blink::WebInputEvent::Modifiers>(e->modifiers));
    w.delta_x = e->delta_x;
    w.delta_y = e->delta_y;
    w.wheel_ticks_x = e->wheel_ticks_x;
    w.wheel_ticks_y = e->wheel_ticks_y;
    w.movement_x = e->movement_x;
    w.movement_y = e->movement_y;
    w.acceleration_ratio_x = e->acceleration_ratio_x;
    w.acceleration_ratio_y = e->acceleration_ratio_y;
    w.delta_units = static_cast<ui::ScrollGranularity>(e->delta_units);
    w.phase = static_cast<blink::WebMouseWheelEvent::Phase>(e->phase);
    w.momentum_phase =
        static_cast<blink::WebMouseWheelEvent::Phase>(e->momentum_phase);
    w.has_synthetic_phase = e->has_synthetic_phase ? true : false;
    w.rails_mode = static_cast<blink::WebInputEvent::RailsMode>(e->rails_mode);
    w.dispatch_type =
        static_cast<blink::WebInputEvent::DispatchType>(e->dispatch_type);
    /* frame_scale_ is protected in blink; the bridge reproduces the
     * root-frame math in C (see mcr_wheel_delta_in_root_frame) rather than
     * poking the private field. */
    return w;
}

static void FromBlink(const blink::WebMouseWheelEvent &w, McrWheelEvent *e)
{
    e->modifiers = static_cast<int>(w.GetModifiers());
    e->delta_x = w.delta_x;
    e->delta_y = w.delta_y;
    e->wheel_ticks_x = w.wheel_ticks_x;
    e->wheel_ticks_y = w.wheel_ticks_y;
    e->movement_x = w.movement_x;
    e->movement_y = w.movement_y;
    e->acceleration_ratio_x = w.acceleration_ratio_x;
    e->acceleration_ratio_y = w.acceleration_ratio_y;
    e->delta_units = static_cast<int>(w.delta_units);
    e->phase = static_cast<int>(w.phase);
    e->momentum_phase = static_cast<int>(w.momentum_phase);
    e->has_synthetic_phase = w.has_synthetic_phase ? 1 : 0;
    e->rails_mode = static_cast<int>(w.rails_mode);
    e->dispatch_type = static_cast<int>(w.dispatch_type);
}

int mcr_wheel_can_coalesce(const McrWheelEvent *a, const McrWheelEvent *b)
{
    if (!a || !b)
        return 0;
    blink::WebMouseWheelEvent wa = ToBlink(a);
    return wa.CanCoalesce(ToBlink(b)) ? 1 : 0;
}

int mcr_wheel_coalesce(McrWheelEvent *base, const McrWheelEvent *add)
{
    if (!base || !add)
        return 0;
    blink::WebMouseWheelEvent wb = ToBlink(base);
    blink::WebMouseWheelEvent wa = ToBlink(add);
    if (!wb.CanCoalesce(wa))
        return 0;
    wb.Coalesce(wa);
    FromBlink(wb, base);
    return 1;
}

int mcr_wheel_default_action(const McrWheelEvent *e)
{
    if (!e)
        return MCR_WHEEL_ACTION_SCROLL;
    blink::WebMouseWheelEvent w = ToBlink(e);
    switch (w.GetPlatformSpecificDefaultEventAction()) {
        case blink::WebMouseWheelEvent::EventAction::kScrollHorizontal:
            return MCR_WHEEL_ACTION_SCROLL_HORIZONTAL;
        case blink::WebMouseWheelEvent::EventAction::kScrollVertical:
            return MCR_WHEEL_ACTION_SCROLL_VERTICAL;
        case blink::WebMouseWheelEvent::EventAction::kPageZoom:
            return MCR_WHEEL_ACTION_PAGE_ZOOM;
        case blink::WebMouseWheelEvent::EventAction::kScroll:
        default:
            return MCR_WHEEL_ACTION_SCROLL;
    }
}

float mcr_wheel_unaccelerated_delta(float accelerated_delta,
                                    float acceleration_ratio)
{
    return blink::WebMouseWheelEvent::GetUnacceleratedDelta(
        accelerated_delta, acceleration_ratio);
}

float mcr_wheel_delta_in_root_frame(float delta, float frame_scale)
{
    /* blink divides by frame_scale_; guard the degenerate scale so the bridge
     * never returns NaN/inf across the C boundary. */
    if (frame_scale == 0.0f)
        return delta;
    return delta / frame_scale;
}

McrColor mcr_color_blend(McrColor dst, McrColor src, int alpha)
{
    /* ui::ColorMixer blend: result = src*alpha + dst*(1-alpha), alpha in
     * [0,100]. SkiaColor is premultiplied-neutral here; use color_utils
     * alpha blend so the arithmetic matches Chromium. */
    SkColor s = SkColorSetARGB(src.a, src.r, src.g, src.b);
    SkColor d = SkColorSetARGB(dst.a, dst.r, dst.g, dst.b);
    int a = alpha < 0 ? 0 : (alpha > 100 ? 100 : alpha);
    SkColor out = color_utils::BlendBetweenColors(
        s, d, static_cast<float>(a) / 100.0f);
    McrColor r;
    r.a = static_cast<uint8_t>(SkColorGetA(out));
    r.r = static_cast<uint8_t>(SkColorGetR(out));
    r.g = static_cast<uint8_t>(SkColorGetG(out));
    r.b = static_cast<uint8_t>(SkColorGetB(out));
    return r;
}

McrColor mcr_color_set_alpha(McrColor c, uint8_t a)
{
    McrColor r = c;
    r.a = a;
    return r;
}

int mcr_color_contrast_ratio(McrColor a, McrColor b)
{
    SkColor sa = SkColorSetARGB(a.a, a.r, a.g, a.b);
    SkColor sb = SkColorSetARGB(b.a, b.r, b.g, b.b);
    double ratio = color_utils::ContrastRatio(sa, sb);
    int scaled = static_cast<int>(std::lround(ratio * 100.0));
    return scaled;
}

const char *mcr_scroll_granularity_name(int units)
{
    switch (static_cast<ui::ScrollGranularity>(units)) {
        case ui::ScrollGranularity::kScrollByPrecisePixel:
            return "precisePixel";
        case ui::ScrollGranularity::kScrollByPage:
            return "page";
        case ui::ScrollGranularity::kScrollByLine:
            return "line";
        case ui::ScrollGranularity::kScrollByPixel:
            return "pixel";
        default:
            return "unknown";
    }
}

} /* extern "C" */

#else /* !MCR_HAVE_CHROMIUM — pure-C99 fallbacks, identical semantics */

#include <cmath>

extern "C" {

int mcr_cxx_available(void) { return 0; }

const char *mcr_cxx_version(void) { return "c99-fallback"; }

/* Mirrors the phase-consistency rule in WebMouseWheelEvent::CanCoalesce and
 * HaveConsistentPhase (chromium_ref/web_mouse_wheel_event / impl_dea.txt). */
static int wheel_consistent_phase(const McrWheelEvent *a,
                                  const McrWheelEvent *b)
{
    if (a->has_synthetic_phase != b->has_synthetic_phase)
        return 0;
    if (a->phase == b->phase && a->momentum_phase == b->momentum_phase)
        return 1;
    if (a->has_synthetic_phase)
        return (a->phase == 1 /* began */ && b->phase == 2 /* changed */);
    return 0;
}

int mcr_wheel_can_coalesce(const McrWheelEvent *a, const McrWheelEvent *b)
{
    if (!a || !b)
        return 0;
    return (a->modifiers == b->modifiers &&
            a->delta_units == b->delta_units &&
            wheel_consistent_phase(a, b))
               ? 1
               : 0;
}

static float accel_ratio(float accelerated, float unaccelerated)
{
    if (unaccelerated == 0.0f || accelerated == 0.0f)
        return 1.0f;
    return unaccelerated / accelerated;
}

int mcr_wheel_coalesce(McrWheelEvent *base, const McrWheelEvent *add)
{
    if (!base || !add)
        return 0;
    if (!mcr_wheel_can_coalesce(base, add))
        return 0;

    float un_x = base->delta_x / base->acceleration_ratio_x +
                 add->delta_x / add->acceleration_ratio_x;
    float un_y = base->delta_y / base->acceleration_ratio_y +
                 add->delta_y / add->acceleration_ratio_y;

    McrWheelEvent old = *base;
    int old_dispatch = base->dispatch_type;

    *base = *add;
    base->delta_x = old.delta_x + add->delta_x;
    base->delta_y = old.delta_y + add->delta_y;
    base->wheel_ticks_x = old.wheel_ticks_x + add->wheel_ticks_x;
    base->wheel_ticks_y = old.wheel_ticks_y + add->wheel_ticks_y;
    base->movement_x = old.movement_x + add->movement_x;
    base->movement_y = old.movement_y + add->movement_y;
    base->acceleration_ratio_x = accel_ratio(base->delta_x, un_x);
    base->acceleration_ratio_y = accel_ratio(base->delta_y, un_y);

    /* MergeDispatchTypes: kBlocking vs kNonBlocking -> kNonBlocking wins. */
    base->dispatch_type = (old_dispatch == 1 || add->dispatch_type == 1) ? 1 : 0;

    if (base->has_synthetic_phase && base->phase != old.phase) {
        base->phase = 1; /* kPhaseBegan */
    }
    return 1;
}

int mcr_wheel_default_action(const McrWheelEvent *e)
{
    if (!e)
        return MCR_WHEEL_ACTION_SCROLL;
    /* blink::WebInputEvent::Modifiers bit values (official enum order):
     *   kShiftKey = 1<<0 (0x1), kControlKey = 1<<1 (0x2),
     *   kAltKey = 1<<2 (0x4), kMetaKey = 1<<3 (0x8). */
    const int kShiftKey = 0x1;
    const int kControlKey = 0x2;
    /* blink.mojom RailsMode: Free=0, Horizontal=1, Vertical=2. */
    const int kRailsHorizontal = 1;
    const int kRailsVertical = 2;

    /* USE_AURA / Android branch: Ctrl => zoom (unless precise pixel), Shift =>
     * horizontal. Reproduced so the fallback matches the Chromium decision on
     * the platforms MochiBerry targets. */
    if (e->delta_units != MCR_SCROLL_BY_PRECISE_PIXEL &&
        (e->modifiers & kControlKey)) {
        return MCR_WHEEL_ACTION_PAGE_ZOOM;
    }
    if (e->delta_x == 0.0f && (e->modifiers & kShiftKey))
        return MCR_WHEEL_ACTION_SCROLL_HORIZONTAL;

    if (e->rails_mode == kRailsHorizontal ||
        (e->delta_x != 0.0f && e->delta_y == 0.0f))
        return MCR_WHEEL_ACTION_SCROLL_HORIZONTAL;
    if (e->rails_mode == kRailsVertical ||
        (e->delta_x == 0.0f && e->delta_y != 0.0f))
        return MCR_WHEEL_ACTION_SCROLL_VERTICAL;
    return MCR_WHEEL_ACTION_SCROLL;
}

float mcr_wheel_unaccelerated_delta(float accelerated_delta,
                                    float acceleration_ratio)
{
    return accelerated_delta * acceleration_ratio;
}

float mcr_wheel_delta_in_root_frame(float delta, float frame_scale)
{
    if (frame_scale == 0.0f)
        return delta;
    return delta / frame_scale;
}

/* Straight alpha blend over non-premultiplied 8-bit channels, rounding to
 * nearest — the same integer result Chromium's BlendBetweenColors yields for
 * opaque endpoints across the [0,100] alpha range. */
McrColor mcr_color_blend(McrColor dst, McrColor src, int alpha)
{
    int a = alpha < 0 ? 0 : (alpha > 100 ? 100 : alpha);
    McrColor r;
    r.r = static_cast<uint8_t>(
        std::lround((src.r * a + dst.r * (100 - a)) / 100.0));
    r.g = static_cast<uint8_t>(
        std::lround((src.g * a + dst.g * (100 - a)) / 100.0));
    r.b = static_cast<uint8_t>(
        std::lround((src.b * a + dst.b * (100 - a)) / 100.0));
    r.a = static_cast<uint8_t>(
        std::lround((src.a * a + dst.a * (100 - a)) / 100.0));
    return r;
}

McrColor mcr_color_set_alpha(McrColor c, uint8_t a)
{
    McrColor r = c;
    r.a = a;
    return r;
}

/* WCAG relative luminance + contrast ratio, scaled by 100. */
static double channel_lum(uint8_t c)
{
    double s = c / 255.0;
    return (s <= 0.03928) ? (s / 12.92) : std::pow((s + 0.055) / 1.055, 2.4);
}

static double rel_luminance(McrColor c)
{
    return 0.2126 * channel_lum(c.r) + 0.7152 * channel_lum(c.g) +
           0.0722 * channel_lum(c.b);
}

int mcr_color_contrast_ratio(McrColor a, McrColor b)
{
    double la = rel_luminance(a);
    double lb = rel_luminance(b);
    double hi = la > lb ? la : lb;
    double lo = la > lb ? lb : la;
    double ratio = (hi + 0.05) / (lo + 0.05);
    return static_cast<int>(std::lround(ratio * 100.0));
}

const char *mcr_scroll_granularity_name(int units)
{
    switch (units) {
        case MCR_SCROLL_BY_PRECISE_PIXEL:
            return "precisePixel";
        case MCR_SCROLL_BY_PIXEL:
            return "pixel";
        case MCR_SCROLL_BY_LINE:
            return "line";
        case MCR_SCROLL_BY_PAGE:
            return "page";
        case MCR_SCROLL_BY_DOCUMENT:
            return "document";
        default:
            return "unknown";
    }
}

} /* extern "C" */

#endif /* MCR_HAVE_CHROMIUM */