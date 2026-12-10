/*
 * mochiproc_posix.c — Linux/macOS (and Alpine under proot on Android) twin of mochiproc.c.
 *
 * Same JS API as the Windows ConPTY module, so mbjsReplService.js works unchanged:
 *   spawn(commandLine, [cwd], [cols], [rows], [forcePipe]) -> slot id
 *   write(id, str) read(id) waitOutput(id, ms) resize(id, cols, rows) isPty(id)
 *   alive(id) exitCode(id) kill(id) closeStdin(id) pid(id) conptyBackend() chromeZoom(action)
 *
 * A real pseudo-terminal comes from forkpty() (musl and glibc both ship it); forcePipe
 * gives plain pipes for one-shot commands with clean, escape-free output. The command
 * line runs through /bin/sh -c, like cmd.exe /c on Windows. No threads: output is
 * drained from the fd whenever JS reads or waits, and the child is reaped with
 * waitpid(WNOHANG).
 *
 * Build: cc -shared -fPIC -O2 -o mochiproc.so mochiproc_posix.c -I<mbjs headers> -I<sevm/native>
 */
#define _GNU_SOURCE
#include "mbjs_runtime.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <util.h>
#else
#include <pty.h>
#endif

static MBJSRuntime rt;

#define MAX_PROCS 32
/* conptyBackend() value for "POSIX pseudo-terminal" (Windows uses 0..2). */
#define BACKEND_POSIX_PTY 3

typedef struct {
    int used;
    int alive;
    int isPty;
    int exitCode;
    pid_t pid;
    int outFd;  /* pty master, or the read end of the stdout/stderr pipe */
    int inFd;   /* pty master (same fd), or the write end of the stdin pipe */
    char *buf;
    size_t len, cap;
} ProcSlot;

static ProcSlot g_procs[MAX_PROCS];

static ProcSlot *get_slot(int id)
{
    if (id < 0 || id >= MAX_PROCS || !g_procs[id].used)
        return NULL;
    return &g_procs[id];
}

static long now_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long)ts.tv_sec * 1000L + ts.tv_nsec / 1000000L;
}

static void append(ProcSlot *p, const char *data, size_t n)
{
    if (p->len + n + 1 > p->cap) {
        size_t cap = p->cap ? p->cap : 8192;
        while (p->len + n + 1 > cap)
            cap *= 2;
        char *nb = (char *)realloc(p->buf, cap);
        if (!nb)
            return;
        p->buf = nb;
        p->cap = cap;
    }
    memcpy(p->buf + p->len, data, n);
    p->len += n;
    p->buf[p->len] = '\0';
}

static void reap(ProcSlot *p)
{
    int status = 0;
    if (!p->alive || p->pid <= 0)
        return;
    pid_t r = waitpid(p->pid, &status, WNOHANG);
    if (r == p->pid) {
        p->alive = 0;
        p->exitCode = WIFEXITED(status) ? WEXITSTATUS(status) : (WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1);
    } else if (r < 0 && errno == ECHILD) {
        p->alive = 0;
    }
}

/* Moves everything the child has written so far into the slot buffer. */
static void drain(ProcSlot *p)
{
    char tmp[16384];
    if (p->outFd < 0)
        return;
    for (;;) {
        ssize_t n = read(p->outFd, tmp, sizeof tmp);
        if (n > 0) {
            append(p, tmp, (size_t)n);
            continue;
        }
        if (n < 0 && errno == EINTR)
            continue;
        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) {
            /* EOF; a pty master reports EIO once the child side is gone */
            if (p->inFd == p->outFd)
                p->inFd = -1;
            close(p->outFd);
            p->outFd = -1;
        }
        break;
    }
    reap(p);
}

static MBJSValue take(MBJSContext *ctx, ProcSlot *p)
{
    MBJSValue ret = rt.NewStringLen(ctx, p->buf ? p->buf : "", p->len);
    p->len = 0;
    if (p->buf)
        p->buf[0] = '\0';
    return ret;
}

static void set_nonblock(int fd)
{
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0)
        fcntl(fd, F_SETFL, fl | O_NONBLOCK);
    fcntl(fd, F_SETFD, FD_CLOEXEC);
}

