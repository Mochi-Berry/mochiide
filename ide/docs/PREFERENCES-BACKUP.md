# Preferences Backup & Restore

Backup/restore of user preferences ("Settings & Theme Studio"), modelled on **VS Code Settings
Sync + Profiles**: one **versioned bundle** you can save to a **file** or share by **URL**, plus
**local timestamped snapshots** on disk.

## The hybrid: one bundle, two transports

The same `mbbide-preferences.json` works both ways:

| Way | How | Endpoint |
| --- | --- | --- |
| **File** | Download the bundle, later re-upload it | `POST /api/preferences/download` → `POST /api/preferences/import` |
| **Internet** | Host the bundle anywhere (gist, gist raw URL, your server) and paste the URL | `POST /api/preferences/import-url` |

Open **⚙️ Settings → 💾 Backup & Restore Setelan** for the UI (export / restore-from-file /
restore-from-URL / snapshot / compatibility report).

## Bundle shape

```jsonc
{
  "$schema": "mbbide/preferences",
  "schemaVersion": 1,
  "ideVersion": "0.0.3_alpha",
  "platform": "win32",
  "exportedAt": "2026-12-12T…",
  "preferences": { /* browser localStorage keys (theme, panel, layout, lang, flags, agent…) */ },
  "workspace":   { "savedProjects": [...], "recentHistory": [...] },  // advisory, owner only
  "theme":       { "filename": "….json", "base64": "…" }              // active theme, portable
}
```

## What lives where

- **Browser (`localStorage`)** — theme id, panel style, sidebar width, extra keys, language,
  trace level, feature flags, agent mode, hermes providers/settings. Collected/restored by
  `public/src/services/preferencesBackup.js` with **per-key validation**.
- **Server (disk)** — workspace state (`.mbbide-workspace.json`) and the active **theme**
  (embedded as a VS Code color-theme JSON, re-installed on import). Handled by
  `src/server/preferencesService.js`.
- **Secrets** — hermes provider **API keys are excluded from exports by default** (opt-in
  checkbox), mirroring how VS Code keeps credential data out of Settings Sync.

## Version gating + fallback (never hard-fails)

A bundle from a different IDE version degrades gracefully instead of breaking:

- **schemaVersion newer** than this IDE → still imports; unknown/future keys are **skipped**.
- **schemaVersion older** → migrated forward (currently a passthrough).
- **invalid value for a known key** → that key **falls back** to its current/default value.
- **corrupt JSON / wrong `$schema`** → clear error, nothing applied.
- Every outcome is reported in the UI (`applied / fallback / skipped` + notes) — the
  `gateLabel` shows whether the bundle is `compatible`, `newer`, `older` or `unknown`.

## Snapshots (local backups, like VS Code)

**🕓 Snapshot Lokal** writes a timestamped copy to `.ide/preferences/backups/` and keeps the
**last 20** (older ones pruned). Snapshots are restorable/deletable from Settings and are
**owner-only** (guests on the hotspot have isolated workspaces and must not touch the owner's
backup dir).

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/preferences/meta` | schema version + snapshot list |
| POST | `/api/preferences/export` | build a bundle from client prefs (+workspace/theme) |
| POST | `/api/preferences/download` | the bundle as a file attachment |
| POST | `/api/preferences/import` | restore from an uploaded bundle |
| POST | `/api/preferences/import-url` | restore from a URL |
| GET/POST | `/api/preferences/snapshots` | list / create a snapshot |
| GET/DELETE | `/api/preferences/snapshots/:name` | read / delete a snapshot |

## Tests

```sh
/e/bcf/mochiberry/build_manual/mbjs.exe -m tests/preferences-smoke.js   # backend logic (mbjs)
node tests/preferences-bundle-offline.mjs                              # frontend bundle (node)
```

`preferences-smoke.js` covers version gating (compatible/newer/unknown), corrupt-JSON and
wrong-`$schema` rejection, and snapshot save/list/read/delete round-trips.
`preferences-bundle-offline.mjs` rebuilds the served `public/src` bundle, executes it with the
real Vue, and asserts the new module registers, applies/falls-back/skips correctly, and the
SettingsModal template + handlers are wired.
