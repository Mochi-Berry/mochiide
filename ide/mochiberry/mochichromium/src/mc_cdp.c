/*
 * mc_cdp.c — self-contained Chrome DevTools Protocol client.
 *
 * Speaks JSON-RPC 2.0 to Chromium over one of two transports:
 *
 *   pipe : Chromium launched with --remote-debugging-pipe writes each
 *          message to fd 3 as a 4-byte little-endian length followed by
 *          UTF-8 JSON, and reads commands from fd 4 the same way. This is
 *          the lowest-overhead path and needs no TCP.
 *   ws   : Chromium launched with --remote-debugging-port=9222 serves a
 *          WebSocket per target. We implement enough of RFC 6455 (client
 *          handshake, masked text frames, fragmentation) on a plain socket.
 *
 * The parser only understands what CDP actually emits: UTF-8 JSON objects.
 * It never interprets the payload; that keeps the connector a transparent
 * pipe so new CDP domains work without changes here.
 *
 * Concurrency: a single mutex guards the socket/fds and the id counter. A
 * background pump thread (started by the view) is the only reader, so the
 * receiver state below is single-reader and needs no lock.
 */
#include "mc_internal.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <errno.h>
#include <time.h>

/* ------------------------------------------------------------------ */
/* platform socket layer                                               */
/* ------------------------------------------------------------------ */

#if defined(_WIN32)
  #define WIN32_LEAN_AND_MEAN
  #include <winsock2.h>
  #include <ws2tcpip.h>
  typedef SOCKET mc_sock_t;
  #define MC_SOCK_INVALID (INVALID_SOCKET)
  typedef int mc_socklen_t;
#else
  #include <unistd.h>
  #include <sys/types.h>
  #include <sys/socket.h>
  #include <netinet/in.h>
  #include <netinet/tcp.h>
  #include <arpa/inet.h>
  #include <fcntl.h>
  typedef int mc_sock_t;
  #define MC_SOCK_INVALID (-1)
  typedef socklen_t mc_socklen_t;
#endif

/* Cross-platform read/write on either a socket or a raw fd. For the pipe
 * transport we use plain read()/write() on the inherited fds; for WS we
 * use the socket layer. We unify with small shims. */
static int mc_read_fd(int fd, void *buf, size_t n)
{
#if defined(_WIN32)
    return (int)recv((SOCKET)fd, (char *)buf, (int)n, 0);
#else
    ssize_t r = read(fd, buf, n);
    return r < 0 ? -1 : (int)r;
#endif
}

static int mc_write_fd(int fd, const void *buf, size_t n)
{
    size_t off = 0;
    const char *p = (const char *)buf;
    while (off < n) {
#if defined(_WIN32)
        int w = (int)send((SOCKET)fd, p + off, (int)(n - off), 0);
#else
        ssize_t w = write(fd, p + off, n - off);
#endif
        if (w <= 0) {
            if (w < 0 && (errno == EINTR)) continue;
            return -1;
        }
        off += (size_t)w;
    }
    return 0;
}

static uint64_t mc_now_ms(void)
{
    struct timespec ts;
#if defined(CLOCK_MONOTONIC)
    clock_gettime(CLOCK_MONOTONIC, &ts);
#else
    clock_gettime(CLOCK_REALTIME, &ts);
#endif
    return (uint64_t)ts.tv_sec * 1000ull + (uint64_t)ts.tv_nsec / 1000000ull;
}

/* ------------------------------------------------------------------ */
/* buffer                                                              */
/* ------------------------------------------------------------------ */

void mc_buf_init(mc_buf_t *b) { b->data = NULL; b->len = 0; b->cap = 0; }

void mc_buf_free(mc_buf_t *b)
{
    free(b->data);
    mc_buf_init(b);
}

int mc_buf_reserve(mc_buf_t *b, size_t extra)
{
    if (b->len + extra + 1 <= b->cap) return 0;
    size_t need = b->len + extra + 1;
    size_t ncap = b->cap ? b->cap : 512;
    while (ncap < need) ncap *= 2;
    char *nd = (char *)realloc(b->data, ncap);
    if (!nd) return -1;
    b->data = nd;
    b->cap = ncap;
    return 0;
}

int mc_buf_append(mc_buf_t *b, const void *p, size_t n)
{
    if (mc_buf_reserve(b, n) != 0) return -1;
    memcpy(b->data + b->len, p, n);
    b->len += n;
    b->data[b->len] = '\0';
    return 0;
}

