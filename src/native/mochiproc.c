/*
 * mochiproc.c — Native Windows ConPTY + Pipe PTY Process Manager for MochiBerry
 * Launches genuine persistent `mbjs.exe` inside a real Windows Pseudo Console (ConPTY),
 * matching VS Code's Windows terminal architecture, plus native Chrome zoom triggers.
 */
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#define WIN32_LEAN_AND_MEAN
#include "mbjs_runtime.h"

#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

static MBJSRuntime rt;

#define MAX_PROCS 32

#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE
#define PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE 0x00020016
#endif
#ifndef EXTENDED_STARTUPINFO_PRESENT
#define EXTENDED_STARTUPINFO_PRESENT 0x00080000
#endif

typedef HANDLE HPCON_T;
typedef HRESULT (WINAPI *CreatePseudoConsoleFn)(COORD size, HANDLE hInput, HANDLE hOutput, DWORD dwFlags, HPCON_T *phPC);
typedef HRESULT (WINAPI *ResizePseudoConsoleFn)(HPCON_T hPC, COORD size);
typedef void    (WINAPI *ClosePseudoConsoleFn)(HPCON_T hPC);
typedef BOOL    (WINAPI *InitProcAttrListFn)(PVOID lpAttributeList, DWORD dwAttributeCount, DWORD dwFlags, PSIZE_T lpSize);
typedef BOOL    (WINAPI *UpdateProcAttrFn)(PVOID lpAttributeList, DWORD dwFlags, DWORD_PTR Attribute, PVOID lpValue, SIZE_T cbSize, PVOID lpPreviousValue, PSIZE_T lpReturnSize);
typedef void    (WINAPI *DeleteProcAttrListFn)(PVOID lpAttributeList);

typedef struct {
    STARTUPINFOA StartupInfo;
    PVOID lpAttributeList;
} MBJS_STARTUPINFOEXA;

typedef struct {
    int used;
    int alive;
    int isPty;
    int closing;
    DWORD exitCode;
    HPCON_T hPC;
    HANDLE hProcess;
    HANDLE hThread;
    HANDLE hStdinWrite;
    HANDLE hStdoutRead;
    HANDLE hReaderThread;
    HANDLE hWatcherThread;
    HANDLE hDataEvent;
    CRITICAL_SECTION lock;
    char *buf;
    size_t len;
    size_t cap;
} ProcSlot;

static ProcSlot g_procs[MAX_PROCS];

static CreatePseudoConsoleFn pCreatePseudoConsole = NULL;
static ResizePseudoConsoleFn pResizePseudoConsole = NULL;
static ClosePseudoConsoleFn pClosePseudoConsole = NULL;
static InitProcAttrListFn pInitAttrList = NULL;
static UpdateProcAttrFn pUpdateAttr = NULL;
static DeleteProcAttrListFn pDeleteAttrList = NULL;
static int g_conptyChecked = 0;
static int g_conptyAvailable = 0;

static void init_conpty_api(void)
{
    if (g_conptyChecked)
        return;
    g_conptyChecked = 1;
    HMODULE k32 = GetModuleHandleA("kernel32.dll");
    if (!k32)
        return;
    pCreatePseudoConsole = (CreatePseudoConsoleFn)GetProcAddress(k32, "CreatePseudoConsole");
    pResizePseudoConsole = (ResizePseudoConsoleFn)GetProcAddress(k32, "ResizePseudoConsole");
    pClosePseudoConsole = (ClosePseudoConsoleFn)GetProcAddress(k32, "ClosePseudoConsole");
    pInitAttrList = (InitProcAttrListFn)GetProcAddress(k32, "InitializeProcThreadAttributeList");
    pUpdateAttr = (UpdateProcAttrFn)GetProcAddress(k32, "UpdateProcThreadAttribute");
    pDeleteAttrList = (DeleteProcAttrListFn)GetProcAddress(k32, "DeleteProcThreadAttributeList");
    g_conptyAvailable = (pCreatePseudoConsole && pResizePseudoConsole && pClosePseudoConsole &&
                         pInitAttrList && pUpdateAttr && pDeleteAttrList) ? 1 : 0;
}

