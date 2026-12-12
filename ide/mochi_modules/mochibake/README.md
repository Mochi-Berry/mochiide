# mochibake — WebView2 host, no bundled browser

`mochibake` is a minimal Chromium WebView host that **does not ship a browser
engine**. Unlike the CEF embedder in `../mochichromium/webview` (which bundles
a ~160MB `libcef.dll`), this app drives **Microsoft WebView2**, whose engine is
the Edge Chromium runtime already installed on Windows 10/11.

The produced `bin/mochibake.exe` is ~3MB and depends on **no bundled
DLL**: the WebView2 loader is linked **statically** (`WebView2LoaderStatic.lib`),
the MinGW runtime (libgcc/libstdc++/libmcfgthread) is linked **statically**
(`-static`), and the engine comes from the OS. The exe imports only OS DLLs, so
you can copy `mochibake.exe` anywhere and run it.

```
mochibake/
  src/mochibake.cc     WebView2 host (Win32 window + COM environment/controller)
  src/msvc_shim.c      plain-C shims for MSVC/libc++ runtime symbols
  src/msvc_alias.s     MSVC-mangled symbol aliases over the shims
  web/                 sample web app loaded by default (index.html/style.css/app.js)
  sdk/                 WebView2 SDK (headers + WebView2LoaderStatic.lib)
  build-mochibake.sh   build script
  bin/                 output: mochibake.exe (standalone) + optional web/
```

## Why the shim + alias files

`WebView2LoaderStatic.lib` is built with MSVC + libc++. Under MinGW it
references MSVC-mangled C++ runtime symbols (`operator new/delete`, `std::nothrow`,
libc++ verbose abort) plus `/GS` cookie and thread-safe-static hooks. `msvc_shim.c`
implements them in plain C; `msvc_alias.s` creates the MSVC-mangled names (GAS
only accepts `?` inside quoted symbol labels). This is what lets the static
loader link without shipping `WebView2Loader.dll`.

`-Wl,--allow-multiple-definition` is used because `WebView2.h` defines every IID
with `__declspec(selectany)` and the static loader defines them too — identical
values, so the linker picking one is safe.

## Build

Requires MinGW-w64 `g++`/`gcc` (tested 15.1). No MSVC, no WebView2Loader.dll.

```sh
sh build-mochibake.sh
```

## Run

```sh
cd bin
./mochibake.exe                              # bundled sample app
./mochibake.exe https://example.com          # any URL
./mochibake.exe --remote-debugging-port=9444 # + DevTools/CDP on :9444
```

No URL → the bundled `web/index.html` loads as
`file://<exe dir>/web/index.html`. If `web/` is not shipped next to the exe, the
**page embedded in the binary** is shown instead (via `NavigateToString`), so the
window is never blank — copy just `mochibake.exe` anywhere and it still renders.
`--remote-debugging-port=PORT` is forwarded to WebView2, exposing the standard
DevTools endpoint (`http://127.0.0.1:PORT/json`) so MochiCode Inspector / the
`mochichromium_cdp` connector can attach.

## Runtime requirement

The machine needs the **WebView2 Runtime** (present by default on Windows 11 and
most Windows 10 via Edge). If missing, the app reports it and exits cleanly.
This is the trade for shipping no engine: the engine is the OS's, kept patched
by Microsoft.

## Verified

- Built clean from source with MinGW g++ → `bin/mochibake.exe` (~3MB, 0 refs to
  `WebView2Loader.dll` and 0 refs to `libmcfgthread-2.dll` — fully static apart
  from OS DLLs).
- Launches the Edge WebView2 runtime (multiple `msedgewebview2.exe` processes).
- **Moved to an empty folder with the exe alone**: still runs and renders the
  embedded fallback page (CDP reports title `mochibake`, `data:text/html`) — not
  blank.
- With `web/` next to it: CDP reports title `mochichromium webview`, `h1`
  rendered, 3 tiles, engine `Chromium 158.0.0.0`, CSS background `rgb(11,15,20)`.
