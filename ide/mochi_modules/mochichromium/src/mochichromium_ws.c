/*
 * mochichromium_ws.c — RFC 6455 WebSocket + Chrome DevTools Protocol layer.
 *
 * Sits on top of mochichromium_base.c (sockets, SHA-1, base64, buffer) and
 * turns a raw TCP socket into a single-target CDP session:
 *
 *   mcr_connect()  parses ws://host:port/path, opens TCP, performs the HTTP
 *                  Upgrade handshake (Sec-WebSocket-Key / Sec-WebSocket-Accept
 *                  digest), leaving the socket speaking WebSocket frames.
 *   mcr_send()     emits one unmasked text frame carrying a CDP JSON command.
 *   mcr_recv()     assembles inbound frames (handling fragmentation and
 *                  control frames) into one complete CDP message.
 *
 * A CDP "message" is either a command response — {"id":N,"result":{...}} or
 * {"id":N,"error":{...}} — or a domain event — {"method":"...","params":{...}}.
 * This layer does not interpret the JSON; it only guarantees the caller sees
 * whole messages, so the JS bindings can JSON.parse them directly.
 */
#include "mochichromium_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* RFC 6455 opcodes */
#define WS_OP_CONT  0x0
#define WS_OP_TEXT  0x1
#define WS_OP_CLOSE 0x8
#define WS_OP_PING  0x9
#define WS_OP_PONG  0xA

/* ------------------------------------------------------------------ */
/* URL parsing: ws://host:port/path  (also tolerates http:// and wss) */
/* ------------------------------------------------------------------ */

typedef struct {
    char host[256];
    int port;
    char path[512];
    int is_tls; /* reported, not implemented: wss:// needs a TLS layer */
} WsUrl;

static int parse_ws_url(const char *url, WsUrl *u)
{
    const char *p, *slash, *colon;
    size_t n;

    memset(u, 0, sizeof(*u));
    if (!url)
        return -1;
    if (strncmp(url, "ws://", 5) == 0) {
        p = url + 5;
        u->port = 80;
    } else if (strncmp(url, "wss://", 6) == 0) {
        p = url + 6;
        u->port = 443;
        u->is_tls = 1;
    } else if (strncmp(url, "http://", 7) == 0) {
        p = url + 7;
        u->port = 80;
    } else {
        return -1;
    }

    slash = strchr(p, '/');
    colon = strchr(p, ':');
    n = (slash ? (size_t)(slash - p) : strlen(p));
    if (colon && (!slash || colon < slash)) {
        size_t hn = (size_t)(colon - p);
        if (hn == 0 || hn >= sizeof(u->host))
            return -1;
        memcpy(u->host, p, hn);
        u->port = atoi(colon + 1);
        if (u->port <= 0)
            return -1;
    } else {
        if (n == 0 || n >= sizeof(u->host))
            return -1;
        memcpy(u->host, p, n);
    }

    if (slash)
        snprintf(u->path, sizeof(u->path), "%s", slash);
    else
        snprintf(u->path, sizeof(u->path), "/");
    return 0;
}

/* ------------------------------------------------------------------ */
/* handshake                                                          */
/* ------------------------------------------------------------------ */

static void random_key(char out[25])
{
    uint8_t raw[16];
    unsigned seed = (unsigned)time(NULL);
    int i;
    char *b64;
    seed ^= (unsigned)(uintptr_t)out;
    srand(seed);
    for (i = 0; i < 16; i++)
        raw[i] = (uint8_t)(rand() & 0xFF);
    b64 = mcr_base64(raw, 16);
    if (!b64) {
        snprintf(out, 25, "AAAAAAAAAAAAAAAAAAAAAA==");
        return;
    }
    snprintf(out, 25, "%.24s", b64);
    free(b64);
}

/* Compute Sec-WebSocket-Accept = base64(sha1(key + GUID)). */
static void accept_digest(const char *key, char out[64])
{
    static const char *guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    char cat[128];
    uint8_t sha[20];
    char *b64;
    snprintf(cat, sizeof(cat), "%s%s", key, guid);
    mcr_sha1((const uint8_t *)cat, strlen(cat), sha);
    b64 = mcr_base64(sha, 20);
    if (b64) {
        snprintf(out, 64, "%s", b64);
        free(b64);
    } else {
        out[0] = '\0';
    }
}

/* Read from the socket until the blank line that ends the HTTP upgrade
 * response headers. Returns 0 on success. */
