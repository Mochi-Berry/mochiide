# Live Sync Explorer

The Explorer **follows on-disk changes automatically** — no manual refresh. When files are
added/removed/resized outside the IDE (another hotspot device saves, a `git checkout`, an
external editor), the tree reloads on its own within ~2.5 s.

## How it works

No native file-watcher (those are unreliable under Alpine/proot/Android). Instead:

1. **Server** — `GET /api/workspace/fingerprint` walks the same tree the Explorer shows
   (skipping `node_modules` / `.git` / `dist` …) and folds each entry's *relative path + size*
   into an FNV-1a hash. No `mtime`, no content read, no native deps — cheap enough to poll.
   Implemented in `workspaceFingerprint()` (`src/server/workspaceService.js`).
2. **Client** — `useWorkspace` polls every **2.5 s** (`pollLiveSync`). On a hash change it
   reloads via `loadFromServer({ preserveView: true })`.

## Safety: never clobber the user

- **Open tabs, active file and folder expansion are preserved** across a reload
  (`hydrateWorkspace(..., { preserveView: true })`), so a background sync doesn't yank context.
- **Unsaved edits postpone the reload.** If any file is dirty, the sync holds and the status
  bar shows *"N file belum disimpan — perubahan disk ditahan"*. It lands on the first clean
  poll after they save — their in-progress work is never overwritten.
- Server briefly unavailable → keep the last known tree, retry next tick.

The status bar shows a transient **🔄 Diperbarui dari disk** pill when a sync applies.

## Wiring

| Layer | File |
| --- | --- |
| Fingerprint walk | `src/server/workspaceService.js` → `workspaceFingerprint()` |
| Endpoint | `src/server/routes.js` → `GET /api/workspace/fingerprint` |
| Poll + defer + preserve | `public/src/composables/useWorkspace.js` → `pollLiveSync`, `hydrateWorkspace` |
| API client | `public/src/services/apiClient.js` → `getWorkspaceFingerprint()` |
| Status indicator | `public/src/components/layout/StatusBar.js` (🔄 pill) |

## Tests

- `tests/preferences-bundle-offline.mjs` rebuilds the served bundle and executes it with the
  real Vue — proves `useWorkspace` / `StatusBar` still register after the change.
- The fingerprint itself is verified on the mbjs runtime: stable while idle, changes when a
  file is added, returns to the baseline after it is removed.
