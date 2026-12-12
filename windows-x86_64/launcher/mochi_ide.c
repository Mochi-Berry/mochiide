/*
 * MochiIDE.exe — native Windows launcher for MochiBerry BundleIDE (Mochi IDE).
 *
 * The Windows build is a self-contained MochiBerry image: this launcher, the MochiBerry runtime
 * (usr/bin/mbjs.exe, mbjsc.exe, cmochi.exe, the Node layer and cmochicode_x86_64.dll) and the IDE
 * (ide/). There is NO Kotlin/JVM server anywhere: the IDE is served by mbjs.exe itself.
 *
 * First run asks the user for consent:
 *   "Apakah kamu ingin menginstal MochiBerry agar IDE ini bisa bekerja dengan semestinya?"
 *   Ya    -> copies the runtime + IDE into %LOCALAPPDATA%\MochiBerryIDE, creates shortcuts, starts
 *            the server and opens the browser.
 *   Tidak -> the application closes (no install, nothing runs).
 *
 * CLI (also used by the build / smoke test):
 *   MochiIDE.exe                     run normally (prompt on first run)
 *   MochiIDE.exe --yes               agree to the install without asking (scripted)
 *   MochiIDE.exe --no-browser        start the server without opening the browser
 *   MochiIDE.exe --port <n>          override the server port (default 8080)
 *   MochiIDE.exe --install-dir <d>   install into <d> instead of %LOCALAPPDATA%\MochiBerryIDE
 *   MochiIDE.exe --portable          run from the bundle folder without installing (dev)
 *   MochiIDE.exe --stop              stop the running IDE server from the install dir
 *   MochiIDE.exe --status            report whether the IDE answers
 *   MochiIDE.exe --quiet             no message boxes (scripted installs / CI)
 *   MochiIDE.exe --help
 *
 * Built with MinGW-w64:
 *   x86_64-w64-mingw32-gcc -O2 -municode -mwindows mochi_ide.c mochi_ide.res.o \
 *       -o ../MochiIDE.exe -lwinhttp -lole32 -lshell32 -lshlwapi -luuid
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlwapi.h>
#include <shlobj.h>
#include <objbase.h>
#include <winhttp.h>
#include <tlhelp32.h>
#include <shellapi.h>
#include <stdarg.h>
#include <stdio.h>
#include <wchar.h>

/* ---------------- small helpers ---------------- */

static void wstr_join(wchar_t *dst, size_t cap, const wchar_t *a, const wchar_t *b) {
    if (!dst || cap == 0) return;
    wcsncpy_s(dst, cap, a, _TRUNCATE);
    if (b && *b) wcsncat_s(dst, cap, b, _TRUNCATE);
}

static int wstr_is(const wchar_t *a, const wchar_t *name) {
    return a && name && _wcsicmp(a, name) == 0;
}

static void log_msg(const wchar_t *fmt, ...) {
    wchar_t buf[1024];
    va_list ap;
    va_start(ap, fmt);
    _vsnwprintf_s(buf, _countof(buf), _TRUNCATE, fmt, ap);
    va_end(ap);
    FILE *f = NULL;
    _wfopen_s(&f, L"mochi_ide.log", L"a");
    if (f) { fwprintf(f, L"%ls\r\n", buf); fclose(f); }
}

static int path_exists(const wchar_t *path) {
    return path && GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES;
}

static int file_exists(const wchar_t *path) {
    DWORD a = path ? GetFileAttributesW(path) : INVALID_FILE_ATTRIBUTES;
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

/* ---------------- recursive copy ---------------- */

static int copy_tree(const wchar_t *src, const wchar_t *dst) {
    WIN32_FIND_DATAW fd;
    wchar_t pat[MAX_PATH], s[MAX_PATH], d[MAX_PATH];
    HANDLE h;
    int ok = 1;

    if (!path_exists(dst)) {
        if (!CreateDirectoryW(dst, NULL)) {
            DWORD e = GetLastError();
            if (e != ERROR_ALREADY_EXISTS) { log_msg(L"mkdir failed: %ls (err=%lu)", dst, e); return 0; }
        }
    }
    wstr_join(pat, _countof(pat), src, L"\\*");
    h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE) return 1; /* empty dir is fine */

    do {
        if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0) continue;
        wstr_join(s, _countof(s), src, L"\\");
        wcscat_s(s, _countof(s), fd.cFileName);
        wstr_join(d, _countof(d), dst, L"\\");
        wcscat_s(d, _countof(d), fd.cFileName);
        if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
            ok = copy_tree(s, d) && ok;
        } else if (!CopyFileW(s, d, FALSE)) {
            DWORD e = GetLastError();
            if (e != ERROR_SHARING_VIOLATION) log_msg(L"copy failed: %ls -> %ls (err=%lu)", s, d, e);
            ok = 0;
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return ok;
}

