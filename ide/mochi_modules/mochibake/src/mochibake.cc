/*
 * mochibake.cc — a WebView2 (Edge/Chromium) host that needs NO bundled browser.
 *
 * WHY THIS EXISTS
 * ---------------
 * The CEF embedder (mochichromium/webview) ships a ~160MB libcef.dll. This
 * "mochibake" app instead drives Microsoft WebView2, whose engine is the Edge
 * Chromium runtime ALREADY installed on Windows 10/11. The only thing we link
 * is the tiny WebView2 loader, and we link it STATICALLY
 * (WebView2LoaderStatic.lib), so the produced .exe is self-contained apart
 * from the OS-provided WebView2 runtime — no large DLL to ship.
 *
 * LAYERING
 *   wWinMain                     Win32 window + message loop.
 *   McEnvironmentHandler         CreateCoreWebView2EnvironmentWithOptions
 *                                completion -> create controller.
 *   McControllerHandler          controller ready -> bounds + navigate.
 *
 * The engine comes from the system: if the WebView2 runtime is missing,
 * CreateCoreWebView2EnvironmentWithOptions fails cleanly and we report it.
 *
 * USAGE:  mochibake.exe [url]        (no url -> bundled web/index.html)
 */
#include "WebView2.h"

#include <windows.h>
#include <string>
#include <shlwapi.h>
#include <objbase.h>

/* Target compatible browser version advertised to WebView2 (must match the
 * SDK's CORE_WEBVIEW_TARGET_PRODUCT_VERSION; that macro lives in a WRL-based
 * header we can't use under MinGW, so we inline the value). */
#ifndef CORE_WEBVIEW_TARGET_PRODUCT_VERSION
#define CORE_WEBVIEW_TARGET_PRODUCT_VERSION L"158.0.4370.26"
#endif

namespace {

const wchar_t kClassName[] = L"McBakeWindow";
std::wstring g_initial_url;
bool g_use_builtin_page = false;

/* Built-in fallback page, embedded in the exe so the window is never blank
 * even when web/index.html is not shipped next to the binary. Rendered via
 * NavigateToString. Keep it small and dependency-free (inline CSS). */
const wchar_t kBuiltinHtml[] =
    L"<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\">"
    L"<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    L"<title>mochibake</title><style>"
    L":root{--bg:#0b0f14;--panel:#121923;--line:#22303f;--text:#e6edf3;"
    L"--muted:#8aa0b4;--accent:#3ddc97;--accent2:#4aa8ff}"
    L"html,body{margin:0;height:100%}"
    L"body{display:grid;place-items:center;background:radial-gradient(1200px 600px at 20% -10%,rgba(74,168,255,.18),transparent 60%),radial-gradient(900px 500px at 110% 110%,rgba(61,220,151,.16),transparent 55%),var(--bg);color:var(--text);font-family:'Segoe UI',system-ui,sans-serif}"
    L".card{width:min(680px,92vw);padding:34px 38px;background:linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.01));border:1px solid var(--line);border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.5)}"
    L".dots{display:flex;gap:7px;margin-bottom:16px}"
    L".dots i{width:12px;height:12px;border-radius:50%;display:block}"
    L".dots i:nth-child(1){background:#ff6058}.dots i:nth-child(2){background:#ffbd2e}.dots i:nth-child(3){background:#28c840}"
    L"h1{margin:0 0 6px;font-size:30px;letter-spacing:-.02em}"
    L".accent{color:var(--accent)}.sub{margin:0 0 24px;color:var(--muted);font-size:14.5px;line-height:1.55}"
    L".row{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px}"
    L".tile{padding:16px;background:var(--panel);border:1px solid var(--line);border-radius:12px}"
    L".tile .k{font-size:15px;font-weight:600;color:var(--accent2)}"
    L".tile .v{margin-top:4px;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}"
    L"button{padding:11px 20px;border:0;border-radius:10px;background:linear-gradient(180deg,var(--accent),#2bb87c);color:#05231a;font-weight:700;font-size:14px;cursor:pointer}"
    L"#c{color:var(--muted);margin-left:12px;font-size:14px}"
    L"footer{margin-top:18px;padding-top:14px;border-top:1px solid var(--line);color:var(--muted);font-size:12.5px}"
    L"</style></head><body><main class=\"card\">"
    L"<div class=\"dots\"><i></i><i></i><i></i></div>"
    L"<h1>mochibake <span class=\"accent\">webview</span></h1>"
    L"<p class=\"sub\">Halaman bawaan (tertanam di exe). Halaman ini dirender oleh runtime WebView2/Edge yang ada di OS &mdash; tanpa membundel browser.</p>"
    L"<section class=\"row\">"
    L"<div class=\"tile\"><div class=\"k\" id=\"eng\">&mdash;</div><div class=\"v\">Engine</div></div>"
    L"<div class=\"tile\"><div class=\"k\" id=\"now\">&mdash;</div><div class=\"v\">Waktu render</div></div>"
    L"</section>"
    L"<div><button id=\"b\">Klik saya</button><span id=\"c\">0 klik</span></div>"
    L"<footer id=\"f\">&mdash;</footer>"
    L"</main><script>"
    L"(function(){var m=(navigator.userAgent.match(/Edg\\/[0-9.]+/)||navigator.userAgent.match(/Chrome\\/[0-9.]+/)||[])[0]||'Chromium';"
    L"document.getElementById('eng').textContent=m;"
    L"document.getElementById('now').textContent=new Date().toLocaleTimeString();"
    L"document.getElementById('f').textContent=location.href;"
    L"var n=0;document.getElementById('b').addEventListener('click',function(){document.getElementById('c').textContent=(++n)+' klik';});"
    L"})();</script></body></html>";

class ControllerHandler;   // fwd: stored in a global for WM_SIZE resizing
ControllerHandler *g_controller = nullptr;

/* ---- tiny COM ref-count helper for our handler classes ---- */
class RefCounted {
public:
    ULONG AddRef() { return (ULONG)InterlockedIncrement(&ref_); }
    ULONG Release() {
        ULONG n = (ULONG)InterlockedDecrement(&ref_);
        if (n == 0) delete this;
        return n;
    }
protected:
    virtual ~RefCounted() {}
    LONG ref_ = 1;
};

/* Minimal ICoreWebView2EnvironmentOptions: only AdditionalBrowserArguments is
 * meaningful (used for --remote-debugging-port); the rest are inert. */
class EnvironmentOptions : public ICoreWebView2EnvironmentOptions, public RefCounted {
public:
    void SetArgs(const std::wstring &a) { args_ = a; }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_ICoreWebView2EnvironmentOptions) {
            *ppv = static_cast<ICoreWebView2EnvironmentOptions *>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return RefCounted::AddRef(); }
    ULONG STDMETHODCALLTYPE Release() override { return RefCounted::Release(); }

    HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR *v) override {
        if (!v) return E_POINTER;
        *v = nullptr;
        if (args_.empty()) return S_OK;
        size_t n = (args_.size() + 1) * sizeof(wchar_t);
        *v = (LPWSTR)CoTaskMemAlloc(n);
        if (!*v) return E_OUTOFMEMORY;
        memcpy(*v, args_.c_str(), n);
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE put_AdditionalBrowserArguments(LPCWSTR v) override {
        args_ = v ? v : L"";
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE get_Language(LPWSTR *v) override { if (v) *v = nullptr; return S_OK; }
    HRESULT STDMETHODCALLTYPE put_Language(LPCWSTR) override { return S_OK; }
    HRESULT STDMETHODCALLTYPE get_TargetCompatibleBrowserVersion(LPWSTR *v) override {
        if (!v) return E_POINTER;
        *v = nullptr;
        const wchar_t *ver = CORE_WEBVIEW_TARGET_PRODUCT_VERSION;
        size_t n = (wcslen(ver) + 1) * sizeof(wchar_t);
        *v = (LPWSTR)CoTaskMemAlloc(n);
        if (!*v) return E_OUTOFMEMORY;
        memcpy(*v, ver, n);
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE put_TargetCompatibleBrowserVersion(LPCWSTR) override { return S_OK; }
    HRESULT STDMETHODCALLTYPE get_AllowSingleSignOnUsingOSPrimaryAccount(BOOL *a) override { if (a) *a = FALSE; return S_OK; }
    HRESULT STDMETHODCALLTYPE put_AllowSingleSignOnUsingOSPrimaryAccount(BOOL) override { return S_OK; }
private:
    std::wstring args_;
};

/* Convert wide <-> utf8 (paths/URLs are wide on Windows). */
std::string WideToUtf8(const std::wstring &w)
{
    if (w.empty()) return std::string();
    int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), NULL, 0, NULL, NULL);
    std::string s((size_t)n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &s[0], n, NULL, NULL);
    return s;
}

std::wstring ExeDir()
{
    wchar_t buf[MAX_PATH];
    DWORD n = GetModuleFileNameW(NULL, buf, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) return L".";
    std::wstring p(buf, n);
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? L"." : p.substr(0, slash);
}

/* Default page: bundled web/index.html next to the exe, as file:// URL.
 * If it is not shipped, fall back to the page embedded in the exe (never
 * blank): g_use_builtin_page is set and an empty url is returned. */
std::wstring DefaultPageUrl()
{
    std::wstring page = ExeDir() + L"\\web\\index.html";
    if (GetFileAttributesW(page.c_str()) == INVALID_FILE_ATTRIBUTES) {
        g_use_builtin_page = true;
        return L"";
    }
    std::wstring u = page;
    for (size_t i = 0; i < u.size(); i++)
        if (u[i] == L'\\') u[i] = L'/';
    return L"file:///" + u;
}

