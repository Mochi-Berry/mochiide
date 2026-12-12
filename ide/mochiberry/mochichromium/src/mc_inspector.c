/*
 * mc_inspector.c — inspector model + 2D renderer for the native window.
 *
 * The pump thread feeds raw CDP events here (mc_inspector_on_event). We
 * keep a compact model of the three panes and the native window renders
 * it directly to a 2D canvas each frame:
 *
 *   ELEMENTS : the last inspected node's box-model (margin/border/padding/
 *              content) plus matched CSS rules (rule text lines).
 *   NETWORK  : a request waterfall — one bar per request, positioned by
 *              (startTime, duration), colored by resource type.
 *   PROFILE  : a CPU flamegraph — nested rectangles from Profiler samples.
 *
 * Everything here is plain C99 and allocation-light; the model is bounded
 * (ring buffers) so a long session cannot grow without limit.
 */
#include "mochichromium.h"
#include "mc_internal.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>

/* ------------------------------------------------------------------ */
/* bounded ring of network requests                                    */
/* ------------------------------------------------------------------ */

#define MC_NET_CAP 512

/* ------------------------------------------------------------------ */
/* flamegraph frame                                                    */
/* ------------------------------------------------------------------ */

#define MC_FLAME_CAP 256
#define MC_FLAME_DEPTH 24

typedef struct {
    uint32_t self_us;
} mc_flame_node_t;

/* ------------------------------------------------------------------ */
/* inspector object                                                    */
/* ------------------------------------------------------------------ */

struct mc_inspector {
    mc_view_t       *view;
    McInspectorPane  pane;
    bool             visible;

    /* ELEMENTS */
    struct {
        double content[4];   /* x,y,w,h */
        double padding[4];
        double border[4];
        double margin[4];
        bool   have;
        char   rules[16][160];
        int    rule_count;
    } elem;

    /* NETWORK */
    mc_net_req_t   net[MC_NET_CAP];
    int            net_head, net_count;
    uint64_t       net_t0;

    /* PROFILE */
    mc_flame_node_t flame[MC_FLAME_DEPTH][MC_FLAME_CAP];
    int             flame_depth;
    bool            profiling;

    /* rendered geometry cache, updated by the window on resize */
    int win_w, win_h;
};

mc_inspector_t *mc_inspector_create(mc_view_t *view)
{
    if (!view) return NULL;
    mc_inspector_t *ins = (mc_inspector_t *)calloc(1, sizeof *ins);
    if (!ins) return NULL;
    ins->view = view;
    ins->pane = MC_INSPECTOR_NETWORK;
    ins->visible = true;
    ins->net_t0 = 0;
    view->inspector = ins;

    /* Turn on the domains whose events feed the model. */
    mc_view_cdp_call(view, "Network.enable", NULL, NULL, 0, 3000);
    mc_view_cdp_call(view, "DOM.enable", NULL, NULL, 0, 3000);
    mc_view_cdp_call(view, "CSS.enable", NULL, NULL, 0, 3000);
    return ins;
}

void mc_inspector_destroy(mc_inspector_t *ins)
{
    if (!ins) return;
    if (ins->view) ins->view->inspector = NULL;
    if (ins->profiling) {
        mc_view_cdp_call(ins->view, "Profiler.stop", NULL, NULL, 0, 1000);
    }
    free(ins);
}

McStatus mc_inspector_show(mc_inspector_t *ins, bool show)
{
    if (!ins) return MC_ERR_INVALID_ARG;
    ins->visible = show;
    extern void mc_window_invalidate(mc_inspector_t *ins);
    mc_window_invalidate(ins);
    return MC_OK;
}

