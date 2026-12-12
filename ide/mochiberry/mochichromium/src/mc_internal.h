/*
 * mc_internal.h — shared internals for mochichromium. Not installed.
 *
 * Everything here is private to the .c files in this directory. The public
 * ABI in include/mochichromium.h never exposes any of these types.
 */
#ifndef MC_INTERNAL_H
#define MC_INTERNAL_H

#include "mochichromium.h"

#include <stdbool.h>

/* ------------------------------------------------------------------ */
/* growable byte buffer (JSON-RPC framing + reply accumulation)        */
/* ------------------------------------------------------------------ */

typedef struct {
    char  *data;
    size_t len;
    size_t cap;
} mc_buf_t;

void  mc_buf_init(mc_buf_t *b);
void  mc_buf_free(mc_buf_t *b);
int   mc_buf_reserve(mc_buf_t *b, size_t extra);
int   mc_buf_append(mc_buf_t *b, const void *p, size_t n);
void  mc_buf_reset(mc_buf_t *b);

/* ------------------------------------------------------------------ */
/* transport: one bidirectional JSON-RPC byte pipe to Chromium         */
/* ------------------------------------------------------------------ */

typedef struct mc_transport mc_transport_t;

/*
 * A transport carries framed JSON-RPC in both directions. Two concrete
 * kinds exist:
 *
 *   pipe : pre-opened fds (Chromium --remote-debugging-pipe, fd 3 & 4).
 *          We own read_fd and write_fd directly; Chromium writes a
 *          4-byte little-endian length prefix then the JSON.
 *   ws   : a WebSocket to ws://127.0.0.1:<port>/devtools/page/<id>.
 *          Chromium's --remote-debugging-port mode. Each text frame is
 *          one JSON-RPC message (no length prefix; WS framing handles it).
 */
typedef enum { MC_XP_PIPE = 0, MC_XP_WS = 1 } McXportKind;

mc_transport_t *mc_xport_open_pipe(int read_fd, int write_fd);
/* host is always 127.0.0.1; port is the remote-debugging-port. */
mc_transport_t *mc_xport_open_ws(uint16_t port, const char *target_path);
void            mc_xport_close(mc_transport_t *x);

/* Send one complete JSON-RPC message. Thread-safe. */
int mc_xport_send(mc_transport_t *x, const char *json, size_t len);

/*
 * Poll for incoming bytes for up to timeout_ms and append any complete
 * messages to `out`. Returns number of complete messages queued, or -1 on
 * a closed/errored transport. Never blocks longer than timeout_ms.
 */
int mc_xport_poll(mc_transport_t *x, mc_buf_t *out, uint32_t timeout_ms);

/* ------------------------------------------------------------------ */
/* tiny JSON helpers (no dependency; enough for CDP replies we consume) */
/* ------------------------------------------------------------------ */

/* Find the integer value of a top-level-ish "key":  Returns true if found. */
bool mc_json_find_int(const char *json, const char *key, long *out);
/* Find the NUL-terminated string value of "key" (unescaped into out). */
bool mc_json_find_string(const char *json, const char *key,
                         char *out, size_t cap);

/* ------------------------------------------------------------------ */
/* native window (implemented per-OS in mc_window.c)                   */
/* ------------------------------------------------------------------ */

/* These are called from mc_core.c / mc_inspector.c and defined in
 * mc_window.c. Each is a no-op when no native window was created for the
 * view (headless / embedder case), so callers never branch on OS. */
int       mc_window_create(mc_view_t *view, const mc_view_config_t *cfg);
void      mc_window_resize(mc_view_t *view, int w, int h);
void      mc_window_pump(mc_view_t *view, uint32_t timeout_ms);
void      mc_window_invalidate(mc_inspector_t *ins);

/* ------------------------------------------------------------------ */
/* inspector renderer hooks (mc_inspector.c <-> mc_window.c)           */
/* ------------------------------------------------------------------ */

/* One network request as captured for the waterfall. Defined fully in
 * mc_inspector.c; the window only reads the public fields below. */
typedef struct {
    bool     used;
    char     url[256];
    char     method[16];
    char     type[24];
    uint64_t start_ms;
    uint64_t end_ms;
    int      status;
} mc_net_req_t;

/* Copy up to `cap` requests (newest first) into `out`; returns count. */
int      mc_inspector_net_snapshot(mc_inspector_t *ins, mc_net_req_t *out, int cap);
/* Total span (ms) the waterfall should draw across. */
uint64_t mc_inspector_net_span(mc_inspector_t *ins);
/* Box-model of the last inspected node; false when nothing inspected yet. */
bool     mc_inspector_elem_box(mc_inspector_t *ins, double *content,
                               double *padding, double *border, double *margin);

/* Called by the pump thread for every CDP event; updates the model. */
void     mc_inspector_on_event(mc_inspector_t *ins, const char *method,
                               const char *params);

#endif /* MC_INTERNAL_H */