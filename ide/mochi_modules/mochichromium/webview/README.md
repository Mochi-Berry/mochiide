# mochichromium webview — Chromium/CEF embedder

The `webview/` subtree is the **real browser host**: a C++ application that links
the Chromium Embedded Framework (`libcef`) and renders a web page inside a
native Win32 window the program creates itself. This is different from the
CDP connector in the parent directory, which *attaches* to an already-running
browser over the DevTools Protocol. Here the app **is** the browser.

```
webview/
  src/webview_app.cc        the embedder (CefApp/CefClient/LifeSpan/Load + Win32 window)
  web/                       sample web app loaded by default (index.html/style.css/app.js)
  build-webview.sh          builds it (MinGW g++ + gendef/dlltool import lib)
  bin/                       build output: mochichromium_webview.exe + CEF runtime + web/
  sdk/                       CEF 94.4.11 binary distribution (headers + libcef)
```

## What it does

1. Bootstraps CEF (`CefExecuteProcess` for renderer/GPU/utility sub-processes).
2. Creates a Win32 top-level window and hosts a CEF browser as a **child**
   (`CefWindowInfo::SetAsChild(hwnd, rect)`).
3. Runs `CefRunMessageLoop()` so the multi-process Chromium engine spins up
   (browser + renderer + GPU + utility) and the page renders.
4. Software rendering by default (`--disable-gpu`) — works on headless / VM /
   CI hosts without a usable GPU. Add `--enable-gpu` on a real GPU machine.

## Build

Requires MinGW-w64 `g++` (tested with 15.1) and `gendef`/`dlltool` (bundled).

```sh
sh webview/build-webview.sh
```

The script:
- compiles the CEF `libcef_dll_wrapper` (~250 TUs, parallelized),
- compiles `webview_app.cc`,
- generates a MinGW import lib `libcef_mingw.a` from `libcef.dll`
  (the official `libcef.lib` is MSVC and unusable from MinGW),
- links `bin/mochichromium_webview.exe` with the static C++ runtime,
- stages `libcef.dll`, `*.pak`, `icudtl.dat`, `locales/`, snapshot blobs,
  and `libmcfgthread-2.dll` next to the exe.

Object files are written to `$TEMP` (override with `MCR_OBJDIR`) because the
CEF build is large.

## Run

```sh
cd webview/bin
./mochichromium_webview.exe https://example.com
./mochichromium_webview.exe "data:text/html,<h1>hello</h1>"
```

**No URL → the bundled sample app** (`web/index.html`) loads automatically as
`file:///<exe dir>/web/index.html`. It is a small styled page (dark UI, click
counter, live input echo, FPS meter, engine/UA probe) that proves the embedder
renders real HTML/CSS/JS. Edit files in `web/` and they are staged to `bin/web/`
on the next `build-webview.sh` run.

## CEF version

`94.4.11+gc4d96f0+chromium-94.0.4606.81` (Chrome 94). The headers, runtime, and
import lib all come from the same distribution so the ABI matches exactly.
To move to a newer Chromium, drop a new CEF standard distribution into `sdk/`
and update the `SDK=` path in `build-webview.sh`.
