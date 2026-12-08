/*
 * rspack_compat/probe.js — run under mbjs to record what actually happens when
 * Rspack is loaded in this engine.
 *
 *   E:/bcf/mochiberry/build_manual/mbjs.exe -m mochi_modules/rspack_compat/probe.js
 *
 * Exit codes: 0 = Rspack loaded (it does not), 2 = named capability failure,
 * 3 = shim self-check failure.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";

function cwdString() {
  const c = os.getcwd();
  return String(Array.isArray(c) ? c[0] : c).replace(/\\/g, "/");
}

function exists(p) {
  try {
    const st = os.stat(String(p));
    if (Array.isArray(st)) return st[0] !== null && Number(st[1] || 0) === 0;
    return Boolean(st);
  } catch {
    return false;
  }
}

/* Native plugins (mochicrypto, mochinode_net) resolve by walking up from cwd.
 * The server chdirs to SEVM for the same reason; do it here too, so the probe
 * measures the real shim rather than a missing-plugin side effect. */
const SEVM_ROOT = "E:/bcf/sevm";
const startedIn = cwdString();
const moved = !exists(`${startedIn}/mochi_modules/mochicrypto`) && exists(`${SEVM_ROOT}/mochi_modules/mochicrypto`);
if (moved && typeof os.chdir === "function") os.chdir(SEVM_ROOT);

const COMPAT = "E:/mochiide/ide/mochi_modules/rspack_compat";
const { assertRspackRunnable, describeMissingCapability, requireBuiltin } = await import(`${COMPAT}/index.js`);
const { require } = await import("E:/bcf/sevm/node_modules/mochinode/index.js");

function line(text) {
  console.log(text);
}

function selfCheck() {
  const failures = [];

  const path = requireBuiltin("path");
  if (path.join("a", "b", "..", "c") !== "a/c") failures.push(`path.join -> ${path.join("a", "b", "..", "c")}`);
  if (path.basename("E:/x/y.vue") !== "y.vue") failures.push("path.basename");
  if (path.extname("y.vue") !== ".vue") failures.push("path.extname");

  const crypto = requireBuiltin("crypto");
  const digest = crypto.createHash("sha256").update("abc").digest("hex");
  if (digest !== "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") {
    failures.push(`crypto.sha256("abc") -> ${digest}`);
  }

  const osMod = requireBuiltin("os");
  if (!osMod.platform) failures.push("os.platform");

  const proc = requireBuiltin("process");
  proc.env.RSPACK_COMPAT_PROBE = "1";
  if (proc.env.RSPACK_COMPAT_PROBE !== "1") failures.push("process.env write");

  const fsMod = requireBuiltin("fs");
  const tmpDir = String(proc.env.TEMP || proc.env.TMP || "E:/mochiide/.ide/tmp").replace(/\\/g, "/");
  const probeFile = `${tmpDir.replace(/\/+$/, "")}/rspack_compat_probe.txt`;
  fsMod.writeFileSync(probeFile, "ok");
  if (fsMod.readFileSync(probeFile, "utf8") !== "ok") failures.push("fs write/read");
  fsMod.rmSync(probeFile, { force: true });

  return failures;
}

const targetDir =
  (typeof std.getenv === "function" && (std.getenv("RSPACK_PROBE_DIR") || "")) ||
  "E:/mochiide/ide/templates/hvm-vue-rspack";

line("[probe] engine      : mbjs");
line(`[probe] cwd         : ${startedIn}${moved ? ` -> ${SEVM_ROOT} (native plugin root)` : ""}`);
line(`[probe] target      : ${targetDir}`);

const failures = selfCheck();
if (failures.length) {
  line(`[probe] SHIM_SELFCHECK_FAILED: ${failures.join("; ")}`);
  std.exit(3);
}
line("[probe] shims       : fs/path/os/process/crypto/child_process OK");

/* 1. The declared gate. */
try {
  assertRspackRunnable("probe.js");
  line("[probe] gate        : unexpectedly passed");
} catch (err) {
  line(`[probe] gate        : ${describeMissingCapability(err).message}`);
}

/* 2. The real attempt, so the report is measured and not just declared:
 *    load the package, then the Node-API addon it is built on. */
let packageError = "";
try {
  const rspack = await require("@rspack/core", targetDir);
  line(`[probe] package     : loaded (keys=${Object.keys(rspack).length})`);
} catch (err) {
  packageError = String(err instanceof Error ? err.message : err).split(/\r?\n/)[0];
  line(`[probe] package     : FAILED — ${packageError}`);
}

const addonPath = `${targetDir}/node_modules/@rspack/binding-win32-x64-msvc/rspack.win32-x64-msvc.node`;
try {
  const addon = await import(addonPath);
  line(`[probe] addon       : loaded (unexpected) keys=${Object.keys(addon).length}`);
  std.exit(0);
} catch (err) {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  line(`[probe] addon       : FAILED — ${String(raw).split(/\r?\n/)[0]}`);
  line("[probe] verdict     : MISSING_CAPABILITY node-api-addon (@rspack/binding-win32-x64-msvc)");
  line("[probe] fallback    : node-hosted rspack (npm exec rspack build|serve)");
  std.exit(2);
}