/* ---------------- shortcuts ---------------- */

static int create_shortcut(const wchar_t *lnkPath, const wchar_t *target, const wchar_t *args,
                           const wchar_t *workdir, const wchar_t *desc) {
    HRESULT hr;
    IShellLinkW *sl = NULL;
    IPersistFile *pf = NULL;
    int ok = 0;

    hr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    if (FAILED(hr) && hr != RPC_E_CHANGED_MODE) return 0;
    hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&sl);
    if (SUCCEEDED(hr) && sl) {
        sl->lpVtbl->SetPath(sl, target);
        if (args && *args) sl->lpVtbl->SetArguments(sl, args);
        if (workdir && *workdir) sl->lpVtbl->SetWorkingDirectory(sl, workdir);
        if (desc && *desc) sl->lpVtbl->SetDescription(sl, desc);
        hr = sl->lpVtbl->QueryInterface(sl, &IID_IPersistFile, (void **)&pf);
        if (SUCCEEDED(hr) && pf) {
            hr = pf->lpVtbl->Save(pf, lnkPath, TRUE);
            ok = SUCCEEDED(hr);
            pf->lpVtbl->Release(pf);
        }
        sl->lpVtbl->Release(sl);
    }
    CoUninitialize();
    return ok;
}

static void make_shortcuts(const wchar_t *exePath) {
    wchar_t dir[MAX_PATH], lnk[MAX_PATH], menuDir[MAX_PATH];
    if (SHGetFolderPathW(NULL, CSIDL_PROGRAMS | CSIDL_FLAG_CREATE, NULL, 0, dir) == S_OK) {
        wstr_join(lnk, _countof(lnk), dir, L"\\Mochi IDE.lnk");
        create_shortcut(lnk, exePath, L"", exePath, L"MochiBerry BundleIDE");
    }
    if (SHGetFolderPathW(NULL, CSIDL_DESKTOPDIRECTORY | CSIDL_FLAG_CREATE, NULL, 0, dir) == S_OK) {
        wstr_join(lnk, _countof(lnk), dir, L"\\Mochi IDE.lnk");
        create_shortcut(lnk, exePath, L"", exePath, L"MochiBerry BundleIDE");
    }
    /* "Stop the server" entry (the IDE itself keeps running in the background) */
    if (SHGetFolderPathW(NULL, CSIDL_PROGRAMS | CSIDL_FLAG_CREATE, NULL, 0, dir) == S_OK) {
        wstr_join(menuDir, _countof(menuDir), dir, L"\\Mochi IDE");
        if (!path_exists(menuDir)) CreateDirectoryW(menuDir, NULL);
        wstr_join(lnk, _countof(lnk), menuDir, L"\\Stop IDE Server.lnk");
        create_shortcut(lnk, exePath, L"--stop", exePath, L"Stop the Mochi IDE server");
    }
}

/* ---------------- environment ---------------- */

typedef struct EnvBuf { wchar_t *data; size_t len; size_t cap; } EnvBuf;

static void env_set(EnvBuf *b, const wchar_t *key, const wchar_t *value) {
    size_t klen = wcslen(key);
    size_t need = klen + wcslen(value) + 2; /* "key=value" + NUL */

    if (!b->data) {
        b->cap = 256;
        b->data = (wchar_t *)calloc(b->cap, sizeof(wchar_t));
        b->len = 0;
        if (!b->data) return;
    }
    /* drop an existing entry for this key */
    wchar_t *it = b->data;
    while (it && *it) {
        size_t n = wcslen(it);
        if (_wcsnicmp(it, key, klen) == 0 && it[klen] == L'=') {
            size_t off = (size_t)(it - b->data);
            size_t tail = b->len - (off + n + 1);
            memmove(it, it + n + 1, tail * sizeof(wchar_t));
            b->len -= (n + 1);
            it = b->data + off;
            continue;
        }
        it += n + 1;
    }
    if (b->len + need + 1 > b->cap) {
        size_t cap = b->cap ? b->cap : 256;
        while (cap < b->len + need + 1) cap *= 2;
        wchar_t *nd = (wchar_t *)realloc(b->data, cap * sizeof(wchar_t));
        if (!nd) return;
        b->data = nd;
        b->cap = cap;
    }
    wchar_t *slot = b->data + b->len;
    _snwprintf_s(slot, need, _TRUNCATE, L"%ls=%ls", key, value);
    b->len += need;
    b->data[b->len] = 0; /* block terminator */
}

