/*
 * mc_connector_webview2.cc — in-process WebView2 connector (Windows).
 *
 * STATUS: reference implementation of the C++/COM HALF of mochichromium. It is
 * compiled ONLY when MOCHICHROMIUM_BACKEND_WEBVIEW2 is defined AND the
 * WebView2 SDK (WebView2.h + WebView2Loader) is on the include/lib path. It is
 * deliberately excluded from the default pure-C99 build (mc_backend.c falls
 * back to "remote-cdp"/"none"), so this file never breaks the shim build.
 *
 * WHY THIS FILE IS .cc
 * --------------------
 * WebView2 is a COM API. Even though ICoreWebView2 is a C-compatible vtable, the
 * loader (CreateCoreWebView2EnvironmentWithOptions) and the event-infrastructure
 * (ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler ...) are C++.
 * This is exactly the C++ the facade hides: every COM type below is confined to
 * this .cc and never appears in mochichromium.h.
 *
 * IN-PROCESS CDP (the whole point)
 * --------------------------------
 * WebView2 needs NO --remote-debugging-port. Once the environment is created we
 * call ICoreWebView2::CallDevToolsProtocolMethod() to send CDP commands and
 * ICoreWebView2::add_DevToolsProtocolEventReceived() to receive events — the
 * DevTools agent is reached in-memory, the same "sunat compile" shortcut the
 * full Chromium embedder (DevToolsAgentHost::DispatchProtocolMessage) offers.
 *
 * BUILD (selective link)
 * ----------------------
 *   clang++ -std=c++17 -DMOCHICHROMIUM_BACKEND_WEBVIEW2 \
 *     -I<webview2-sdk>/include src/mc_connector_webview2.cc src/mc_facade.c \
 *     src/mc_backend.c -ldl? no -> -lWebView2 -lole32 -lws2_32 -Wl,--gc-sections
 * Consumer-chromium features are absent because WebView2 ships them disabled;
 * a full Content-embedder build amputates them via build/mochichromium.gn.
 */
#include "backends/mc_backend_webview2.h"
#include "mochichromium.h"

#include <windows.h>
#include <wrl.h>                 // Microsoft::WRL::ComPtr (WIL also works)
#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>
#include <string>
#include <cstring>

using namespace Microsoft::WRL;

namespace {

/* Map a view handle to its COM objects + callback. */
struct WebViewState {
    ComPtr<ICoreWebView2>           webview;
    ComPtr<ICoreWebView2Controller> controller;
    mc_cdp_event_fn                 on_event;
    void                           *userdata;
    EventRegistrationToken          cdp_token;
};

static std::wstring widen(const char *s)
{
    if (!s) return std::wstring();
    int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    std::wstring w(n ? n - 1 : 0, L'\0');
    if (n) MultiByteToWideChar(CP_UTF8, 0, s, -1, &w[0], n);
    return w;
}

/* ICoreWebView2DevToolsProtocolEventReceivedHandler: forwards CDP events to the
 * registered mc_cdp_event_fn. This is the only glue the facade's callback needs. */
class CdpEventHandler : public RuntimeClass<RuntimeClassFlags<ClassicCom>,
                                            ICoreWebView2DevToolsProtocolEventReceivedHandler> {
public:
    explicit CdpEventHandler(WebViewState *st) : st_(st) {}
    STDMETHOD(Invoke)(ICoreWebView2 *, ICoreWebView2DevToolsProtocolEventReceivedEventArgs *args)
    {
        if (!st_ || !st_->on_event) return S_OK;
        LPWSTR method = nullptr, json = nullptr;
        if (SUCCEEDED(args->get_Name(&method)) && SUCCEEDED(args->get_ParameterObjectAsJson(&json))) {
            /* Narrow to UTF-8 for the C99 callback; owned by the callee copy. */
            int mn = WideCharToMultiByte(CP_UTF8, 0, method, -1, NULL, 0, NULL, NULL);
            int jn = WideCharToMultiByte(CP_UTF8, 0, json, -1, NULL, 0, NULL, NULL);
            std::string m(mn ? mn - 1 : 0, '\0'), j(jn ? jn - 1 : 0, '\0');
            if (mn) WideCharToMultiByte(CP_UTF8, 0, method, -1, &m[0], mn, NULL, NULL);
            if (jn) WideCharToMultiByte(CP_UTF8, 0, json, -1, &j[0], jn, NULL, NULL);
            st_->on_event(m.c_str(), j.c_str(), st_->userdata);
        }
        if (method) CoTaskMemFree(method);
        if (json) CoTaskMemFree(json);
        return S_OK;
    }
private:
    WebViewState *st_;
};

} // namespace

