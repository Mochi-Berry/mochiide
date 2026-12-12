# Changelog — MochiBerry BundleIDE (MBBIDE)

All notable changes are documented here. Versions follow `MAJOR.MINOR_stage`
(`0.0.4_alpha`); the stage is `alpha` while the workbench API and host layout are
still settling.

The version is carried by three files that must stay in sync —
[`ide/src/version.js`](ide/src/version.js), [`ide/package.json`](ide/package.json)
and [`gradle.properties`](gradle.properties) (`mochi.version`) — and is reported
by the running server at `/api/version`.

## Unreleased

Nothing yet. The next changes land in `0.0.5_alpha`.

## 0.0.4_alpha

**Stack rename and documentation refresh.**

### Added

- **HRVM stack identity**: the project is now described everywhere as
  **H**onoJS + **R**spack + **V**ueJS 3 + **M**ochiBerry. The stack is spelled out
  in a table in the root [`README.md`](README.md).
- A documentation index in the root `README.md` (IDE, hosts, changelog,
  architecture, HRVM/Rspack measurements, MCP, explorer, shortcuts, roadmap).
- Measured Rspack-on-MochiBerry numbers collected in
  [`ide/docs/HRVM-RSPACK.md`](ide/docs/HRVM-RSPACK.md)
  ([`ide/docs/hvm-bench.json`](ide/docs/hvm-bench.json)).

### Changed

- **Stack renamed from EVVM/HVM to HRVM.** ExpressJS and Vite are retired — the
  HTTP layer is HonoJS and the bundler is Rspack. Renamed in the root
  `README.md`, [`HOSTS.md`](HOSTS.md), [`ide/README.md`](ide/README.md),
  [`ide/docs/ARCHITECTURE.md`](ide/docs/ARCHITECTURE.md) and
  [`ide/docs/HRVM-RSPACK.md`](ide/docs/HRVM-RSPACK.md).
- User-facing strings now read **HRVM**: the 🧱 build card, the Rspack build modal,
  the MochiCode shell help, the starter-kit picker (`🌱 HRVM (Rspack + Vue 3)`) and
  the generated HRVM starter project (`rspack.config.js`, `package.json`,
  `App.vue`, `index.html`, `README.md`).
- `GET /healthz` now reports `stack: "HRVM (HonoJS + Rspack + VueJS + MochiBerry)"`.
- Language packs (`lang/english.js`, `lang/indonesian.js`) updated for the HRVM
  build label.
- Internal identifiers (`HVM_DEV_PORT`, `templates/hvm-vue-rspack/`,
  `HvmBuildModal`) are unchanged for compatibility; only names users see changed.

### Fixed

- [`HOSTS.md`](HOSTS.md): the Android and iOS rows were detached from the
  platform table (they sat below the desktop section as stray table fragments);
  the table is whole again and the title carries the current version.

## 0.0.3_alpha

**One repository layout and an offline Android.**

### Added

- **One repository layout**: the Gradle hosts (`androidApp`, `desktopApp`,
  `iosApp`, `shared`, `server`, `mini-linux`) moved to the repository root next to
  `ide/`; the `kmp/` folder is gone. CI lives in the root `.github/workflows/`
  (`build.yml`, `mochiberry.yml`).
- **Android works 100% offline**: the APK's Alpine image carries MochiBerry
  (`mbjs`, and `node` = MochiBerry's Node layer) with no Node.js and no download.
  The IDE bundle ships the pure-JS `hono` it imports, native modules are found in
  `/usr/lib/mochiberry`, and the serve loop no longer stalls on a silent WebView
  preconnect (accepted sockets are non-blocking on POSIX).

## 0.0.2_alpha

**Kotlin Multiplatform hosts and a flush button.**

### Added

- **Kotlin Multiplatform hosts** at the repository root ([`HOSTS.md`](HOSTS.md)):
  a Windows / Linux / macOS launcher, an Android app with an **Alpine Linux**
  (minirootfs, ~10 MB) terminal under **proot**, and an iOS client that uses a
  remote host's terminal over the hotspot (iOS forbids local shells).
- **Delete cache / flush build**: the 🧹 button in the status bar shows
  "Flushing build…", rebuilds the server's frontend bundle and reloads. From a
  shell: `npm run flush` (`npm run flush -- 8090`, `npm run flush:all`). Tabs left
  on an old build (8080 / 8090 / 9000+) show "⟳ New build — reload".
- Node backend terminal API (`/api/terminal/*`, PTY via `script`) and
  `MBBIDE_UI=public` to serve the full workbench — used on Linux/macOS and inside
  Alpine on Android.

### Fixed

- The mbjs HTTP loop now serves connections concurrently and survives aborted
  requests, so a refresh no longer stalls the server.
- Hermes agent: resumes an interrupted turn after a page reload and retries
  dropped streams.

## 0.0.1_alpha

**Initial workbench.**

### Added

- Pastel, browser-based IDE for MochiBerry projects: the explorer is backed by the
  real filesystem — opening a folder lists the actual files and edits are written
  back to disk.
- Disk-backed workspace explorer with nested folders, create file/folder, rename,
  delete, refresh, plus **Load Folder** (New Project) and an **Open Folder**
  toolbar action and a server-side folder picker.
- Automatic save with debounce and explicit `Ctrl+S`; Quick Open (`Ctrl+P`),
  shortcuts help (`F1`) and VS Code-style workspace keys.
- Starter projects written to disk under `MBBIDE_PROJECTS_ROOT`.
- MochiBerry engine status and sample execution through `mbjs`.
- Optional hotspot / remote-workspace mode hosted by the embedded mbjs server.
