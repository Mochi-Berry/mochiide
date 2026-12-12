# MochiBerry BundleIDE (MBBIDE)

<p align="center">
  <img src="./assets/logos/mochiide-logo-1.png" alt="MochiBerry BundleIDE Logo" width="160" />
</p>

**MochiBerry BundleIDE (MBBIDE)** is a Pure **HRVM Stack** IDE (**HonoJS + Rspack + VueJS 3 + MochiBerry `mbjs`**) built with zero Node/npm build runtime required on startup. It features a **Y2K Pastel Scrapbook** UI alongside a **100% VS Code Flat Panel** toggle, VS Code Extension Host compatibility, media viewer & custom video player, workspace search across code & media/files, and **Hotspot Remote Workspace** multi-device hosting.

> **Stack rename:** the project previously described itself as the **EVVM** stack
> (ExpressJS + Vite + VueJS + MochiBerry). ExpressJS and Vite are gone — the HTTP
> layer is now **Hono** and the bundler is now **Rspack** — so the stack is **HRVM**.

---

## HRVM Stack

| Letter | Technology | Role in MBBIDE |
| :--- | :--- | :--- |
| **H** | **HonoJS** (`hono`, `@hono/node-server`) | HTTP/API layer. Served by MochiBerry (`src/server.js`) for the embedded UI, and by the optional SFC dev/API server. |
| **R** | **Rspack** (`@rspack/core`, `rspack-vue-loader`) | Bundler for the Vue 3 SFC frontend (`src/` → `dist/`) and for generated HRVM starter projects. |
| **V** | **VueJS 3** (`vue`, `@vue/compiler-sfc`) | Component-based frontend, both the SFC app and the `public/` workbench. |
| **M** | **MochiBerry** (`mbjs` / `mbjsc`) | Script execution runtime and embedded host; the system JavaScript runtime (no Node.js). |

Measured Rspack-on-MochiBerry notes and numbers: [`ide/docs/HRVM-RSPACK.md`](ide/docs/HRVM-RSPACK.md)
(benchmark JSON: [`ide/docs/hvm-bench.json`](ide/docs/hvm-bench.json)).

---

## Brand Logos (6 Variants)

All 6 official MochiBerry BundleIDE logos are automatically synced from `WindowsPowerShell` into `assets/logos/` and `ide/public/assets/logos/` on server boot (`src/server/logoAssets.js`), with Logo 1 powering the browser favicon:

| # | Preview | Variant | File Path |
| :---: | :---: | :--- | :--- |
| **1** | <img src="./assets/logos/mochiide-logo-1.png" alt="Logo 1" width="110" /> | **Notebook Split + Pink Mascot Badge** *(Aligned 1280×1280, Favicon)* | [`assets/logos/mochiide-logo-1.png`](./assets/logos/mochiide-logo-1.png) |
| **2** | <img src="./assets/logos/mochiide-logo-2.png" alt="Logo 2" width="110" /> | **Notebook Split + Mascot Badge Variant** *(Aligned 1280×1280)* | [`assets/logos/mochiide-logo-2.png`](./assets/logos/mochiide-logo-2.png) |
| **3** | <img src="./assets/logos/mochiide-logo-3.png" alt="Logo 3" width="110" /> | **MochiBerry Illustration Variant A** | [`assets/logos/mochiide-logo-3.png`](./assets/logos/mochiide-logo-3.png) |
| **4** | <img src="./assets/logos/mochiide-logo-4.png" alt="Logo 4" width="110" /> | **MochiBerry Illustration Variant B** | [`assets/logos/mochiide-logo-4.png`](./assets/logos/mochiide-logo-4.png) |
| **5** | <img src="./assets/logos/mochiide-logo-5.png" alt="Logo 5" width="110" /> | **MochiBerry Illustration Variant C** | [`assets/logos/mochiide-logo-5.png`](./assets/logos/mochiide-logo-5.png) |
| **6** | <img src="./assets/logos/mochiide-logo-6.png" alt="Logo 6" width="110" /> | **MochiBerry Illustration Variant D** | [`assets/logos/mochiide-logo-6.png`](./assets/logos/mochiide-logo-6.png) |

---

## Key Features

