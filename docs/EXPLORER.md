# Explorer and Folder Workflow

The primary SFC frontend uses a real disk workspace. This document describes the
user flow, API contracts, and operational limits.

## Opening a Folder

There are two entry points:

1. Toolbar **Open Folder**.
2. **New Project** dialog → **Load Folder from Disk**.

Both open `FolderPickerModal.vue`, which asks the UI server for directories:

```http
GET /api/workspace/browse-folders?path=E:/mochiide/projects
```

Response:

```json
{
  "ok": true,
  "path": "E:/mochiide/projects",
  "parent": "E:/mochiide",
  "dirs": [
    {
      "name": "berry-pastel-app",
      "path": "E:/mochiide/projects/berry-pastel-app",
      "hasGit": false,
      "hasProject": true
    }
  ],
  "hasGit": false
}
```

The picker supports:

- Navigating into a subfolder by clicking it.
- Going to a parent with **Up**.
- Pasting an absolute server path and pressing **Go**.
- Clicking **Open This Folder** to open the current directory.

An empty path uses `MBBIDE_PROJECTS_ROOT`, which defaults to
`E:/mochiide/projects`.

Opening calls:

```http
POST /api/workspace/open-folder
Content-Type: application/json

{ "folderPath": "E:/mochiide/projects/berry-pastel-app" }
```

The response contains `{ ok: true, workspace: ... }`. On failure it returns
`{ ok: false, error: "..." }` with HTTP 400. Paths containing `..` or paths that
are not directories are rejected.

On server startup, the service also tries to open a bootstrap project from the
projects root. This is why the IDE can show a populated explorer immediately.

## Explorer Tree

The tree is built from `workspace.folders` and `workspace.files`:

- Folders are explicit, including empty ones.
- Files are keyed by normalized relative path, for example
  `src/components/App.vue`.
- Root-level files such as `berry.json` have no slash.
- Folder rows show expand/collapse arrows and file counts.
- File rows show a file icon derived from the language/badge.
- The active row is highlighted.
- Hovering a row reveals rename and delete actions.
- Header actions: new file, new folder, open folder, refresh.
- `Ctrl+Shift+R` refreshes the tree without a page reload.

The same relative keys are used by tabs, Quick Open, and the editor.

## File Operations

### Read the workspace

```http
GET /api/workspace
```

Returns the current project metadata, setup, folders, files, history, and
`savedProjects`.

### Save a file

```http
PUT /api/workspace/files
Content-Type: application/json

{ "key": "src/App.vue", "content": "<template>...</template>" }
```

Response is `{ key, file }`. A missing key returns HTTP 404. If the file has a
`diskPath`, the service writes directly to disk. The frontend debounces saves by
350 ms; `Ctrl+S` writes immediately.

### Create a file

```http
POST /api/workspace/files
Content-Type: application/json

{ "path": "src/components/NewPanel.vue" }
```

Parent directories are created as needed. The response includes the new `key` and
file metadata.

### Create a folder

```http
POST /api/workspace/folders
Content-Type: application/json

{ "path": "src/assets/icons" }
```

The service creates the directory recursively and rescans. Empty folders remain
visible because folders are stored separately from files.

### Rename a file or folder

```http
PUT /api/workspace/files/rename
Content-Type: application/json

{ "key": "src/old-name.vue", "newPath": "src/new-name.vue" }
```

- For a file, `key` is the relative file path.
- For a folder, `key` is the relative folder path.
- The target parent directory is created if needed.
- The service rescans after renaming.
- The frontend updates tabs and the active key after a successful rename.

The UI currently asks for the new path with a browser prompt.

### Delete a file or folder

Nested-safe route:

```http
DELETE /api/workspace/file?key=src/components/OldPanel.vue
```

Legacy single-segment route remains for compatibility:

```http
DELETE /api/workspace/files/:key
```

Folders are deleted recursively after a browser confirmation. The service checks
both file entries and folder entries, then removes the target under the open
workspace root and rescans. Deleting a missing target returns HTTP 400.

### Read a disk file directly

```http
GET /api/workspace/read-disk-file?path=E:/mochiide/projects/berry-pastel-app/src/App.vue
```

This path must be inside the open workspace root and under the text size limit.
It is useful for integrations that already know an absolute path. The primary
explorer normally uses the workspace response instead.

## Project Creation and Loading

Create a starter project on disk:

```http
POST /api/workspace/project
Content-Type: application/json

{ "projectName": "my-berry-app", "starterKit": "Vue + Crystallium UI" }
```

The server writes the starter files under `MBBIDE_PROJECTS_ROOT`, opens the new
folder, and records a snapshot. Directory names are made unique if they already
exist.

Load a saved/known project:

```http
POST /api/workspace/project/load
Content-Type: application/json

{ "projectName": "berry-pastel-app" }
```

Close the current project:

```http
POST /api/workspace/project/close
```

Closing marks the project closed and records a history snapshot. It does not
delete files from disk.

## Setup and Snapshots

`POST /api/workspace/setup` updates the Mochi Setup (execution mode, target OS,
packages). If `berry.json` exists, its `mode`, `target`, and `packages` fields are
rewritten.

Create/rename/delete/open operations add in-memory history entries. History is
not persisted across server restarts.

## Error Handling

| Situation | Result |
| --- | --- |
| Missing file key on save | HTTP 404, editor keeps content |
| Missing target on delete | HTTP 400, tree unchanged |
| Unreadable/blocked folder | Picker shows an error; workspace unchanged |
| Path contains `..` | Open folder rejected |
| Binary/media file | Listed with metadata, content not editable |
| File larger than text limit | Not inlined as editable content |
| UI server offline | SFC keeps its local starter state |

The frontend only hydrates the tree after a successful server operation. If a
disk write fails, refresh the workspace to see the authoritative state.

## Security Notes

- The server process can read and write anything its user can access.
- The folder picker browses the **server** filesystem. It is not a browser-native
  directory picker.
- The default bind address is `127.0.0.1`. If you bind to `0.0.0.0` or use
  hotspot/remote mode, protect access with authentication or a private network.
- Do not open untrusted workspaces containing secrets if the UI server is exposed.
- `.ide/` may contain owner tokens and must stay private.

## Troubleshooting

- **Explorer empty after startup** — ensure `MBBIDE_PROJECTS_ROOT` contains a
  project, or use Open Folder.
- **New files do not appear** — the server rescans automatically after mutations;
  for external changes use refresh.
- **“Could not open folder”** — check the path exists on the server, is a
  directory, and does not contain `..`.
- **Save does nothing** — confirm the file row is a text file and the UI server is
  running; check the browser console/network tab.
- **Rename affects the wrong file** — always rename using the full relative path;
  duplicate leaf names in different folders are distinct keys.
