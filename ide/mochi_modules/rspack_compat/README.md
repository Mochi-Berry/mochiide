# mochi_modules/rspack_compat

> **Update (2026-12):** Rspack and rsbuild now run on MochiBerry. `mochi_modules/node` is a
> Node layer (builtins, CommonJS, `node` CLI), and `mochi_modules/napi` loads Node-API addons
> such as `@rspack/binding` through dynalib's `napi` ABI. Engine fixes are in
> `mochiberry/patches/0003`. `src/server/rspackService.js` reports `mode: "mochiberry"` and uses
> Node.js only where mochinapi is missing (Windows). The test is `tests/rsbuild-mochiberry/run.sh`,
> run in CI for every OS. What follows is the earlier measurement, without the Node layer.

A JS shim layer for the Node APIs Rspack's JavaScript side touches, built
only on mochi APIs. Node-API addons are loaded through **mochinapi**
(`mochi_modules/napi`, dynalib's `napi` ABI) — no ffi, no koffi, no raw addon
hacks.

## What this layer is (and is not)

Two paths can run Rspack/rsbuild on MochiBerry today:

1. **mochiberry mode** — the mochiberry Node layer (`lib/mochiberry/node`,
   installed by `ide/mochiberry/install-node-layer.sh`) plays the role of
   `node`; `@rspack/binding` (a Node-API addon) loads through mochinapi.
   See `tests/rsbuild-mochiberry/run.sh`, which runs `rsbuild build` and the
   dev server end-to-end under `mbjs` + mochinapi.
2. **node-hosted mode** — the IDE falls back to a real Node.js binary when a
   mochinapi build for the host is missing (e.g. no native module for this
   arch yet). Chosen automatically by `src/server/rspackService.js`; every API
   result reports `mode: "mochiberry" | "node-hosted" | "unavailable"`.

This directory is therefore not a bundler itself. It is:

1. the shim surface the IDE's own helpers use under mbjs (`fs`, `path`, `os`,
   `process`, `crypto`, `child_process`),
2. `loadRspackBinding()` / `assertRspackRunnable()`: loads the real
   `@rspack/binding` `.node` through mochinapi (locating the platform package
   `@rspack/binding-<platform>-<arch>[-gnu|-musl|-msvc]` under cwd), and
3. `mochiberry-target.js`: rspack/rsbuild config helpers (`mochiberryExternals()`,
   `withMochiberry()`) that keep `mbjs:*`, `node:*` and `mochi_modules/*`
   imports external so bundles for mbjs are not mangled by the bundler. Pure
   JS, no mochi imports — safe to use from `rspack.config.js` running on Node.

The WASI alternative (`@rspack/binding-wasm32-wasi`) still needs a real WASI
runtime — `mochiwasmy` is a stub.

`probe.js` measures the host and prints one of: `NAPI_OK` (binding loaded),
`MISSING_CAPABILITY node-api-addon ...`, or `SHIM_SELFCHECK_FAILED`. Exit codes:
0 ok, 2 missing capability, 3 shim failure.

## Capability matrix

| API | Status | Backed by |
|---|---|---|
| `fs.readFileSync`, `writeFileSync`, `appendFileSync`, `mkdirSync`, `statSync`, `readdirSync`, `rmSync`, `unlinkSync`, `copyFileSync`, `renameSync`, `realpathSync`, `promises.*` | shimmed | `mbjs:std`, `mbjs:os` |
| `fs.createReadStream`, `createWriteStream` | **missing** | mbjs has no file stream layer |
| `fs.watch` | **missing** | `mbjs:os` has no notification API |
| `fs.openSync` (fds) | **missing** | fds are not exposed to JS |
| `path.*` | shimmed | pure JS |
| `os.platform/arch/homedir/tmpdir/EOL/hostname/endianness` | shimmed | `mbjs:os` + env |
| `os.cpus/totalmem/freemem/networkInterfaces` | **missing** | not exposed (the IDE shells `ipconfig` instead) |
| `process.env/cwd/chdir/nextTick/hrtime/exit` | shimmed | `mbjs:std` getenv, `mbjs:os` timers |
| `process.memoryUsage` | stubbed | returns zeros |
| `crypto.createHash/createHmac/randomBytes/randomUUID/timingSafeEqual/createCipheriv` | shimmed | `mochicrypto` (mochiossil OpenSSL backend) |
| `crypto.createSign` | **missing** | not shimmed |
| `child_process.execSync`, `exec` | shimmed | `mochinode` host exec |
| `child_process.spawn`, `execFile`, `fork` | **missing** | mbjs cannot attach stdio pipes or IPC to a child |
| `worker_threads` | **missing** | `mochiworker_threads` is a different API |
| Node-API addons | shimmed | `mochi_modules/napi` (mochinapi) through dynalib's `napi` ABI |

Every "missing" row throws `MissingCapabilityError` with
`code = "MISSING_CAPABILITY"`, the capability id and the consumer, e.g.:

```
MISSING_CAPABILITY: child_process.spawn — needed by @rspack/cli dev server — mbjs cannot attach stdio pipes to a child process
```

## Files

- `index.js` — assembled builtins, `requireBuiltin()`, `loadRspackBinding()` / `assertRspackRunnable()`, re-exports the mochiberry-target helpers
- `mochiberry-target.js` — pure-JS `mochiberryExternals()` / `withMochiberry()` for `rspack.config.js` (no mochi imports)
- `fs.js`, `path.js`, `os.js`, `process.js`, `crypto.js`, `child_process.js`, `util.js`
- `errors.js` — `MissingCapabilityError`
- `capabilities.json` — machine-readable matrix
- `probe.js` — run it: `mbjs.exe -m mochi_modules/rspack_compat/probe.js` (exit 2 = expected)

## Layout note

Native plugins resolve by walking up from cwd, so this directory must not be
mistaken for the plugin root. The Hono bridge in `src/server/honoServer.js`
imports SEVM's `net` shim while cwd is `SEVM_ROOT`, so `mochinode_net.dll`
resolves there instead of here (see `src/server.js`).