static void child_exec(const char *cmd, const char *cwd)
{
    if (cwd && *cwd && chdir(cwd) != 0) {
        /* keep the current directory, like a shell that cannot cd */
    }
    signal(SIGPIPE, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    if (!getenv("TERM"))
        setenv("TERM", "xterm-256color", 1);
    execl("/bin/sh", "sh", "-c", cmd, (char *)NULL);
    _exit(127);
}

static int spawn_pty(ProcSlot *p, const char *cmd, const char *cwd, int cols, int rows)
{
    struct winsize ws;
    int master = -1;
    memset(&ws, 0, sizeof ws);
    ws.ws_col = (unsigned short)(cols > 0 ? cols : 100);
    ws.ws_row = (unsigned short)(rows > 0 ? rows : 28);
    pid_t pid = forkpty(&master, NULL, NULL, &ws);
    if (pid < 0)
        return -1;
    if (pid == 0) {
        setenv("TERM", "xterm-256color", 1);
        setenv("COLORTERM", "truecolor", 1);
        child_exec(cmd, cwd);
    }
    set_nonblock(master);
    p->pid = pid;
    p->outFd = master;
    p->inFd = master;
    p->isPty = 1;
    return 0;
}

static int spawn_pipes(ProcSlot *p, const char *cmd, const char *cwd)
{
    int in[2], out[2];
    if (pipe(in) != 0)
        return -1;
    if (pipe(out) != 0) {
        close(in[0]); close(in[1]);
        return -1;
    }
    pid_t pid = fork();
    if (pid < 0) {
        close(in[0]); close(in[1]); close(out[0]); close(out[1]);
        return -1;
    }
    if (pid == 0) {
        setsid(); /* own process group, so kill() takes the whole tree */
        dup2(in[0], 0);
        dup2(out[1], 1);
        dup2(out[1], 2);
        close(in[0]); close(in[1]); close(out[0]); close(out[1]);
        child_exec(cmd, cwd);
    }
    close(in[0]);
    close(out[1]);
    set_nonblock(out[0]);
    fcntl(in[1], F_SETFD, FD_CLOEXEC);
    p->pid = pid;
    p->outFd = out[0];
    p->inFd = in[1];
    p->isPty = 0;
    return 0;
}

static void free_slot(ProcSlot *p)
{
    if (p->outFd >= 0)
        close(p->outFd);
    if (p->inFd >= 0 && p->inFd != p->outFd)
        close(p->inFd);
    free(p->buf);
    memset(p, 0, sizeof *p);
    p->outFd = p->inFd = -1;
}

/* ------------------------------------------------------------------ */

static MBJSValue js_spawn(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 1) {
        rt.ThrowTypeError(ctx, "mochiproc.spawn(commandLine, [cwd], [cols], [rows]) requires commandLine");
        return MBJS_EXCEPTION;
    }
    int idx = -1;
    for (int i = 0; i < MAX_PROCS; i++) {
        /* reuse finished slots whose output was fully read */
        if (g_procs[i].used && !g_procs[i].alive && g_procs[i].outFd < 0 && g_procs[i].len == 0)
            free_slot(&g_procs[i]);
        if (!g_procs[i].used) { idx = i; break; }
    }
    if (idx < 0) {
        rt.ThrowTypeError(ctx, "mochiproc: process slot limit (%d) reached", MAX_PROCS);
        return MBJS_EXCEPTION;
    }
    const char *cmd = rt.ToCStringLen(ctx, NULL, argv[0]);
    if (!cmd)
        return MBJS_EXCEPTION;
    const char *cwd = NULL;
    if (argc >= 2 && !MBJS_IsUndefined(argv[1]) && !MBJS_IsNull(argv[1]))
        cwd = rt.ToCStringLen(ctx, NULL, argv[1]);
    double cols = 100, rows = 28, forcePipe = 0;
    if (argc >= 3) rt.ToFloat64(ctx, &cols, argv[2]);
    if (argc >= 4) rt.ToFloat64(ctx, &rows, argv[3]);
    if (argc >= 5) rt.ToFloat64(ctx, &forcePipe, argv[4]);

    ProcSlot *p = &g_procs[idx];
    memset(p, 0, sizeof *p);
    p->outFd = p->inFd = -1;
    int rc = forcePipe != 0 ? -1 : spawn_pty(p, cmd, cwd, (int)cols, (int)rows);
    if (rc != 0)
        rc = spawn_pipes(p, cmd, cwd);
    int err = errno;
    rt.FreeCString(ctx, cmd);
    if (cwd)
        rt.FreeCString(ctx, cwd);
    if (rc != 0) {
        rt.ThrowTypeError(ctx, "mochiproc: spawn failed (%s)", strerror(err));
        return MBJS_EXCEPTION;
    }
    p->used = 1;
    p->alive = 1;
    p->exitCode = -1;
    return MBJS_NewInt32(ctx, idx);
}

