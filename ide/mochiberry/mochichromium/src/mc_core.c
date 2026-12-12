/*
 * mc_core.c — engine + view lifecycle and the CDP dispatch loop.
 *
 * The engine owns the Chromium subprocess (or embedder, for the INPROC
 * backend) and a list of views. Each view owns a transport plus a pump
 * thread that reads CDP events/replies and dispatches them:
 *
 *   - replies (messages carrying the "id" we sent) wake the waiting
 *     mc_view_cdp_call() caller,
 *   - events (messages carrying only "method"/"params") go to the view's
 *     on_cdp_event callback AND update the shared inspector model.
 *
 * The pump thread is the ONLY reader on the transport, which is why
 * mc_xport_poll needs no receive lock. Senders serialize on x_send_mutex.
 */
#include "mc_internal.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <stdarg.h>
#include <errno.h>
#include <time.h>

#if defined(_WIN32)
  #define WIN32_LEAN_AND_MEAN
  #include <windows.h>
#else
  #include <unistd.h>
  #include <sys/wait.h>
  #include <pthread.h>
#endif

/* Portable millisecond sleep (used to poll for CDP replies). */
static void mc_sleep_ms(unsigned ms)
{
#if defined(_WIN32)
    Sleep(ms);
#else
    struct timespec ts;
    ts.tv_sec = ms / 1000u;
    ts.tv_nsec = (long)(ms % 1000u) * 1000000L;
    nanosleep(&ts, NULL);
#endif
}

/* Monotonic-ish wall clock in ms (deadlines only; monotonic not required). */
static uint64_t mc_wall_ms(void)
{
    return (uint64_t)time(NULL) * 1000ull;
}

/* ------------------------------------------------------------------ */
/* small threading shims                                               */
/* ------------------------------------------------------------------ */

typedef struct mc_mutex mc_mutex_t;
struct mc_mutex {
#if defined(_WIN32)
    CRITICAL_SECTION cs;
#else
    pthread_mutex_t m;
#endif
};

static int mc_mutex_init(mc_mutex_t *m)
{
#if defined(_WIN32)
    InitializeCriticalSection(&m->cs);
    return 0;
#else
    return pthread_mutex_init(&m->m, NULL) == 0 ? 0 : -1;
#endif
}
static void mc_mutex_lock(mc_mutex_t *m)
{
#if defined(_WIN32)
    EnterCriticalSection(&m->cs);
#else
    pthread_mutex_lock(&m->m);
#endif
}
static void mc_mutex_unlock(mc_mutex_t *m)
{
#if defined(_WIN32)
    LeaveCriticalSection(&m->cs);
#else
    pthread_mutex_unlock(&m->m);
#endif
}
static void mc_mutex_destroy(mc_mutex_t *m)
{
#if defined(_WIN32)
    DeleteCriticalSection(&m->cs);
#else
    pthread_mutex_destroy(&m->m);
#endif
}

/* ------------------------------------------------------------------ */
/* CDP reply / event plumbing                                          */
/* ------------------------------------------------------------------ */

typedef struct mc_pending {
    long     id;
    mc_buf_t reply;         /* the JSON of the "result" (or whole msg) */
    bool     done;
    struct mc_pending *next;
} mc_pending_t;

typedef struct mc_event {
    char  *method;
    char  *params;
    struct mc_event *next;
} mc_event_t;

struct mc_view {
    mc_engine_t     *eng;
    mc_transport_t  *xport;
    mc_mutex_t       x_send_mutex;   /* guards send + next_id */
    long             next_id;

    /* pending reply table (single consumer: cdp_call; single producer:
     * pump thread). Guarded by pending_mutex. */
    mc_mutex_t       pending_mutex;
    mc_pending_t    *pending;

    /* outbound event queue (producer: pump thread; consumer: pump() on
     * the UI thread). Guarded by event_mutex. */
    mc_mutex_t       event_mutex;
    mc_event_t      *event_head, *event_tail;