void mc_buf_reset(mc_buf_t *b) { b->len = 0; if (b->data) b->data[0] = '\0'; }

/* ------------------------------------------------------------------ */
/* JSON helpers                                                        */
/* ------------------------------------------------------------------ */

/* Skip a JSON value starting at *p (which points at the value's first
 * char). Advances *p past the value. Handles nested objects/arrays and
 * strings with escapes. Returns 0 on success. */
static int json_skip_value(const char **p)
{
    const char *s = *p;
    while (*s == ' ' || *s == '\t' || *s == '\n' || *s == '\r') s++;
    if (*s == '"') {
        s++;
        while (*s && *s != '"') {
            if (*s == '\\' && s[1]) s += 2; else s++;
        }
        if (*s == '"') s++;
        *p = s;
        return 0;
    }
    if (*s == '{' || *s == '[') {
        char open = *s, close = (open == '{') ? '}' : ']';
        int depth = 0;
        while (*s) {
            if (*s == '"') {                 /* skip embedded string */
                s++;
                while (*s && *s != '"') { if (*s == '\\' && s[1]) s += 2; else s++; }
                if (!*s) break;
                s++;
                continue;
            }
            if (*s == open) depth++;
            else if (*s == close) { depth--; if (depth == 0) { s++; break; } }
            s++;
        }
        *p = s;
        return 0;
    }
    /* scalar: number / true / false / null */
    while (*s && *s != ',' && *s != '}' && *s != ']' &&
           *s != ' ' && *s != '\n' && *s != '\r' && *s != '\t') s++;
    *p = s;
    return 0;
}

/* Locate `"key"` followed by ':' and return a pointer just past the colon,
 * or NULL if absent. Searches the whole object (not just top level), which
 * is fine for the flat replies we consume. */
static const char *json_find_key(const char *json, const char *key)
{
    size_t klen = strlen(key);
    const char *s = json;
    while ((s = strchr(s, '"')) != NULL) {
        s++;
        if ((size_t)(strchr(s, '"') ? (size_t)(strchr(s, '"') - s) : 0) == klen
            && strncmp(s, key, klen) == 0) {
            const char *after = s + klen;
            if (*after == '"') {
                after++;
                while (*after == ' ' || *after == '\t') after++;
                if (*after == ':') {
                    after++;
                    while (*after == ' ' || *after == '\t' ||
                           *after == '\n' || *after == '\r') after++;
                    return after;
                }
            }
        }
    }
    return NULL;
}

bool mc_json_find_int(const char *json, const char *key, long *out)
{
    const char *v = json_find_key(json, key);
    if (!v) return false;
    char *end = NULL;
    long n = strtol(v, &end, 10);
    if (end == v) return false;
    *out = n;
    return true;
}

