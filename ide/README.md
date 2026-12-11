# MochiBerry BundleIDE (MBBIDE)

MBBIDE is a pastel, browser-based IDE for MochiBerry projects. This folder (`ide/`)
contains the **frontend and the UI server**. The explorer is backed by the real
filesystem: opening a folder shows the actual files on disk and edits are written
back to disk.

**Version: v0.0.3_alpha** (`src/version.js`, shown in the status bar and at `/api/version`).

### New in v0.0.3_alpha

- **One repository layout**: the Gradle hosts (`androidApp`, `desktopApp`, `iosApp`, `shared`,
  `server`, `mini-linux`) sit at the repository root next to `ide/`; there is no `kmp/` folder any
  more. CI lives in the root `.github/workflows/` (`build.yml`, `mochiberry.yml`).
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

The project uses the **HVM stack**:

- **H**ono — HTTP/API layer for the Node UI server and the embedded MochiBerry server.
- **V**ueJS 3 — component-based frontend built with Rspack.
- **M**ochiBerry (`mbjs`) — script execution runtime and embedded host.

## Features

- Real disk-backed workspace explorer with nested folders, expand/collapse,
  create file/folder, rename, delete, and refresh.
- **Load Folder** in the New Project dialog, plus an **Open Folder** toolbar button.
- Server-side folder picker that browses the machine running the UI server.
- Automatic save with debounce, plus explicit save with `Ctrl+S`.
- Quick Open (`Ctrl+P`), shortcuts help (`F1`), and VS Code-style workspace keys.
- Starter projects written to disk under `MBBIDE_PROJECTS_ROOT`.
- MochiBerry engine status and sample execution through `mbjs`.
- Optional hotspot/remote-workspace mode hosted by the embedded mbjs server.

## Requirements

- Node.js 20+ and npm for the UI server and Rspack build.
- Optional: MochiBerry `mbjs` binary for the Run engine.
- The default paths are Windows-oriented and can be overridden with environment
  variables (see [Configuration](#configuration)).

## Quick Start

```sh
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3001`.

For development with hot reload:

```sh
npm run dev
```

This starts the Hono UI server on `:3001` and the Rspack dev server on `:5173`.
Open `http://127.0.0.1:5173`; `/api` is proxied to the UI server.

To run only the frontend dev server:

```sh
npm run dev:web
```

The legacy embedded UI served by `mbjs` remains available:

```sh
npm run start:mbjs
```

Open `http://127.0.0.1:8080`. That UI is served from `public/` and uses the Hono
adapter in `src/server/`; it is separate from the SFC app in `src/` that is built
into `dist/` and served by the Node UI server.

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
| Show keyboard shortcuts | `F1` |
| Close dialog or drawer | `Esc` |

`Cmd` works in place of `Ctrl` on macOS. Full details: [docs/SHORTCUTS.md](docs/SHORTCUTS.md).

## Architecture

```text
Browser
  |
  |  http://127.0.0.1:5173 (dev)  or  :3001 (production)
  v
Vue 3 SFC app (src/, built to dist/)
  |
  |  /api/*
  v
Hono UI server (server/, @hono/node-server)
  |-- workspaceService.js   real filesystem access, scanning, snapshots
  |-- mochiberryService.js  mbjs status and process execution
  `-- engine/workspace routes

Embedded/legacy path (separate):
mbjs.exe -> src/server.js -> Hono adapter -> public/ legacy UI + hotspot server
```

- `src/` — primary Vue 3 SFC frontend, bundled by Rspack into `dist/`.
- `server/` — Node UI server (Hono), API routes, workspace and engine services.
- `src/server/` — Hono adapter and routes that run inside `mbjs`.
- `public/` — legacy native ES-module UI served by `mbjs`.
- `tests/` — bundle and hotspot isolation checks.

Rspack/rsbuild run on MochiBerry through the Node layer (`mochi_modules/node`, launched as
`node`) and the Node-API layer (`mochi_modules/napi`) that loads `@rspack/binding`; no Node.js is
needed. See [docs/HVM-RSPACK.md](docs/HVM-RSPACK.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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
| `POST` | `/api/workspace/setup` | Update Mochi Setup and `berry.json` |
| `GET` | `/api/engine/status` | MochiBerry engine availability |
| `POST` | `/api/engine/run` | Run code through `mbjs` |
| `GET` | `/healthz` | UI server health and stack name |

Full API and explorer behavior: [docs/EXPLORER.md](docs/EXPLORER.md).

## Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Node UI server bind address |
| `PORT` | `3001` | Node UI server port |
| `MBBIDE_PROJECTS_ROOT` | `E:/mochiide/projects` | Default picker/project root |
| `MBJS_PATH` | First existing candidate under `E:/bcf/mochiberry` | Engine binary |
| `RSPACK_API_TARGET` | `http://localhost:3001` | Dev-server API proxy target |
| `RSPACK_DEV_PORT` | `5173` | Rspack dev-server port |
| `MBBIDE_HOTSPOT` | disabled | Enables embedded hotspot mode |
| `ADMIN_PORT` / `MBBIDE_PORT` | `8080` | Embedded mbjs UI port |

The workspace service skips common heavy/generated directories while scanning:
`.git`, `node_modules`, `dist`, `build`, `build_manual`, `.ide`, `.rspack`,
`repos`, `__pycache__`, `target`, and `.cache`.

## Tests

```sh
npm run build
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
- The Node UI server and the embedded mbjs UI are separate processes with
  separate in-memory project metadata. Do not edit the same workspace through
  both at once without refreshing.
- Optional hotspot mode and owner tokens are documented in
  [docs/HVM-RSPACK.md](docs/HVM-RSPACK.md); keep `.ide/` private.

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Explorer and folder workflow](docs/EXPLORER.md)
- [Keyboard shortcuts](docs/SHORTCUTS.md)
- [Android backend on Alpine Linux aarch64](docs/BACKEND-ALPINE-AARCH64.md)
- [MCP + MochiCode Inspector (agent control & debug logs)](docs/MCP.md)
- [HVM/Rspack compatibility notes](docs/HVM-RSPACK.md)
- [Roadmap and task list](TODO.md)

## Brand Logos

Logo variants live in `public/assets/logos/` and are also synced to root
`../assets/logos/`. Logo 1 is used as the favicon.

## License

MIT
