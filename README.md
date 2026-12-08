# MochiBerry BundleIDE (MBBIDE) — Pure HVM Stack

![Mochi IDE](public/assets/logos/mochiide-logo-3.png)

## Brand Logos (6 Variants)

Synced on startup into `public/assets/logos/` (and root `../assets/logos/`), with Logo 1 wired as the browser favicon:

| Logo 1 | Logo 2 | Logo 3 | Logo 4 | Logo 5 | Logo 6 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| <img src="./public/assets/logos/mochiide-logo-1.png" width="90" alt="Logo 1" /> | <img src="./public/assets/logos/mochiide-logo-2.png" width="90" alt="Logo 2" /> | <img src="./public/assets/logos/mochiide-logo-3.png" width="90" alt="Logo 3" /> | <img src="./public/assets/logos/mochiide-logo-4.png" width="90" alt="Logo 4" /> | <img src="./public/assets/logos/mochiide-logo-5.png" width="90" alt="Logo 5" /> | <img src="./public/assets/logos/mochiide-logo-6.png" width="90" alt="Logo 6" /> |

Modular, maintainable Vue 3 conversion of `gemini-code-1795694315903.html` running **100% on MochiBerry (`mbjs.exe`)**, **Hono**, and **VueJS 3** — with **no Node.js, no npm, and no bundler required**:

- **H**ono (`src/server.js`, `src/server/honoServer.js`) — Runs directly inside `mbjs.exe`; `honoServer.js` bridges SEVM's `mochinode_net.dll` into Hono's web-standard `app.fetch`, and keeps the route code in the familiar `get/post/use` style.
- **V**ueJS 3 (`public/`) — Modular native browser ES modules (`public/src/components/**`, `public/src/composables/**`, `public/src/services/**`) + offline Vue 3 bundle (`vue.global.prod.js`), completely in English.
- **M**ochiBerry (`E:/bcf/mochiberry/build_manual/mbjs.exe`) — Hosts the HTTP server and executes workspace scripts via `mbjs.exe --std`.

## Project Structure

```text
ide/
├── package.json                          # MochiBerry manifest (mbjs -m src/server.js)
├── src/
│   ├── server.js                         # Hono server entry point for mbjs.exe
│   └── server/
│       ├── honoServer.js                 # Hono bridge + Fetch primitives for mbjs
│       ├── routes.js                     # /api/engine/* and /api/workspace/* routes
│       ├── mochiberryService.js          # Executes mbjs.exe for status & script runs
│       └── workspaceService.js           # Workspace files, starter kits & snapshots
└── public/
    ├── index.html                        # Vue 3 SPA shell (full English)
    ├── styles/
    │   ├── tokens.css                    # Pastel design tokens & starry/city backdrop
    │   └── workbench.css                 # Layout, spiral notebook, modals & 4 breakpoints
    └── src/
        ├── main.js                       # Vue 3 mount entry
        ├── App.js                        # Root application shell
        ├── constants/ideDefaults.js      # Starter kits & configuration options
        ├── services/apiClient.js         # Fetch client for Hono endpoints
        ├── composables/                  # useWorkspace, useMochiEngine, useMascots, useModals
        └── components/
            ├── layout/                   # TitleBar, ActionToolbar, ActivityBar, StatusBar
            ├── workbench/                # NotebookSpread, ExplorerSidebar, MascotPolaroids,
            │                             # SpiralSpine, EditorTabs, EditorBreadcrumbs, CodeEditor
            └── modals/                   # BaseModal, MochiSetupModal, NewFileModal,
                                          # NewProjectModal, HistoryModal, SettingsModal, RunOutputModal
```

## Running with MochiBerry (`mbjs.exe`)

From `E:\mochiide\ide` (or `E:\bcf\sevm`):

```sh
E:/bcf/mochiberry/build_manual/mbjs.exe -m E:/mochiide/ide/src/server.js
```

Then open:

- `http://127.0.0.1:8080`

> **Note:** `src/server.js` loads SEVM's `fs` and `mochinode` modules from `E:/bcf/sevm`, and `honoServer.js` wraps SEVM's `net` shim (`mochinode_net.dll`). Hono itself comes from `node_modules/hono`. `vue.global.prod.js` is served locally from `E:/bcf/sevm/examples/sevm-app/public/vue.global.prod.js` (or `public/vendor/vue.global.prod.js` if placed there).

## HVM (Rspack) and the Hotspot Remote Workspace

- **SPA build (this repo)** — the root `index.html` + `src/**` Vue SFC app uses
  **Rspack** only (`rspack.config.js`): `npm install`, then `npm run dev`
  (Rspack dev server on `:5173`, `/api` proxied to `:3001`) or `npm run build`
  → `dist/index.html` + `main.js` + `main.css`. Rspack is the only bundler.
- **HVM stack** — **H**ono + **V**ueJS 3 + **M**ochiBerry. The built-in HVM
  project template uses Vue 3 compiled by **Rspack**, output `dist/main.js` +
  `dist/main.css` (plain ESM, no bundler runtime). New Project offers
  `🌱 HVM (Rspack + Vue 3)` and `📦 SHVM (static bundle)`; both are written to
  disk ready for `npm install && npm run build`. On Node, the optional dev
  server (`server/`) runs the same Hono app through `@hono/node-server`.
  Rspack **cannot** run on mbjs (its core is a Node-API addon). The supported
  path is Node-hosted: `src/server/rspackService.js` + the 🧱 card in Remote
  Explorer, or `node_modules/@rspack/cli` from the terminal. Measurement, the
  exact engine error and the shim matrix: `docs/HVM-RSPACK.md`,
  `mochi_modules/rspack_compat/README.md`.
- **Hotspot Remote Workspace** — admin on `:8080`; with `MBBIDE_HOTSPOT=1` the
  lobby is `:9000` and each device gets its own port (`:9001`, `:9002`, …,
  skipping taken ones). Every device has its own state directory under
  `E:/mochiide/.mbbide/hotspot/devices/<id>/`. The QR button in Remote Explorer
  shows the reachable LAN/hotspot address.
  State: `E:/mochiide/.mbbide/hotspot/{registry.json, owner.token, devices/}`.
  Test: `node tests/hotspot-isolation.mjs` (two concurrent devices, port skip,
  owner-tree hash unchanged, owner exclusivity 409).