/* ---------------- http (WinHTTP) ---------------- */

static int http_ok(const wchar_t *host, int port, const wchar_t *path) {
    BOOL ok = FALSE;
    HINTERNET ses = WinHttpOpen(L"MochiIDE", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!ses) return 0;
    HINTERNET con = WinHttpConnect(ses, host, (INTERNET_PORT)port, 0);
    if (con) {
        HINTERNET req = WinHttpOpenRequest(con, L"GET", path, NULL, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (req) {
            if (WinHttpSendRequest(req, NULL, 0, NULL, 0, 0, 0) && WinHttpReceiveResponse(req, NULL)) {
                DWORD status = 0, size = sizeof(status);
                if (WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                        WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX)) {
                    ok = (status >= 200 && status < 300);
                }
            }
            WinHttpCloseHandle(req);
        }
        WinHttpCloseHandle(con);
    }
    WinHttpCloseHandle(ses);
    return ok;
}

/* ---------------- server process ---------------- */

static int start_server(const wchar_t *installDir, const wchar_t *mbjsExe, int port, int openBrowser, int quiet) {
    wchar_t ideRoot[MAX_PATH], cmd[MAX_PATH + 32];
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    EnvBuf env = { 0, 0, 0 };
    wchar_t sevm[MAX_PATH], bin[MAX_PATH], portStr[16], url[64], nativeRoot[MAX_PATH];
    int launched = 0;

    wstr_join(ideRoot, _countof(ideRoot), installDir, L"\\ide");
    wstr_join(sevm, _countof(sevm), ideRoot, L"\\vendor\\sevm");
    wstr_join(bin, _countof(bin), installDir, L"\\usr\\bin\\mbjs.exe");
    /* bundled native modules (mochinode_net, node layer extras) live in usr/lib/mochiberry */
    wstr_join(nativeRoot, _countof(nativeRoot), installDir, L"\\usr\\lib\\mochiberry");
    for (wchar_t *p = nativeRoot; *p; p++) if (*p == L'\\') *p = L'/';
    _snwprintf_s(portStr, _countof(portStr), _TRUNCATE, L"%d", port);
    _snwprintf_s(cmd, _countof(cmd), _TRUNCATE, L"\"%ls\" -m src/server.js", mbjsExe);

    wchar_t *parentEnv = GetEnvironmentStringsW();
    if (parentEnv) {
        size_t n = 0;
        while (parentEnv[n]) n += wcslen(parentEnv + n) + 1;
        env.len = n;
        env.cap = n + 64;
        env.data = (wchar_t *)malloc(env.cap * sizeof(wchar_t));
        if (env.data) memcpy(env.data, parentEnv, (n + 1) * sizeof(wchar_t));
        FreeEnvironmentStringsW(parentEnv);
    }
    if (!env.data) { env.cap = 256; env.data = (wchar_t *)calloc(env.cap, sizeof(wchar_t)); env.len = 0; }
    env_set(&env, L"MBBIDE_PORT", portStr);
    env_set(&env, L"MOCHI_SEVM_ROOT", sevm);
    env_set(&env, L"MOCHI_NATIVE_PATH", nativeRoot);
    env_set(&env, L"MBJS_BIN", bin);
    env_set(&env, L"MOCHIBERRY_BIN", bin);
    env_set(&env, L"MBJS_NO_EXIT_ON_REJECTION", L"1");
    env_set(&env, L"MBBIDE_UI", L"public");

    ZeroMemory(&si, sizeof(si)); si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));

    /* The server gets its own log file as stdio: a detached child must not inherit the
       launcher's console pipes - that hangs mbjs at startup and keeps the parent's shell open. */
    wchar_t logDir[MAX_PATH], logPath[MAX_PATH];
    wstr_join(logDir, _countof(logDir), ideRoot, L"\\.ide");
    if (!path_exists(logDir)) SHCreateDirectoryExW(NULL, logDir, NULL);
    wstr_join(logPath, _countof(logPath), logDir, L"\\server.log");
    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.lpSecurityDescriptor = NULL;
    sa.bInheritHandle = TRUE;
    HANDLE hLog = CreateFileW(logPath, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE,
                              &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    HANDLE hNul = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                              &sa, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);

    /* STARTUPINFOEX + handle list: only the log file (and NUL for stdin) is inherited, never the
       launcher's own console handles. */
    SIZE_T attrSize = 0;
    InitializeProcThreadAttributeList(NULL, 1, 0, &attrSize);
    LPPROC_THREAD_ATTRIBUTE_LIST attrList = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, attrSize);
    STARTUPINFOEXW siex;
    ZeroMemory(&siex, sizeof(siex));
    siex.StartupInfo.cb = sizeof(STARTUPINFOEXW);
    DWORD flags = CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS | CREATE_UNICODE_ENVIRONMENT;
    if (attrList && InitializeProcThreadAttributeList(attrList, 1, 0, &attrSize)) {
        HANDLE inherit[2] = { hLog, hNul };
        if (UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherit, sizeof(inherit), NULL, NULL)) {
            siex.lpAttributeList = attrList;
            siex.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            siex.StartupInfo.hStdInput = hNul;
            siex.StartupInfo.hStdOutput = hLog;
            siex.StartupInfo.hStdError = hLog;
            flags |= EXTENDED_STARTUPINFO_PRESENT;
        }
    }

    /* Detached: the IDE keeps serving when this launcher exits (services stay up, not paused). */
    if (CreateProcessW(mbjsExe, cmd, NULL, NULL, TRUE, flags, env.data, ideRoot, &siex.StartupInfo, &pi)) {
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        launched = 1;
        log_msg(L"started: %ls (port %d, log %ls)", mbjsExe, port, logPath);
    } else {
        log_msg(L"CreateProcess failed (err=%lu) for %ls", GetLastError(), mbjsExe);
        wchar_t buf[512];
        _snwprintf_s(buf, _countof(buf), _TRUNCATE,
            L"Gagal memulai server Mochi IDE.\n\nCould not start the Mochi IDE server.\n\n%ls", mbjsExe);
        MessageBoxW(NULL, buf, L"Mochi IDE", MB_OK | MB_ICONERROR);
    }
    if (attrList) {
        DeleteProcThreadAttributeList(attrList);
        HeapFree(GetProcessHeap(), 0, attrList);
    }
    if (hLog != INVALID_HANDLE_VALUE) CloseHandle(hLog);
    if (hNul != INVALID_HANDLE_VALUE) CloseHandle(hNul);
    if (env.data) free(env.data);
    if (!launched) return 0;

    _snwprintf_s(url, _countof(url), _TRUNCATE, L"http://127.0.0.1:%d", port);
    for (int i = 0; i < 200; i++) {
        if (http_ok(L"127.0.0.1", port, L"/api/version")) {
            log_msg(L"server ready: %ls", url);
            if (openBrowser) ShellExecuteW(NULL, L"open", url, NULL, NULL, SW_SHOWNORMAL);
            return 1;
        }
        Sleep(300);
    }
    wchar_t buf[512];
    _snwprintf_s(buf, _countof(buf), _TRUNCATE,
        L"Server Mochi IDE belum siap di %ls.\n\nBuka %ls di browser secara manual.", url, url);
    if (!quiet) MessageBoxW(NULL, buf, L"Mochi IDE", MB_OK | MB_ICONWARNING);
    return 0;
}

