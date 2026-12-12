/*
 * mc_backend_remote_cdp.c — "remote-cdp" connector.
 *
 * This backend does NOT compile Chromium. It is the pure-C99 CONNECTOR half of
 * mochichromium: it launches (or attaches to) a real Chromium-class browser and
 * drives its DevTools agent over Chromium's `--remote-debugging-pipe` transport
 * — two inherited file descriptors carrying length-prefixed JSON-RPC 2.0
 * (DevToolsAgentHost's native pipe, the same channel CEF/Content use, without
 * the WebSocket/HTTP/TCP layer or port 9222).
 *
 * It is the reference for the CDP half of the facade and works TODAY against any
 * Chromium/Chrome/Edge/Chromium-WebView binary, so the mochicode inspector can
 * exercise Overlay / DOM / CSS / Network / Profiler domains before the full
 * in-process "sunat compile" embedder (mc_connector_webview2.cc) is wired in.
 *
 * Engine creation argument (cache_dir param of mc_engine_create) encodes the
 * browser to launch:
 *
 *     "<browser-exe>|<user-data-dir>|<extra args>"
 *
 * e.g. "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe|D:/tmp/mcprof|--headless=new"
 * If the string is empty or has no "|", the backend probes the usual Edge/Chromium
 * install paths and uses an ephemeral profile.
 *
 * Transport framing (Chromium's remote_debugging_pipe):
 *   -> to browser  : "<N>\n<json>"   on fd 3 (pipe write end)
 *   <- from browser: "<N>\n<json>"   on fd 4 (pipe read end)
 * where N is the JSON byte length in ASCII decimal. Each JSON message is a
 * JSON-RPC 2.0 object: {"id":n,"method":...,"params":{...}} for commands and
 * {"id":n,"result":{...}} / {"id":n,"error":{...}} for replies, plus
 * {"method":"Domain.event","params":{...}} for events.
 */
#include "backends/mc_backend_remote_cdp.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

#ifdef _WIN32
#  include <windows.h>
#  include <io.h>
#  include <fcntl.h>
#  include <process.h>
#  define MC_FILENO _fileno
#  define MC_READ   _read
#  define MC_WRITE  _write
#  define MC_CLOSE  _close
#  define MC_PIPE(h) _pipe((int *)(h), 65536, _O_BINARY | _O_NOINHERIT)
#else
#  include <unistd.h>
#  include <sys/wait.h>
#  include <signal.h>
#  include <spawn.h>
#  include <time.h>
extern char **environ;
#  define MC_FILENO(f) fileno(f)
#  define MC_READ      read
#  define MC_WRITE     write
#  define MC_CLOSE     close
#endif

/* ---- growable byte buffer ---- */
typedef struct { char *data; size_t len, cap; } mc_buf;

static void buf_free(mc_buf *b) { free(b->data); b->data = NULL; b->len = b->cap = 0; }
static int buf_reserve(mc_buf *b, size_t extra)
{
    if (b->len + extra + 1 <= b->cap) return 0;
    size_t nc = b->cap ? b->cap : 512;
    while (nc < b->len + extra + 1) nc *= 2;
    char *nd = (char *)realloc(b->data, nc);
    if (!nd) return -1;
    b->data = nd; b->cap = nc; b->data[b->len] = '\0';
    return 0;
}
static int buf_append(mc_buf *b, const char *s, size_t n)
{
    if (buf_reserve(b, n) != 0) return -1;
    memcpy(b->data + b->len, s, n);
    b->len += n; b->data[b->len] = '\0';
    return 0;
}

/* ---- engine: pipes + child browser process ---- */
struct mc_engine {
    int   to_browser[2];    /* [0]=read end (we write to [1]); browser inherits [0] as fd 3 */
    int   from_browser[2];  /* [1]=write end; browser inherits [0] as fd 4 */
    int   fd3, fd4;         /* the ends WE use: fd3 = write commands, fd4 = read replies/events */
    int   child_pid;
    int   connected;
    mc_buf inbox;           /* partial reads assembled into framed messages */
};