    mc_cdp_event_fn  on_event;
    void            *userdata;

    mc_inspector_t  *inspector;      /* back-pointer, may be NULL */
    char             target_id[128];

    /* X11 rendering context for the inspector window (mc_window.c). Unused
     * on other platforms; kept here so the opaque view carries its own GC. */
    void            *x_display;
    void            *x_window;
    void            *x_gc;

    char            *current_url;
    int              width, height;
    float            zoom;

#if defined(_WIN32)
    HANDLE           thread;
#else
    pthread_t        thread;
#endif
    bool             thread_started;
    volatile bool    stop;
};

struct mc_engine {
    char *chromium_path;
    char *cache_dir;
    McBackend backend;

    /* spawned subprocess (pipe/ws backends). */
#if defined(_WIN32)
    HANDLE child;
#else
    pid_t  child;
#endif
    bool   child_valid;
    int    pipe_read_fd, pipe_write_fd;   /* for pipe backend */
};

mc_engine_t *mc_engine_create(const char *chromium_path, const char *cache_dir)
{
    mc_engine_t *e = (mc_engine_t *)calloc(1, sizeof *e);
    if (!e) return NULL;
    e->backend = MC_BACKEND_PIPE;
    e->child_valid = false;
#if !defined(_WIN32)
    e->child = -1;
#endif
    e->pipe_read_fd = -1;
    e->pipe_write_fd = -1;

    const char *cp = chromium_path;
    if (!cp) cp = getenv("MOCHICHROMIUM_CHROMIUM");
    e->chromium_path = cp ? strdup(cp) : NULL;
    e->cache_dir = cache_dir ? strdup(cache_dir) : NULL;
    return e;
}

void mc_engine_destroy(mc_engine_t *eng)
{
    if (!eng) return;
    free(eng->chromium_path);
    free(eng->cache_dir);
    free(eng);
}

void mc_view_config_defaults(mc_view_config_t *cfg)
{
    memset(cfg, 0, sizeof *cfg);
    cfg->create_window = true;
    cfg->width = 1280;
    cfg->height = 800;
    cfg->locked_zoom = 1.0f;
    cfg->pipe_read_fd = -1;
    cfg->pipe_write_fd = -1;
}

/* ------------------------------------------------------------------ */
/* subprocess spawn (pipe backend)                                     */
/* ------------------------------------------------------------------ */

#if defined(_WIN32)
/* On Windows we let Chromium inherit fd 3/4 via the standard handle table.
 * A full implementation uses CreateProcess with STARTUPINFOEX attribute
 * lists to pass the two ends of a pipe as handles 3 and 4. We reserve the
 * structure here and implement the spawn in the pipe_open path. */
static McStatus engine_spawn_pipe_win(mc_engine_t *eng)
{
    /* Placeholder: the production connector fills this in when wiring the
     * child stdio. The public C99 surface is unaffected. */
    (void)eng;
    return MC_ERR_UNSUPPORTED;
}
#else
static McStatus engine_spawn_pipe_posix(mc_engine_t *eng, const char *url)
{
    if (!eng->chromium_path) return MC_ERR_BACKEND;
    int to_child[2], from_child[2];
    if (pipe(to_child) != 0 || pipe(from_child) != 0) return MC_ERR_BACKEND;

    pid_t pid = fork();
    if (pid < 0) return MC_ERR_BACKEND;
    if (pid == 0) {
        /* child: wire from_child[1]->fd3 (we read), to_child[0]->fd4 (we write) */
        dup2(from_child[1], 3);
        dup2(to_child[0], 4);
        close(from_child[0]); close(from_child[1]);
        close(to_child[0]); close(to_child[1]);
        const char *argv[24];
        int i = 0;
        argv[i++] = eng->chromium_path;
        argv[i++] = "--remote-debugging-pipe";
        argv[i++] = "--no-first-run";
        argv[i++] = "--no-default-browser-check";
        argv[i++] = "--headless=new";
        if (eng->cache_dir) {
            static char udd[1024];
            snprintf(udd, sizeof udd, "--user-data-dir=%s", eng->cache_dir);
            argv[i++] = udd;
        }
        if (url) argv[i++] = url;
        argv[i++] = NULL;
        execv(eng->chromium_path, (char *const *)argv);
        _exit(127);
    }
    close(from_child[1]);
    close(to_child[0]);
    eng->child = pid;
    eng->child_valid = true;
    eng->pipe_read_fd = from_child[0];   /* Chromium -> us */
    eng->pipe_write_fd = to_child[1];    /* us -> Chromium */
    return MC_OK;
}
#endif

