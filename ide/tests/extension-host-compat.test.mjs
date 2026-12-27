/*
 * tests/extension-host-compat.test.mjs — regressions for the MochiBerry extension host.
 *
 * Every fix here was found by installing real VSIXs and watching an extension fail. They are
 * easy to break again by "tidying" a shim, so each one is pinned to the exact failure it
 * caused. Runs on plain Node: the mbjs-only files are extracted from source rather than
 * imported (they depend on `mbjs:std`, which plain Node does not have).
 *
 *   node tests/extension-host-compat.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const asModule = (p) => import(pathToFileURL(p).href);
const NODE_COMPAT = path.join(IDE, "src/ext_host/mochi_modules/node-compat/index.js");
const EXT_HOST = path.join(IDE, "src/server/extensionHost.js");

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) throw new Error(`marker not found: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  if (end < 0) throw new Error(`end marker not found: ${endMarker}`);
  return source.slice(start, end).replace(/^export /gm, "");
}

/* ------------------------------------------------------------------ punycode */
console.log("\n=== punycode ===");
const punycode = await asModule(path.join(IDE, "src/ext_host/mochi_modules/node-compat/punycode.js"));
const puny = punycode.createPunycodeModule();

// RFC 3492 vectors, cross-checked against Node's own deprecated module.
const nodePuny = (await import("node:punycode")).default;
for (const word of ["mañana", "bücher", "例え", "日本語ドメイン", "täst.de", "☃-⌘"]) {
  ok(`encode/decode round-trips ${JSON.stringify(word)}`, puny.encode(word) === nodePuny.encode(word) && puny.decode(nodePuny.encode(word)) === word);
}
ok("toASCII with a domain", puny.toASCII("mañana.com") === "xn--maana-pta.com");
ok("plain ASCII matches Node (which appends the delimiter)", puny.encode("hello") === nodePuny.encode("hello"));

/* ------------------------------------------------------------------ URL */
console.log("\n=== URL / URLSearchParams ===");
const urlMod = await asModule(path.join(IDE, "src/ext_host/mochi_modules/node-compat/url-polyfill.js"));
const U = urlMod.URLImpl;

const fileUrl = new U("file:///E:/x/dist/extension.js");
ok("file: URL keeps its drive letter", fileUrl.pathname === "/E:/x/dist/extension.js" && fileUrl.protocol === "file:");
ok("file: URL serialises with :///", fileUrl.href === "file:///E:/x/dist/extension.js", fileUrl.href);

const https = new U("https://example.com/a/b?q=1#h");
ok("host/port/path split", https.hostname === "example.com" && https.pathname === "/a/b");
ok("search and hash preserved", https.search === "?q=1" && https.hash === "#h");
ok("searchParams reads the query", https.searchParams.get("q") === "1");

const resolved = new U("../up.mjs", "file:///C:/a/b/c.mjs");
ok("relative resolves against the base", resolved.pathname === "/C:/a/up.mjs", resolved.pathname);
ok("resolved href has no leftover dot segments", !resolved.href.includes("/../") && !resolved.href.includes("/./"), resolved.href);

const qs = new urlMod.URLSearchParamsImpl("a=1&b=hello+world&b=2");
ok("getAll returns every value", JSON.stringify(qs.getAll("b")) === JSON.stringify(["hello world", "2"]));
ok("plus decodes to space", qs.get("b") === "hello world");

/* ------------------------------------------------------------------ EventEmitter */
console.log("\n=== EventEmitter ===");
const ncSource = fs.readFileSync(NODE_COMPAT, "utf8");
const createEventsModule = new Function(`${section(ncSource, "export function createEventsModule()", "export function createNodeBuiltinMap")}; return createEventsModule;`)();
const EventEmitter = createEventsModule();

// image-size does `EventEmitter.call(this)` inside a plain function constructor; a class
// implementation throws "class constructors must be invoked with 'new'".
function LegacyQueue() {
  EventEmitter.call(this);
  this.items = [];
}
Object.setPrototypeOf(LegacyQueue.prototype, EventEmitter.prototype);
const queue = new LegacyQueue();
let delivered = null;
queue.on("job", (v) => { delivered = v; });
queue.emit("job", 42);
ok("EventEmitter.call(this) inherits behaviour", delivered === 42);
ok("the legacy constructor keeps its own fields", Array.isArray(queue.items));

const modern = new EventEmitter();
let hits = 0;
modern.on("x", () => { hits += 1; });
modern.emit("x");
modern.emit("x");
ok("new + emit", hits === 2);

let onceCount = 0;
const onceEmitter = new EventEmitter();
onceEmitter.once("z", () => { onceCount += 1; });
onceEmitter.emit("z");
onceEmitter.emit("z");
ok("once fires exactly once", onceCount === 1);