static ProcSlot *get_slot(int id)
{
    if (id < 0 || id >= MAX_PROCS || !g_procs[id].used)
        return NULL;
    return &g_procs[id];
}

static int append_buf(ProcSlot *p, const char *data, size_t n)
{
    if (n == 0)
        return 0;
    if (p->len + n + 1 > p->cap) {
        size_t ncap = p->cap ? p->cap * 2 : 8192;
        while (p->len + n + 1 > ncap)
            ncap *= 2;
        char *nb = (char *)realloc(p->buf, ncap);
        if (!nb)
            return -1;
        p->buf = nb;
        p->cap = ncap;
    }
    memcpy(p->buf + p->len, data, n);
    p->len += n;
    p->buf[p->len] = '\0';
    return 0;
}

static DWORD WINAPI reader_proc(LPVOID arg)
{
    ProcSlot *p = (ProcSlot *)arg;
    char tmp[8192];
    for (;;) {
        DWORD got = 0;
        BOOL ok = ReadFile(p->hStdoutRead, tmp, sizeof(tmp), &got, NULL);
        if (!ok || got == 0)
            break;
        EnterCriticalSection(&p->lock);
        append_buf(p, tmp, (size_t)got);
        SetEvent(p->hDataEvent);
        LeaveCriticalSection(&p->lock);
    }

    EnterCriticalSection(&p->lock);
    if (p->hProcess && p->alive) {
        DWORD code = 0;
        if (GetExitCodeProcess(p->hProcess, &code) && code != STILL_ACTIVE)
            p->exitCode = code;
    }
    p->alive = 0;
    SetEvent(p->hDataEvent);
    LeaveCriticalSection(&p->lock);
    return 0;
}

static DWORD WINAPI watcher_proc(LPVOID arg)
{
    ProcSlot *p = (ProcSlot *)arg;
    if (p->hProcess) {
        WaitForSingleObject(p->hProcess, INFINITE);
        Sleep(50); /* allow ConPTY host to flush final bytes */
        DWORD code = 0;
        if (!GetExitCodeProcess(p->hProcess, &code))
            code = 0;
        EnterCriticalSection(&p->lock);
        p->exitCode = code;
        LeaveCriticalSection(&p->lock);
    }
    if (p->isPty && p->hPC && pClosePseudoConsole && !p->closing) {
        HPCON_T pc = p->hPC;
        p->hPC = NULL;
        pClosePseudoConsole(pc);
    }
    return 0;
}