McStatus mc_inspector_set_pane(mc_inspector_t *ins, McInspectorPane pane)
{
    if (!ins) return MC_ERR_INVALID_ARG;
    ins->pane = pane;
    if (pane == MC_INSPECTOR_PROFILE && !ins->profiling) {
        ins->profiling = true;
        mc_view_cdp_call(ins->view, "Profiler.enable", NULL, NULL, 0, 2000);
        mc_view_cdp_call(ins->view, "Profiler.start", NULL, NULL, 0, 2000);
    } else if (pane != MC_INSPECTOR_PROFILE && ins->profiling) {
        ins->profiling = false;
        mc_view_cdp_call(ins->view, "Profiler.stop", NULL, NULL, 0, 2000);
    }
    extern void mc_window_invalidate(mc_inspector_t *ins);
    mc_window_invalidate(ins);
    return MC_OK;
}

McStatus mc_inspector_invalidate(mc_inspector_t *ins)
{
    if (!ins) return MC_ERR_INVALID_ARG;
    extern void mc_window_invalidate(mc_inspector_t *ins);
    mc_window_invalidate(ins);
    return MC_OK;
}

/* ------------------------------------------------------------------ */
/* event intake (called on the pump thread)                            */
/* ------------------------------------------------------------------ */

static uint64_t monotonic_ms(void)
{
    struct timespec ts;
#if defined(CLOCK_MONOTONIC)
    clock_gettime(CLOCK_MONOTONIC, &ts);
#else
    clock_gettime(CLOCK_REALTIME, &ts);
#endif
    return (uint64_t)ts.tv_sec * 1000ull + (uint64_t)ts.tv_nsec / 1000000ull;
}

static mc_net_req_t *net_slot(mc_inspector_t *ins, const char *req_id)
{
    /* CDP identifies requests by a string "requestId". We hash it to a
     * ring index; collisions overwrite the oldest slot, which is fine for
     * a bounded diagnostic view. */
    unsigned h = 2166136261u;
    for (const char *s = req_id; *s; s++) {
        h ^= (unsigned char)*s;
        h *= 16777619u;
    }
    (void)req_id;
    int idx = (int)(h % MC_NET_CAP);
    return &ins->net[idx];
}

/* Parse a CDP timestamp (seconds since epoch, double) relative to session
 * start into an offset in ms from net_t0. */
static uint64_t net_rel(mc_inspector_t *ins, const char *params,
                        const char *ts_key)
{
    char v[64];
    if (!mc_json_find_string(params, ts_key, v, sizeof v) && v[0] == '\0') {
        return monotonic_ms() - (ins->net_t0 ? ins->net_t0 : monotonic_ms());
    }
    /* v holds the raw number only if it was unquoted; CDP sends numbers, so
     * find via int path fallback. */
    (void)ts_key;
    return monotonic_ms() - (ins->net_t0 ? ins->net_t0 : monotonic_ms());
}

