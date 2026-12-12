# Architecture

## Overview

MBBIDE is split into a browser frontend and a UI server. The UI server owns
filesystem access, project metadata, and MochiBerry engine execution. The
frontend never receives arbitrary filesystem handles; it works through the
workspace API and relative file keys.

HRVM stands for **HonoJS + Rspack + VueJS + MochiBerry**:

- HonoJS provides routing and Fetch-style request/response handling.
- Rspack bundles the Vue 3 SFC frontend (`src/`) into plain ESM/CSS for `dist/`.
- Vue 3 provides the SFC frontend (`src/`) and the legacy browser UI (`public/`).
- MochiBerry (`mbjs`) is the script runtime and the embedded host used by the
  legacy UI and hotspot mode.

## Process Topology

### Embedded UI server (mbjs) — default

```text
npm start / npm run dev
        |
        +-- node scripts/mbjs.js mbjs -m src/server.js
              |
              +-- mbjs (resolved by scripts/mbjs.js: repo prefix,
              |     E:/bcf/mochiberry, or $MBBIDE_MBJS / PATH)
              |
              +-- Hono adapter (src/server/honoServer.js)
              |     +-- Fetch primitives (Headers/Request/Response)
              |     +-- SEVM net bridge (mochinode_net.dll)
              |     `-- Hono app.fetch
              |
              +-- UI from public/
              `-- optional hotspot lobby/device servers
```

`src/server.js` binds `:8080` (`ADMIN_PORT` / `MBBIDE_PORT`) and serves the
`public/` workbench. npm scripts never start a Node.js server: `npm start`,
`npm run dev` and `npm run flush` all resolve the mbjs binary via `scripts/mbjs.js`
and run on MochiBerry. The launcher itself runs under the host's npm/Node
because npm requires it; it is a resolver/spawner only.

The optional SFC frontend (`src/`) builds with Rspack (`npm run build:web`,
`npm run dev:web`). Rspack is a NAPI addon and runs on the host Node.js on
Windows; on POSIX prefixes that ship `mochi_modules/napi` + `mochi_modules/node`
it runs on MochiBerry instead.

### Legacy Node UI server

`server/` is the original Hono app on `@hono/node-server`. No npm script starts
it any more; it is kept for reference. It cannot run under MochiBerry on
Windows: the Node layer has no async `child_process.spawn`, and its
`setReadHandler`-based socket reads never fire, so requests would hang.

Both servers expose similar workspace APIs, but keep separate in-memory project
metadata. The disk is the shared source of truth.

## Frontends

### Primary SFC app (`src/`)

- Entry: `src/main.js`, root component `src/App.vue`.
- Built by Rspack (`rspack.config.js`) into `dist/main.js`, CSS, and assets.
- Components under `src/components/{layout,workbench,modals}`.
- Composables under `src/composables/`:
  - `useWorkspace` — project state, tree, tabs, save, disk operations.
  - `useMochiEngine` — engine status and run actions.
  - `useMascots` — pastel mascot state.
  - `useModals` — one active modal at a time.
- API client: `src/services/apiClient.js`.

The primary app is the target of the real explorer, Load Folder, Quick Open, and
VS Code-style shortcuts.

### Legacy UI (`public/`)

- Native browser ES modules loaded by `public/index.html`.
- Served by the embedded mbjs Hono server.
- Contains the established remote/hotspot, terminal, extension, theme, and media
  features.
- Its workspace composable and API client are useful references for parity, but
  changes in the primary SFC app do not automatically change `public/`.

## Workspace Data Model

The workspace response contains:

```json
{
  "projectName": "berry-pastel-app",
  "projectSource": "E:/mochiide/projects/berry-pastel-app",
  "diskWorkspaceRoot": "E:/mochiide/projects/berry-pastel-app",
  "setup": {
    "execMode": "JIT Fast",
    "targetOs": "UBerryNix",
    "packages": ["berry:ui", "mochi:fs"]
  },
  "folders": ["src", "src/components"],
  "files": {
    "src/App.vue": {
      "path": "src/App.vue",
      "lang": "VUE",
      "badge": "VUE",
      "diskPath": "E:/mochiide/projects/berry-pastel-app/src/App.vue",
      "content": "<template>..."
    }
  },
  "history": [],
  "savedProjects": []
}
```