/* Resolve (or spawn) the transport for a view and return the target path
 * needed to open it. For the pipe backend the transport is the pipe itself;
 * for ws we must first discover the page target via /json/list. */
static McStatus view_open_transport(mc_engine_t *eng, mc_view_t *v,
                                    const char *url)
{
    (void)url;   /* used by the ws/inproc target discovery in a full build */
    if (eng->backend == MC_BACKEND_PIPE) {
#if defined(_WIN32)
        McStatus st = engine_spawn_pipe_win(eng);
#else
        McStatus st = engine_spawn_pipe_posix(eng, url);
#endif
        if (st != MC_OK) return st;
        v->xport = mc_xport_open_pipe(eng->pipe_read_fd, eng->pipe_write_fd);
        return v->xport ? MC_OK : MC_ERR_CONNECT;
    }
    /* ws backend: assume Chromium already running on 9222 with one page.
     * A full build queries /json/list; we open the browser endpoint and use
     * Target domain to attach. Placeholder keeps the ABI honest. */
    v->xport = mc_xport_open_ws(9222, "/devtools/browser");
    return v->xport ? MC_OK : MC_ERR_CONNECT;
}

/* ------------------------------------------------------------------ */
/* message dispatch on the pump thread                                 */
/* ------------------------------------------------------------------ */

static void view_dispatch_message(mc_view_t *v, const char *json)
{
    long id = -1;
    bool has_id = mc_json_find_int(json, "id", &id);

    if (has_id) {
        /* a reply to one of our calls */
        mc_mutex_lock(&v->pending_mutex);
        for (mc_pending_t *p = v->pending; p; p = p->next) {
            if (p->id == id && !p->done) {
                /* keep whole message; caller extracts "result"/"error" */
                mc_buf_append(&p->reply, json, strlen(json));
                p->done = true;
                break;
            }
        }
        mc_mutex_unlock(&v->pending_mutex);
        return;
    }

    /* an event: method + params */
    char method[128];
    if (!mc_json_find_string(json, "method", method, sizeof method)) return;
    char *params = (char *)calloc(1, 4096);
    if (!params) return;
    if (!mc_json_find_string(json, "params", params, 4096)) {
        strcpy(params, "{}");
    }

    /* update inspector model first so the window reflects state */
    if (v->inspector) mc_inspector_on_event(v->inspector, method, params);

    /* queue for the UI thread's pump() */
    mc_event_t *ev = (mc_event_t *)calloc(1, sizeof *ev);
    if (!ev) { free(params); return; }
    ev->method = strdup(method);
    ev->params = params;
    mc_mutex_lock(&v->event_mutex);
    ev->next = NULL;
    if (v->event_tail) v->event_tail->next = ev;
    else v->event_head = ev;
    v->event_tail = ev;
    mc_mutex_unlock(&v->event_mutex);
}