static int spawn_conpty(ProcSlot *p, char *cmdMutable, const char *cwdOwned, int cols, int rows)
{
    init_conpty_api();
    if (!g_conptyAvailable)
        return -1;

    HANDLE hPtyInRead = NULL, hPtyInWrite = NULL;
    HANDLE hPtyOutRead = NULL, hPtyOutWrite = NULL;

    if (!CreatePipe(&hPtyInRead, &hPtyInWrite, NULL, 0))
        return -1;
    if (!CreatePipe(&hPtyOutRead, &hPtyOutWrite, NULL, 0)) {
        CloseHandle(hPtyInRead);
        CloseHandle(hPtyInWrite);
        return -1;
    }

    COORD size;
    size.X = (SHORT)(cols > 20 && cols <= 400 ? cols : 100);
    size.Y = (SHORT)(rows > 5 && rows <= 200 ? rows : 28);

    HPCON_T hPC = NULL;
    HRESULT hr = pCreatePseudoConsole(size, hPtyInRead, hPtyOutWrite, 0, &hPC);
    CloseHandle(hPtyInRead);
    CloseHandle(hPtyOutWrite);
    if (FAILED(hr) || !hPC) {
        CloseHandle(hPtyInWrite);
        CloseHandle(hPtyOutRead);
        return -1;
    }

    SIZE_T attrSize = 0;
    pInitAttrList(NULL, 1, 0, &attrSize);
    PVOID attrList = attrSize > 0 ? malloc(attrSize) : NULL;
    if (!attrList || !pInitAttrList(attrList, 1, 0, &attrSize)) {
        free(attrList);
        pClosePseudoConsole(hPC);
        CloseHandle(hPtyInWrite);
        CloseHandle(hPtyOutRead);
        return -1;
    }

    if (!pUpdateAttr(attrList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, hPC, sizeof(hPC), NULL, NULL)) {
        pDeleteAttrList(attrList);
        free(attrList);
        pClosePseudoConsole(hPC);
        CloseHandle(hPtyInWrite);
        CloseHandle(hPtyOutRead);
        return -1;
    }

    MBJS_STARTUPINFOEXA siEx;
    PROCESS_INFORMATION pi;
    memset(&siEx, 0, sizeof(siEx));
    memset(&pi, 0, sizeof(pi));
    siEx.StartupInfo.cb = sizeof(MBJS_STARTUPINFOEXA);
    siEx.lpAttributeList = attrList;

    BOOL created = CreateProcessA(
        NULL,
        cmdMutable,
        NULL,
        NULL,
        FALSE,
        EXTENDED_STARTUPINFO_PRESENT,
        NULL,
        (cwdOwned && cwdOwned[0]) ? cwdOwned : NULL,
        &siEx.StartupInfo,
        &pi
    );

    pDeleteAttrList(attrList);
    free(attrList);

    if (!created) {
        pClosePseudoConsole(hPC);
        CloseHandle(hPtyInWrite);
        CloseHandle(hPtyOutRead);
        return -1;
    }

    memset(p, 0, sizeof(*p));
    p->used = 1;
    p->alive = 1;
    p->isPty = 1;
    p->hPC = hPC;
    p->hProcess = pi.hProcess;
    p->hThread = pi.hThread;
    p->hStdinWrite = hPtyInWrite;
    p->hStdoutRead = hPtyOutRead;
    p->hDataEvent = CreateEventA(NULL, TRUE, FALSE, NULL);
    InitializeCriticalSection(&p->lock);
    p->hReaderThread = CreateThread(NULL, 0, reader_proc, p, 0, NULL);
    p->hWatcherThread = CreateThread(NULL, 0, watcher_proc, p, 0, NULL);
    return 0;
}