static int read_http_headers(McrSession *s, McrBuf *hdr)
{
    for (;;) {
        char tmp[1024];
        int n, i;
        if (mcr_wait_readable(s->fd, 10000) != 1)
            return -1;
        n = mcr_recv_some(s->fd, tmp, sizeof(tmp));
        if (n <= 0)
            return -1;
        if (mcr_buf_append(hdr, tmp, (size_t)n) != 0)
            return -1;
        /* header terminator: CRLFCRLF (tolerate LFLF) */
        for (i = 0; i + 3 < (int)hdr->len; i++) {
            if ((hdr->data[i] == '\r' && hdr->data[i + 1] == '\n' &&
                 hdr->data[i + 2] == '\r' && hdr->data[i + 3] == '\n') ||
                (hdr->data[i] == '\n' && hdr->data[i + 1] == '\n')) {
                return 0;
            }
        }
    }
}

/* Case-insensitive header lookup inside a header block. */
static int find_header(const char *hdr, size_t len, const char *name,
                       char *val, size_t valcap)
{
    size_t nlen = strlen(name);
    const char *p = hdr;
    const char *end = hdr + len;
    while (p < end) {
        const char *eol = memchr(p, '\n', (size_t)(end - p));
        size_t linelen = eol ? (size_t)(eol - p) : (size_t)(end - p);
        if (linelen > nlen + 1 && p[nlen] == ':' &&
            strncasecmp(p, name, nlen) == 0) {
            const char *v = p + nlen + 1;
            const char *vend = p + linelen;
            size_t vlen;
            while (v < vend && (*v == ' ' || *v == '\t'))
                v++;
            while (vend > v && (vend[-1] == '\r' || vend[-1] == ' ' || vend[-1] == '\t'))
                vend--;
            vlen = (size_t)(vend - v);
            if (vlen >= valcap)
                vlen = valcap - 1;
            memcpy(val, v, vlen);
            val[vlen] = '\0';
            return 1;
        }
        if (!eol)
            break;
        p = eol + 1;
    }
    return 0;
}

McrSession *mcr_connect(const char *ws_url, const char **err)
{
    WsUrl u;
    McrSession *s;
    McrBuf hdr;
    char key[25];
    char expect[64];
    char got[128];
    char req[1024];
    int rc;
    const char *dummy;

    if (!err)
        err = &dummy;
    *err = NULL;

    if (parse_ws_url(ws_url, &u) != 0) {
        *err = "invalid ws:// url";
        return NULL;
    }
    if (u.is_tls) {
        /* A wss:// endpoint needs a TLS record layer that this core does not
         * ship; callers should use the browser's plain-HTTP CDP port. */
        *err = "wss:// not supported (use the browser's http CDP port)";
        return NULL;
    }

    rc = mcr_tcp_connect(u.host, u.port);
    if (rc < 0) {
        *err = "tcp connect failed (is the browser running with --remote-debugging-port?)";
        return NULL;
    }

    s = (McrSession *)calloc(1, sizeof(*s));
    if (!s) {
        mcr_tcp_close(rc);
        *err = "out of memory";
        return NULL;
    }
    s->fd = rc;
    s->next_id = 0;
    s->open = 1;
    mcr_buf_init(&s->in);
    mcr_buf_init(&s->frame);

    random_key(key);
    accept_digest(key, expect);

    snprintf(req, sizeof(req),
             "GET %s HTTP/1.1\r\n"
             "Host: %s:%d\r\n"
             "Upgrade: websocket\r\n"
             "Connection: Upgrade\r\n"
             "Sec-WebSocket-Key: %s\r\n"
             "Sec-WebSocket-Version: 13\r\n"
             "\r\n",
             u.path, u.host, u.port, key);

    if (mcr_send_all(s->fd, req, strlen(req)) != 0) {
        *err = "handshake write failed";
        mcr_close(s);
        return NULL;
    }

    mcr_buf_init(&hdr);
    if (read_http_headers(s, &hdr) != 0) {
        mcr_buf_free(&hdr);
        *err = "handshake read failed";
        mcr_close(s);
        return NULL;
    }

    /* Reject non-101 and verify the accept digest (prevents cross-protocol
     * confusion with a non-WebSocket HTTP server on the same port). */
    if (strncmp((const char *)hdr.data, "HTTP/1.1 101", 12) != 0 &&
        strncmp((const char *)hdr.data, "HTTP/1.0 101", 12) != 0) {
        mcr_buf_free(&hdr);
        *err = "server did not upgrade (101 expected)";
        mcr_close(s);
        return NULL;
    }
    if (!find_header((const char *)hdr.data, hdr.len, "Sec-WebSocket-Accept",
                     got, sizeof(got)) ||
        strcmp(got, expect) != 0) {
        mcr_buf_free(&hdr);
        *err = "bad Sec-WebSocket-Accept";
        mcr_close(s);
        return NULL;
    }
    mcr_buf_free(&hdr);
    return s;
}