/* ---- view: one CDP "session" over the engine pipe ---- */
struct mc_view {
    mc_engine_t   *eng;
    mc_view_config_t cfg;
    int            next_id;
    /* last command reply (id -> json), single outstanding for the blocking facade */
    int            last_reply_id;
    char          *last_reply_json;  /* malloc'd, freed on next call / destroy */
    /* the blocking cdp_call parks its target id here; poll resolves it */
    int            wait_id;
    volatile int   wait_done;
};

/* Find the browser executable by probing common Windows/Linux locations. */
static int probe_browser(char *out, size_t outsz)
{
    static const char *cands[] = {
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files/Chromium/Application/chrome.exe",
        "/usr/bin/chromium", "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
        "/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable",
        NULL
    };
    for (int i = 0; cands[i]; i++) {
        FILE *f = fopen(cands[i], "rb");
        if (f) { fclose(f); snprintf(out, outsz, "%s", cands[i]); return 0; }
    }
    return -1;
}

static void close_fd(int *fd) { if (*fd >= 0) { MC_CLOSE(*fd); *fd = -1; } }

static mc_status_t rc_engine_create(mc_engine_t **out, const char *arg)
{
    *out = NULL;
    mc_engine_t *e = (mc_engine_t *)calloc(1, sizeof(*e));
    if (!e) return MC_ERR_MEM;
    e->to_browser[0] = e->to_browser[1] = -1;
    e->from_browser[0] = e->from_browser[1] = -1;
    e->fd3 = e->fd4 = -1;
    e->child_pid = -1;
    /* Engine creation only sets up; the browser is launched on view_create when
     * we know the startup URL. Mark connected once pipes exist. */
    (void)arg;
    *out = e;
    return MC_OK;
}

static void rc_kill_child(mc_engine_t *e)
{
    if (e->child_pid <= 0) return;
#ifdef _WIN32
    HANDLE h = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, (DWORD)e->child_pid);
    if (h) { TerminateProcess(h, 0); WaitForSingleObject(h, 2000); CloseHandle(h); }
#else
    kill(e->child_pid, SIGTERM);
#endif
    e->child_pid = -1;
}

static void rc_engine_destroy(mc_engine_t *e)
{
    if (!e) return;
    rc_kill_child(e);
    close_fd(&e->fd3); close_fd(&e->fd4);
    close_fd(&e->to_browser[0]); close_fd(&e->to_browser[1]);
    close_fd(&e->from_browser[0]); close_fd(&e->from_browser[1]);
    buf_free(&e->inbox);
    free(e);
}

/* Launch the browser with --remote-debugging-pipe, passing our pipe ends as its
 * fd 3 (read) / fd 4 (write). Returns 0 on success. */
