/*
 * mochichromium_base.c — platform + primitive layer for the mochichromium core.
 *
 * Pure C99, no engine dependency. Provides the four things the CDP connector
 * needs and nothing else:
 *
 *   1. a minimal BSD/Winsock socket wrapper (connect / send / recv / close),
 *   2. SHA-1 (FIPS 180-1) for the RFC 6455 WebSocket handshake,
 *   3. base64 encode for the Sec-WebSocket-Key / digest,
 *   4. a growable byte buffer with explicit ownership (malloc/free — the
 *      engine's GC is never touched from this layer).
 *
 * Kept free of mochiberry headers so it can be unit-tested standalone and, on
 * a "sunat compile" build, dead-stripped by the linker when unused.
 */
#include "mochichromium_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ------------------------------------------------------------------ */
/* socket layer                                                        */
/* ------------------------------------------------------------------ */

#ifdef _WIN32
static int mcr_wsa_once(void)
{
    static int ready = 0;
    WSADATA wsa;
    if (ready)
        return 0;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
        return -1;
    ready = 1;
    return 0;
}
#endif

int mcr_socket_init(void)
{
#ifdef _WIN32
    return mcr_wsa_once();
#else
    return 0;
#endif
}

int mcr_tcp_connect(const char *host, int port)
{
    char portbuf[16];
    struct addrinfo hints;
    struct addrinfo *res = NULL;
    struct addrinfo *ai;
    SOCKET s = INVALID_SOCKET;

    if (mcr_socket_init() != 0)
        return -1;

    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    snprintf(portbuf, sizeof(portbuf), "%d", port);

    if (getaddrinfo(host, portbuf, &hints, &res) != 0 || !res)
        return -1;

    for (ai = res; ai; ai = ai->ai_next) {
        s = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == INVALID_SOCKET)
            continue;
        if (connect(s, ai->ai_addr, (int)ai->ai_addrlen) == 0)
            break;
        closesocket(s);
        s = INVALID_SOCKET;
    }
    freeaddrinfo(res);

    if (s == INVALID_SOCKET)
        return -1;

    /* Disable Nagle: CDP is request/response, tiny frames, latency-bound. */
    {
        int one = 1;
        setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char *)&one, sizeof(one));
    }
    return (int)s;
}

void mcr_tcp_close(int fd)
{
    if (fd >= 0) {
#ifdef _WIN32
        closesocket((SOCKET)fd);
#else
        close(fd);
#endif
    }
}

int mcr_send_all(int fd, const char *buf, size_t len)
{
    size_t sent = 0;
    while (sent < len) {
        int n = send((SOCKET)fd, buf + sent, (int)(len - sent), 0);
        if (n <= 0)
            return -1;
        sent += (size_t)n;
    }
    return 0;
}

int mcr_recv_some(int fd, char *buf, size_t cap)
{
    int n = recv((SOCKET)fd, buf, (int)cap, 0);
    return n; /* >0 data, 0 clean close, <0 error/WOULDBLOCK */
}

/* Wait until fd is readable or timeout_ms elapses. Returns 1 readable,
 * 0 timeout, -1 error. */
int mcr_wait_readable(int fd, int timeout_ms)
{
    fd_set rfds;
    struct timeval tv;
    int rc;

    FD_ZERO(&rfds);
#ifdef _WIN32
    FD_SET((SOCKET)fd, &rfds);
#else
    FD_SET(fd, &rfds);
#endif
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;

#ifdef _WIN32
    rc = select((int)(SOCKET)fd + 1, &rfds, NULL, NULL, &tv);
#else
    rc = select(fd + 1, &rfds, NULL, NULL, &tv);
#endif
    if (rc < 0)
        return -1;
    return rc == 0 ? 0 : 1;
}

/* ------------------------------------------------------------------ */
/* SHA-1                                                               */
/* ------------------------------------------------------------------ */

/* Standard SHA-1. Exposed only for the WS handshake digest; not a general
 * crypto primitive (mochicrypto owns that surface). */