void mcr_close(McrSession *s)
{
    if (!s)
        return;
    if (s->open && s->fd >= 0) {
        /* best-effort clean close frame; ignore errors */
        uint8_t f[6];
        f[0] = (uint8_t)(0x80 | WS_OP_CLOSE);
        f[1] = 0x00; /* empty payload, unmasked (client MAY mask; servers accept) */
        mcr_send_all(s->fd, (const char *)f, 2);
    }
    mcr_tcp_close(s->fd);
    s->fd = -1;
    s->open = 0;
    mcr_buf_free(&s->in);
    mcr_buf_free(&s->frame);
    free(s);
}

int mcr_is_open(const McrSession *s)
{
    return (s && s->open && s->fd >= 0) ? 1 : 0;
}

int mcr_next_id(McrSession *s)
{
    return s ? ++s->next_id : 0;
}

/* ------------------------------------------------------------------ */
/* frame io                                                           */
/* ------------------------------------------------------------------ */

/* Read exactly `n` bytes into out (blocking, bounded by wait_readable). */
static int read_exact(McrSession *s, uint8_t *out, size_t n)
{
    size_t got = 0;
    while (got < n) {
        int r;
        if (mcr_wait_readable(s->fd, 10000) != 1)
            return -1;
        r = mcr_recv_some(s->fd, (char *)out + got, n - got);
        if (r <= 0)
            return -1;
        got += (size_t)r;
    }
    return 0;
}

int mcr_send(McrSession *s, const char *json, size_t len)
{
    uint8_t hdr[10];
    size_t hlen = 0;

    if (!mcr_is_open(s))
        return -1;

    hdr[0] = (uint8_t)(0x80 | WS_OP_TEXT); /* FIN + text */
    if (len < 126) {
        hdr[1] = (uint8_t)len;
        hlen = 2;
    } else if (len <= 0xFFFF) {
        hdr[1] = 126;
        hdr[2] = (uint8_t)(len >> 8);
        hdr[3] = (uint8_t)(len & 0xFF);
        hlen = 4;
    } else {
        int i;
        hdr[1] = 127;
        for (i = 0; i < 8; i++)
            hdr[2 + i] = (uint8_t)((len >> (8 * (7 - i))) & 0xFF);
        hlen = 10;
    }

    if (mcr_send_all(s->fd, (const char *)hdr, hlen) != 0)
        return -1;
    if (len && mcr_send_all(s->fd, json, len) != 0)
        return -1;
    return 0;
}

/* Read one frame's payload into a caller buffer (grown as needed). */
static int read_frame(McrSession *s, int *opcode, int *fin, McrBuf *payload)
{
    uint8_t h[2];
    uint8_t ext[8];
    uint64_t plen;
    int masked;
    uint8_t mask[4];

    if (read_exact(s, h, 2) != 0)
        return -1;
    *fin = (h[0] & 0x80) ? 1 : 0;
    *opcode = h[0] & 0x0F;
    masked = (h[1] & 0x80) ? 1 : 0;
    plen = (uint64_t)(h[1] & 0x7F);

    if (plen == 126) {
        if (read_exact(s, ext, 2) != 0)
            return -1;
        plen = ((uint64_t)ext[0] << 8) | ext[1];
    } else if (plen == 127) {
        int i;
        if (read_exact(s, ext, 8) != 0)
            return -1;
        plen = 0;
        for (i = 0; i < 8; i++)
            plen = (plen << 8) | ext[i];
    }

    if (masked) {
        if (read_exact(s, mask, 4) != 0)
            return -1;
    }

    if (plen > 0) {
        uint8_t *buf = (uint8_t *)malloc((size_t)plen);
        size_t i;
        if (!buf)
            return -1;
        if (read_exact(s, buf, (size_t)plen) != 0) {
            free(buf);
            return -1;
        }
        if (masked) {
            for (i = 0; i < (size_t)plen; i++)
                buf[i] ^= mask[i % 4];
        }
        {
            int rc = mcr_buf_append(payload, buf, (size_t)plen);
            free(buf);
            if (rc != 0)
                return -1;
        }
    }
    return 0;
}

