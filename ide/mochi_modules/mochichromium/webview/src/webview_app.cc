/*
 * webview_app.cc — minimal CEF 94 embedder ("mochichromium webview").
 *
 * This is the *actual WebView application*: it links the real Chromium/CEF C++
 * classes (via libcef_dll_wrapper) and renders a page inside a native Win32
 * window that the program itself creates. Unlike the CDP connector (which
 * attaches to an external browser), this one IS the browser host.
 *
 * LAYERING (mirrors cefclient / Content Embedder shape):
 *
 *   main()                       CEF bootstrap: sub-process fork, CefInitialize,
 *                                run the Win32 message loop, CefShutdown.
 *   McApp : CefApp               per-process hooks (command-line tweaks).
 *   McClient : CefClient         aggregates handlers; we supply LifeSpan + Load.
 *   McLifeSpanHandler            tracks the browser, closes the app on the last
 *                                window, resizes the child browser with its HWND.
 *   McLoadHandler                surfaces load start/end (title -> window text).
 *
 * WINDOW MODEL: a plain Win32 top-level window (CreateWindowEx) hosts the CEF
 * browser as a CHILD via CefWindowInfo::SetAsChild(hwnd, rect). That is the
 * smallest real embed: no CefWindow/Views dependency, just HWNDs.
 *
 * USAGE:  mochichromium_webview.exe [url] [--debug-port=9222]
 *         (no url -> loads the bundled data/index.html or about:blank)
 */
#include "include/cef_app.h"
#include "include/cef_client.h"
#include "include/cef_browser.h"
#include "include/cef_command_line.h"
#include "include/cef_life_span_handler.h"
#include "include/cef_load_handler.h"
#include "include/wrapper/cef_helpers.h"

#include <windows.h>
#include <string>

namespace {

const wchar_t kClassName[] = L"McWebviewWindow";
std::wstring g_initial_url;

/* Convert UTF-8 (CEF) <-> wide (Win32). */
std::wstring Utf8ToWide(const std::string &s)
{
    if (s.empty()) return std::wstring();
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), NULL, 0);
    std::wstring w((size_t)n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), &w[0], n);
    return w;
}

std::string url_wstring_to_utf8(const std::wstring &w)
{
    if (w.empty()) return std::string();
    int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(),
                                NULL, 0, NULL, NULL);
    std::string s((size_t)n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, NULL, NULL);
    return s;
}

/* Directory of the running exe (no trailing separator). */
std::wstring ExeDir()
{
    wchar_t buf[MAX_PATH];
    DWORD n = GetModuleFileNameW(NULL, buf, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return L".";
    std::wstring p(buf, n);
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? L"." : p.substr(0, slash);
}

/* Default page: the bundled sample web app next to the exe (web/index.html),
 * as a file:// URL. Falls back to about:blank if it is missing. */
std::wstring DefaultPageUrl()
{
    std::wstring page = ExeDir() + L"\\web\\index.html";
    if (GetFileAttributesW(page.c_str()) == INVALID_FILE_ATTRIBUTES)
        return L"about:blank";
    /* file:///E:/.../web/index.html — forward slashes, triple slash. */
    std::wstring u = page;
    for (size_t i = 0; i < u.size(); i++)
        if (u[i] == L'\\') u[i] = L'/';
    return L"file:///" + u;
}

/* ---- life-span handler: owns the browser, sizes the child, closes app ---- */
class McLifeSpanHandler : public CefLifeSpanHandler {
public:
    McLifeSpanHandler() {}

    void OnAfterCreated(CefRefPtr<CefBrowser> browser) override {
        browser_ = browser;
    }

    bool DoClose(CefRefPtr<CefBrowser> browser) override {
        CEF_REQUIRE_UI_THREAD();
        // Let the default teardown proceed; we drop our ref in OnBeforeClose.
        return false;
    }

    void OnBeforeClose(CefRefPtr<CefBrowser> browser) override {
        browser_ = nullptr;
        // Last browser gone -> leave the Win32 message loop.
        CefQuitMessageLoop();
    }

    /* Resize the embedded child browser when its host window resizes. */
    void ResizeBrowser() {
        if (!browser_) return;
        HWND hwnd = (HWND)browser_->GetHost()->GetWindowHandle();
        HWND parent = GetParent(hwnd);
        if (!parent) return;
        RECT r;
        GetClientRect(parent, &r);
        SetWindowPos(hwnd, NULL, 0, 0, r.right - r.left, r.bottom - r.top,
                     SWP_NOZORDER | SWP_NOACTIVATE);
    }

    CefRefPtr<CefBrowser> browser_;
private:
    IMPLEMENT_REFCOUNTING(McLifeSpanHandler);
};

/* ---- load handler: reflect the page title in the window caption ---- */
class McLoadHandler : public CefLoadHandler {
public:
    McLoadHandler() {}
    void OnLoadEnd(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                   int httpStatusCode) override {
        if (!frame->IsMain()) return;
        CefString title = browser->GetMainFrame()->GetURL();
        HWND hwnd = (HWND)browser->GetHost()->GetWindowHandle();
        HWND parent = GetParent(hwnd);
        if (parent) SetWindowTextW(parent, Utf8ToWide(title.ToString()).c_str());
    }
private:
    IMPLEMENT_REFCOUNTING(McLoadHandler);
};

/* ---- client: aggregates handlers + forwards window resize ---- */
class McClient : public CefClient {
public:
    McClient() : lifespan_(new McLifeSpanHandler()), load_(new McLoadHandler()) {}

    CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return lifespan_; }
    CefRefPtr<CefLoadHandler> GetLoadHandler() override { return load_; }

    CefRefPtr<McLifeSpanHandler> lifespan_;
private:
    CefRefPtr<McLoadHandler> load_;
    IMPLEMENT_REFCOUNTING(McClient);
};