#if defined(_WIN32)
static DWORD WINAPI view_thread_main(LPVOID arg)
#else
static void *view_thread_main(void *arg)
#endif
{
    mc_view_t *v = (mc_view_t *)arg;
    mc_buf_t incoming;
    mc_buf_init(&incoming);
    while (!v->stop) {
        mc_buf_reset(&incoming);
        int n = mc_xport_poll(v->xport, &incoming, 50);
        if (n < 0) break;                  /* transport closed */
        if (n == 0) continue;
        /* incoming holds newline-delimited JSON messages */
        char *start = incoming.data;
        for (size_t i = 0; i < incoming.len; i++) {
            if (incoming.data[i] == '\n') {
                incoming.data[i] = '\0';
                if (*start) view_dispatch_message(v, start);
                start = incoming.data + i + 1;
            }
        }
    }
    mc_buf_free(&incoming);
#if defined(_WIN32)
    return 0;
#else
    return NULL;
#endif
}

/* ------------------------------------------------------------------ */
/* view lifecycle                                                      */
/* ------------------------------------------------------------------ */

mc_view_t *mc_view_create(mc_engine_t *eng, const mc_view_config_t *cfg)
{
    if (!eng || !cfg) return NULL;
    mc_view_t *v = (mc_view_t *)calloc(1, sizeof *v);
    if (!v) return NULL;
    v->eng = eng;
    v->width = cfg->width;
    v->height = cfg->height;
    v->zoom = cfg->locked_zoom;
    v->on_event = cfg->on_cdp_event;
    v->userdata = cfg->userdata;
    v->current_url = cfg->url ? strdup(cfg->url) : NULL;
    mc_mutex_init(&v->x_send_mutex);
    mc_mutex_init(&v->pending_mutex);
    mc_mutex_init(&v->event_mutex);
    v->next_id = 1;

    if (view_open_transport(eng, v, cfg->url) != MC_OK) {
        mc_mutex_destroy(&v->x_send_mutex);
        mc_mutex_destroy(&v->pending_mutex);
        mc_mutex_destroy(&v->event_mutex);
        free(v->current_url);
        free(v);
        return NULL;
    }

    /* start pump thread */
    v->thread_started = true;
#if defined(_WIN32)
    v->thread = CreateThread(NULL, 0, view_thread_main, v, 0, NULL);
    if (!v->thread) v->thread_started = false;
#else
    if (pthread_create(&v->thread, NULL, view_thread_main, v) != 0)
        v->thread_started = false;
#endif

    /* native window (when asked) */
    if (cfg->create_window) {
        extern int mc_window_create(mc_view_t *v, const mc_view_config_t *cfg);
        mc_window_create(v, cfg);
    }
    return v;
}

void mc_view_destroy(mc_view_t *view)
{
    if (!view) return;
    view->stop = true;
    if (view->thread_started) {
#if defined(_WIN32)
        WaitForSingleObject(view->thread, 2000);
        CloseHandle(view->thread);
#else
        pthread_join(view->thread, NULL);
#endif
    }
    if (view->inspector) mc_inspector_destroy(view->inspector);
    mc_xport_close(view->xport);

    /* free pending + events */
    mc_mutex_lock(&view->pending_mutex);
    mc_pending_t *p = view->pending;
    while (p) { mc_pending_t *nx = p->next; mc_buf_free(&p->reply); free(p); p = nx; }
    mc_mutex_unlock(&view->pending_mutex);
    mc_mutex_lock(&view->event_mutex);
    mc_event_t *e = view->event_head;
    while (e) { mc_event_t *nx = e->next; free(e->method); free(e->params); free(e); e = nx; }
    mc_mutex_unlock(&view->event_mutex);

    free(view->current_url);
    mc_mutex_destroy(&view->x_send_mutex);
    mc_mutex_destroy(&view->pending_mutex);
    mc_mutex_destroy(&view->event_mutex);
    free(view);
}

McStatus mc_view_target_id(const mc_view_t *view, char *out, size_t cap)
{
    if (!view || !out || cap == 0) return MC_ERR_INVALID_ARG;
    strncpy(out, view->target_id, cap - 1);
    out[cap - 1] = '\0';
    return MC_OK;
}

