# mochichromium — the C99 adapter + connector for Chromium

`mochichromium` is **not** a browser and **not** Electron. It is a thin
**adapter + connector ("shim")** that gives the lightweight `mbjs` engine
(QuickJS-ng / C99) a real Chromium rendering surface **and** an in-process
**Chrome DevTools Protocol (CDP)** channel, through a pure **C99 ABI** built
around opaque pointers.

It exists so MochiIDE can host a real Chromium view and drive its inspector
without dragging in a second V8, Node.js, or any C++ at its own call sites — the
exact opposite trade-off Electron makes.

```
┌──────────────────────────────────────────────────────────────────────┐
│  mbjs engine (QuickJS-ng, C99)  —  MochiIDE backend + mochicode      │
│      import "mochichromium.dll"  →  mc.engine() / mc.view() / mc.cdp()│
└───────────────────────────────┬──────────────────────────────────────┘
                                │  pure C99 ABI (mochichromium.h)
                                │  opaque handles, extern "C", no C++
┌───────────────────────────────▼──────────────────────────────────────┐
│  mochichromium facade  (src/mc_facade.c + mc_backend.c)               │
│     picks ONE connector backend at link time (the "sunat compile")   │
└───────────────────────────────┬──────────────────────────────────────┘
                                │  internal vtable (mc_backend_internal.h)
        ┌───────────────────────┼───────────────────────────────────┐
        ▼                       ▼                                   ▼
  remote-cdp (C99)        webview2 (.cc, in-proc)          content embedder (.cc)
  launches Chromium/      ICoreWebView2::                  DevToolsAgentHost::
  Edge --remote-          CallDevToolsProtocolMethod       DispatchProtocolMessage
  debugging-pipe,         (in-memory CDP, no port)         (full "sunat compile")
  speaks framed JSON-RPC
  over fd 3/4
```

## The design contract ("sunat compile")

1. **The public header is 100 % C99** ([`include/mochichromium.h`](../include/mochichromium.h)).
   No C++ types, no exceptions, no STL. Safe to include from `gcc -std=c99`,
   from mbjs' dynalib/FFI, or from Zig.
2. **All Chromium/C++ is confined behind one boundary.** `content::WebContents`,
   `DevToolsAgentHost`, `blink`, `viz`, `Skia`, `ICoreWebView2` — none of them
   ever appear in the header. They live in the `.cc` backends behind
   [`src/mc_backend.c`](../src/mc_backend.c).
3. **All handles are opaque.** Callers only hold `mc_engine_t*` / `mc_view_t*`.
4. **Selective linking.** Only the Content embedder + Blink + Skia/Viz
   compositor + DevTools agent are pulled in; consumer-chrome features (Sync,
   autofill, passwords, Chrome extensions, Cast, WebRTC, PDFium, printing) are
   amputated at GN/link time ([`build/mochichromium.gn`](../build/mochichromium.gn))
   and `--gc-sections` drops the dead code the shim never calls.

This is what separates mochichromium from **Electron**: Electron bundles a whole
Chromium *and* a whole Node.js (two V8s, ~150–250 MB, hundreds of MB of RAM).
mochichromium keeps the backend on the lean `mbjs` engine and uses Chromium
*only* as a canvas + inspector, linked down to just the layers it drives.

## Layout

```
mochichromium/
  include/mochichromium.h        public C99 facade (the only installed header)
  build/mochichromium.gn         selective-link GN config for the in-process embedder
  src/
    mc_facade.c                  implements the public entry points
    mc_backend.c                 picks the ONE backend linked in (MOCHICHROMIUM_BACKEND_*)
    mc_backend_internal.h        internal backend vtable (not installed)
    mc_mbjs_module.c             mbjs native-module wrapper (import "mochichromium.dll")
    backends/
      mc_backend_none.c          fallback: reports MC_ERR_BACKEND, always loads
      mc_backend_remote_cdp.c    FUNCTIONAL today: CDP over --remote-debugging-pipe
      mc_connector_webview2.cc   in-process WebView2 connector (needs the SDK; reference)
```

## The facade API

```c
mc_engine_t *mc_engine_create(const char *cache_dir, const char **error_out);
void         mc_engine_destroy(mc_engine_t *engine);
const char  *mc_backend_name(void);      // "remote-cdp" | "webview2" | "none"
int          mc_abi_version(void);

mc_view_t   *mc_view_create(mc_engine_t *eng, const mc_view_config_t *cfg);
void         mc_view_destroy(mc_view_t *view);
mc_status_t  mc_view_load_url(mc_view_t *view, const char *url);
mc_status_t  mc_view_resize(mc_view_t *view, int w, int h);
mc_status_t  mc_view_set_zoom(mc_view_t *view, float zoom);   // lock viewport scale
int          mc_view_cdp_call(mc_view_t *view, const char *method,
                              const char *params_json, char **response_out);
mc_status_t  mc_view_poll(mc_view_t *view, int budget_ms);    // drain CDP events
void         mc_free(void *ptr);
```