static int spawn_pipe_fallback(ProcSlot *p, char *cmdMutable, const char *cwdOwned)
{
    SECURITY_ATTRIBUTES sa;
    memset(&sa, 0, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;

    HANDLE hStdinRead = NULL, hStdinWrite = NULL;
    HANDLE hStdoutRead = NULL, hStdoutWrite = NULL;

    if (!CreatePipe(&hStdinRead, &hStdinWrite, &sa, 0))
        return -1;
    SetHandleInformation(hStdinWrite, HANDLE_FLAG_INHERIT, 0);

    if (!CreatePipe(&hStdoutRead, &hStdoutWrite, &sa, 0)) {
        CloseHandle(hStdinRead);
        CloseHandle(hStdinWrite);
        return -1;
    }
    SetHandleInformation(hStdoutRead, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdInput = hStdinRead;
    si.hStdOutput = hStdoutWrite;
    si.hStdError = hStdoutWrite;

    BOOL created = CreateProcessA(
        NULL,
        cmdMutable,
        NULL,
        NULL,
        TRUE,
        CREATE_NO_WINDOW,
        NULL,
        (cwdOwned && cwdOwned[0]) ? cwdOwned : NULL,
        &si,
        &pi
    );

    CloseHandle(hStdinRead);
    CloseHandle(hStdoutWrite);

    if (!created) {
        CloseHandle(hStdinWrite);
        CloseHandle(hStdoutRead);
        return -1;
    }

    memset(p, 0, sizeof(*p));
    p->used = 1;
    p->alive = 1;
    p->isPty = 0;
    p->hProcess = pi.hProcess;
    p->hThread = pi.hThread;
    p->hStdinWrite = hStdinWrite;
    p->hStdoutRead = hStdoutRead;
    p->hDataEvent = CreateEventA(NULL, TRUE, FALSE, NULL);
    InitializeCriticalSection(&p->lock);
    p->hReaderThread = CreateThread(NULL, 0, reader_proc, p, 0, NULL);
    p->hWatcherThread = CreateThread(NULL, 0, watcher_proc, p, 0, NULL);
    return 0;
}

static MBJSValue js_spawn(MBJSContext *ctx, MBJSValueConst this_val,
                          int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 1) {
        rt.ThrowTypeError(ctx, "mochiproc.spawn(commandLine, [cwd], [cols], [rows]) requires commandLine");
        return MBJS_EXCEPTION;
    }

    int slotIdx = -1;
    for (int i = 0; i < MAX_PROCS; i++) {
        if (!g_procs[i].used) {
            slotIdx = i;
            break;
        }
    }
    if (slotIdx < 0) {
        rt.ThrowTypeError(ctx, "mochiproc: process slot limit (%d) reached", MAX_PROCS);
        return MBJS_EXCEPTION;
    }

    const char *cmdArg = rt.ToCStringLen(ctx, NULL, argv[0]);
    if (!cmdArg)
        return MBJS_EXCEPTION;
    size_t cmdLen = strlen(cmdArg);
    char *cmdMutable = (char *)malloc(cmdLen + 1);
    if (!cmdMutable) {
        rt.FreeCString(ctx, cmdArg);
        rt.ThrowTypeError(ctx, "mochiproc: out of memory");
        return MBJS_EXCEPTION;
    }
    memcpy(cmdMutable, cmdArg, cmdLen + 1);
    rt.FreeCString(ctx, cmdArg);

    char *cwdOwned = NULL;
    if (argc >= 2 && !MBJS_IsUndefined(argv[1]) && !MBJS_IsNull(argv[1])) {
        const char *cwdArg = rt.ToCStringLen(ctx, NULL, argv[1]);
        if (cwdArg) {
            size_t clen = strlen(cwdArg);
            cwdOwned = (char *)malloc(clen + 1);
            if (cwdOwned)
                memcpy(cwdOwned, cwdArg, clen + 1);
            rt.FreeCString(ctx, cwdArg);
        }
    }

    double colsNum = 100, rowsNum = 28;
    if (argc >= 3) rt.ToFloat64(ctx, &colsNum, argv[2]);
    if (argc >= 4) rt.ToFloat64(ctx, &rowsNum, argv[3]);

    ProcSlot *p = &g_procs[slotIdx];
    int ok = spawn_conpty(p, cmdMutable, cwdOwned, (int)colsNum, (int)rowsNum);
    if (ok != 0)
        ok = spawn_pipe_fallback(p, cmdMutable, cwdOwned);

    free(cmdMutable);
    free(cwdOwned);

    if (ok != 0) {
        rt.ThrowTypeError(ctx, "mochiproc: CreateProcessA failed (%lu)", (unsigned long)GetLastError());
        return MBJS_EXCEPTION;
    }

    return MBJS_NewInt32(ctx, slotIdx);
}

static MBJSValue js_write(MBJSContext *ctx, MBJSValueConst this_val,
                          int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 2 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, -1);

    ProcSlot *p = get_slot((int)idNum);
    if (!p || !p->hStdinWrite || !p->alive)
        return MBJS_NewInt32(ctx, -1);

    size_t len = 0;
    const char *str = rt.ToCStringLen(ctx, &len, argv[1]);
    if (!str)
        return MBJS_EXCEPTION;

    DWORD total = 0;
    while (total < (DWORD)len) {
        DWORD wrote = 0;
        if (!WriteFile(p->hStdinWrite, str + total, (DWORD)len - total, &wrote, NULL) || wrote == 0)
            break;
        total += wrote;
    }
    rt.FreeCString(ctx, str);
    return MBJS_NewInt32(ctx, (int32_t)total);
}

static MBJSValue js_read(MBJSContext *ctx, MBJSValueConst this_val,
                         int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return rt.NewStringLen(ctx, "", 0);

    ProcSlot *p = get_slot((int)idNum);
    if (!p)
        return rt.NewStringLen(ctx, "", 0);

    EnterCriticalSection(&p->lock);
    MBJSValue ret = rt.NewStringLen(ctx, p->buf ? p->buf : "", p->len);
    p->len = 0;
    if (p->buf)
        p->buf[0] = '\0';
    LeaveCriticalSection(&p->lock);
    return ret;
}