static int hexval(int c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool mc_json_find_string(const char *json, const char *key,
                         char *out, size_t cap)
{
    const char *v = json_find_key(json, key);
    if (!v || *v != '"') return false;
    v++;
    size_t o = 0;
    while (*v && *v != '"' && o + 1 < cap) {
        if (*v == '\\' && v[1]) {
            v++;
            switch (*v) {
                case 'n': out[o++] = '\n'; break;
                case 't': out[o++] = '\t'; break;
                case 'r': out[o++] = '\r'; break;
                case 'b': out[o++] = '\b'; break;
                case 'f': out[o++] = '\f'; break;
                case 'u': {
                    if (hexval(v[1]) >= 0 && hexval(v[2]) >= 0 &&
                        hexval(v[3]) >= 0 && hexval(v[4]) >= 0) {
                        unsigned cp = (unsigned)hexval(v[1]) << 12 |
                                      (unsigned)hexval(v[2]) << 8  |
                                      (unsigned)hexval(v[3]) << 4  |
                                      (unsigned)hexval(v[4]);
                        v += 4;
                        /* encode UTF-8 */
                        if (cp < 0x80) {
                            if (o + 1 >= cap) break;
                            out[o++] = (char)cp;
                        } else if (cp < 0x800) {
                            if (o + 2 >= cap) break;
                            out[o++] = (char)(0xC0 | (cp >> 6));
                            out[o++] = (char)(0x80 | (cp & 0x3F));
                        } else {
                            if (o + 3 >= cap) break;
                            out[o++] = (char)(0xE0 | (cp >> 12));
                            out[o++] = (char)(0x80 | ((cp >> 6) & 0x3F));
                            out[o++] = (char)(0x80 | (cp & 0x3F));
                        }
                    }
                    break;
                }
                default: out[o++] = *v; break;
            }
            v++;
        } else {
            out[o++] = *v++;
        }
    }
    out[o] = '\0';
    return true;
}

/* ------------------------------------------------------------------ */
/* transport                                                           */
/* ------------------------------------------------------------------ */

/* WebSocket opcode + frame state for the ws receiver. */
typedef struct {
    int      fin;
    int      opcode;
    uint64_t payload_len;
} mc_ws_frame_t;

struct mc_transport {
    McXportKind  kind;
    int          read_fd;    /* pipe: fd 3 / ws: socket                 */
    int          write_fd;   /* pipe: fd 4 / ws: same socket            */
    bool         close_fds;  /* do we own and must close them?          */

    /* ws send: client frames must be masked with a per-frame key. */
    bool         ws_done_handshake;

    /* pipe receiver state: accumulating length prefix + payload. */
    mc_buf_t     pipe_lenbuf;
    uint32_t     pipe_msglen;
    bool         pipe_have_len;

    /* ws receiver state: accumulating a (possibly fragmented) message. */
    mc_buf_t     ws_msg;
    bool         ws_in_msg;
    int          ws_frag_opcode;

    /* reusable scratch for one frame's payload while decoding. */
    mc_buf_t     frame;
};

/* ---- pipe ---- */

mc_transport_t *mc_xport_open_pipe(int read_fd, int write_fd)
{
    mc_transport_t *x = (mc_transport_t *)calloc(1, sizeof *x);
    if (!x) return NULL;
    x->kind = MC_XP_PIPE;
    x->read_fd = read_fd;
    x->write_fd = write_fd;
    x->close_fds = false;      /* caller spawned Chromium and owns the fds */
    mc_buf_init(&x->pipe_lenbuf);
    mc_buf_init(&x->frame);
    return x;
}

/* ---- ws ---- */

/* Minimal SHA-1 (for the WebSocket handshake only, not security). */
static void ws_sha1(const uint8_t *msg, size_t len, uint8_t out[20])
{
    uint32_t h[5] = { 0x67452301u, 0xEFCDAB89u, 0x98BADCFEu,
                      0x10325476u, 0xC3D2E1F0u };
    uint64_t total_bits = (uint64_t)len * 8ull;
    size_t new_len = ((len + 9 + 63) / 64) * 64;
    uint8_t *buf = (uint8_t *)calloc(new_len, 1);
    if (!buf) { memset(out, 0, 20); return; }
    memcpy(buf, msg, len);
    buf[len] = 0x80;
    for (int i = 0; i < 8; i++)
        buf[new_len - 1 - i] = (uint8_t)(total_bits >> (8 * i));
    static const uint32_t K[4] = { 0x5A827999u, 0x6ED9EBA1u,
                                   0x8F1BBCDCu, 0xCA62C1D6u };
    for (size_t off = 0; off < new_len; off += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; i++) {
            w[i] = ((uint32_t)buf[off + i*4] << 24) |
                   ((uint32_t)buf[off + i*4 + 1] << 16) |
                   ((uint32_t)buf[off + i*4 + 2] << 8) |
                   ((uint32_t)buf[off + i*4 + 3]);
        }
        for (int i = 16; i < 80; i++) {
            uint32_t v = w[i-3] ^ w[i-8] ^ w[i-14] ^ w[i-16];
            w[i] = (v << 1) | (v >> 31);
        }
        uint32_t a=h[0],b=h[1],c=h[2],d=h[3],e=h[4];
        for (int i = 0; i < 80; i++) {
            uint32_t f, k, t;
            if (i < 20)      { f = (b & c) | ((~b) & d);      k = K[0]; }
            else if (i < 40) { f = b ^ c ^ d;                k = K[1]; }
            else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = K[2]; }
            else             { f = b ^ c ^ d;                k = K[3]; }
            t = ((a << 5) | (a >> 27)) + f + e + k + w[i];
            e = d; d = c; c = (b << 30) | (b >> 2); b = a; a = t;
        }
        h[0]+=a; h[1]+=b; h[2]+=c; h[3]+=d; h[4]+=e;
    }
    free(buf);
    for (int i = 0; i < 5; i++) {
        out[i*4]   = (uint8_t)(h[i] >> 24);
        out[i*4+1] = (uint8_t)(h[i] >> 16);
        out[i*4+2] = (uint8_t)(h[i] >> 8);
        out[i*4+3] = (uint8_t)h[i];
    }
}