class Sub extends EventEmitter {}
let subHits = 0;
const sub = new Sub();
sub.on("w", () => { subHits += 1; });
sub.emit("w");
ok("class extends still works", subHits === 1);

let removed = 0;
const removable = new EventEmitter();
const fn = () => { removed += 1; };
removable.on("a", fn);
removable.off("a", fn);
removable.emit("a");
ok("off removes the listener", removed === 0);

const counted = new EventEmitter();
const shared = () => {};
counted.on("a", shared);
counted.on("a", shared);
ok("listenerCount", counted.listenerCount("a") === 2);
counted.removeAllListeners("a");
ok("removeAllListeners", counted.listenerCount("a") === 0);

/* ------------------------------------------------------------------ path */
console.log("\n=== path shim ===");
const stubOs = { platform: "win32", S_IFMT: 0o170000, S_IFDIR: 0o040000 };
const createPathModule = new Function(
  "os",
  "normalizeSlashes",
  `${section(ncSource, "export function createPathModule()", "/* fs.Dirent")}; return createPathModule;`
)(stubOs, (p) => String(p || "").replace(/\\/g, "/"));
const pathMod = createPathModule();

const parsed = pathMod.parse("E:/a/b/c.txt");
ok("parse splits dir/base/ext/name", parsed.dir === "E:/a/b" && parsed.base === "c.txt" && parsed.ext === ".txt" && parsed.name === "c", JSON.stringify(parsed));
ok("format rebuilds the path", pathMod.format(parsed) === "E:/a/b/c.txt", pathMod.format(parsed));
ok("relative walks up", pathMod.relative("E:/a/b", "E:/a/c/d") === "../c/d", pathMod.relative("E:/a/b", "E:/a/c/d"));
ok("resolve normalises dot segments", pathMod.resolve("E:/a/b", "../c").endsWith("/a/c"), pathMod.resolve("E:/a/b", "../c"));
ok("isAbsolute recognises a drive path", pathMod.isAbsolute("E:/x"));
ok("toNamespacedPath is a no-op", pathMod.toNamespacedPath("E:/x") === "E:/x");
ok("posix and win32 are both exposed", pathMod.posix === pathMod && pathMod.win32 === pathMod);

/* ------------------------------------------------------------------ Dirent */
console.log("\n=== fs.Dirent ===");
const Dirent = new Function(`${section(ncSource, "class Dirent {", "export function createFsModule")}; return Dirent;`)();
const dFile = new Dirent("a.json", "E:/tmp/a.json", false, true);
const dDir = new Dirent("sub", "E:/tmp/sub", true, true);
const dGone = new Dirent("x", "E:/tmp/x", false, false);
ok("isFile/isDirectory for a file", dFile.isFile() === true && dFile.isDirectory() === false);
ok("isFile/isDirectory for a folder", dDir.isDirectory() === true && dDir.isFile() === false);
ok("a missing entry is neither", dGone.isFile() === false && dGone.isDirectory() === false);
ok("name and path are kept", dFile.name === "a.json" && dFile.path === "E:/tmp/a.json");