static MBJSValue js_wait_output(MBJSContext *ctx, MBJSValueConst this_val,
                                int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    double timeoutNum = 120;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return rt.NewStringLen(ctx, "", 0);
    if (argc >= 2)
        rt.ToFloat64(ctx, &timeoutNum, argv[1]);

    ProcSlot *p = get_slot((int)idNum);
    if (!p)
        return rt.NewStringLen(ctx, "", 0);

    DWORD timeoutMs = timeoutNum > 0 ? (DWORD)timeoutNum : 0;
    DWORD start = GetTickCount();

    for (;;) {
        EnterCriticalSection(&p->lock);
        int hasData = (p->len > 0);
        int done = (!p->alive || hasData);
        DWORD elapsed = GetTickCount() - start;
        if (done || elapsed >= timeoutMs) {
            if (hasData) {
                /* tiny coalesce wait (8ms) so prompt line settles into one chunk */
                LeaveCriticalSection(&p->lock);
                Sleep(8);
                EnterCriticalSection(&p->lock);
            }
            MBJSValue ret = rt.NewStringLen(ctx, p->buf ? p->buf : "", p->len);
            p->len = 0;
            if (p->buf)
                p->buf[0] = '\0';
            LeaveCriticalSection(&p->lock);
            return ret;
        }
        ResetEvent(p->hDataEvent);
        LeaveCriticalSection(&p->lock);

        DWORD rem = timeoutMs - elapsed;
        if (rem > 50)
            rem = 50;
        WaitForSingleObject(p->hDataEvent, rem);
    }
}

static MBJSValue js_resize(MBJSContext *ctx, MBJSValueConst this_val,
                           int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1, colsNum = 100, rowsNum = 28;
    if (argc < 3 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    rt.ToFloat64(ctx, &colsNum, argv[1]);
    rt.ToFloat64(ctx, &rowsNum, argv[2]);

    ProcSlot *p = get_slot((int)idNum);
    if (!p || !p->isPty || !p->hPC || !pResizePseudoConsole)
        return MBJS_NewInt32(ctx, 0);

    COORD sz;
    sz.X = (SHORT)(colsNum > 20 && colsNum <= 400 ? colsNum : 100);
    sz.Y = (SHORT)(rowsNum > 5 && rowsNum <= 200 ? rowsNum : 28);
    HRESULT hr = pResizePseudoConsole(p->hPC, sz);
    return MBJS_NewInt32(ctx, SUCCEEDED(hr) ? 1 : 0);
}

static MBJSValue js_is_pty(MBJSContext *ctx, MBJSValueConst this_val,
                           int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)idNum);
    return MBJS_NewInt32(ctx, (p && p->isPty) ? 1 : 0);
}

static MBJSValue js_alive(MBJSContext *ctx, MBJSValueConst this_val,
                          int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)idNum);
    if (!p)
        return MBJS_NewInt32(ctx, 0);
    EnterCriticalSection(&p->lock);
    int a = p->alive;
    LeaveCriticalSection(&p->lock);
    return MBJS_NewInt32(ctx, a ? 1 : 0);
}

static MBJSValue js_exit_code(MBJSContext *ctx, MBJSValueConst this_val,
                              int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, -1);
    ProcSlot *p = get_slot((int)idNum);
    if (!p)
        return MBJS_NewInt32(ctx, -1);
    EnterCriticalSection(&p->lock);
    int a = p->alive;
    DWORD code = p->exitCode;
    LeaveCriticalSection(&p->lock);
    return MBJS_NewInt32(ctx, a ? -1 : (int32_t)code);
}