static int rc_spawn_browser(mc_engine_t *e, const char *spec, const char *url)
{
    char exe[1024] = "", profile[1024] = "", extra[1024] = "";
    if (spec && *spec) {
        const char *p1 = strchr(spec, '|');
        if (p1) {
            size_t n = (size_t)(p1 - spec); if (n >= sizeof(exe)) n = sizeof(exe) - 1;
            memcpy(exe, spec, n); exe[n] = '\0';
            const char *p2 = strchr(p1 + 1, '|');
            if (p2) {
                size_t m = (size_t)(p2 - (p1 + 1)); if (m >= sizeof(profile)) m = sizeof(profile) - 1;
                memcpy(profile, p1 + 1, m); profile[m] = '\0';
                snprintf(extra, sizeof(extra), "%s", p2 + 1);
            } else snprintf(profile, sizeof(profile), "%s", p1 + 1);
        } else snprintf(exe, sizeof(exe), "%s", spec);
    }
    if (!exe[0] && probe_browser(exe, sizeof(exe)) != 0) return -1;

    if (MC_PIPE(e->to_browser) != 0) return -1;
    if (MC_PIPE(e->from_browser) != 0) return -1;
    /* We write commands into to_browser[1], read replies from from_browser[0]. */
    e->fd3 = e->to_browser[1];
    e->fd4 = e->from_browser[0];

    char udd[1200];
    if (profile[0]) snprintf(udd, sizeof(udd), "--user-data-dir=%s", profile);
    else snprintf(udd, sizeof(udd), "--user-data-dir=%s", "mochichromium-profile");

    const char *argv[24]; int ai = 0;
    argv[ai++] = exe;
    argv[ai++] = "--remote-debugging-pipe";
    argv[ai++] = udd;
    argv[ai++] = "--no-first-run";
    argv[ai++] = "--no-default-browser-check";
    if (extra[0]) argv[ai++] = extra;
    argv[ai++] = url ? url : "about:blank";
    argv[ai++] = NULL;

#ifdef _WIN32
    /* Hand the child the pipe ends as handles 3 and 4. */
    HANDLE hChildRd = (HANDLE)_get_osfhandle(e->to_browser[0]);
    HANDLE hChildWr = (HANDLE)_get_osfhandle(e->from_browser[1]);
    SetHandleInformation(hChildRd, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    SetHandleInformation(hChildWr, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
    STARTUPINFOA si; PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si)); memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput  = hChildRd;
    si.hStdOutput = hChildWr;
    si.hStdError  = GetStdHandle(STD_ERROR_HANDLE);
    char cmd[4096]; cmd[0] = '\0';
    for (int i = 0; argv[i]; i++) { strncat(cmd, argv[i], sizeof(cmd) - strlen(cmd) - 1); strncat(cmd, " ", sizeof(cmd) - strlen(cmd) - 1); }
    if (!CreateProcessA(exe, cmd, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi)) return -1;
    CloseHandle(pi.hThread);
    e->child_pid = (int)pi.dwProcessId;
    CloseHandle(pi.hProcess);
#else
    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_adddup2(&fa, e->to_browser[0], 3);
    posix_spawn_file_actions_adddup2(&fa, e->from_browser[1], 4);
    pid_t pid = -1;
    if (posix_spawn(&pid, exe, &fa, NULL, (char *const *)argv, environ) != 0) {
        posix_spawn_file_actions_destroy(&fa);
        return -1;
    }
    posix_spawn_file_actions_destroy(&fa);
    e->child_pid = (int)pid;
#endif
    /* Close the child-side ends in the parent so EOF propagates. */
    close_fd(&e->to_browser[0]);
    close_fd(&e->from_browser[1]);
    e->connected = 1;
    return 0;
}

static mc_status_t rc_view_create(mc_engine_t *eng, const mc_view_config_t *cfg, mc_view_t **out)
{
    *out = NULL;
    if (!eng || !cfg) return MC_ERR_NO_VIEW;
    /* cfg->user_data_dir carries the browser spec "<exe>|<profile>|<extra>" for this backend. */
    mc_view_t *v = (mc_view_t *)calloc(1, sizeof(*v));
    if (!v) return MC_ERR_MEM;
    v->eng = eng;
    v->cfg = *cfg;
    v->next_id = 1;
    v->wait_id = -1;
    if (!eng->connected) {
        if (rc_spawn_browser(eng, cfg->user_data_dir, cfg->initial_url) != 0) { free(v); return MC_ERR_BACKEND; }
    }
    *out = v;
    return MC_OK;
}

static void rc_view_destroy(mc_view_t *v)
{
    if (!v) return;
    free(v->last_reply_json);
    free(v);
}

static mc_status_t rc_view_load_url(mc_view_t *v, const char *url)
{
    if (!v) return MC_ERR_NO_VIEW;
    /* Page.navigate over CDP. */
    char params[1200];
    snprintf(params, sizeof(params), "{\"url\":\"%s\"}", url ? url : "about:blank");
    return mc_view_cdp_call((mc_view_t *)v, "Page.navigate", params, NULL) >= 0 ? MC_OK : MC_ERR_CDP;
}