`files` is keyed by the normalized relative path inside the open folder. Leaf
names are not unique across folders, so the relative key is the stable API
identifier. `diskPath` is included for display and legacy compatibility; writes
are validated by looking up the file in the workspace state.

Folders are explicit in `folders` even when empty. Files also imply their parent
folders when a workspace is hydrated in the frontend.

### Scanning rules

`server/services/workspaceService.js`:

- Normalizes separators to `/`.
- Limits traversal to `MAX_SCAN_DEPTH` and `MAX_FILES`.
- Skips generated/VCS/host directories (`.git`, `node_modules`, `dist`, `.ide`,
  `repos`, etc.).
- Infers language, badge, and media kind from the extension.
- Does not inline media content; text files are read as UTF-8 up to
  `MAX_TEXT_BYTES`.
- Stores only metadata/content in memory; disk remains authoritative.

### Mutation flow

1. Frontend sends a relative key and path/content.
2. Hono route validates the payload.
3. Service resolves the target under the open workspace root.
4. `fs` performs the write/create/rename/delete.
5. Service rescans the folder tree.
6. Response returns the updated file or state.
7. Frontend hydrates the new tree and preserves/selects the active file where
   possible.

Saves use a 350 ms debounce in the frontend. `Ctrl+S` cancels the debounce and
writes immediately. The embedded mbjs service and Node service follow the same
relative-key convention for new APIs; the legacy single-segment delete route is
retained for older clients.

## Startup and Bootstrap (Node)

`server/services/workspaceService.js` initializes an in-memory starter workspace,
then tries to open a real folder from `MBBIDE_PROJECTS_ROOT`:

1. `berry-pastel-app` if present.
2. `mochiberry-app` if present.
3. The first child folder containing `berry.json`.

If none exist, the starter workspace remains available. `POST /api/workspace/open-folder`
can switch to any server-side directory later.

## Engine Integration

`server/services/mochiberryService.js`:

- Resolves `mbjs` from `MBJS_PATH` or known `E:/bcf/mochiberry` locations.
- Reports availability/version to `/api/engine/status`.
- Runs code through `mbjs` for `/api/engine/run`.

The UI server can run without an engine; the status bar reports it offline and
run actions fail gracefully.

## Hotspot Remote Workspace

Hotspot mode is enabled with `MBBIDE_HOTSPOT=1` on the embedded mbjs server.
The lobby listens on `:9000`; each device receives a port starting at `:9001`,
skipping occupied ports. Per-device state lives under
`E:/mochiide/.mbbide/hotspot/devices/<id>/`. Owner exclusivity uses a signed
cookie and an owner token under `.ide/`.

The isolation test starts two embedded servers and verifies that device ports and
owner trees do not interfere:

```sh
node tests/hotspot-isolation.mjs
```

## Build and Hosting

- `npm start` / `start:mbjs` / `start:mochiberry` — the mbjs server on `:8080`
  serving the `public/` workbench (all three are aliases).
- `npm run dev` — the same server, entered through `scripts/dev.js`.
- `npm run build` — starts the server too (kept from the older layout); the
  production SFC bundle is `npm run build:web`.
- `npm run dev:web` — Rspack dev server on `:5173` (SFC frontend only).
- `npm run flush [-- 8090]` / `flush:all` — drop the in-memory frontend cache on
  MochiBerry, using the native `mochinode_net` HTTP client.

Rspack is a Node-API addon: it cannot execute inside mbjs on Windows, where no
`mochi_modules/napi` build exists yet. Any Vue SFC build must
happen on Node (desktop, CI, container, or an aarch64 Alpine userland as described
in `BACKEND-ALPINE-AARCH64.md`).

## Design Constraints

- No filesystem watcher: refresh is explicit.
- No optimistic tree mutation for disk failures: UI refresh follows successful
  server operations.
- One active project per UI server process.
- Relative paths, not absolute paths, identify files in the primary API.
- The frontend must not assume Windows paths; the server normalizes separators.
- Do not expose the UI server to untrusted networks without authentication.

## Related Documents

- `EXPLORER.md` — explorer behavior and API details.
- `SHORTCUTS.md` — keyboard map.
- `BACKEND-ALPINE-AARCH64.md` — Android/Alpine deployment plan.
- `HRVM-RSPACK.md` — Rspack/mbjs compatibility measurements.