static MBJSValue js_kill(MBJSContext *ctx, MBJSValueConst this_val,
                         int argc, MBJSValueConst *argv)
{
    (void)this_val;
    double idNum = -1;
    if (argc < 1 || rt.ToFloat64(ctx, &idNum, argv[0]) != 0)
        return MBJS_NewInt32(ctx, 0);
    ProcSlot *p = get_slot((int)idNum);
    if (!p)
        return MBJS_NewInt32(ctx, 0);

    p->closing = 1;
    if (p->hStdinWrite) {
        CloseHandle(p->hStdinWrite);
        p->hStdinWrite = NULL;
    }
    if (p->hProcess && p->alive) {
        TerminateProcess(p->hProcess, 0);
    }
    if (p->isPty && p->hPC && pClosePseudoConsole) {
        HPCON_T pc = p->hPC;
        p->hPC = NULL;
        pClosePseudoConsole(pc);
    }
    if (p->hStdoutRead) {
        CancelIoEx(p->hStdoutRead, NULL);
        CloseHandle(p->hStdoutRead);
        p->hStdoutRead = NULL;
    }
    if (p->hReaderThread) {
        WaitForSingleObject(p->hReaderThread, 2000);
        CloseHandle(p->hReaderThread);
        p->hReaderThread = NULL;
    }
    if (p->hWatcherThread) {
        WaitForSingleObject(p->hWatcherThread, 2000);
        CloseHandle(p->hWatcherThread);
        p->hWatcherThread = NULL;
    }
    if (p->hProcess) {
        CloseHandle(p->hProcess);
        p->hProcess = NULL;
    }
    if (p->hThread) {
        CloseHandle(p->hThread);
        p->hThread = NULL;
    }
    if (p->hDataEvent) {
        CloseHandle(p->hDataEvent);
        p->hDataEvent = NULL;
    }
    DeleteCriticalSection(&p->lock);
    free(p->buf);
    memset(p, 0, sizeof(*p));
    return MBJS_NewInt32(ctx, 1);
}

static MBJSValue js_chrome_zoom(MBJSContext *ctx, MBJSValueConst this_val,
                                int argc, MBJSValueConst *argv)
{
    (void)this_val;
    if (argc < 1)
        return MBJS_NewInt32(ctx, 0);

    const char *action = rt.ToCStringLen(ctx, NULL, argv[0]);
    if (!action)
        return MBJS_NewInt32(ctx, 0);

    WORD vk = 0;
    if (strcmp(action, "in") == 0)
        vk = VK_OEM_PLUS;
    else if (strcmp(action, "out") == 0)
        vk = VK_OEM_MINUS;
    else if (strcmp(action, "reset") == 0)
        vk = (WORD)'0';
    rt.FreeCString(ctx, action);

    if (!vk)
        return MBJS_NewInt32(ctx, 0);

    HMODULE u32 = GetModuleHandleA("user32.dll");
    if (!u32)
        u32 = LoadLibraryA("user32.dll");
    if (!u32)
        return MBJS_NewInt32(ctx, 0);

    typedef HWND (WINAPI *GetForegroundFn)(void);
    typedef int (WINAPI *GetClassFn)(HWND, LPSTR, int);
    typedef int (WINAPI *GetTextFn)(HWND, LPSTR, int);
    typedef UINT (WINAPI *MapVkFn)(UINT, UINT);
    typedef UINT (WINAPI *SendInputFn)(UINT, LPINPUT, int);

    GetForegroundFn pGetFg = (GetForegroundFn)GetProcAddress(u32, "GetForegroundWindow");
    GetClassFn pGetCls = (GetClassFn)GetProcAddress(u32, "GetClassNameA");
    GetTextFn pGetTxt = (GetTextFn)GetProcAddress(u32, "GetWindowTextA");
    MapVkFn pMapVk = (MapVkFn)GetProcAddress(u32, "MapVirtualKeyA");
    SendInputFn pSendInput = (SendInputFn)GetProcAddress(u32, "SendInput");

    if (!pGetFg || !pGetCls || !pGetTxt || !pSendInput)
        return MBJS_NewInt32(ctx, 0);

    HWND fg = pGetFg();
    if (!fg)
        return MBJS_NewInt32(ctx, 0);

    char cls[128] = {0};
    char title[256] = {0};
    pGetCls(fg, cls, sizeof(cls));
    pGetTxt(fg, title, sizeof(title));

    int isChrome = (strncmp(cls, "Chrome_WidgetWin", 16) == 0) ||
                   (strstr(title, "Chrome") != NULL) ||
                   (strstr(title, "MochiBerry") != NULL);
    if (!isChrome)
        return MBJS_NewInt32(ctx, 0);

    WORD ctrlScan = pMapVk ? (WORD)pMapVk(VK_CONTROL, 0) : 0;
    WORD keyScan = pMapVk ? (WORD)pMapVk(vk, 0) : 0;

    INPUT ev;
    UINT total = 0;

    memset(&ev, 0, sizeof(ev));
    ev.type = INPUT_KEYBOARD;
    ev.ki.wVk = VK_CONTROL;
    ev.ki.wScan = ctrlScan;
    total += pSendInput(1, &ev, sizeof(INPUT));
    Sleep(10);

    memset(&ev, 0, sizeof(ev));
    ev.type = INPUT_KEYBOARD;
    ev.ki.wVk = vk;
    ev.ki.wScan = keyScan;
    total += pSendInput(1, &ev, sizeof(INPUT));
    Sleep(10);

    memset(&ev, 0, sizeof(ev));
    ev.type = INPUT_KEYBOARD;
    ev.ki.wVk = vk;
    ev.ki.wScan = keyScan;
    ev.ki.dwFlags = KEYEVENTF_KEYUP;
    total += pSendInput(1, &ev, sizeof(INPUT));
    Sleep(10);

    memset(&ev, 0, sizeof(ev));
    ev.type = INPUT_KEYBOARD;
    ev.ki.wVk = VK_CONTROL;
    ev.ki.wScan = ctrlScan;
    ev.ki.dwFlags = KEYEVENTF_KEYUP;
    total += pSendInput(1, &ev, sizeof(INPUT));

    return MBJS_NewInt32(ctx, total == 4 ? 1 : 0);
}