extern "C" {

static mc_status_t wv_engine_create(mc_engine_t **out, const char *cache_dir)
{
    /* A full engine_create would run CreateCoreWebView2EnvironmentWithOptions
     * here and pump its completion handler. The environment owns the browser
     * process + user-data folder (cache_dir). Returned as an opaque mc_engine_t. */
    (void)out; (void)cache_dir;
    return MC_ERR_UNSUPPORTED;  /* wire up when the SDK build is enabled */
}

static void wv_engine_destroy(mc_engine_t *e) { (void)e; }

static mc_status_t wv_view_create(mc_engine_t *eng, const mc_view_config_t *cfg, mc_view_t **out)
{
    (void)eng; (void)cfg; (void)out;
    /* CreateCoreWebView2Controller(host_hwnd, ...) -> put_Bounds(cfg->w,h)
     * -> put_ZoomFactor(cfg->locked_zoom) -> add_DevToolsProtocolEventReceived
     * (CdpEventHandler) -> store WebViewState as mc_view_t*. */
    return MC_ERR_UNSUPPORTED;
}

static void wv_view_destroy(mc_view_t *v) { (void)v; }

static mc_status_t wv_view_load_url(mc_view_t *v, const char *url)
{
    (void)v;
    /* state->webview->Navigate(widen(url).c_str()); */
    (void)url;
    return MC_ERR_UNSUPPORTED;
}

static mc_status_t wv_view_resize(mc_view_t *v, int w, int h)
{
    (void)v; (void)w; (void)h;
    /* state->controller->put_Bounds(RECT{0,0,w,h}); zoom stays locked. */
    return MC_ERR_UNSUPPORTED;
}

static mc_status_t wv_view_set_zoom(mc_view_t *v, float zoom)
{
    (void)v;
    /* state->webview->put_ZoomFactor((double)zoom); — locks viewport scale so
     * touch/mouse coordinates stay exact (see facade locked_zoom). */
    (void)zoom;
    return MC_ERR_UNSUPPORTED;
}

static int wv_view_cdp_call(mc_view_t *v, const char *method, const char *params_json, char **response_out)
{
    (void)v;
    if (response_out) *response_out = NULL;
    /* state->webview->CallDevToolsProtocolMethod(widen(method).c_str(),
     *   widen(params_json).c_str(), handler);
     * The in-process answer arrives through the handler (or the registered
     * event callback) — no port, no WebSocket, no extra process. */
    (void)method; (void)params_json;
    return MC_ERR_UNSUPPORTED;
}

static mc_status_t wv_view_poll(mc_view_t *v, int budget_ms)
{
    /* WebView2 pumps on the Win32 message loop of the host window; the mbjs UI
     * thread already runs that loop, so poll is a no-op here. */
    (void)v; (void)budget_ms;
    return MC_OK;
}

static void wv_free(void *p) { free(p); }

} // extern "C"

const mc_backend_t mc_backend_webview2 = {
    "webview2",
    wv_engine_create,
    wv_engine_destroy,
    wv_view_create,
    wv_view_destroy,
    wv_view_load_url,
    wv_view_resize,
    wv_view_set_zoom,
    wv_view_cdp_call,
    wv_view_poll,
    wv_free
};