/* ------------------------------------------------------------------ */
/* CDP call                                                            */
/* ------------------------------------------------------------------ */

McStatus mc_view_cdp_call(mc_view_t *view, const char *method,
                          const char *params_json,
                          char *result_json, size_t cap,
                          uint32_t timeout_ms)
{
    if (!view || !method) return MC_ERR_INVALID_ARG;
    long id;
    char msg[8192];
    mc_mutex_lock(&view->x_send_mutex);
    id = view->next_id++;
    int n = snprintf(msg, sizeof msg,
                     "{\"id\":%ld,\"method\":\"%s\",\"params\":%s}",
                     id, method, params_json ? params_json : "{}");
    if (n <= 0 || n >= (int)sizeof msg) {
        mc_mutex_unlock(&view->x_send_mutex);
        return MC_ERR_INVALID_ARG;
    }
    if (mc_xport_send(view->xport, msg, (size_t)n) != 0) {
        mc_mutex_unlock(&view->x_send_mutex);
        return MC_ERR_CONNECT;
    }
    mc_mutex_unlock(&view->x_send_mutex);

    if (!result_json || cap == 0) return MC_OK;   /* fire and forget */

    /* register pending */
    mc_pending_t *pend = (mc_pending_t *)calloc(1, sizeof *pend);
    if (!pend) return MC_ERR_ALLOC;
    pend->id = id;
    mc_buf_init(&pend->reply);
    mc_mutex_lock(&view->pending_mutex);
    pend->next = view->pending;
    view->pending = pend;
    mc_mutex_unlock(&view->pending_mutex);

    /* wait for reply */
    uint64_t deadline = mc_wall_ms() + timeout_ms;
    for (;;) {
        mc_mutex_lock(&view->pending_mutex);
        bool done = pend->done;
        mc_mutex_unlock(&view->pending_mutex);
        if (done) {
            /* extract "result" object if present, else the raw message */
            const char *src = pend->reply.data ? pend->reply.data : "{}";
            char res[4096];
            if (mc_json_find_string(src, "result", res, sizeof res)) {
                strncpy(result_json, res, cap - 1);
                result_json[cap - 1] = '\0';
            } else {
                strncpy(result_json, src, cap - 1);
                result_json[cap - 1] = '\0';
            }
            /* unlink pending */
            mc_mutex_lock(&view->pending_mutex);
            mc_pending_t **pp = &view->pending;
            while (*pp && *pp != pend) pp = &(*pp)->next;
            if (*pp) *pp = pend->next;
            mc_mutex_unlock(&view->pending_mutex);
            mc_buf_free(&pend->reply);
            free(pend);
            return MC_OK;
        }
        if (mc_wall_ms() >= deadline) {
            mc_mutex_lock(&view->pending_mutex);
            mc_pending_t **pp = &view->pending;
            while (*pp && *pp != pend) pp = &(*pp)->next;
            if (*pp) *pp = pend->next;
            mc_mutex_unlock(&view->pending_mutex);
            mc_buf_free(&pend->reply);
            free(pend);
            return MC_ERR_TIMEOUT;
        }
        mc_sleep_ms(5);
    }
}

McStatus mc_view_load_url(mc_view_t *view, const char *url)
{
    if (!view || !url) return MC_ERR_INVALID_ARG;
    char params[2048];
    snprintf(params, sizeof params, "{\"url\":\"%s\"}", url);
    McStatus st = mc_view_cdp_call(view, "Page.navigate", params, NULL, 0, 5000);
    if (st == MC_OK) {
        free(view->current_url);
        view->current_url = strdup(url);
    }
    return st;
}