/* ---- app: per-process hooks ---- */
class McApp : public CefApp {
public:
    McApp() {}
    void OnBeforeCommandLineProcessing(const CefString &process_type,
                                       CefRefPtr<CefCommandLine> command_line) override {
        if (process_type.empty()) {
            // Software rendering by default: this embedder targets headless /
            // VM / CI hosts without a usable GPU. With GPU disabled CEF uses
            // its software compositor (Skia), so pages still render. Override
            // with --enable-gpu on a real GPU host.
            command_line->AppendSwitch("disable-gpu");
            command_line->AppendSwitch("disable-gpu-compositing");
            command_line->AppendSwitch("disable-gpu-sandbox");
            command_line->AppendSwitchWithValue("log-severity", "error");
        }
    }
private:
    IMPLEMENT_REFCOUNTING(McApp);
};

/* ---- global client + Win32 plumbing ---- */
CefRefPtr<McClient> g_client;

void CreateBrowser(HWND parent)
{
    RECT r;
    GetClientRect(parent, &r);

    CefWindowInfo info;
    info.SetAsChild((CefWindowHandle)parent, r);

    CefBrowserSettings settings;
    /* The default page is a local file:// app; let it load its own CSS/JS and
     * (for convenience) other local resources. Tighten for production. */
    settings.file_access_from_file_urls = STATE_ENABLED;
    settings.universal_access_from_file_urls = STATE_ENABLED;
    CefString url(url_wstring_to_utf8(g_initial_url));
    CefBrowserHost::CreateBrowser(info, g_client, url, settings, nullptr, nullptr);
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    switch (msg) {
    case WM_SIZE:
        if (g_client && g_client->lifespan_)
            g_client->lifespan_->ResizeBrowser();
        return 0;
    case WM_CLOSE:
        // Ask CEF to close the browser; OnBeforeClose posts WM_QUIT.
        if (g_client && g_client->lifespan_ && g_client->lifespan_->browser_)
            g_client->lifespan_->browser_->GetHost()->CloseBrowser(false);
        return 0;
    case WM_DESTROY:
        CefQuitMessageLoop();
        return 0;
    default:
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

HWND CreateMainWindow()
{
    HINSTANCE hinst = GetModuleHandleW(NULL);
    WNDCLASSEXW wc = {};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hinst;
    wc.hCursor = LoadCursor(NULL, IDC_ARROW);
    wc.hbrBackground = (HBRUSH)(COLOR_WINDOW + 1);
    wc.lpszClassName = kClassName;
    RegisterClassExW(&wc);

    return CreateWindowExW(0, kClassName, L"mochichromium webview",
                           WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                           CW_USEDEFAULT, CW_USEDEFAULT, 1024, 720,
                           NULL, NULL, hinst, NULL);
}

} // namespace

int APIENTRY wWinMain(HINSTANCE hInstance, HINSTANCE, LPWSTR, int)
{
    /* Parse argv: first non-flag arg is the URL. No URL -> bundled sample app. */
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::wstring url = DefaultPageUrl();
    for (int i = 1; i < argc; i++) {
        std::wstring a = argv[i];
        if (!a.empty() && a[0] != L'-') { url = a; break; }
    }
    LocalFree(argv);
    g_initial_url = url;

    CefMainArgs main_args(hInstance);

    /* Sub-process fork (renderer/GPU/utility). Returns -1 in the main process. */
    int exit_code = CefExecuteProcess(main_args, new McApp(), nullptr);
    if (exit_code >= 0)
        return exit_code;

    CefSettings settings;
    settings.no_sandbox = true;
    settings.multi_threaded_message_loop = false;
    settings.log_severity = LOGSEVERITY_ERROR;

    if (!CefInitialize(main_args, settings, new McApp(), nullptr))
        return 1;

    HWND hwnd = CreateMainWindow();
    if (!hwnd) {
        CefShutdown();
        return 1;
    }
    g_client = new McClient();
    CreateBrowser(hwnd);
    ShowWindow(hwnd, SW_SHOW);

    /* Canonical Win32 embedder loop: CefRunMessageLoop pumps the thread's
     * message queue (dispatching WM_SIZE/WM_CLOSE to our WndProc too) and
     * drives CEF's browser-process tasks. It returns when CefQuitMessageLoop
     * is called — we do that from OnBeforeClose (last browser gone) and
     * WM_DESTROY. Using a hand-rolled GetMessage loop instead leaves CEF's
     * internal work unscheduled and the renderer never spins up. */
    CefRunMessageLoop();

    g_client = nullptr;
    CefShutdown();
    return 0;
}