int mcr_recv(McrSession *s, McrMessage *out, int timeout_ms)
{
    int waited = 0;

    if (!mcr_is_open(s))
        return -1;
    memset(out, 0, sizeof(*out));

    for (;;) {
        int opcode, fin;
        /* Honour the caller's deadline, but never abandon a partially
         * assembled fragmented message mid-flight (that would desync the
         * frame stream). Only poll the socket with a short timeout. */
        if (s->frame.len == 0 && timeout_ms > 0 && waited >= timeout_ms)
            return 0;

        {
            int w = (timeout_ms > 0 && waited >= timeout_ms) ? 0 : 20;
            if (mcr_wait_readable(s->fd, w) != 1) {
                waited += 20;
                if (timeout_ms > 0 && waited >= timeout_ms && s->frame.len == 0)
                    return 0;
                continue;
            }
        }

        if (read_frame(s, &opcode, &fin, &s->frame) != 0) {
            s->open = 0;
            return -1;
        }

        if (opcode == WS_OP_TEXT || opcode == WS_OP_CONT) {
            if (fin) {
                /* complete message */
                out->json = (char *)malloc(s->frame.len + 1);
                if (!out->json)
                    return -1;
                memcpy(out->json, s->frame.data, s->frame.len);
                out->json[s->frame.len] = '\0';
                out->len = s->frame.len;
                out->is_event = memmem_like_is_event(out->json, out->len);
                s->frame.len = 0;
                if (s->frame.data)
                    s->frame.data[0] = 0;
                return 1;
            }
            /* continuation continues into the next frame */
        } else if (opcode == WS_OP_PING) {
            uint8_t pong[2] = { (uint8_t)(0x80 | WS_OP_PONG), 0x00 };
            mcr_send_all(s->fd, (const char *)pong, 2);
            s->frame.len = 0;
        } else if (opcode == WS_OP_PONG) {
            s->frame.len = 0;
        } else if (opcode == WS_OP_CLOSE) {
            s->open = 0;
            return -1;
        } else {
            /* unknown opcode: drop the payload */
            s->frame.len = 0;
        }
    }
}

/* A CDP event carries a top-level "method" member; a response carries "id".
 * Lightweight substring scan (no JSON parse) is enough to tag the message. */
int memmem_like_is_event(const char *json, size_t len)
{
    /* find first '"' ... match key up to ':' */
    size_t i = 0;
    while (i < len && json[i] != '"')
        i++;
    if (i >= len)
        return 0;
    i++;
    if (i + 6 <= len && strncmp(json + i, "method", 6) == 0)
        return 1;
    if (i + 2 <= len && strncmp(json + i, "id", 2) == 0)
        return 0;
    /* fall back: search the first 64 bytes */
    {
        size_t n = len < 64 ? len : 64;
        char head[65];
        if (n >= sizeof(head))
            n = sizeof(head) - 1;
        memcpy(head, json, n);
        head[n] = '\0';
        if (strstr(head, "\"method\""))
            return 1;
        if (strstr(head, "\"id\""))
            return 0;
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* one-shot HTTP (target discovery)                                    */
/* ------------------------------------------------------------------ */

char *mcr_http_get(const char *host, int port, const char *path, size_t *out_len)
{
    int fd;
    char req[512];
    McrBuf resp;
    McrBuf body;
    const char *bodyStart;
    char *result;
    size_t bodyLen;

    if (out_len)
        *out_len = 0;
    if (mcr_socket_init() != 0)
        return NULL;

    fd = mcr_tcp_connect(host, port);
    if (fd < 0)
        return NULL;

    snprintf(req, sizeof(req),
             "GET %s HTTP/1.1\r\nHost: %s:%d\r\nConnection: close\r\n\r\n",
             path && path[0] ? path : "/json/list", host, port);
    if (mcr_send_all(fd, req, strlen(req)) != 0) {
        mcr_tcp_close(fd);
        return NULL;
    }

    mcr_buf_init(&resp);
    for (;;) {
        char tmp[4096];
        int n;
        if (mcr_wait_readable(fd, 10000) != 1)
            break;
        n = mcr_recv_some(fd, tmp, sizeof(tmp));
        if (n <= 0)
            break;
        if (mcr_buf_append(&resp, tmp, (size_t)n) != 0)
            break;
    }
    mcr_tcp_close(fd);

    /* split headers from body */
    bodyStart = NULL;
    {
        size_t i;
        for (i = 0; i + 3 < resp.len; i++) {
            if (resp.data[i] == '\r' && resp.data[i + 1] == '\n' &&
                resp.data[i + 2] == '\r' && resp.data[i + 3] == '\n') {
                bodyStart = (const char *)resp.data + i + 4;
                break;
            }
        }
    }
    if (!bodyStart) {
        mcr_buf_free(&resp);
        return NULL;
    }
    bodyLen = resp.len - (size_t)(bodyStart - (const char *)resp.data);
    result = (char *)malloc(bodyLen + 1);
    if (!result) {
        mcr_buf_free(&resp);
        return NULL;
    }
    memcpy(result, bodyStart, bodyLen);
    result[bodyLen] = '\0';
    mcr_buf_free(&resp);
    (void)body;
    if (out_len)
        *out_len = bodyLen;
    return result;
}