static void ws_base64(const uint8_t *in, size_t inlen, char *out, size_t cap)
{
    static const char *T =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t o = 0;
    for (size_t i = 0; i < inlen; i += 3) {
        uint32_t v = (uint32_t)in[i] << 16;
        if (i + 1 < inlen) v |= (uint32_t)in[i+1] << 8;
        if (i + 2 < inlen) v |= (uint32_t)in[i+2];
        if (o + 4 < cap) {
            out[o++] = T[(v >> 18) & 63];
            out[o++] = T[(v >> 12) & 63];
            out[o++] = (i + 1 < inlen) ? T[(v >> 6) & 63] : '=';
            out[o++] = (i + 2 < inlen) ? T[v & 63] : '=';
        }
    }
    out[o] = '\0';
}

static int ws_send_all(mc_sock_t s, const void *buf, size_t n)
{
    size_t off = 0;
    const char *p = (const char *)buf;
    while (off < n) {
        int w = (int)send(s, p + off, (int)(n - off), 0);
        if (w <= 0) {
            if (w < 0 && errno == EINTR) continue;
            return -1;
        }
        off += (size_t)w;
    }
    return 0;
}

static int ws_recv_all(mc_sock_t s, void *buf, size_t n)
{
    size_t off = 0;
    char *p = (char *)buf;
    while (off < n) {
        int r = (int)recv(s, p + off, (int)(n - off), 0);
        if (r <= 0) {
            if (r < 0 && errno == EINTR) continue;
            return -1;
        }
        off += (size_t)r;
    }
    return 0;
}

mc_transport_t *mc_xport_open_ws(uint16_t port, const char *target_path)
{
    if (!target_path) target_path = "/devtools/browser";
    mc_sock_t s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == MC_SOCK_INVALID) return NULL;
    struct sockaddr_in sa;
    memset(&sa, 0, sizeof sa);
    sa.sin_family = AF_INET;
    sa.sin_port = htons(port);
    sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(s, (struct sockaddr *)&sa, sizeof sa) != 0) {
#if defined(_WIN32)
        closesocket(s);
#else
        close(s);
#endif
        return NULL;
    }

    /* Build the handshake. Key is arbitrary for our purpose. */
    uint8_t raw[16];
    for (int i = 0; i < 16; i++) raw[i] = (uint8_t)(rand() & 0xFF);
    char key_b64[32];
    ws_base64(raw, 16, key_b64, sizeof key_b64);
    char req[1024];
    int rl = snprintf(req, sizeof req,
        "GET %s HTTP/1.1\r\n"
        "Host: 127.0.0.1:%u\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: %s\r\n"
        "Sec-WebSocket-Version: 13\r\n"
        "\r\n",
        target_path, (unsigned)port, key_b64);
    if (rl <= 0 || rl >= (int)sizeof req || ws_send_all(s, req, (size_t)rl) != 0) {
#if defined(_WIN32)
        closesocket(s);
#else
        close(s);
#endif
        return NULL;
    }

    /* Read until we see the blank line that ends the handshake headers. */
    char hdr[2048];
    size_t hb = 0;
    while (hb < sizeof hdr - 1) {
        char c;
        if (ws_recv_all(s, &c, 1) != 0) {
#if defined(_WIN32)
            closesocket(s);
#else
            close(s);
#endif
            return NULL;
        }
        hdr[hb++] = c;
        if (hb >= 4 && hdr[hb-4] == '\r' && hdr[hb-3] == '\n' &&
            hdr[hb-2] == '\r' && hdr[hb-1] == '\n') break;
    }
    hdr[hb] = '\0';
    if (hb < 12 || strncmp(hdr, "HTTP/1.1 101", 12) != 0) {
#if defined(_WIN32)
        closesocket(s);
#else
        close(s);
#endif
        return NULL;
    }

    mc_transport_t *x = (mc_transport_t *)calloc(1, sizeof *x);
    if (!x) {
#if defined(_WIN32)
        closesocket(s);
#else
        close(s);
#endif
        return NULL;
    }
    x->kind = MC_XP_WS;
    x->read_fd = (int)s;
    x->write_fd = (int)s;
    x->close_fds = true;
    x->ws_done_handshake = true;
    mc_buf_init(&x->ws_msg);
    mc_buf_init(&x->frame);
    return x;
}

