# mochi_modules/rspack_compat

> **Update (2026-12):** Rspack and rsbuild now run on MochiBerry. `mochi_modules/node` is a
> Node layer (builtins, CommonJS, `node` CLI), and `mochi_modules/napi` loads Node-API addons
> such as `@rspack/binding` through dynalib's `napi` ABI. Engine fixes are in
> `mochiberry/patches/0003`. `src/server/rspackService.js` reports `mode: "mochiberry"` and uses
> Node.js only where mochinapi is missing (Windows). The test is `tests/rsbuild-mochiberry/run.sh`,
> run in CI for every OS. What follows is the earlier measurement, without the Node layer.

A JS shim layer for the Node APIs Rspack's JavaScript side touches, built only
on mochi APIs — **no ffi, no koffi, no N-API**.

## What this layer is (and is not)

Measured on this machine, under `E:/bcf/mochiberry/build_manual/mbjs.exe`:

```
$ mbjs.exe -m mochi_modules/rspack_compat/probe.js
[probe] engine      : mbjs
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

**Rspack cannot run on mbjs.** `@rspack/binding` is a Node-API addon
(`rspack.win32-x64-msvc.node`); mbjs tries to read it as an ES module and fails
with `SyntaxError: invalid UTF-8 sequence`. The WASI alternative
(`@rspack/binding-wasm32-wasi`) needs a real WASI runtime — `mochiwasmy` is a
stub (one export: `ping`).

So this directory is not a bundler runtime. It is:

1. the shim surface the IDE's own build helpers use (`fs`, `path`, `os`,
   `process`, `crypto`, `child_process`), and
2. the **named-capability gate** (`assertRspackRunnable`) that turns the failure
   into one readable line instead of a crash inside a loader.

The supported path is Node-hosted: `src/server/rspackService.js` runs
`node node_modules/@rspack/cli/bin/rspack.js build|serve` and mbjs-host consumes
`dist/main.js` + `dist/main.css`. No silent fallback — every API result reports
`mode: "node-hosted"` or `mode: "unavailable"`.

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
| Node-API addons | **missing** | engine ABI only (`mbjs_init_module`) |

Every "missing" row throws `MissingCapabilityError` with
`code = "MISSING_CAPABILITY"`, the capability id and the consumer, e.g.:

```
MISSING_CAPABILITY: child_process.spawn — needed by @rspack/cli dev server — mbjs cannot attach stdio pipes to a child process
```

## Files

- `index.js` — assembled builtins, `requireBuiltin()`, `assertRspackRunnable()`
- `fs.js`, `path.js`, `os.js`, `process.js`, `crypto.js`, `child_process.js`, `util.js`
- `errors.js` — `MissingCapabilityError`
- `capabilities.json` — machine-readable matrix
- `probe.js` — run it: `mbjs.exe -m mochi_modules/rspack_compat/probe.js` (exit 2 = expected)

## Layout note

Native plugins resolve by walking up from cwd, so this directory must not be
mistaken for the plugin root. The Hono bridge in `src/server/honoServer.js`
imports SEVM's `net` shim while cwd is `SEVM_ROOT`, so `mochinode_net.dll`
resolves there instead of here (see `src/server.js`).
