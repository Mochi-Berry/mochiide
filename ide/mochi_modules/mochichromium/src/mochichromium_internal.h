#ifndef MB_MOCHICHROMIUM_CDP_INTERNAL_H
#define MB_MOCHICHROMIUM_CDP_INTERNAL_H
/*
 * mochichromium_internal.h — shared internals for the mochichromium_cdp core.
 *
 * Not installed as a public header; this is the seam between the platform /
 * primitive layer (mochichromium_cdp_base.c) and the WebSocket + CDP layer
 * (mochichromium_cdp_ws.c). Keeping it separate lets each translation unit stay
 * small and lets the primitives be reused (or dead-stripped) independently.
 */
#include "mochichromium_cdp.h"

#include <stdint.h>

#ifdef _WIN32
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  include <winsock2.h>
#  include <ws2tcpip.h>
typedef int mcr_socklen_t;
#else
#  include <arpa/inet.h>
#  include <errno.h>
#  include <fcntl.h>
#  include <netdb.h>
#  include <netinet/in.h>
#  include <netinet/tcp.h>
#  include <sys/socket.h>
#  include <sys/time.h>
#  include <unistd.h>
typedef int SOCKET;
#  define INVALID_SOCKET (-1)
#  define SOCKET_ERROR (-1)
#  define closesocket close
typedef socklen_t mcr_socklen_t;
#endif

/* ---- growable byte buffer ------------------------------------------- */

typedef struct {
    uint8_t *data;
    size_t len;
    size_t cap;
} McrBuf;

void mcr_buf_init(McrBuf *b);
void mcr_buf_free(McrBuf *b);
int mcr_buf_reserve(McrBuf *b, size_t extra);
int mcr_buf_append(McrBuf *b, const void *src, size_t n);

/* ---- sockets -------------------------------------------------------- */

int mcr_socket_init(void);
int mcr_tcp_connect(const char *host, int port);
void mcr_tcp_close(int fd);
int mcr_send_all(int fd, const char *buf, size_t len);
int mcr_recv_some(int fd, char *buf, size_t cap);
int mcr_wait_readable(int fd, int timeout_ms);

/* ---- primitives ----------------------------------------------------- */

void mcr_sha1(const uint8_t *msg, size_t len, uint8_t out[20]);
char *mcr_base64(const uint8_t *data, size_t len);

/* ---- message classification (mochichromium_cdp_ws.c) -------------------- */

/* Tag a CDP message as an event ("method") vs a command response ("id")
 * without a full JSON parse. Declared here so the unit tests can exercise it. */
int memmem_like_is_event(const char *json, size_t len);

/* ---- session (lives in mochichromium_cdp_ws.c) -------------------------- */

struct McrSession {
    int fd;              /* TCP socket to the browser                    */
    McrBuf in;           /* accumulated inbound bytes (frames)           */
    McrBuf frame;        /* current fragmented text message being built  */
    int next_id;         /* monotonic CDP command id                     */
    int open;            /* 1 while the WebSocket is up                  */
};

#endif /* MB_MOCHICHROMIUM_CDP_INTERNAL_H */