static MBJSValue js_write(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 2 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, -1);
    ProcSlot *p = get_slot((int)id);
    if (!p || p->inFd < 0 || !p->alive)
        return MBJS_NewInt32(ctx, -1);
    size_t len = 0;
    const char *s = rt.ToCStringLen(ctx, &len, argv[1]);
    if (!s)
        return MBJS_EXCEPTION;
    size_t total = 0;
    long deadline = now_ms() + 2000;
    while (total < len) {
        ssize_t n = write(p->inFd, s + total, len - total);
        if (n > 0) { total += (size_t)n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) && now_ms() < deadline) {
            drain(p); /* the child may be blocked writing to us */
            usleep(1000);
            continue;
        }
        break;
    }
    rt.FreeCString(ctx, s);
    return MBJS_NewInt32(ctx, (int32_t)total);
}

static MBJSValue js_read(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return rt.NewStringLen(ctx, "", 0);
    ProcSlot *p = get_slot((int)id);
    if (!p)
        return rt.NewStringLen(ctx, "", 0);
    drain(p);
    return take(ctx, p);
}

static MBJSValue js_wait_output(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1, timeout = 120;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return rt.NewStringLen(ctx, "", 0);
    if (argc >= 2)
        rt.ToFloat64(ctx, &timeout, argv[1]);
    ProcSlot *p = get_slot((int)id);
    if (!p)
        return rt.NewStringLen(ctx, "", 0);
    long deadline = now_ms() + (timeout > 0 ? (long)timeout : 0);
    for (;;) {
        drain(p);
        if (p->len > 0) {
            /* tiny coalesce wait (8 ms) so a prompt line settles into one chunk */
            if (p->outFd >= 0) {
                struct pollfd pf = { p->outFd, POLLIN, 0 };
                if (poll(&pf, 1, 8) > 0)
                    drain(p);
            }
            return take(ctx, p);
        }
        long rem = deadline - now_ms();
        if (!p->alive || p->outFd < 0 || rem <= 0)
            return take(ctx, p);
        struct pollfd pf = { p->outFd, POLLIN, 0 };
        poll(&pf, 1, rem > 50 ? 50 : (int)rem);
    }
}

static MBJSValue js_resize(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1, cols = 0, rows = 0;
    if (argc < 3 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    rt.ToFloat64(ctx, &cols, argv[1]);
    rt.ToFloat64(ctx, &rows, argv[2]);
    ProcSlot *p = get_slot((int)id);
    if (!p || !p->isPty || p->outFd < 0 || cols < 1 || rows < 1)
        return MBJS_NewInt32(ctx, 0);
    struct winsize ws;
    memset(&ws, 0, sizeof ws);
    ws.ws_col = (unsigned short)cols;
    ws.ws_row = (unsigned short)rows;
    return MBJS_NewInt32(ctx, ioctl(p->outFd, TIOCSWINSZ, &ws) == 0 ? 1 : 0);
}

static MBJSValue js_is_pty(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)id);
    return MBJS_NewInt32(ctx, (p && p->isPty) ? 1 : 0);
}

static MBJSValue js_alive(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)id);
    if (!p)
        return MBJS_NewInt32(ctx, 0);
    reap(p);
    return MBJS_NewInt32(ctx, p->alive ? 1 : 0);
}