static int stop_server(const wchar_t *installDir) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    PROCESSENTRY32W pe;
    int killed = 0;
    /* compare with forward slashes on both sides (the install dir may come from the shell) */
    wchar_t root[MAX_PATH];
    wcsncpy_s(root, _countof(root), installDir, _TRUNCATE);
    for (wchar_t *p = root; *p; p++) if (*p == L'\\') *p = L'/';
    if (snap == INVALID_HANDLE_VALUE) return 0;
    pe.dwSize = sizeof(pe);
    if (Process32FirstW(snap, &pe)) {
        do {
            if (_wcsicmp(pe.szExeFile, L"mbjs.exe") == 0) {
                HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
                if (h) {
                    wchar_t img[MAX_PATH]; DWORD sz = _countof(img);
                    if (QueryFullProcessImageNameW(h, 0, img, &sz)) {
                        for (wchar_t *p = img; *p; p++) if (*p == L'\\') *p = L'/';
                        if (_wcsnicmp(img, root, wcslen(root)) == 0) {
                            TerminateProcess(h, 0);
                            killed++;
                            log_msg(L"stopped server pid %lu (%ls)", pe.th32ProcessID, img);
                        }
                    }
                    CloseHandle(h);
                }
            }
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return killed;
}

/* ---------------- main ---------------- */

static void usage(void) {
    MessageBoxW(NULL,
        L"Mochi IDE (MochiBerry BundleIDE)\n\n"
        L"MochiIDE.exe                run the IDE (asks to install MochiBerry on first run)\n"
        L"MochiIDE.exe --yes          accept the install without asking\n"
        L"MochiIDE.exe --no-browser   start the server without opening the browser\n"
        L"MochiIDE.exe --port <n>     server port (default 8080)\n"
        L"MochiIDE.exe --install-dir <d>  install into <d>\n"
        L"MochiIDE.exe --portable     run from the bundle folder (dev)\n"
        L"MochiIDE.exe --stop         stop the running IDE server\n"
        L"MochiIDE.exe --status       report whether the IDE answers\n"
        L"MochiIDE.exe --quiet        no message boxes (scripted installs)\n",
        L"Mochi IDE", MB_OK);
}

int WINAPI wWinMain(HINSTANCE hInst, HINSTANCE hPrev, PWSTR cmdLine, int show) {
    int argc = 0;
    wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    int yes = 0, noBrowser = 0, portable = 0, wantStop = 0, wantStatus = 0, quiet = 0;
    int port = 8080;
    wchar_t customDir[MAX_PATH] = L"";

    (void)hInst; (void)hPrev; (void)cmdLine; (void)show;

    for (int i = 1; i < argc; i++) {
        const wchar_t *a = argv[i];
        if (wstr_is(a, L"--help") || wstr_is(a, L"-h") || wstr_is(a, L"/?")) { usage(); return 0; }
        else if (wstr_is(a, L"--yes")) yes = 1;
        else if (wstr_is(a, L"--quiet")) quiet = 1;
        else if (wstr_is(a, L"--no-browser")) noBrowser = 1;
        else if (wstr_is(a, L"--portable")) portable = 1;
        else if (wstr_is(a, L"--stop")) wantStop = 1;
        else if (wstr_is(a, L"--status")) wantStatus = 1;
        else if (wstr_is(a, L"--port")) { if (i + 1 < argc) { int v = _wtoi(argv[++i]); if (v > 0 && v < 65536) port = v; } }
        else if (wstr_is(a, L"--install-dir")) { if (i + 1 < argc) wcsncpy_s(customDir, _countof(customDir), argv[++i], _TRUNCATE); }
    }
    if (argv) LocalFree(argv);

    if (wantStatus) return http_ok(L"127.0.0.1", port, L"/api/version") ? 0 : 1;

    wchar_t exePath[MAX_PATH], exeDir[MAX_PATH];
    GetModuleFileNameW(NULL, exePath, _countof(exePath));
    wcsncpy_s(exeDir, _countof(exeDir), exePath, _TRUNCATE);
    wchar_t *slash = wcsrchr(exeDir, L'\\');
    if (slash) *slash = 0;

    wchar_t bundleUsr[MAX_PATH], bundleIde[MAX_PATH], bundleMbjs[MAX_PATH];
    wstr_join(bundleUsr, _countof(bundleUsr), exeDir, L"\\usr");
    wstr_join(bundleIde, _countof(bundleIde), exeDir, L"\\ide");
    wstr_join(bundleMbjs, _countof(bundleMbjs), bundleUsr, L"\\bin\\mbjs.exe");

    /* install dir */
    wchar_t installDir[MAX_PATH], marker[MAX_PATH], installedMbjs[MAX_PATH];
    if (customDir[0]) wcsncpy_s(installDir, _countof(installDir), customDir, _TRUNCATE);
    else {
        wchar_t local[MAX_PATH];
        if (SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA | CSIDL_FLAG_CREATE, NULL, 0, local) != S_OK)
            wcscpy_s(local, _countof(local), L"C:\\Users\\Public");
        wstr_join(installDir, _countof(installDir), local, L"\\MochiBerryIDE");
    }
    wstr_join(marker, _countof(marker), installDir, L"\\.installed");
    wstr_join(installedMbjs, _countof(installedMbjs), installDir, L"\\usr\\bin\\mbjs.exe");

    if (wantStop) {
        int n = stop_server(installDir);
        wchar_t buf[256];
        _snwprintf_s(buf, _countof(buf), _TRUNCATE,
            n > 0 ? L"Server IDE dihentikan (%d proses).\n\nIDE server stopped." : L"Tidak ada server IDE yang berjalan dari folder instalasi ini.\n\nNo IDE server running from this install.",
            n);
        if (!quiet) MessageBoxW(NULL, buf, L"Mochi IDE", MB_OK | MB_ICONINFORMATION);
        return n > 0 ? 0 : 1;
    }

    if (portable) {
        if (!file_exists(bundleMbjs)) {
            MessageBoxW(NULL, L"usr\\bin\\mbjs.exe tidak ditemukan di folder ini.\n\nNo MochiBerry runtime next to this executable.", L"Mochi IDE", MB_OK | MB_ICONERROR);
            return 2;
        }
        return start_server(exeDir, bundleMbjs, port, !noBrowser, quiet) ? 0 : 1;
    }

    int installed = file_exists(installedMbjs) && file_exists(marker);
    if (!installed) {
        if (!file_exists(bundleMbjs)) {
            wchar_t buf[512];
            _snwprintf_s(buf, _countof(buf), _TRUNCATE,
                L"Paket Mochi IDE tidak lengkap: %ls tidak ditemukan.\n\n"
                L"The MochiBerry runtime is missing - this build is incomplete. Extract the whole release folder.",
                bundleMbjs);
            MessageBoxW(NULL, buf, L"Mochi IDE", MB_OK | MB_ICONERROR);
            return 2;
        }
        if (!yes) {
            wchar_t prompt[1024];
            _snwprintf_s(prompt, _countof(prompt), _TRUNCATE,
                L"Apakah kamu ingin menginstal MochiBerry agar IDE ini bisa bekerja dengan semestinya?\n\n"
                L"Do you want to install MochiBerry so this IDE works properly?\n\n"
                L"MochiBerry akan dipasang ke:\n%ls\n\n"
                L"Jika kamu memilih Tidak, aplikasi akan ditutup.\n"
                L"If you choose No, the application will close.",
                installDir);
            int r = MessageBoxW(NULL, prompt, L"Mochi IDE", MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON1);
            if (r != IDYES) {
                log_msg(L"install declined by the user; closing");
                return 0; /* the user disagreed: close the application */
            }
        }

        wchar_t usrDst[MAX_PATH], ideDst[MAX_PATH], assetsSrc[MAX_PATH], assetsDst[MAX_PATH];
        wstr_join(usrDst, _countof(usrDst), installDir, L"\\usr");
        wstr_join(ideDst, _countof(ideDst), installDir, L"\\ide");
        wstr_join(assetsSrc, _countof(assetsSrc), exeDir, L"\\assets");
        wstr_join(assetsDst, _countof(assetsDst), installDir, L"\\assets");

        log_msg(L"installing to %ls", installDir);
        if (!path_exists(installDir)) {
            int rc = SHCreateDirectoryExW(NULL, installDir, NULL);
            if (rc != ERROR_SUCCESS && rc != ERROR_ALREADY_EXISTS) log_msg(L"mkdir failed: %ls (err=%d)", installDir, rc);
        }
        int ok = 1;
        if (path_exists(bundleUsr)) ok = copy_tree(bundleUsr, usrDst) && ok; else ok = 0;
        if (path_exists(bundleIde)) ok = copy_tree(bundleIde, ideDst) && ok; else ok = 0;
        if (path_exists(assetsSrc)) ok = copy_tree(assetsSrc, assetsDst) && ok;
        if (!ok) log_msg(L"install incomplete: one or more trees failed to copy");

        /* marker: only a complete copy counts as installed */
        if (ok) {
            HANDLE mf = CreateFileW(marker, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
            if (mf != INVALID_HANDLE_VALUE) CloseHandle(mf);
        }

        installed = file_exists(installedMbjs);
        if (!installed) {
            MessageBoxW(NULL, L"Instalasi gagal: MochiBerry tidak dapat disalin.\n\nInstall failed: could not copy the MochiBerry runtime.", L"Mochi IDE", MB_OK | MB_ICONERROR);
            return 3;
        }
        make_shortcuts(exePath);
        if (!quiet) MessageBoxW(NULL, L"MochiBerry berhasil diinstal. Server IDE akan dimulai.\n\nMochiBerry installed. Starting the IDE server...", L"Mochi IDE", MB_OK | MB_ICONINFORMATION);
    }

    return start_server(installDir, installedMbjs, port, !noBrowser, quiet) ? 0 : 1;
}