const ncAll = fs.readFileSync(NODE_COMPAT, "utf8");
ok("readdirSync honours { withFileTypes: true }", /withFileTypes/.test(ncAll));
ok("the real Dirent is exported (not an empty placeholder)", !/fsMod\.Dirent = class Dirent \{\};/.test(ncAll));
ok("os.constants.signals exists", /signals:\s*\{/.test(ncAll));
ok("diagnostics_channel has tracingChannel", /tracingChannel/.test(ncAll));
ok("realpath exposes .native", /realpath:\s*Object\.assign\(/.test(ncAll));
ok("util/types and friends are mapped", /"util\/types":\s*utilMod\.types/.test(ncAll) && /"assert\/strict":/.test(ncAll));

/* ------------------------------------------------------------------ ESM transform */
console.log("\n=== ESM -> CJS transform ===");
const hostSource = fs.readFileSync(EXT_HOST, "utf8");
const esm = new Function(
  `${section(hostSource, "const IMPORT_RE", "export async function activateExtension")};
   return { isEsModuleSource, transpileEsModule };`
)();
const { isEsModuleSource, transpileEsModule } = esm;

ok("detects a static import", isEsModuleSource('import { x } from "vscode";'));
ok("detects export syntax", isEsModuleSource("export const a = 1;"));
ok("leaves CommonJS alone", !isEsModuleSource("const x = require('fs');"));

const sample = `
import def, { a as b, c } from "pkg";
import * as ns from "other";
import "side-effect";
const local = 1;
export function activate(ctx) { return def(b, c, ns, local); }
export { activate };
`;
const out = transpileEsModule(sample, "file:///E:/ext/main.js");
ok("named imports become destructuring", /const \{ a: b, c \} = __esmNamespace\(__esmRequire\("pkg"\)\)/.test(out), out.split("\n")[1]);
ok("namespace import bound", /const ns = __esmNamespace\(__esmRequire\("other"\)\)/.test(out));
ok("side-effect import is just evaluated", /__esmRequire\("side-effect"\);/.test(out));
ok("export { activate } becomes an assignment", /exports\.activate = activate;/.test(out));
ok("no import/export syntax survives", !/(^|\n)\s*(?:import|export)\s/.test(out));

// prettier index.mjs starts with its own `const require = ...` and its own __filename.
// Passing either as a wrapper parameter produced "Identifier 'require' has already been declared".
const nodeStyle = `
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const __filename = "/x/index.mjs";
export const loaded = require("./index.cjs");
`;
const nodeOut = transpileEsModule(nodeStyle, "file:///E:/x/index.mjs");
ok("import.meta.url becomes a literal", nodeOut.includes('"file:///E:/x/index.mjs"'), nodeOut);
ok("a module-declared require is preserved", /const require = \w+\("file:\/\/\/E:\/x\/index\.mjs"\)/.test(nodeOut));

// Mirror the host's wrapper: globals the runtime lacks are always injected, while
// require/__filename/__dirname are added only when the module does not declare its own.
const BASE_PARAMS = ["module", "exports", "process", "Buffer", "global", "setImmediate", "clearImmediate", "__esmNamespace", "__esmDefault", "__esmImportDefault", "__esmDynamicImport", "__esmRequire"];
const withFrame = (src) => {
  const ownRequire = /(^|\n)\s*(?:const|let|var)\s+require\b/.test(src);
  const ownFilename = /(^|\n)\s*(?:const|let|var)\s+__filename\b/.test(src);
  const ownDirname = /(^|\n)\s*(?:const|let|var)\s+__dirname\b/.test(src);
  const names = [...BASE_PARAMS];
  if (!ownRequire) names.push("require");
  if (!ownFilename) names.push("__filename");
  if (!ownDirname) names.push("__dirname");
  return names;
};
let collides = "";
try {
  new Function(...withFrame(nodeOut), nodeOut);
} catch (err) {
  collides = err.message;
}
ok("a module declaring require/__filename compiles without a collision", collides === "", collides);

// dynamic import() must go through the host helper in BOTH module kinds
ok("dynamic import is routed in an ES module", /__esmDynamicImport\(/.test(transpileEsModule('export const p = import("./a.mjs");', "file:///E:/x/a.js")));
ok("import.meta beyond .url is rejected", (() => {
  try {
    transpileEsModule("const x = import.meta.resolve('a');", "file:///E:/x/a.js");
    return false;
  } catch {
    return true;
  }
})());

const cjsSource = fs.readFileSync(EXT_HOST, "utf8");
ok("CommonJS files also get dynamic import routed", /else if \(\/\\bimport\\s\*\\\(\/\.test\(cleanSource\)\)/.test(cjsSource));

/* ------------------------------------------------------------------ archGuard */
console.log("\n=== archGuard ===");
const archSource = fs.readFileSync(path.join(IDE, "src/ext_host/mochi_modules/resolver/archGuard.js"), "utf8");
ok("reads magic bytes, not just suffixes", /function sniffBinaryTarget/.test(archSource));
ok("reads into an ArrayBuffer (std.open requirement)", /new ArrayBuffer\(\d+\)/.test(archSource));
ok("sniff is called with the absolute path", /sniffBinaryTarget\(subDir\)/.test(archSource));

// A 20-byte sample cannot reach the PE header: e_lfanew points at "PE\0\0", which on real
// Windows binaries sits past 64 bytes (notepad.exe 256, mbjs.exe 128). The old code read 20
// bytes and then *guessed* x86_64 for every MZ file, so an arm64 Windows binary was accepted.
ok("PE header is reachable (reads far enough)", /new ArrayBuffer\(1024\)/.test(archSource));
ok("PE machine word is read from e_lfanew + 4", /u32\(0x3c\)/.test(archSource) && /u16\(peOff \+ 4\)/.test(archSource));
ok("PE x64 vs arm64 vs x86 are distinguished", /0x8664/.test(archSource) && /0xaa64/.test(archSource) && /0x014c/.test(archSource));
ok("ELF honours EI_DATA endianness", /b\[5\] !== 2|b\[5\] === 2/.test(archSource));
ok("ELF machine maps to an arch", /0xb7/.test(archSource) && /aarch64/.test(archSource));
ok("Mach-O cputype is read, not assumed", /machoArch\(cpuType\(/.test(archSource));
ok("Mach-O arm64 and x86_64 map distinctly", /0x0100000c/.test(archSource) && /0x01000007/.test(archSource));
ok("universal binaries pick the first slice's cputype", /macho-universal/.test(archSource));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