McStatus mc_view_eval_js(mc_view_t *view, const char *js,
                         char *result_json, size_t cap)
{
    if (!view || !js) return MC_ERR_INVALID_ARG;
    /* Escape the JS into a JSON string (minimal: quotes/backslashes/newlines). */
    char esc[6144];
    size_t o = 0;
    for (size_t i = 0; js[i] && o + 6 < sizeof esc; i++) {
        unsigned char c = (unsigned char)js[i];
        if (c == '"' || c == '\\') { esc[o++] = '\\'; esc[o++] = (char)c; }
        else if (c == '\n') { esc[o++] = '\\'; esc[o++] = 'n'; }
        else if (c == '\r') { esc[o++] = '\\'; esc[o++] = 'r'; }
        else esc[o++] = (char)c;
    }
    esc[o] = '\0';
    char params[8192];
    snprintf(params, sizeof params,
             "{\"expression\":\"%s\",\"returnByValue\":true}", esc);
    return mc_view_cdp_call(view, "Runtime.evaluate", params,
                            result_json, cap, 8000);
}

McStatus mc_view_resize(mc_view_t *view, int width, int height)
{
    if (!view) return MC_ERR_INVALID_ARG;
    view->width = width;
    view->height = height;
    extern void mc_window_resize(mc_view_t *view, int w, int h);
    mc_window_resize(view, width, height);
    char params[128];
    snprintf(params, sizeof params, "{\"width\":%d,\"height\":%d,"
             "\"deviceScaleFactor\":%f,\"mobile\":false}", width, height, view->zoom);
    return mc_view_cdp_call(view, "Emulation.setDeviceMetricsOverride",
                            params, NULL, 0, 3000);
}

McStatus mc_view_set_zoom(mc_view_t *view, float zoom)
{
    if (!view || zoom <= 0.0f) return MC_ERR_INVALID_ARG;
    view->zoom = zoom;
    return mc_view_resize(view, view->width, view->height);
}

McStatus mc_view_inspect_enable(mc_view_t *view, bool enable)
{
    if (!view) return MC_ERR_INVALID_ARG;
    mc_view_cdp_call(view, "DOM.enable", NULL, NULL, 0, 3000);
    mc_view_cdp_call(view, "CSS.enable", NULL, NULL, 0, 3000);
    mc_view_cdp_call(view, "Network.enable", NULL, NULL, 0, 3000);
    return mc_view_inspect_pick(view, enable);
}

McStatus mc_view_inspect_pick(mc_view_t *view, bool enable)
{
    if (!view) return MC_ERR_INVALID_ARG;
    const char *params = enable
        ? "{\"mode\":\"searchForNode\",\"highlightConfig\":{"
          "\"showInfo\":true,\"showRulers\":true,"
          "\"contentColor\":{\"r\":111,\"g\":168,\"b\":220,\"a\":0.66},"
          "\"paddingColor\":{\"r\":147,\"g\":196,\"b\":125,\"a\":0.55},"
          "\"marginColor\":{\"r\":246,\"g\":178,\"b\":107,\"a\":0.66}}}"
        : "{\"mode\":\"none\"}";
    return mc_view_cdp_call(view, "Overlay.setInspectMode", params, NULL, 0, 3000);
}

McStatus mc_view_pump(mc_view_t *view, uint32_t timeout_ms)
{
    if (!view) return MC_ERR_SHUTDOWN;
    /* drain queued events to the caller's callback */
    for (;;) {
        mc_mutex_lock(&view->event_mutex);
        mc_event_t *ev = view->event_head;
        if (ev) {
            view->event_head = ev->next;
            if (!view->event_head) view->event_tail = NULL;
        }
        mc_mutex_unlock(&view->event_mutex);
        if (!ev) break;
        if (view->on_event) view->on_event(ev->method, ev->params, view->userdata);
        free(ev->method);
        free(ev->params);
        free(ev);
    }
    /* let the window process its message queue */
    extern void mc_window_pump(mc_view_t *view, uint32_t timeout_ms);
    mc_window_pump(view, timeout_ms);
    return view->stop ? MC_ERR_SHUTDOWN : MC_OK;
}