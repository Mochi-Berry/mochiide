# HRVM — Vue 3 built with Rspack

> **Update (2026-12):** Rspack and rsbuild now run on MochiBerry. `mochi_modules/node` is a
> Node layer (builtins, CommonJS, `node` CLI), and `mochi_modules/napi` loads Node-API addons
> such as `@rspack/binding` through dynalib's `napi` ABI. Engine fixes are in
> `mochiberry/patches/0003`. `src/server/rspackService.js` reports `mode: "mochiberry"` and uses
> Node.js only where mochinapi is missing (Windows). The test is `tests/rsbuild-mochiberry/run.sh`,
> run in CI for every OS. What follows is the earlier measurement, without the Node layer.

HRVM is the Rspack build path for MochiBerry apps: a Vue 3 project whose output
is **plain ESM** (`dist/main.js` + `dist/main.css`) that mbjs-host loads with no
bundler runtime. SHVM is the static subset of the same idea: a prebuilt bundle
and no bundler in the project at all.

Both templates are offered in **New Project** (`🌱 HRVM (Rspack + Vue 3)` and
`📦 SHVM (static bundle)`), and the created project is written to disk so
`npm install && npm run build` works immediately.

## 1. Rspack cannot run on mbjs — measured, not assumed

`mochi_modules/rspack_compat/probe.js` run under the engine:

```
$ E:/bcf/mochiberry/build_manual/mbjs.exe -m mochi_modules/rspack_compat/probe.js
[probe] engine      : mbjs
[probe] cwd         : E:/mochiide/ide -> E:/bcf/sevm (native plugin root)
[probe] shims       : fs/path/os/process/crypto/child_process OK
[probe] gate        : MISSING_CAPABILITY: node-api-addon (@rspack/binding-win32-x64-msvc)
                      — mbjs loads only its own ABI plugins (mbjs_init_module) and ES modules;
                        run Rspack on Node instead (node-hosted mode)
[probe] package     : FAILED — mochinode: cannot resolve module '@rspack/core'
[probe] addon       : FAILED — SyntaxError: invalid UTF-8 sequence
[probe] verdict     : MISSING_CAPABILITY node-api-addon (@rspack/binding-win32-x64-msvc)
[probe] fallback    : node-hosted rspack (npm exec rspack build|serve)
exit=2
```

Why: `@rspack/binding` is a Node-API addon (`rspack.win32-x64-msvc.node`), and
mbjs only loads its own ABI plugins plus ES modules — it tries to parse the
`.node` file as JavaScript and reports `invalid UTF-8 sequence`. The WASI
alternative (`@rspack/binding-wasm32-wasi`) would need a real WASI runtime;
`mochiwasmy` is a stub (single export: `ping`). Since ffi/koffi/N-API are out of
scope by rule, **there is no Rspack-on-mbjs path**, and none is pretended.

`mochi_modules/rspack_compat` therefore ships as two things:

1. the shim surface the IDE's build helpers use (`fs`, `path`, `os`, `process`,
   `crypto`, `child_process`) over `mbjs:std`, `mbjs:os`, `mochicrypto` and
   `mochinode` exec — the probe's self-check passes (`crypto.sha256("abc")`
   matches the known digest, fs write/read round-trips);
2. the named-capability gate: anything mbjs genuinely lacks throws
   `MISSING_CAPABILITY: <capability> — needed by <consumer> — <why>`
   instead of crashing inside a loader.

See `mochi_modules/rspack_compat/README.md` and `capabilities.json`.

## 2. The supported path: Node-hosted Rspack

`src/server/rspackService.js` runs the real bundler on Node and the result is
consumed by mbjs-host:

```
POST /api/build/rspack/run    { "projectDir": "...", "mode": "production" }
POST /api/build/rspack/serve  { "projectDir": "...", "port": 5174 }
GET  /api/build/rspack/status?projectDir=...
```

Every response carries `mode: "node-hosted"` or `mode: "unavailable"` — there is
no silent fallback. The same service powers the **🧱 HRVM · Rspack** card in the
Remote Explorer sidebar (build, dev-server, dist size, mbjs/Node status).

`serve` deliberately does **not** spawn the dev server. Measured: `mochinode`'s
`exec()` waits until the child's stdio handles close, so starting
`rspack serve` from inside the engine blocks the single server thread — one such
request hung for 180 s and took the whole IDE down with it. The endpoint instead
reports whether something already answers on the port and returns the exact
command for the terminal panel (`cd /d "<project>" && node
node_modules/@rspack/cli/bin/rspack.js serve --mode development --port 5174`).
That is the documented path, not a hidden one.

Template: `ide/templates/hvm-vue-rspack/`
(`rspack.config.js`, `package.json`, `src/main.js`, `src/App.vue`,
`index.html`, `berry.json`).

## 3. Numbers — Rspack on the HRVM sample

