# MochiBerry BundleIDE (MBBIDE)

MBBIDE is a pastel, browser-based IDE for MochiBerry projects. This folder (`ide/`)
contains the **frontend and the UI server**. The explorer is backed by the real
filesystem: opening a folder shows the actual files on disk and edits are written
back to disk.

**Version: v0.0.5_alpha** (`src/version.js`, shown in the status bar and at `/api/version`).

Release history lives in [`CHANGELOG.md`](CHANGELOG.md).

### New in v0.0.5_alpha

- **Mochi IDE for Linux** (`MochiIDE-<version>-linux-{x86_64,aarch64}-{musl,gnu}.tar.gz`): MochiBerry and the IDE
  in one folder, no Node.js, Java or npm. Unpack and run `./mochi-ide` (`--no-window`, `--port`, `--projects`,
  `--stop`). *musl* for Alpine, *gnu* for Debian/Ubuntu/Fedora/Arch/Artix. Built by
  `scripts/ci/package-linux.sh` and tested end to end by `scripts/ci/linux-bundle-test.sh` on every CI run;
  tested by hand in Alpine 3.25 on an lkvm guest (kernel 6.18.52-VXTux-UMS512, aarch64).
- **Releases carry every build** with the version in the file name: Linux bundles, Android APK, desktop
  binaries, MochiBerry for each OS, iOS framework, plus SHA256SUMS.
- **Project sandbox (Android)**: a new project lives either in *Internal* app storage (full Linux, runs ELF
  programs; files move in and out through DocumentsUI / a file manager) or in *user-friendly /sdcard*
  (`/sdcard/mochiide`, any file manager; shared storage cannot run ELF). Both stores sit under a hidden
  path only the IDE server knows; the open project is `/home/<project>` in the terminal, `ls /home` lists
  nothing and other projects are out of reach of `rm -rf`. DocumentsUI still shows every project.
- **Project passwords** (New Project, Workspace Manager): opening a locked project asks once in the window
  (PBKDF2-SHA256 hash in `.ide/project-locks.json`); its terminals never ask.
- **Workspace Manager** (*Kelola Workspace*; F1, Load Project): open, set / change / remove a password,
  and delete a project (the only place a project is deleted).
- **Switch to floating** (*Beralih ke mengambang*, Android; F1, Settings): the IDE as a window over other
  apps, moved and resized by its title bar and edges; the overlay permission is asked on first use.
- **App updates keep Linux**: packages added with `apk add` (coreutils, ...) and other user files carry over
  into the new image, the apk database is merged, and the saved project list is kept.
- **Make to transparent background** (*Ubah jadi tembus latar*; F1, View menu, Settings): the page background
  is dropped and the workbench becomes a floating window: moved by its title bar, resized from the 4 corners
  and the 4 edge middles, Minimize rolls it up to its title bar, Maximize / double-click fills the screen. On
  Android the wallpaper shows behind it (`MochiAndroid.setTransparent`).