void mc_xport_close(mc_transport_t *x)
{
    if (!x) return;
    if (x->close_fds && x->read_fd >= 0) {
#if defined(_WIN32)
        closesocket((SOCKET)x->read_fd);
        if (x->kind == MC_XP_WS && x->write_fd != x->read_fd)
            closesocket((SOCKET)x->write_fd);
#else
        close(x->read_fd);
        if (x->write_fd != x->read_fd) close(x->write_fd);
#endif
    }
    mc_buf_free(&x->pipe_lenbuf);
    mc_buf_free(&x->ws_msg);
    mc_buf_free(&x->frame);
    free(x);
}

/* ---- ws send (client -> server frames are masked) ---- */

static int ws_send_text(mc_transport_t *x, const char *json, size_t len)
{
    mc_sock_t s = (mc_sock_t)x->read_fd;
    uint8_t hdr[14];
    size_t hl = 0;
    hdr[hl++] = 0x81;                       /* FIN + text opcode */
    if (len < 126) {
        hdr[hl++] = (uint8_t)(0x80 | len);  /* MASK bit set */
    } else if (len <= 0xFFFF) {
        hdr[hl++] = (uint8_t)(0x80 | 126);
        hdr[hl++] = (uint8_t)(len >> 8);
        hdr[hl++] = (uint8_t)(len & 0xFF);
    } else {
        hdr[hl++] = (uint8_t)(0x80 | 127);
        for (int i = 7; i >= 0; i--) hdr[hl++] = (uint8_t)(len >> (8*i));
    }
    uint8_t mask[4];
    for (int i = 0; i < 4; i++) mask[i] = (uint8_t)(rand() & 0xFF);
    memcpy(hdr + hl, mask, 4);
    hl += 4;

    /* Masked payload into a scratch. For big payloads we could stream; CDP
     * commands are small, so a stack/heap buffer is fine. */
    uint8_t *masked = (uint8_t *)malloc(len);
    if (!masked) return -1;
    for (size_t i = 0; i < len; i++) masked[i] = (uint8_t)json[i] ^ mask[i & 3];
    if (ws_send_all(s, hdr, hl) != 0 ||
        ws_send_all(s, masked, len) != 0) {
        free(masked);
        return -1;
    }
    free(masked);
    return 0;
}

int mc_xport_send(mc_transport_t *x, const char *json, size_t len)
{
    if (!x || !json) return -1;
    if (x->kind == MC_XP_WS) return ws_send_text(x, json, len);

    /* pipe: 4-byte LE length prefix then payload, on write_fd. */
    uint8_t pre[4];
    pre[0] = (uint8_t)(len & 0xFF);
    pre[1] = (uint8_t)((len >> 8) & 0xFF);
    pre[2] = (uint8_t)((len >> 16) & 0xFF);
    pre[3] = (uint8_t)((len >> 24) & 0xFF);
    if (mc_write_fd(x->write_fd, pre, 4) != 0) return -1;
    return mc_write_fd(x->write_fd, json, len);
}

/* ---- ws receive: read raw bytes off the socket into `raw`, return count ---- */

static int ws_read_raw(mc_transport_t *x, uint8_t *buf, size_t cap)
{
    mc_sock_t s = (mc_sock_t)x->read_fd;
    int r = (int)recv(s, (char *)buf, (int)cap, 0);
    return r;
}

/*
 * Decode WebSocket frames from `raw[0..n)` producing complete messages in
 * `out`. Handles fragmentation across reads (continuation frames) and
 * interleave-safe because CDP is request/response over one connection.
 * Returns number of complete messages appended, or -1 on protocol error.
 */