static mc_status_t rc_view_resize(mc_view_t *v, int w, int h)
{
    if (!v) return MC_ERR_NO_VIEW;
    char params[128];
    snprintf(params, sizeof(params), "{\"width\":%d,\"height\":%d,\"deviceScaleFactor\":0,\"mobile\":false}", w, h);
    return mc_view_cdp_call((mc_view_t *)v, "Emulation.setDeviceMetricsOverride", params, NULL) >= 0 ? MC_OK : MC_ERR_CDP;
}

static mc_status_t rc_view_set_zoom(mc_view_t *v, float zoom)
{
    if (!v) return MC_ERR_NO_VIEW;
    char params[64];
    snprintf(params, sizeof(params), "{\"zoomFactor\":%.4f}", (double)zoom);
    return mc_view_cdp_call((mc_view_t *)v, "Emulation.setPageScaleFactor", params, NULL) >= 0 ? MC_OK : MC_ERR_CDP;
}

/* Write one framed JSON message to the browser (fd3). Returns 0 on success. */
static int rc_send(mc_view_t *v, const char *json, size_t len)
{
    char head[32];
    int hn = snprintf(head, sizeof(head), "%zu\n", len);
    if (hn <= 0) return -1;
    if (MC_WRITE(v->eng->fd3, head, (unsigned)hn) != hn) return -1;
    size_t off = 0;
    while (off < len) {
        int w = MC_WRITE(v->eng->fd3, json + off, (unsigned)(len - off));
        if (w <= 0) return -1;
        off += (size_t)w;
    }
    return 0;
}

/* Read whatever is available from fd4 into the inbox (non-blocking-ish). */
static void rc_pump_read(mc_view_t *v)
{
    char tmp[4096];
    for (int i = 0; i < 8; i++) {   /* drain a bounded amount per poll */
#ifdef _WIN32
        int n = MC_READ(v->eng->fd4, tmp, sizeof(tmp));
#else
        int n = (int)MC_READ(v->eng->fd4, tmp, sizeof(tmp));
#endif
        if (n <= 0) break;
        if (buf_append(&v->eng->inbox, tmp, (size_t)n) != 0) break;
    }
}

/* Extract one framed message from the inbox into `out` (malloc'd). Returns 1 if
 * a full message was pulled, 0 if none complete yet, -1 on protocol error. */
static int rc_next_message(mc_engine_t *e, char **out)
{
    *out = NULL;
    mc_buf *b = &e->inbox;
    /* find the newline that terminates the length prefix */
    char *nl = (char *)memchr(b->data, '\n', b->len);
    if (!nl) return 0;
    size_t prefix = (size_t)(nl - b->data);
    char lens[24];
    if (prefix == 0 || prefix >= sizeof(lens)) return -1;
    memcpy(lens, b->data, prefix); lens[prefix] = '\0';
    for (char *c = lens; *c; c++) if (!isdigit((unsigned char)*c)) return -1;
    long n = atol(lens);
    if (n <= 0) return -1;
    size_t need = prefix + 1 + (size_t)n;
    if (b->len < need) return 0;           /* wait for the rest */
    char *msg = (char *)malloc((size_t)n + 1);
    if (!msg) return -1;
    memcpy(msg, b->data + prefix + 1, (size_t)n);
    msg[n] = '\0';
    /* shift the remainder down */
    size_t rem = b->len - need;
    memmove(b->data, b->data + need, rem);
    b->len = rem; b->data[b->len] = '\0';
    *out = msg;
    return 1;
}

/* Very small helper: find "id":<n> in a JSON-RPC message. Returns -1 if absent. */
static int json_id(const char *json)
{
    const char *k = strstr(json, "\"id\"");
    if (!k) return -1;
    k += 4;
    while (*k && (*k == ':' || *k == ' ')) k++;
    return (int)strtol(k, NULL, 10);
}