- **Pure HRVM Runtime**: Powered directly by `mbjs -m src/server.js` using the SEVM `hono` adapter + `mochinode` + `mochiproc.dll` (ConPTY) — no ExpressJS, no Node.js server.
- **Dual Workbench Themes**: Switch between **Y2K Pastel Scrapbook** (spiral spine, polaroid mascots, custom paper-sheet tab drag ghost) and **100% VS Code Flat Panels**, plus `.vsix` / `.zip` Theme Studio in Settings.
- **Real Extension Host**: Install `.vsix` / `.zip` packages from disk or Open VSX Marketplace with custom scrollable version picker, `vscode` + Node compatibility shims, and full Markdown + HTML preview.
- **Search Across All Files & Media**: Filter by `All`, `Code`, `Files`, `Media`, `Symbols`, and `Exts` (including live disk scanning for `.png`, `.jpg`, `.svg`, `.mp3`, `.mp4`, docs, and code).
- **Custom Paper Tab Drag**: Dragging short tabs keeps filename + format side-by-side inside the folded paper sheet; long filenames keep format inside the bottom-right corner and move the full filename into a thumb-sized pill underneath.
- **Hotspot Remote Workspace**: Owner runs on `:8080`, Hotspot lobby runs on `:9000` (auto-reclaiming stale `mbjs.exe` listeners or falling back to a free port cleanly), and each mobile device gets an isolated port (`:9001`, `:9002`, ...) with QR code pairing.
- **Agent-ready (MCP + MochiCode Inspector)**: an MCP server on `POST /mcp` (bearer token) lets agents read/edit files, run commands, read/write git and **drive the live UI**; a persistent `gaps.log` journal plus `boot.log`/`ide.log`/`parameter.log` make missing features traceable — see [`ide/docs/MCP.md`](ide/docs/MCP.md).

---

## MochiBerry Builds, Alpine Rootfs & CI

Prebuilt runtime prefixes live in `linux-aarch64/` (musl, for Alpine/Android proot) and `windows-x86_64/`; each holds `usr/{bin,lib,lib64,include,share}` plus a repacked `mochiberry-<os>-<arch>.tar.gz`. `mbjs` + `mbjsc` come from [`libmochiberry`](https://github.com/Mochi-Berry/libmochiberry), `cmochi` from [`cmochicode`](https://github.com/Mochi-Berry/cmochicode), pinned in `ide/mochiberry/PINS`; `ide/mochiberry/build.sh` builds all three, `ide/mochiberry/install-node-layer.sh` adds the Node-compatible layer (`usr/bin/node` = MochiBerry's Node, `lib/mochiberry/{node,napi,mochinode_net}`). The Node layer (no Node.js anywhere) is what lets `rspack build` / `rspack dev` run on MochiBerry — see `ide/tests/rsbuild-mochiberry/run.sh`.

The Alpine mini-rootfs (`mini-linux/`) has **no Node.js**: MochiBerry is the system JavaScript runtime (`mbjs`/`node` on `PATH`, `/usr/lib/mochiberry` baked in). Build it with `node mini-linux/build-rootfs.mjs --arch aarch64 --mochiberry <prefix> --out alpine-minirootfs-aarch64.tar.gz` (Docker-free; verified with `--minimal`).

CI (`.github/workflows/mochiberry.yml`) builds the matrix linux-x86_64-musl, linux-aarch64-musl, macos-aarch64 and windows-x86_64 on every push/PR, smoke-tests each prefix, packs the tarballs, and builds the Alpine rootfs from the linux-aarch64 artifact; tags `v*` cut a release with all artifacts. The same workflow is mirrored at `ide/.github/workflows/mochiberry.yml` for the `ide/` mirror checkout.

## Quick Start

```powershell
cd E:\mochiide\ide
npm start
# or:
mbjs -m src/server.js
```

Open in browser:

- **Owner IDE**: `http://127.0.0.1:8080`
- **Hotspot Enabled at Boot**: set `MBBIDE_HOTSPOT=1` before running `mbjs -m src/server.js` (or enable from Remote Explorer inside the UI).
- **Hotspot Isolation Test**: `node ide/tests/hotspot-isolation.mjs`

## Documentation

| Document | Contents |
| :--- | :--- |
| [`ide/README.md`](ide/README.md) | IDE frontend + UI server: features, setup, workspace API, config |
| [`HOSTS.md`](HOSTS.md) | Kotlin Multiplatform native hosts (Windows/Linux/macOS/Android/iOS) |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history (current: `0.0.4_alpha`) |
| [`ide/docs/ARCHITECTURE.md`](ide/docs/ARCHITECTURE.md) | Process topology, workspace data model, HRVM build path |
| [`ide/docs/HRVM-RSPACK.md`](ide/docs/HRVM-RSPACK.md) | Measured Rspack-on-MochiBerry compatibility |
| [`ide/docs/MCP.md`](ide/docs/MCP.md) | MCP server + MochiCode Inspector (agent control) |
| [`ide/docs/EXPLORER.md`](ide/docs/EXPLORER.md) | Explorer & folder workflow |
| [`ide/docs/SHORTCUTS.md`](ide/docs/SHORTCUTS.md) | Keyboard map |
| [`ide/TODO.md`](ide/TODO.md) | Roadmap and task list |

## Version

`0.0.4_alpha` — kept in sync across `gradle.properties` (`mochi.version`),
`ide/src/version.js` and `ide/package.json`. The running server reports it at
`/api/version`.

## License

MIT