static int ws_decode(mc_transport_t *x, const uint8_t *raw, size_t n,
                     mc_buf_t *out)
{
    size_t i = 0;
    int completed = 0;
    while (i < n) {
        if (n - i < 2) break;
        uint8_t b0 = raw[i++];
        uint8_t b1 = raw[i++];
        int fin = (b0 & 0x80) ? 1 : 0;
        int opcode = b0 & 0x0F;
        int masked = (b1 & 0x80) ? 1 : 0;
        uint64_t plen = b1 & 0x7F;
        if (plen == 126) {
            if (n - i < 2) break;
            plen = ((uint64_t)raw[i] << 8) | raw[i+1];
            i += 2;
        } else if (plen == 127) {
            if (n - i < 8) break;
            plen = 0;
            for (int k = 0; k < 8; k++) plen = (plen << 8) | raw[i++];
        }
        uint8_t mask[4] = {0,0,0,0};
        if (masked) {
            if (n - i < 4) break;
            memcpy(mask, raw + i, 4);
            i += 4;
        }
        if (n - i < plen) {
            /* Not enough payload yet; in a single-recv slice this can happen
             * for large replies. Signal incomplete; caller re-polls. */
            break;
        }
        /* server -> client frames are unmasked in practice, but honor mask */
        for (uint64_t k = 0; k < plen; k++) {
            uint8_t c = raw[i + k];
            if (masked) c ^= mask[k & 3];
            mc_buf_append(&x->ws_msg, &c, 1);
        }
        i += (size_t)plen;

        if (opcode == 0x9) {                 /* ping -> we could pong; skip */
            continue;
        }
        if (opcode == 0x8) {                 /* close */
            return -1;
        }
        if (opcode >= 0x1 && opcode <= 0x2) x->ws_frag_opcode = opcode;
        if (fin) {
            mc_buf_append(out, x->ws_msg.data ? x->ws_msg.data : "",
                          x->ws_msg.len);
            mc_buf_append(out, "\n", 1);     /* message delimiter */
            mc_buf_reset(&x->ws_msg);
            x->ws_in_msg = false;
            completed++;
        } else {
            x->ws_in_msg = true;
        }
    }
    return completed;
}

int mc_xport_poll(mc_transport_t *x, mc_buf_t *out, uint32_t timeout_ms)
{
    if (!x || !out) return -1;
    uint64_t deadline = mc_now_ms() + timeout_ms;
    int completed = 0;

    for (;;) {
        uint64_t now = mc_now_ms();
        if (now >= deadline && completed > 0) break;
        if (now >= deadline) break;

        if (x->kind == MC_XP_WS) {
            uint8_t raw[8192];
            /* For simplicity, poll socket readability via a blocking recv
             * with the socket kept in blocking mode; the deadline is enforced
             * by the outer loop. To avoid blocking forever we rely on
             * completed>0 to break early; otherwise we do one recv. */
            int r = ws_read_raw(x, raw, sizeof raw);
            if (r <= 0) return -1;
            int c = ws_decode(x, raw, (size_t)r, out);
            if (c < 0) return -1;
            completed += c;
            if (completed > 0) break;
            continue;
        }

        /* pipe */
        if (!x->pipe_have_len) {
            /* read until we have 4 bytes of length prefix */
            while (x->pipe_lenbuf.len < 4) {
                uint8_t tmp[4];
                size_t need = 4 - x->pipe_lenbuf.len;
                int r = mc_read_fd(x->read_fd, tmp, need);
                if (r <= 0) return -1;
                mc_buf_append(&x->pipe_lenbuf, tmp, (size_t)r);
            }
            const uint8_t *lb = (const uint8_t *)x->pipe_lenbuf.data;
            x->pipe_msglen = (uint32_t)lb[0] | ((uint32_t)lb[1] << 8) |
                             ((uint32_t)lb[2] << 16) | ((uint32_t)lb[3] << 24);
            x->pipe_have_len = true;
            mc_buf_reset(&x->pipe_lenbuf);
        }
        /* read the payload */
        mc_buf_reset(&x->frame);
        uint32_t got = 0;
        while (got < x->pipe_msglen) {
            uint8_t tmp[8192];
            size_t want = x->pipe_msglen - got;
            if (want > sizeof tmp) want = sizeof tmp;
            int r = mc_read_fd(x->read_fd, tmp, want);
            if (r <= 0) return -1;
            mc_buf_append(&x->frame, tmp, (size_t)r);
            got += (uint32_t)r;
        }
        mc_buf_append(out, x->frame.data ? x->frame.data : "", x->frame.len);
        mc_buf_append(out, "\n", 1);
        x->pipe_have_len = false;
        completed++;
        break;
    }
    return completed;
}