static void dispatch_event(mc_view_t *v, const char *json)
{
    if (!v->cfg.on_cdp_event) return;
    /* Pull "method" and "params" out as raw strings. This lightweight scan avoids
     * a JSON dependency in the connector; hosts needing full parsing use the
     * mbjs layer, which has QuickJS JSON. */
    const char *mk = strstr(json, "\"method\"");
    const char *pk = strstr(json, "\"params\"");
    char method[256] = "";
    if (mk) {
        const char *q = strchr(mk + 8, '"');
        if (q) { q++; size_t i = 0; while (*q && *q != '"' && i < sizeof(method) - 1) method[i++] = *q++; method[i] = '\0'; }
    }
    const char *params = "{}";
    char *params_copy = NULL;
    if (pk) {
        const char *c = strchr(pk + 8, ':');
        if (c) {
            c++;
            while (*c == ' ') c++;
            if (*c == '{') {
                int depth = 0; const char *start = c;
                for (; *c; c++) {
                    if (*c == '{') depth++;
                    else if (*c == '}') { depth--; if (depth == 0) { c++; break; } }
                }
                size_t n = (size_t)(c - start);
                params_copy = (char *)malloc(n + 1);
                if (params_copy) { memcpy(params_copy, start, n); params_copy[n] = '\0'; params = params_copy; }
            }
        }
    }
    v->cfg.on_cdp_event(method, params, v->cfg.userdata);
    free(params_copy);
}

static mc_status_t rc_view_poll(mc_view_t *v, int budget_ms)
{
    if (!v) return MC_ERR_NO_VIEW;
    (void)budget_ms;  /* reads are drained opportunistically; a full pump loop is host-driven */
    rc_pump_read(v);
    char *msg = NULL;
    int r;
    while ((r = rc_next_message(v->eng, &msg)) == 1) {
        int id = json_id(msg);
        if (id < 0) {
            dispatch_event(v, msg);             /* a Domain.event */
        } else if (id == v->wait_id) {
            free(v->last_reply_json);
            v->last_reply_json = msg;           /* transfer ownership */
            v->last_reply_id = id;
            v->wait_done = 1;
            msg = NULL;
        }
        /* replies to fire-and-forget calls (id != wait_id) are dropped */
        free(msg);
        msg = NULL;
    }
    return MC_OK;
}

static int rc_view_cdp_call(mc_view_t *v, const char *method, const char *params_json, char **response_out)
{
    if (response_out) *response_out = NULL;
    if (!v || !method) return MC_ERR_NO_VIEW;
    int id = v->next_id++;
    char *msg = (char *)malloc(strlen(method) + strlen(params_json) + 64);
    if (!msg) return MC_ERR_MEM;
    int n = snprintf(msg, strlen(method) + strlen(params_json) + 64,
                     "{\"id\":%d,\"method\":\"%s\",\"params\":%s}", id, method, params_json);
    if (n <= 0) { free(msg); return MC_ERR_CDP; }

    /* Park the id and pump until the reply lands (bounded). */
    v->wait_id = id; v->wait_done = 0;
    if (rc_send(v, msg, (size_t)n) != 0) { v->wait_id = -1; free(msg); return MC_ERR_CDP; }
    free(msg);

    for (int spin = 0; spin < 400 && !v->wait_done; spin++) {
        rc_view_poll(v, 0);
        if (v->wait_done) break;
#ifdef _WIN32
        Sleep(2);
#else
        usleep(2000);
#endif
    }
    v->wait_id = -1;
    if (!v->wait_done) return MC_ERR_CDP;      /* timed out / no reply */

    if (response_out && v->last_reply_json) {
        size_t rl = strlen(v->last_reply_json);
        char *out = (char *)malloc(rl + 1);
        if (out) { memcpy(out, v->last_reply_json, rl + 1); *response_out = out; }
    }
    return id;
}

static void rc_free(void *p) { free(p); }

const mc_backend_t mc_backend_remote_cdp = {
    "remote-cdp",
    rc_engine_create,
    rc_engine_destroy,
    rc_view_create,
    rc_view_destroy,
    rc_view_load_url,
    rc_view_resize,
    rc_view_set_zoom,
    rc_view_cdp_call,
    rc_view_poll,
    rc_free
};