`mc_view_config_t` takes a native window handle (HWND / X11 Window / Wayland
surface / `ANativeWindow*`), a size, a **`locked_zoom`** (pins the device scale so
touch/mouse coordinates stay exact — the fix for the "clicks drift off-scale at
non-100 % zoom" class of bug), an optional initial URL, and a
`mc_cdp_event_fn on_cdp_event` callback plus `userdata`.

CDP commands go **in** through `mc_view_cdp_call`; CDP **events** (Overlay,
DOM, CSS, Network, Profiler, …) come **out** through `on_cdp_event`, dispatched
from `mc_view_poll`.

## Backends

### `remote-cdp` — works today, pure C99

Launches (or attaches to) any Chromium-class browser — Edge, Chrome, Chromium,
Chromium WebView — with `--remote-debugging-pipe` and speaks Chromium's native
framed JSON-RPC 2.0 over inherited fds 3/4. No port 9222, no WebSocket, no HTTP.
This is the *same* transport CEF/Content use internally, so it is a genuine CDP
connector, just to an out-of-process browser.

> **Two connectors, two transports.** This facade's `remote-cdp` backend
> *launches* a browser over the **pipe**. The canonical, shipped attach
> connector is [`mochi_modules/mochichromium/`](../mochi_modules/mochichromium/)
> (internal name `mochichromium_cdp`), which instead *attaches to an
> already-running* browser over the **WebSocket** endpoint (`/json/list` →
> `ws://…/devtools/page/<id>`). The WebSocket-attach mode is the one
> `devtoolsService.js` + `mochi.devtools.*` actually use, because it is the only
> mode that works on Android/tablet — there the workbench WebView is already
> live and you cannot spawn a child browser with inherited pipe fds. The
> facade's launch/embed backends are the complementary path for desktop hosts
> that want MochiIDE to own the browser process. See
> [`MOCHICHROMIUM-MBJS-ABI-NOTES.md`](MOCHICHROMIUM-MBJS-ABI-NOTES.md) for the
> mbjs object-helper ABI the connector's JS-facing helpers rely on.

Engine spec (passed as `mc_engine_create`'s `cache_dir`):
`"<browser-exe>|<user-data-dir>|<extra args>"`, e.g.
`"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe|D:/tmp/mcprof|--headless=new"`.
Leave it empty to auto-probe the usual install paths.

Build (no Chromium source needed):

```sh
# Windows (MinGW, pure C99)
gcc -shared -O2 -std=c99 -o mochichromium.dll \
    src/mc_facade.c src/mc_backend.c src/backends/mc_backend_remote_cdp.c \
    src/mc_mbjs_module.c \
    -Iinclude -Isrc -I"E:/bcf/mochiberry" -I"E:/bcf/sevm/native" \
    -DMOCHICHROMIUM_BACKEND_REMOTE_CDP -Wl,--gc-sections

# POSIX
cc -shared -fPIC -O2 -std=c99 -o mochichromium.so <same sources> \
   -Iinclude -Isrc -I<mbjs_runtime_dir> -DMOCHICHROMIUM_BACKEND_REMOTE_CDP
```

### `webview2` — in-process, Windows (reference)

`mc_connector_webview2.cc` reaches the DevTools agent **in-memory** via
`ICoreWebView2::CallDevToolsProtocolMethod` / `add_DevToolsProtocolEventReceived`
— no port, no extra process. This is the "sunat compile" shortcut in its
simplest form. It needs the WebView2 SDK and is built only under
`-DMOCHICHROMIUM_BACKEND_WEBVIEW2`; it is excluded from the default pure-C99
build so it never breaks the shim.

### `content-embedder` — the full "sunat compile" target

The long-term in-process backend: a Content embedder linked per
[`build/mochichromium.gn`](../build/mochichromium.gn), talking to
`content::DevToolsAgentHost::DispatchProtocolMessage` directly. This is what
gives a *single* lean binary that renders the IDE and exposes CDP with no second
browser process. It is a substantial Chromium build; the `remote-cdp` and
`webview2` backends are the stepping stones that let the inspector ship before it.

## mbjs surface

`src/mc_mbjs_module.c` wraps the facade into a normal mbjs native module (same
convention as `mochiproc.c`: resolve the engine ABI from the host image, export a
fixed `mbjs_init_module`). From JS:

```js
import "mochichromium.dll" as mc;

mc.backend();                      // "remote-cdp"
const eng  = mc.engine("msedge.exe|./profile|--headless=new");
const view = mc.view(eng, { url: "http://127.0.0.1:8080", width: 1400, height: 900, zoom: 1.0 });

mc.onEvent((method, params) => {
  if (method === "Overlay.inspectNodeRequested") {
    const box = mc.cdp(view, "DOM.getBoxModel", { nodeId: params.nodeId });
    // draw the box-model in a native 2D inspector window …
  }
});
mc.cdp(view, "Overlay.setInspectMode", { mode: "searchForNode" });
mc.poll(view);                     // call each server tick to pump CDP events
```

`mc.cdp` returns the parsed JSON result object (the wrapper uses the engine's
`MBJS_ParseJSON`), so the inspector works with real values, not raw strings.

## Why this matters for mochicode

`mochicode` runs inside the page (userland JS), so it can never reach the
engine-level instrumentation Chrome DevTools has (real box-model overlay, CSS
cascade, network waterfall, CPU flamegraph, heap snapshot). Those live behind
CDP. mochichromium is the bridge: it hands the same CDP the DevTools use to
`mbjs`/`mochicode` in-process, so a native 2D inspector window (box-model,
waterfall, flamegraph — all drawn by mbjs with C99/Skia) can be built **without
opening a second browser** and without the page having to instrument itself.

Roadmap tie-in: `mochi.pick()` / `mochi.dom()` in the shell already do the
userland half (rect highlight, describe). mochichromium adds the engine half
(true compositor overlay via `Overlay.*`, matched CSS via `CSS.*`, the network
waterfall via `Network.*`).