void mcr_sha1(const uint8_t *msg, size_t len, uint8_t out[20])
{
    uint32_t h[5] = { 0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u };
    size_t total = ((len + 9 + 63) / 64) * 64;
    uint8_t *buf = (uint8_t *)calloc(total ? total : 64, 1);
    size_t i, off;
    uint32_t w[80];

    if (!buf)
        return;
    memcpy(buf, msg, len);
    buf[len] = 0x80;
    {
        uint64_t bits = (uint64_t)len * 8ull;
        for (i = 0; i < 8; i++)
            buf[total - 1 - i] = (uint8_t)(bits >> (8 * i));
    }

    for (off = 0; off < total; off += 64) {
        uint32_t a, b, c, d, e, f, k, t;
        int j;
        for (j = 0; j < 16; j++)
            w[j] = ((uint32_t)buf[off + j * 4] << 24) |
                   ((uint32_t)buf[off + j * 4 + 1] << 16) |
                   ((uint32_t)buf[off + j * 4 + 2] << 8) |
                   ((uint32_t)buf[off + j * 4 + 3]);
        for (j = 16; j < 80; j++) {
            uint32_t v = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
            w[j] = (v << 1) | (v >> 31);
        }
        a = h[0]; b = h[1]; c = h[2]; d = h[3]; e = h[4];
        for (j = 0; j < 80; j++) {
            if (j < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999u; }
            else if (j < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1u; }
            else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCu; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6u; }
            t = ((a << 5) | (a >> 27)) + f + e + k + w[j];
            e = d; d = c; c = (b << 30) | (b >> 2); b = a; a = t;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    free(buf);

    for (i = 0; i < 5; i++) {
        out[i * 4] = (uint8_t)(h[i] >> 24);
        out[i * 4 + 1] = (uint8_t)(h[i] >> 16);
        out[i * 4 + 2] = (uint8_t)(h[i] >> 8);
        out[i * 4 + 3] = (uint8_t)h[i];
    }
}

/* ------------------------------------------------------------------ */
/* base64                                                              */
/* ------------------------------------------------------------------ */

static const char b64tab[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

char *mcr_base64(const uint8_t *data, size_t len)
{
    size_t olen = 4 * ((len + 2) / 3);
    char *out = (char *)malloc(olen + 1);
    size_t i, j;
    if (!out)
        return NULL;
    for (i = 0, j = 0; i < len;) {
        uint32_t oct = (uint32_t)data[i++] << 16;
        if (i < len) oct |= (uint32_t)data[i++] << 8;
        if (i < len) oct |= (uint32_t)data[i++];
        out[j++] = b64tab[(oct >> 18) & 0x3F];
        out[j++] = b64tab[(oct >> 12) & 0x3F];
        out[j++] = b64tab[(oct >> 6) & 0x3F];
        out[j++] = b64tab[oct & 0x3F];
    }
    /* pad */
    if (len % 3 == 1) { out[olen - 2] = '='; out[olen - 1] = '='; }
    else if (len % 3 == 2) { out[olen - 1] = '='; }
    out[olen] = '\0';
    return out;
}

/* ------------------------------------------------------------------ */
/* growable buffer                                                     */
/* ------------------------------------------------------------------ */

void mcr_buf_init(McrBuf *b)
{
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

void mcr_buf_free(McrBuf *b)
{
    free(b->data);
    b->data = NULL;
    b->len = 0;
    b->cap = 0;
}

int mcr_buf_reserve(McrBuf *b, size_t extra)
{
    if (b->len + extra + 1 <= b->cap)
        return 0;
    {
        size_t need = b->len + extra + 1;
        size_t cap = b->cap ? b->cap : 4096;
        uint8_t *p;
        while (cap < need) cap *= 2;
        p = (uint8_t *)realloc(b->data, cap);
        if (!p)
            return -1;
        b->data = p;
        b->cap = cap;
    }
    return 0;
}

int mcr_buf_append(McrBuf *b, const void *src, size_t n)
{
    if (mcr_buf_reserve(b, n) != 0)
        return -1;
    memcpy(b->data + b->len, src, n);
    b->len += n;
    b->data[b->len] = 0;
    return 0;
}