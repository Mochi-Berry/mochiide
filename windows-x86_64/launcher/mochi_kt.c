/* mochi-ide.exe - MBBIDE app launcher (Windows).
 *
 * Starts the bundled Kotlin IDE server (jlink runtime + mochi-ide-server.jar)
 * from the same folder and forwards every argument to it (--no-window, --port,
 * --stop, ...). The Kotlin server opens the IDE window with the OS web engine
 * (Microsoft Edge --app = the WebView2 engine) and stops when it is closed.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <wchar.h>
#include <string.h>

#define CMD_MAX 8192
#define PATH_MAX_LEN MAX_PATH

static void append_arg(wchar_t *cmd, size_t cap, const wchar_t *arg)
{
    size_t len = wcslen(cmd);
    if (len > 0 && cmd[len - 1] != L' ') {
        wcscat_s(cmd, cap, L" ");
        len = wcslen(cmd);
    }
    if (wcschr(arg, L' ')) {
        wcscat_s(cmd, cap, L"\"");
        wcscat_s(cmd, cap, arg);
        wcscat_s(cmd, cap, L"\"");
    } else {
        wcscat_s(cmd, cap, arg);
    }
}

int wmain(int argc, wchar_t **argv)
{
    wchar_t exe_dir[PATH_MAX_LEN];
    wchar_t java_exe[PATH_MAX_LEN];
    wchar_t jar_path[PATH_MAX_LEN];
    wchar_t cmd[CMD_MAX];
    wchar_t *slash;
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD code = 0;
    int i;

    if (!GetModuleFileNameW(NULL, exe_dir, PATH_MAX_LEN)) {
        fwprintf(stderr, L"Mochi IDE: cannot locate the launcher.\n");
        return 2;
    }
    slash = wcsrchr(exe_dir, L'\\');
    if (!slash) {
        fwprintf(stderr, L"Mochi IDE: unexpected launcher path.\n");
        return 2;
    }
    *slash = 0;

    _snwprintf_s(java_exe, PATH_MAX_LEN, _TRUNCATE, L"%s\\runtime\\bin\\javaw.exe", exe_dir);
    _snwprintf_s(jar_path, PATH_MAX_LEN, _TRUNCATE, L"%s\\mochi-ide-server.jar", exe_dir);

    if (GetFileAttributesW(java_exe) == INVALID_FILE_ATTRIBUTES ||
        GetFileAttributesW(jar_path) == INVALID_FILE_ATTRIBUTES) {
        fwprintf(stderr, L"Mochi IDE: app not found.\n\n  %s\n  %s\n\n"
                         L"Install the full package before launching.\n", java_exe, jar_path);
        return 2;
    }

    _snwprintf_s(cmd, CMD_MAX, _TRUNCATE, L"\"%s\" -jar \"%s\"", java_exe, jar_path);
    for (i = 1; i < argc; i++)
        append_arg(cmd, CMD_MAX, argv[i]);

    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));

    if (!CreateProcessW(java_exe, cmd, NULL, NULL, FALSE, 0, NULL, exe_dir, &si, &pi)) {
        fwprintf(stderr, L"Mochi IDE: cannot start the JVM launcher (error %lu).\n", GetLastError());
        return 3;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    return (int)code;
}