/* ---- controller completion handler ---- */
class ControllerHandler
    : public ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,
      public RefCounted {
public:
    ControllerHandler(HWND hwnd) : hwnd_(hwnd) {}

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler) {
            *ppv = static_cast<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return RefCounted::AddRef(); }
    ULONG STDMETHODCALLTYPE Release() override { return RefCounted::Release(); }

    HRESULT STDMETHODCALLTYPE Invoke(HRESULT result,
                                     ICoreWebView2Controller *controller) override {
        if (FAILED(result) || !controller) {
            MessageBoxW(hwnd_, L"WebView2 controller creation failed.\n"
                              L"Is the WebView2 Runtime installed?", L"mochibake", MB_ICONERROR);
            PostQuitMessage(1);
            Release();
            return S_OK;
        }
        controller_ = controller;
        controller_->AddRef();
        g_controller = this;
        AddRef();   /* permanent ref so the global stays valid for WM_SIZE */

        RECT rc;
        GetClientRect(hwnd_, &rc);
        controller_->put_Bounds(rc);
        controller_->put_IsVisible(TRUE);

        ICoreWebView2 *webview = nullptr;
        if (SUCCEEDED(controller_->get_CoreWebView2(&webview)) && webview) {
            webview_ = webview;   // already AddRef'd by get_
            if (g_use_builtin_page)
                webview_->NavigateToString(kBuiltinHtml);
            else
                webview_->Navigate(g_initial_url.c_str());
        }
        Release();
        return S_OK;
    }

    void Resize() {
        if (!controller_) return;
        RECT rc;
        GetClientRect(hwnd_, &rc);
        controller_->put_Bounds(rc);
    }

    ICoreWebView2Controller *controller_ = nullptr;
    ICoreWebView2 *webview_ = nullptr;
private:
    HWND hwnd_;
};

/* ---- environment completion handler ---- */
class EnvironmentHandler
    : public ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,
      public RefCounted {
public:
    EnvironmentHandler(HWND hwnd) : hwnd_(hwnd) {}

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler) {
            *ppv = static_cast<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return RefCounted::AddRef(); }
    ULONG STDMETHODCALLTYPE Release() override { return RefCounted::Release(); }

    HRESULT STDMETHODCALLTYPE Invoke(HRESULT result,
                                     ICoreWebView2Environment *env) override {
        if (FAILED(result) || !env) {
            MessageBoxW(hwnd_, L"WebView2 environment creation failed.\n"
                              L"Install the WebView2 Runtime from Microsoft.", L"mochibake", MB_ICONERROR);
            PostQuitMessage(1);
            Release();
            return S_OK;
        }
        auto *ch = new ControllerHandler(hwnd_);
        env->CreateCoreWebView2Controller(hwnd_, ch);
        Release();
        return S_OK;
    }
private:
    HWND hwnd_;
};

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    switch (msg) {
    case WM_SIZE:
        if (g_controller) g_controller->Resize();
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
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
    return CreateWindowExW(0, kClassName, L"mochibake webview",
                           WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                           CW_USEDEFAULT, CW_USEDEFAULT, 1024, 720,
                           NULL, NULL, hinst, NULL);
}

} // namespace

int APIENTRY wWinMain(HINSTANCE hInstance, HINSTANCE, LPWSTR, int)
{
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);

    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::wstring url = DefaultPageUrl();
    std::wstring browserArgs;
    for (int i = 1; i < argc; i++) {
        std::wstring a = argv[i];
        if (a.rfind(L"--remote-debugging-port=", 0) == 0)
            browserArgs = a;                       /* forwarded to WebView2 */
        else if (!a.empty() && a[0] != L'-')
            url = a;                               /* first bare arg = URL */
    }
    LocalFree(argv);
    g_initial_url = url;

    HWND hwnd = CreateMainWindow();
    if (!hwnd) { CoUninitialize(); return 1; }

    /* user data folder next to the exe (writable). */
    std::wstring udf = ExeDir() + L"\\mochibake-data";

    EnvironmentOptions *opts = nullptr;
    if (!browserArgs.empty()) {
        opts = new EnvironmentOptions();
        opts->SetArgs(browserArgs);
    }

    auto *eh = new EnvironmentHandler(hwnd);
    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
        nullptr, udf.c_str(), opts, eh);
    if (FAILED(hr)) {
        MessageBoxW(hwnd, L"WebView2 runtime not found on this system.",
                    L"mochibake", MB_ICONERROR);
        CoUninitialize();
        return 1;
    }

    MSG msg;
    while (GetMessage(&msg, NULL, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessage(&msg);
    }

    CoUninitialize();
    return 0;
}