static MBJSValue js_exit_code(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, -1);
    ProcSlot *p = get_slot((int)id);
    if (!p)
        return MBJS_NewInt32(ctx, -1);
    reap(p);
    return MBJS_NewInt32(ctx, p->alive ? -1 : p->exitCode);
}

static MBJSValue js_kill(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)id);
    if (!p)
        return MBJS_NewInt32(ctx, 0);
    if (p->alive && p->pid > 0) {
        /* forkpty/setsid made the child a session leader: signal the whole group */
        kill(-p->pid, SIGHUP);
        kill(-p->pid, SIGTERM);
        for (int i = 0; i < 50 && p->alive; i++) {
            usleep(10000);
            reap(p);
        }
        if (p->alive) {
            kill(-p->pid, SIGKILL);
            kill(p->pid, SIGKILL);
            waitpid(p->pid, NULL, 0);
            p->alive = 0;
            p->exitCode = 128 + SIGKILL;
        }
    }
    drain(p);
    free_slot(p);
    return MBJS_NewInt32(ctx, 1);
}

static MBJSValue js_close_stdin(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)id);
    if (!p || p->inFd < 0)
        return MBJS_NewInt32(ctx, 0);
    if (p->isPty) {
        const char eot = 4; /* Ctrl+D: end of input on a terminal */
        (void)!write(p->inFd, &eot, 1);
    } else {
        close(p->inFd);
        p->inFd = -1;
    }
    return MBJS_NewInt32(ctx, 1);
}

static MBJSValue js_pid(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double id = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &id, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)id);
    return MBJS_NewInt32(ctx, p ? (int32_t)p->pid : 0);
}

static MBJSValue js_conpty_backend(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    return MBJS_NewInt32(ctx, BACKEND_POSIX_PTY);
}

/* Browser zoom keystrokes are a Windows desktop feature; nothing to do here. */
static MBJSValue js_chrome_zoom(MBJSContext *ctx, MBJSValueConst this_val, int argc, MBJSValueConst *argv)
{
    (void)this_val; (void)argc; (void)argv;
    return MBJS_NewInt32(ctx, 0);
}

static const MBJSCFunctionListEntry proc_funcs[] = {
    MBJS_CFUNC_DEF("spawn", 5, js_spawn),
    MBJS_CFUNC_DEF("write", 2, js_write),
    MBJS_CFUNC_DEF("read", 1, js_read),
    MBJS_CFUNC_DEF("waitOutput", 2, js_wait_output),
    MBJS_CFUNC_DEF("resize", 3, js_resize),
    MBJS_CFUNC_DEF("isPty", 1, js_is_pty),
    MBJS_CFUNC_DEF("alive", 1, js_alive),
    MBJS_CFUNC_DEF("exitCode", 1, js_exit_code),
    MBJS_CFUNC_DEF("kill", 1, js_kill),
    MBJS_CFUNC_DEF("chromeZoom", 1, js_chrome_zoom),
    MBJS_CFUNC_DEF("conptyBackend", 0, js_conpty_backend),
    MBJS_CFUNC_DEF("closeStdin", 1, js_close_stdin),
    MBJS_CFUNC_DEF("pid", 1, js_pid),
};
#define PROC_FUNC_COUNT ((int)(sizeof(proc_funcs) / sizeof(proc_funcs[0])))

static int proc_mod_init(MBJSContext *ctx, MBJSModuleDef *m)
{
    return rt.SetModuleExportList(ctx, m, proc_funcs, PROC_FUNC_COUNT);
}

MBJS_MODULE_EXTERN MBJSModuleDef *mbjs_init_module(MBJSContext *ctx, const char *name)
{
    MBJSModuleDef *m;
    if (mbjs_runtime_resolve(&rt))
        return NULL;
    signal(SIGPIPE, SIG_IGN); /* a closed pipe must not kill the server */
    for (int i = 0; i < MAX_PROCS; i++)
        g_procs[i].outFd = g_procs[i].inFd = -1;
    m = rt.NewCModule(ctx, name ? name : "mochiproc", proc_mod_init);
    if (!m)
        return NULL;
    if (rt.AddModuleExportList(ctx, m, proc_funcs, PROC_FUNC_COUNT) != 0)
        return NULL;
    return m;
}