Recorded by `scripts/bench-rspack.mjs` → `docs/hvm-bench.json`.
The sample is the **identical** `src/App.vue` + `src/main.js` shipped in the
HRVM template, compiled to plain ESM in `dist/`.
Build time = 3 cold runs, median. Dev RSS = peak working set sampled every
200 ms over 6 s after the server answered.

**Machine (Windows):** Windows 10.0.19045.7184, x64, Intel Core i5-4690K
@ 3.50 GHz (4 cores), 23.7 GB RAM, Node v26.4.0.

| | Rspack 2.3.6 |
|---|---|
| build runs (ms) | 2468, 2414, 1385 |
| **build median (ms)** | **2414** |
| dist files | 2 (`main.js`, `main.css`) |
| dist size | 65,805 B |
| dist gzip | 25,360 B |
| dev server peak RSS | **125.8 MB** |

A single-page sample this small is dominated by process startup, so the build
numbers vary run to run (the spread above is real, not noise-free); the dist
sizes are exact byte counts.

## 4. Notes for whoever changes this next

- `ide/mochi_modules` now exists, so the chdir probe no longer keys on
  `mochi_modules`. The Hono bridge (`src/server/honoServer.js`) imports SEVM's
  `net` shim while cwd is `SEVM_ROOT`, which keeps native plugins
  (`mochicrypto`, `mochinode_net`) resolving. Treating `mochi_modules` as the
  plugin root was a real regression during this work; the probe plus a boot
  check catch it.
- Rspack's extracted CSS is `dist/main.css` (named after the entry), not
  `style.css`.
- `@rspack/dev-server` is a separate package; it is in the template's
  devDependencies so `npm run dev` works out of the box.

## UI verification (what was actually checked, and how)

HTTP-level checks only prove the HTML carries strings — not that the concatenated
client bundle parses, registers or runs. Two layers now cover that:

**1. `node tests/bundle-check.mjs`** (71 checks, all passing)

Fetches `/` from the running IDE and the vendor scripts, then:

- parses every inline script and vendor file with a real JS parser (`node:vm`);
- executes them in a controlled context with the real `vue.global.prod.js` and
  `qrcode.js`, so `window.__MBB.define(...)` registration actually runs;
- requires the modules this plan touched (`services/apiClient`,
  `constants/ideDefaults`, `NewProjectModal`, `HvmBuildModal`, `QrCodeModal`,
  `RemoteSidebar`), calls their `setup()` and asserts the returned keys
  (`openLobbyQr`, `openDeviceQr`, `devCommand`, …);
- calls every endpoint the UI reads and asserts the exact fields the client
  destructures: `/api/build/rspack/{status,run,serve}`, `/api/hotspot/{status,devices}`,
  `/api/remote/info`.

Template compilation is deliberately *not* judged in Node: Vue's browser build
decodes entities through a real DOM element, so a stubbed `document` makes every
template with `&` look broken. Compilation is proven in the browser instead.

**2. Real browser (Chromium, `:8080`)**

- all five templates compile through `Vue.compile` on the served bytes
  (HvmBuildModal 2707 B, RemoteSidebar 8209 B, QrCodeModal 1078 B, …), zero console errors;
- Remote Explorer renders the Hotspot card (`enabled`, base port, device rows
  with `:9001…:9004`, per-row QR button, firewall hint) and the 🧱 HRVM card next
  to the untouched SSH/WSL/Dev Containers/Local Host providers;
- the join-QR window renders a real 153×153 SVG (QR encoder runs, no fallback text);
- New Project lists all five kits including `🌱 HRVM (Rspack + Vue 3)` and
  `📦 SHVM (static bundle)`;
- creating a project with each kit **through the UI** wrote
  `rspack.config.js`, `package.json`, `index.html`, `berry.json`, `README.md`,
  `src/main.js`, `src/App.vue` (HRVM) and `src/`, `dist/main.js` (SHVM) to disk;
- the HRVM window reads `mode: node-hosted`, `mbjs: cannot run Rspack`,
  the Node path, the template dir, `dist 64.3 KB · 2 files`, and the dev-server
  command with its URL — i.e. the button drives the real endpoint.

## Engine hazards met while verifying

- **`exec()` waits on the child's stdio.** Launching a long-running child
  (`rspack serve`) from inside the engine blocks the single server thread; one
  such request hung 180 s and took the IDE down. Hence `serve` returns the
  command instead of spawning it.
- **Windows lets mbjs bind a port another process still holds.** `listen()`
  reports success, the log says "listening", and nothing answers — after a
  restart the lobby could look enabled while dead. The lobby now probes the port
  (`isPortBusy`, a real TCP connect) and skips ports that still answer before it
  binds.
- **Stray `mbjs` REPL children inherit the server console.** When such children
  were left behind, the server kept the socket open but stopped answering;
  killing the children restored it immediately. That is the terminal/REPL path,
  not the hotspot code, and it is worth a supervisor that reaps orphans.