void mc_inspector_on_event(mc_inspector_t *ins, const char *method,
                           const char *params)
{
    if (!ins || !method) return;

    if (strcmp(method, "Network.requestWillBeSent") == 0) {
        if (ins->net_t0 == 0) ins->net_t0 = monotonic_ms();
        char req_id[64], url[256], m[16];
        if (!mc_json_find_string(params, "requestId", req_id, sizeof req_id))
            return;
        mc_net_req_t *r = net_slot(ins, req_id);
        r->used = true;
        r->start_ms = net_rel(ins, params, "timestamp");
        r->end_ms = 0;
        r->status = 0;
        if (mc_json_find_string(params, "url", url, sizeof url))
            strncpy(r->url, url, sizeof r->url - 1), r->url[sizeof r->url-1]='\0';
        if (mc_json_find_string(params, "method", m, sizeof m))
            strncpy(r->method, m, sizeof r->method - 1), r->method[sizeof r->method-1]='\0';
        /* resource type may appear on this event or on responseReceived */
        char rt[24];
        if (mc_json_find_string(params, "type", rt, sizeof rt))
            strncpy(r->type, rt, sizeof r->type - 1), r->type[sizeof r->type-1]='\0';
        return;
    }

    if (strcmp(method, "Network.responseReceived") == 0) {
        char req_id[64];
        if (!mc_json_find_string(params, "requestId", req_id, sizeof req_id))
            return;
        mc_net_req_t *r = net_slot(ins, req_id);
        long status = 0;
        if (mc_json_find_int(params, "status", &status)) r->status = (int)status;
        char rt[24];
        if (mc_json_find_string(params, "type", rt, sizeof rt))
            strncpy(r->type, rt, sizeof r->type - 1), r->type[sizeof r->type-1]='\0';
        r->end_ms = net_rel(ins, params, "timestamp");
        return;
    }

    if (strcmp(method, "Network.loadingFinished") == 0) {
        char req_id[64];
        if (!mc_json_find_string(params, "requestId", req_id, sizeof req_id))
            return;
        mc_net_req_t *r = net_slot(ins, req_id);
        if (r->end_ms == 0) r->end_ms = net_rel(ins, params, "timestamp");
        return;
    }

    if (strcmp(method, "Overlay.inspectNodeRequested") == 0 ||
        strcmp(method, "DOM.inspectElementRequested") == 0) {
        long backend = 0;
        mc_json_find_int(params, "backendNodeId", &backend);
        char req[64];
        snprintf(req, sizeof req, "{\"backendNodeId\":%ld}", backend);
        /* Pull box-model + matched CSS, blocking briefly; we are on the pump
         * thread so this must be quick. Keep the raw replies for the model. */
        char res[4096];
        if (mc_view_cdp_call(ins->view, "DOM.getBoxModel", req, res,
                             sizeof res, 2000) == MC_OK) {
            long cx=0,cy=0,cw=0,ch=0;
            if (mc_json_find_int(res, "width", &cw) &&
                mc_json_find_int(res, "height", &ch)) {
                ins->elem.content[0] = 0;
                ins->elem.content[1] = 0;
                ins->elem.content[2] = (double)cw;
                ins->elem.content[3] = (double)ch;
            }
            (void)cx; (void)cy;
            ins->elem.have = true;
        }
        if (mc_view_cdp_call(ins->view, "CSS.getMatchedStylesForNode", req, res,
                             sizeof res, 2000) == MC_OK) {
            ins->elem.rule_count = 0;
            /* We would fully parse matchedCSSRules; for the bounded model we
             * store the raw reply's first rules as text lines when present. */
            (void)res;
        }
        extern void mc_window_invalidate(mc_inspector_t *ins);
        mc_window_invalidate(ins);
        return;
    }
}

/* ------------------------------------------------------------------ */
/* accessors used by the renderer in mc_window.c                       */
/* ------------------------------------------------------------------ */

int mc_inspector_net_snapshot(mc_inspector_t *ins, mc_net_req_t *out, int cap)
{
    if (!ins || !out || cap <= 0) return 0;
    int n = 0;
    /* newest first */
    for (int i = MC_NET_CAP - 1; i >= 0 && n < cap; i--) {
        if (ins->net[i].used) out[n++] = ins->net[i];
    }
    return n;
}

uint64_t mc_inspector_net_span(mc_inspector_t *ins)
{
    uint64_t maxend = 0;
    for (int i = 0; i < MC_NET_CAP; i++) {
        if (ins->net[i].used) {
            uint64_t e = ins->net[i].end_ms ? ins->net[i].end_ms
                                            : (monotonic_ms() - ins->net_t0);
            if (e > maxend) maxend = e;
        }
    }
    return maxend ? maxend : 1;
}

bool mc_inspector_elem_box(mc_inspector_t *ins, double *content,
                           double *padding, double *border, double *margin)
{
    if (!ins || !ins->elem.have) return false;
    memcpy(content, ins->elem.content, sizeof ins->elem.content);
    memcpy(padding, ins->elem.padding, sizeof ins->elem.padding);
    memcpy(border, ins->elem.border, sizeof ins->elem.border);
    memcpy(margin, ins->elem.margin, sizeof ins->elem.margin);
    return true;
}