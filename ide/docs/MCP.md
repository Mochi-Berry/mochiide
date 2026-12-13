# MCP + MochiCode Inspector — agents control Mochi IDE

Mochi IDE ships a Model Context Protocol server and an in-page inspector API, so an
agent (Claude Code, or any MCP client) can drive the IDE: read and edit files, run
commands, inspect and operate the live UI, and read the debug logs when something is
missing or broken.

Two halves cooperate:

| Layer | What it is | Where |
| --- | --- | --- |
| MCP server | HTTP/JSON-RPC endpoint `POST /mcp` (initialize, tools, resources, prompts) | `src/server/mcpServer.js` |
| MochiCode Inspector | `mochi.*` API evaluated inside the workbench (same engine as the "mochicode" terminal) | `public/src/services/mochicodeShell.js` |

## Connecting an MCP client

The endpoint runs on the same port as the IDE (`ADMIN_PORT`, default `8080`;
`E:/bcf/mochiberry` builds bind to `127.0.0.1` by default). A bearer token is required;
it is generated on first start and stored in `<ide root>/.ide/mcp.token`
(or set `MBBIDE_MCP_TOKEN`).

Get the exact values any time with **Settings → Debug → 🤖 Tampilkan koneksi MCP**
(or `mochi.mcp()` in a mochicode terminal). Example:

```sh
claude mcp add --transport http mochi-ide http://127.0.0.1:8080/mcp \
  --header "Authorization: Bearer <token>"
```

From Android: `adb forward tcp:8080 tcp:8080` first.

The server speaks plain JSON over POST (no SSE stream). Methods:
`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list|read`,
`prompts/list|get`. Unknown methods return `-32601`. `GET /mcp` returns `405`.

## What the agent can do

### Inspection & editing
`ide_status`, `ide_list_files`, `ide_read_file`, `ide_workspace_search`,
`ide_write_file`, `ide_git`, `ide_scm_status`, `ide_scm_diff`, `ide_exec`,
`ide_missing_features`, `ide_debug_summary`, `ide_debug_gaps`, `ide_debug_search`,
`ide_debug_report`, `ide_read_log` (`boot|ide|parameter|gaps`), `ide_debug_summary`,
`ide_mark_log`, `ide_api` (escape hatch for any `/api/*` route).
`ide_workspace_fingerprint` (cheap hash of the on-disk tree: call twice to see if files changed outside the IDE),
`ide_extensions` (list / details / activate installed VS Code extensions).

### Preferences
`ide_prefs_export` (portable bundle: theme, layout, language, flags, agent settings), `ide_prefs_import`
(restore a bundle, per-key fallback), `ide_prefs_snapshots` (list / restore the last 20 backups in
`.ide/preferences/backups`; owner only).

### DevTools (over CDP; needs a reachable browser debugging port)
`ide_devtools_network` (network waterfall with timings), `ide_devtools_profile` (start/stop a V8 CPU profile),
`ide_devtools_heap` (heap snapshot with retainers).

### Live UI control (workbench must be open & visible)
`ide_ui_click`, `ide_ui_fill`, `ide_ui_hotkey`, `ide_ui_wait`, `ide_ui_state`,
`ide_inspector` (runs arbitrary JS in the workbench against the `mochi` object).

For example:

```
ide_ui_click({ target: "Git Clone" })
ide_ui_fill({ selector: ".pastel-modal input", value: "https://github.com/x/y" })
ide_ui_wait({ selector: ".pastel-modal", ms: 3000 })
ide_inspector({ code: "mochi.snapshot()" })
```

### Conversation
The IDE user can talk back from a mochicode terminal with `mochi.agent("...")`;
the agent reads those messages with `ide_inspector_inbox`.

## MochiCode Inspector (`mochi.*`) cheat sheet

All of this also works interactively in a mochicode terminal tab.

| Command | What it does |
| --- | --- |
| `mochi.help()` | full help |
| `mochi.state` / `mochi.snapshot()` | IDE state (project, files, tabs, cursor, modal, banners) |
| `mochi.tree()` / `mochi.stat(f)` / `mochi.tabs()` / `mochi.dirty()` | workspace overview |
| `mochi.find("re")` / `mochi.grep(/re/i)` | search file contents (structured / text) |
| `mochi.scm()` / `mochi.diff("path", staged?)` / `mochi.engine()` | git status & diff, engine status |
| `mochi.click("Save")` / `mochi.click(".selector")` | click by text or selector |
| `mochi.fill("#id", "text")` / `mochi.select(...)` / `mochi.hotkey("mod+s")` | fill, focus, key combos |
| `mochi.wait(500)` / `mochi.until(".pastel-modal", 3000)` | synchronization primitives |
| `mochi.dom(".selector")` | query elements: text, rect, visibility |
| `mochi.menu()` / `mochi.errors()` | open menu items / recent GAP.* / api.FAIL / console.error |
| `mochi.logs("gaps")` / `mochi.search("GAP\\|FAIL")` / `mochi.report()` | read the debug logs |
| `mochi.features()` | blocked / failing / most-used features |
| `mochi.mcp()` | connection info for MCP clients |

`mochi.errors()` reads the client-side problem buffer; the server-side journal is
`.ide/logs/gaps.log` (see below). Use `mochi.mark("repro")` before reproducing a bug so
the logs can be split into before/after.

## Logs & the "missing features" ledger

`.ide/logs/` holds four rotating (4 MB, one backup) files:

| file | contents |
| --- | --- |
| `boot.log` | environment, tools on PATH, every boot stage with duration and result, workbench boot |
| `ide.log` | DOM interaction trace: clicks with labels, menus, modals, api.call/api.done, Vue errors, GAPs |
| `parameter.log` | every API request/response, shell commands with exit code, terminal I/O, extension host |
| `gaps.log` | persistent GAP journal (JSONL) — survives restarts |

`GET /api/debug/summary` (runId, uptime, gaps by kind, recent failures),
`GET /api/debug/gaps` (raw journal + per-type tally), `GET /api/debug/features`
(blocked by missing host tools / failing / used), `GET /api/debug/search?q=&file=all`
(cross-log grep) and `GET /api/debug/report` (one-page text digest) are all exposed
as MCP tools too. Settings → Debug shows the same data in-app with a log viewer.

Feature states:

- **blocked** — the feature needs a host tool that is not on PATH (boot.tools), e.g.
  `git` for Source Control. Detected at boot by `logToolInventory()` in `src/server.js`.
- **failing** — the feature ran and the UI/API call failed (e.g. `api.FAIL` attributed
  to the clicked button). Reported as `GAP.feature-fail`.
- **used** — click/API counters from the workbench (`ui:Label`, `api:METHOD path`).

Gap kinds: `api-missing`, `tool-missing`, `vscode-api`, `node-module`,
`js-error`, `vue-warn`, `vue-error`, `module-missing`, `asset-missing`,
`feature-blocked`, `feature-fail`, `mcp-method`.

## Practical workflow for an agent fixing a reported bug

1. `ide_status` → see project, tools, UI bridge.
2. `ide_missing_features` + `ide_debug_report` → is it a known-broken feature?
3. `ide_mark_log "repro"`, then reproduce with `ide_inspector` / `ide_ui_*`.
4. `ide_read_log parameter grep=FAIL` (and `ide`, `boot`, `gaps`) → find the exact failing call.
5. Fix, reload, `ide_debug_gaps` / `ide_debug_summary` to confirm the gap is gone.