- **Close (X / Android Back)**: unsaved files ask first, VS Code style (Save All / Don't Save / Cancel);
  otherwise the IDE closes at once.
- **Automatic** starter card: Auto mode with Y2K Beige (light) and Moon Mochi (dark). Any other starter
  card, or a theme picked by hand whose appearance is not the system's, switches to Manual, so a picked theme
  no longer bounces back to the dark Y2K theme.
- **Welcome Starter Pack** on a fresh install (and F1 > *Welcome: Open Starter Pack*), in two windows: the
  installer (MochiBerry JS Engine check / Mochi Setup, language), then *Get Started with Mochi IDE* (VS Code
  walkthrough layout, themes in a 2 x 5 grid). 10 starter themes with vector thumbnails (VS Code Dark / Light Modern and Dark / Light High Contrast,
  redrawn from VS Code's welcome pictures; MochiBerry Y2K Beige, Y2K Scrapbook, Y2K Beige Flat, Y2K Flat and
  MochiBerry High Contrast Dark / Light), and the light / dark mode. The window takes the scrapbook look for
  MochiBerry themes and the flat linear look for VS Code themes.
- **Color theme mode Auto**: follows the system light / dark setting (Android: the system dark theme, through
  the app bridge; desktop: `prefers-color-scheme`) with a preferred light and dark theme. Manual keeps one theme.
  Settings > Color Theme Mode, and F1 > *Preferences: Color Theme Mode: Auto / Manual* or *Toggle Auto Detect
  Color Scheme*.
- **Command Palette** gains the VS Code view commands: Toggle Full Screen (`F11`), Toggle Keyboard (extra keys),
  Zen Mode (`Ctrl+K Z`), sidebar/panel toggles, Show Explorer/Search/SCM/Debug/Extensions, Problems (`Ctrl+Shift+M`),
  Debug Console (`Ctrl+Shift+Y`), Go to Line (`Ctrl+G`) / Symbol (`Ctrl+Shift+O`), Reload Window, notifications.
- **Preview editor**: Markdown / README preview (`Ctrl+Shift+V`, `Ctrl+K V` to the side), HTML preview rendered
  natively in a Shadow DOM (scripts only on request, in a sandboxed frame), both from the palette and the Explorer menu.
- **Built-in extensions** are real extension folders in `ide/extensions/default/` (shipped with the IDE) and
  `.ide/extensions/default/` (your own). The Extensions view reads their manifest, README, CHANGELOG and icon like a
  marketplace extension; Install / Enable / Disable is stored on the server (`.ide/extensions.json`), so every device sees
  the same state. MochiBrowser lives in `ide/extensions/default/mochibrowser-extide`, also published as its own repository
  [Mochi-Berry/mochibrowser-extide](https://github.com/Mochi-Berry/mochibrowser-extide).
- **Extension host**: the `vscode` shim gained the classes, enums and namespaces that language-client extensions extend
  (`TypeHierarchyItem`, `InlayHint`, `l10n`, `tests`, `notebooks`, `chat`, ...), `getConfiguration()` returns the
  extension's declared defaults, missing namespace functions become logged no-op stand-ins, and `activate()` is awaited
  for at most 8 s (the rest goes on in the background). Live Preview and Ruby LSP now activate. Extension cards show an
  Active / Disabled badge.
- **Title bar** keeps the ⌨ extra-keys button on every device (also in the palette: *View: Toggle Keyboard*).
- **MochiBrowser** (built-in extension, Extensions › BUILT-IN): pages are fetched by the server
  (`GET /api/browser/fetch`) and drawn natively (Reader) or in a sandboxed srcdoc frame (Full); links, GET forms,
  back/forward and search (Bing, falling back to Brave / DuckDuckGo) stay inside the IDE.
- **Mochi Setup** writes `berry.json` to disk, lists the installed `mochi_modules`, can generate
  `scripts/build.sh` + `scripts/build.cmd`, and *Save & Run* runs the real command of each mode
  (`/api/mochisetup/info`, `/api/mochisetup/run`).
- **Source Control** works like VS Code: Commit / Sync Changes / Publish Branch button with a dropdown
  (Amend, Commit & Push, Commit & Sync), `···` menu, stash, and a Graph with incoming/outgoing commits and ref badges.
- **Mochi Agent**: agent picker, sandbox levels, agent settings, `/` commands, `@` pins (file, folder, path, URL),
  `+` attach from Explorer or device files, and in-bubble answer / approval cards (`clarify` tool).
- The terminal panel's tab strip no longer snaps or jumps back while you scroll it on a phone.
- More of the UI follows the English ↔ Indonesian switch (`scripts/lang/strings-vscode2.txt`).

### New in v0.0.4_alpha

- **Stack renamed to HRVM**: **H**onoJS + **R**spack + **V**ueJS 3 + **M**ochiBerry. The old
  EVVM/HVM naming (ExpressJS + Vite) is retired — ExpressJS and Vite are no longer used anywhere.
- Documentation refresh: the root [`../README.md`](../README.md) and [`../HOSTS.md`](../HOSTS.md)
  now describe the HRVM stack, and Rspack-on-MochiBerry numbers are collected in
  [docs/HRVM-RSPACK.md](docs/HRVM-RSPACK.md).

### New in v0.0.3_alpha

- **One repository layout**: the Gradle hosts (`androidApp`, `desktopApp`, `iosApp`, `shared`,
  `server`, `mini-linux`) sit at the repository root next to `ide/`; there is no `kmp/` folder any
  more. CI lives in the root `.github/workflows/build.yml` (the MochiBerry matrix is a job in it).
- **Android works 100% offline**: the APK's Alpine image carries MochiBerry (`mbjs`, and `node` =
  MochiBerry's Node layer) with no Node.js and no download. The IDE bundle ships the pure-JS
  `hono` it imports, native modules are found in `/usr/lib/mochiberry`, and the serve loop no
  longer stalls on a silent WebView preconnect (accepted sockets are non-blocking on POSIX).

### New in v0.0.2_alpha

- **Kotlin Multiplatform hosts** at the repository root ([`../HOSTS.md`](../HOSTS.md)): Windows / Linux / macOS launcher,
  Android app with an **Alpine Linux** (minirootfs, ~10 MB) terminal under **proot**, and an iOS
  client that uses a remote host's terminal over the hotspot (iOS forbids local shells).
- **Delete cache / flush build**: the 🧹 button in the status bar shows "Flushing build…",
  rebuilds the server's frontend bundle and reloads. From a shell: `npm run flush`
  (`npm run flush -- 8090`, `npm run flush:all`). Tabs left on an old build (8080 / 8090 / 9000+)
  show "⟳ New build — reload".
- The mbjs HTTP loop now serves connections concurrently and survives aborted requests, so a
  refresh no longer stalls the server.
- Hermes agent: resumes an interrupted turn after a page reload and retries dropped streams.
- Node backend: terminal API (`/api/terminal/*`, PTY via `script`) and `MBBIDE_UI=public` to
  serve the full workbench — used on Linux/macOS and inside Alpine on Android.

The project uses the **HRVM stack**:

- **H**onoJS — HTTP/API layer served by MochiBerry (`src/server.js`) for the embedded UI, and by the optional SFC dev server.
- **R**spack — bundler for the Vue 3 SFC frontend (`src/` → `dist/`) and for generated HRVM starter projects.
- **V**ueJS 3 — component-based frontend.
- **M**ochiBerry (`mbjs`) — script execution runtime and embedded host.

## Features

- Real disk-backed workspace explorer with nested folders, expand/collapse,
  create file/folder, rename, delete, and refresh.
- **Load Folder** in the New Project dialog, plus an **Open Folder** toolbar button.
- Server-side folder picker that browses the machine running the UI server.
- Automatic save with debounce, plus explicit save with `Ctrl+S`.
- Quick Open (`Ctrl+P`), Command Palette (`F1` / `Ctrl+Shift+P`), and VS Code-style workspace keys.
- Starter projects written to disk under `MBBIDE_PROJECTS_ROOT`.
- MochiBerry engine status and sample execution through `mbjs`.
- Optional hotspot/remote-workspace mode hosted by the embedded mbjs server.

## Requirements

- MochiBerry `mbjs` (the runtime that serves the IDE) — found automatically in this
  checkout's runtime prefix (`../windows-x86_64`, `../linux-aarch64`, …) or via
  `MBBIDE_MBJS` / `MBJS_BIN` / `PATH`.
- Node.js 20+ and npm only for the launcher (`scripts/mbjs.js`) and the optional
  Rspack build of the SFC frontend.
- The default paths are Windows-oriented and can be overridden with environment
  variables (see [Configuration](#configuration)).

## Quick Start

```sh
npm install
npm start
```

Open `http://127.0.0.1:8080`. The UI is served from `public/` by the MochiBerry
server (`src/server.js`) — no Node.js process is involved.

Development mode (same server, launched through `scripts/dev.js`):

```sh
npm run dev
```

The SFC frontend (`src/`) keeps its own build flow, which needs Rspack (a
Node-API addon):

```sh
npm run dev:web      # Rspack dev server on :5173
npm run build:web    # production bundle into dist/
```

Set `RSPACK_API_TARGET` to point that dev server at an API backend
(default `http://localhost:3001`).

## Languages

The workbench UI ships with language packs in [`lang/`](lang) (English +
Indonesian today). The packs are loaded by both UIs and translate every UI string
in place, including dynamically rendered panels:

- **Indonesian** is the default on first run; **Auto** follows the system
  language (`navigator.languages`, or `MochiAndroid.systemLanguage()` in the
  Android app).
- Override at runtime in **Settings → Language** (stored in `localStorage` as
  `mbbide.lang`). The Hermes agent answers in the selected language.
- UI text with no matching pack entry is left in English and reported as
  `GAP.i18n-missing` (see `lang/auto.js` and the Debug view).

Packs are generated from `scripts/lang/strings*.txt` keyword lists; add new
strings there, then rebuild and flush the cache:

```sh
node scripts/lang/build-packs.cjs   # regenerates lang/english.js + lang/indonesian.js
npm run flush                       # if the mbjs server is already running
```

## Opening a Real Workspace

1. Start the UI server (`npm start` or `npm run dev`).
2. Use **Open Folder** in the toolbar, or **New Project → Load Folder from Disk**.
3. Navigate the folder picker or paste an absolute path such as
   `E:/mochiide/projects/berry-pastel-app`.
4. Select **Open This Folder**. The explorer now lists the real files.
5. Use the hover actions on a tree row to rename or delete. Use the header
   buttons to create a file/folder or refresh.

On startup, the Node workspace service automatically opens the first available
project from `MBBIDE_PROJECTS_ROOT`, preferring `berry-pastel-app`, then
`mochiberry-app`, then any child folder containing `berry.json`.

Paths typed into the picker are resolved on the **server machine**, not on the
browser machine. The picker is intended for local or trusted remote access.

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Save active file now | `Ctrl+S` |
| New file | `Ctrl+N` |
| New project | `Ctrl+Shift+N` |
| Open folder on disk | `Ctrl+O` |
| Quick Open file | `Ctrl+P` |
| Toggle explorer drawer | `Ctrl+B` |
| Focus explorer | `Ctrl+Shift+E` |
| Refresh workspace tree | `Ctrl+Shift+R` |
| Close active tab | `Ctrl+W` |
| Command Palette | `F1` / `Ctrl+Shift+P` |
| Keyboard shortcuts reference | `Ctrl+K Ctrl+R` |
| Toggle full screen | `F11` |
| Toggle Zen Mode | `Ctrl+K Z` |
| Toggle panel | `Ctrl+J` |
| Go to line | `Ctrl+G` |
| Markdown preview | `Ctrl+Shift+V` (`Ctrl+K V` to the side) |
| Close dialog or drawer | `Esc` |

`Cmd` works in place of `Ctrl` on macOS. Full details: [docs/SHORTCUTS.md](docs/SHORTCUTS.md).

## Architecture

```text
Browser
  |
  |  http://127.0.0.1:8080
  v
MochiBerry server (src/server.js, run by mbjs)
  |-- Hono adapter (src/server/honoServer.js)
  |-- public/ workbench (ES modules, no build step)
  `-- workspace / engine / scm / hotspot services

Optional SFC frontend (src/, built by Rspack into dist/):
Browser :5173 --/api--> an API backend (RSPACK_API_TARGET)
```

- `src/` — optional Vue 3 SFC frontend, bundled by Rspack into `dist/`.
- `src/server.js` + `src/server/` — the MochiBerry server: Hono adapter, routes and services.
- `server/` — legacy Node UI server (Hono via `@hono/node-server`); no npm script starts it.
- `public/` — the workbench UI served by `mbjs`.
- `scripts/mbjs.js` — npm-side launcher that resolves the MochiBerry binary.
- `tests/` — bundle and hotspot isolation checks.

Rspack runs on MochiBerry through the Node layer (`mochi_modules/node`, launched as `node`) and the Node-API layer (`mochi_modules/napi`) that loads `@rspack/binding` — no Node.js is needed there. On Windows the binding is not available yet, so `dev:web`/`build:web` fall back to the host Node.js. See [docs/HRVM-RSPACK.md](docs/HRVM-RSPACK.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Workspace API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/workspace` | Current workspace metadata, files, folders |
| `PUT` | `/api/workspace/files` | Save file by `{ key, content }` |
| `POST` | `/api/workspace/files` | Create file by `{ path }` |
| `DELETE` | `/api/workspace/file?key=...` | Delete file or folder, including nested paths |
| `DELETE` | `/api/workspace/files/:key` | Delete a single-segment key (legacy) |
| `PUT` | `/api/workspace/files/rename` | Rename by `{ key, newPath }` |
| `POST` | `/api/workspace/folders` | Create folder by `{ path }` |
| `GET` | `/api/workspace/browse-folders?path=...` | List subfolders for the picker |
| `POST` | `/api/workspace/open-folder` | Open a disk folder by `{ folderPath }` |
| `GET` | `/api/workspace/read-disk-file?path=...` | Read a disk file inside the open workspace |
| `POST` | `/api/workspace/project` | Create a starter project on disk |
| `POST` | `/api/workspace/project/load` | Load a known/saved project |
| `POST` | `/api/workspace/project/close` | Close the current project |
| `POST` | `/api/workspace/setup` | Update Mochi Setup; writes `berry.json` (and `scripts/build.*` with `writeScripts`) |
| `GET` | `/api/mochisetup/info` | `berry.json`, entry file, `mbjs`/`mbjsc` and installed modules |
| `POST` | `/api/mochisetup/run` | Run the project with the real command of its mode (owner only) |
| `GET` | `/api/browser/fetch?url=...` | MochiBrowser page fetch (owner only; never the IDE server itself) |
| `GET` | `/api/scm/graph?limit=...` | Commit graph with refs, incoming and outgoing commits |
| `POST` | `/api/scm/stash` | Stash `push` / `pop` / `apply` / `drop` / `list` |
| `GET` | `/api/engine/status` | MochiBerry engine availability |
| `POST` | `/api/engine/run` | Run code through `mbjs` |
| `GET` | `/healthz` | UI server health and stack name |

Full API and explorer behavior: [docs/EXPLORER.md](docs/EXPLORER.md).

## Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Legacy Node UI server bind address |
| `PORT` | `3001` | Legacy Node UI server port |
| `MBBIDE_MBJS` / `MBJS_BIN` / `MBJS_PATH` | auto-detect | MochiBerry binary used by `scripts/mbjs.js` |
| `MBBIDE_PROJECTS_ROOT` | `E:/mochiide/projects` | Default picker/project root |
| `RSPACK_API_TARGET` | `http://localhost:3001` | Dev-server API proxy target |
| `RSPACK_DEV_PORT` | `5173` | Rspack dev-server port |
| `MBBIDE_HOTSPOT` | disabled | Enables hotspot mode |
| `ADMIN_PORT` / `MBBIDE_PORT` | `8080` | mbjs UI port |

The workspace service skips common heavy/generated directories while scanning:
`.git`, `node_modules`, `dist`, `build`, `build_manual`, `.ide`, `.rspack`,
`repos`, `__pycache__`, `target`, and `.cache`.

## Tests

```sh
node tests/bundle-check.mjs
node tests/hotspot-isolation.mjs
```

`bundle-check` validates the mbjs bundle and API surface. `hotspot-isolation`
starts isolated embedded servers and verifies device ports, owner exclusivity,
and that owner workspaces are not modified.

## Security and Limits

- `POST /mcp` (MCP, for agents) only listens on the same bind address as the IDE
  and requires `Authorization: Bearer <token>` (token in `.ide/mcp.token`,
  shown in Settings > Debug). The MCP tools expose the same powers as the IDE:
  full filesystem access, shell commands and UI control — treat the token as a
  key. See [docs/MCP.md](docs/MCP.md).
- Diagnostic logs (`.ide/logs/`) contain API traffic, file paths, command lines
  and (redacted) environment values; keep `.ide/` private and share logs with
  care.
- The UI server has full filesystem access with the permissions of its process.
  It binds to `127.0.0.1` by default. Do not expose it to an untrusted network
  without authentication, a reverse proxy, or a private overlay such as Tailscale.
- The folder picker lists directories on the server. Paths containing `..` are
  rejected when opening a workspace.
- There is no filesystem watcher yet. External changes appear after
  `Ctrl+Shift+R` / the explorer refresh button.
- Binary and media files are listed with metadata but are not text-editable.
- Rename and delete currently use browser `prompt`/`confirm` dialogs.
- The mbjs server and the legacy Node UI server keep separate in-memory project
  metadata. Do not edit the same workspace through both at once without refreshing.
- Optional hotspot mode and owner tokens are documented in
  [docs/HRVM-RSPACK.md](docs/HRVM-RSPACK.md); keep `.ide/` private.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Explorer and folder workflow](docs/EXPLORER.md)
- [Keyboard shortcuts](docs/SHORTCUTS.md)
- [Android backend on Alpine Linux aarch64](docs/BACKEND-ALPINE-AARCH64.md)
- [MCP + MochiCode Inspector (agent control & debug logs)](docs/MCP.md)
- [Preferences backup & restore (hybrid file + URL)](docs/PREFERENCES-BACKUP.md)
- [Live Sync Explorer (follow on-disk changes)](docs/LIVE-SYNC.md)
- [HRVM/Rspack compatibility notes](docs/HRVM-RSPACK.md)
- [Roadmap and task list](TODO.md)

## Brand Logos

Logo variants live in `public/assets/logos/` and are also synced to root
`../assets/logos/`. Logo 1 is used as the favicon.

## License

MIT