static int proc_mod_init(MBJSContext *ctx, MBJSModuleDef *m)
{
    const MBJSCFunctionListEntry tab[] = {
        MBJS_CFUNC_DEF("spawn", 4, js_spawn),
        MBJS_CFUNC_DEF("write", 2, js_write),
        MBJS_CFUNC_DEF("read", 1, js_read),
        MBJS_CFUNC_DEF("waitOutput", 2, js_wait_output),
        MBJS_CFUNC_DEF("resize", 3, js_resize),
        MBJS_CFUNC_DEF("isPty", 1, js_is_pty),
        MBJS_CFUNC_DEF("alive", 1, js_alive),
        MBJS_CFUNC_DEF("exitCode", 1, js_exit_code),
        MBJS_CFUNC_DEF("kill", 1, js_kill),
        MBJS_CFUNC_DEF("chromeZoom", 1, js_chrome_zoom),
    };
    return rt.SetModuleExportList(ctx, m, tab, (int)(sizeof(tab) / sizeof(tab[0])));
}

MBJS_MODULE_EXTERN MBJSModuleDef *mbjs_init_module(MBJSContext *ctx, const char *name)
{
    const MBJSCFunctionListEntry tab[] = {
        MBJS_CFUNC_DEF("spawn", 4, js_spawn),
        MBJS_CFUNC_DEF("write", 2, js_write),
        MBJS_CFUNC_DEF("read", 1, js_read),
        MBJS_CFUNC_DEF("waitOutput", 2, js_wait_output),
        MBJS_CFUNC_DEF("resize", 3, js_resize),
        MBJS_CFUNC_DEF("isPty", 1, js_is_pty),
        MBJS_CFUNC_DEF("alive", 1, js_alive),
        MBJS_CFUNC_DEF("exitCode", 1, js_exit_code),
        MBJS_CFUNC_DEF("kill", 1, js_kill),
        MBJS_CFUNC_DEF("chromeZoom", 1, js_chrome_zoom),
    };
    const char *missing = mbjs_runtime_resolve(&rt);
    MBJSModuleDef *m;
    if (missing)
        return NULL;
    m = rt.NewCModule(ctx, name ? name : "mochiproc", proc_mod_init);
    if (!m)
        return NULL;
    if (rt.AddModuleExportList(ctx, m, tab, (int)(sizeof(tab) / sizeof(tab[0]))) != 0)
        return NULL;
    return m;
}
