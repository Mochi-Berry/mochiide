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
// fs used to read text via std.loadFile and write with puts(String(data)): binary files
// (VSIX, wasm, images) were corrupted and `flag: "a"` truncated. std.open is the only
// real file API here, so the shim must drive it in binary mode with Node flag semantics.
const fsHelpers = new Function(`${section(ncSource, "function readFileBytes", "const fsConstants")}; return { decodeBytes, openMode };`)();
ok("readFileSync reads raw bytes via std.open", /readFileBytes\(normalizeSlashes\(target\)\)/.test(ncAll));
ok("readFileSync returns a Buffer unless an encoding is given", /return getBuffer\(\)\.from\(bytes\)/.test(ncAll));
ok("writeFileSync writes binary data", /handle\.write\(bytes\.buffer/.test(ncAll));
ok("writeFileSync honours the append flag", /String\(flag\)\.includes\("a"\) \? "ab" : "wb"/.test(ncAll));
ok("copyFileSync copies bytes, not utf8 text", /copyFileSync\(src, dest\) \{\s*fsMod\.writeFileSync\(dest, readFileBytes/.test(ncAll));
ok("fd read/write/fsync exist", /readSync\(fd, buffer/.test(ncAll) && /writeSync\(fd, data/.test(ncAll) && /fsyncSync\(fd\)/.test(ncAll));
ok("openMode keeps append/plus/x semantics", fsHelpers.openMode("a") === "ab" && fsHelpers.openMode("a+") === "ab+" && fsHelpers.openMode("r+") === "rb+" && fsHelpers.openMode("w") === "wb", JSON.stringify(["a", "a+", "r+", "w"].map(fsHelpers.openMode)));
const utf8Bytes = fsHelpers.decodeBytes(new Uint8Array([0x68, 0x69]), "utf8");
const hexBytes = fsHelpers.decodeBytes(new Uint8Array([255, 16]), "hex");
ok("decodeBytes handles utf8 and hex", utf8Bytes === "hi" && hexBytes === "ff10", JSON.stringify([utf8Bytes, hexBytes]));
// process.env used to be only {OS, ARCH, HOME, PATH}. Extensions read real variables
// (APPDATA, TEMP ...) and markdown-all-in-one does JSON.parse(process.env.VSCODE_NLS_CONFIG).
ok("process.env merges the real environment", /std\.getenviron/.test(ncAll) && /\.\.\.real,/.test(ncAll));
ok("process.env has VSCODE_NLS_CONFIG", /VSCODE_NLS_CONFIG: JSON\.stringify\(\{ locale: "en"/.test(ncAll));
// redhat.java's bundled deps call Readable.call(this)/Duplex.apply(this, ...): a class parent
// throws "class constructors must be invoked with 'new'" during activation.
ok("stream.Readable is callable without new", /function BaseStream\(\)/.test(ncAll) && !/class BaseStream extends/.test(ncAll));
ok("the real Dirent is exported (not an empty placeholder)", !/fsMod\.Dirent = class Dirent \{\};/.test(ncAll));
ok("os.constants.signals exists", /signals:\s*\{/.test(ncAll));
ok("diagnostics_channel has tracingChannel", /tracingChannel/.test(ncAll));
ok("realpath exposes .native", /realpath:\s*Object\.assign\(/.test(ncAll));
// hashicorp.terraform's bundled SDK reads zlib.constants at module load; with an empty
// shim, activation threw "cannot read property 'Z_SYNC_FLUSH' of undefined".
ok("zlib.constants has Z_SYNC_FLUSH / BROTLI_OPERATION_FLUSH / ZSTD_e_flush", /Z_SYNC_FLUSH:\s*2/.test(ncAll) && /BROTLI_OPERATION_FLUSH:\s*1/.test(ncAll) && /ZSTD_e_flush:\s*1/.test(ncAll));
ok("zlib exposes the stream factories behind createUnzip", /createUnzip:\s*stream/.test(ncAll) && /constants,\s*\n\s*createGzip/.test(ncAll));
// `stream/promises` used to be `{}`: `const { pipeline } = require("stream/promises")`
// destructured undefined and died at module load in extensions that bundle file copies.
ok("stream/promises exposes pipeline and finished", /"stream\/promises":\s*\{/.test(ncAll) && /BaseStream\.pipeline =/.test(ncAll) && /BaseStream\.finished =/.test(ncAll));
ok("zlib does not fake brotli/zstd compressors (callers probe isFunction)", !/createBrotliDecompress:/.test(ncAll) && !/createZstdDecompress:/.test(ncAll));
// @mswjs/interceptors (bundled in hashicorp.terraform) requires("_http_common") and reads
// HTTPParser.REQUEST/RESPONSE + kOn* slot names when it builds its parsers.
ok("_http_common.HTTPParser shim exists for mswjs interceptors", /_http_common:\s*\(/.test(ncAll) && /class HTTPParser \{/.test(ncAll) && /HTTPParser\.REQUEST = 0/.test(ncAll) && /HTTPParser\.kOnMessageComplete = 3/.test(ncAll));
// `class X extends http.Agent` is defined at module load; without an Agent export the
// whole bundle failed with "parent class must be constructor" (hashicorp.terraform).
ok("http.Agent exists for subclasses", /class HttpAgent extends BaseStream/.test(ncAll) && /Agent:\s*HttpAgent/.test(ncAll) && /globalAgent:\s*new HttpAgent\(\)/.test(ncAll));
ok("util/types and friends are mapped", /"util\/types":\s*utilMod\.types/.test(ncAll) && /"assert\/strict":/.test(ncAll));

console.log("\n=== util shim ===");
const utilMod = new Function(`${section(ncSource, "const ansiColors = {", "utilMod.types = utilMod.types;")}; return utilMod;`)();
const cbValue = await new Promise((res) => utilMod.callbackify(async (x) => x + 1)(2, (err, v) => res([err, v])));
ok("callbackify forwards a resolved value", cbValue[0] === null && cbValue[1] === 3, JSON.stringify(cbValue));
const cbArray = await new Promise((res) => utilMod.callbackify(async () => [1, 2])((err, a, b) => res([err, a, b])));
ok("callbackify spreads an array result", cbArray[1] === 1 && cbArray[2] === 2, JSON.stringify(cbArray));
const cbError = await new Promise((res) => utilMod.callbackify(async () => { throw new Error("boom"); })((err) => res(err && err.message)));
ok("callbackify forwards a rejection", cbError === "boom", String(cbError));

/* ------------------------------------------------------------------ ESM transform */
console.log("\n=== ESM -> CJS transform ===");
const hostSource = fs.readFileSync(EXT_HOST, "utf8");
const esm = new Function(
  `${section(hostSource, "const STATEMENT_START", "export async function activateExtension")};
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

// Minified bundles omit spaces: `import EGt from"node:os"`, `import{Worker as D}from"x"`,
// `import*as v from"vscode"`. Left untransformed they are a parse error in the CJS wrapper
// ("Unexpected identifier 'EGt'", timonwong.shellcheck).
const compact = transpileEsModule('import EGt from"node:os";\nimport{Worker as DGt}from"node:worker_threads";\nimport*as yet from"vscode";', "file:///E:/x/a.js");
ok("spaceless import forms are all transformed", !/(^|\n)[ \t]*import[\s{"*]/.test(compact), compact);
ok("spaceless default import binds", /__esmDefault\(__esmRequire\("node:os"\)\)/.test(compact), compact);
ok("spaceless named import binds", /Worker:\s*DGt/.test(compact), compact);
ok("spaceless namespace import binds", /const yet = __esmNamespace\(__esmRequire\("vscode"\)\)/.test(compact), compact);
ok("dynamic import() is not treated as a static import", isEsModuleSource('const p = import("x");') === false);
// An object property named `imports` matched `import` and the lazy clause swallowed the
// next real import up to its `from "x"`, so that import was never rewritten (prettier).
const trick = transpileEsModule('const o = {\n  imports: void 0\n};\nimport { createRequire } from "module";\n', "file:///E:/x/a.js");
ok("a property named imports does not swallow the next import", /__esmRequire\("module"\)/.test(trick), trick);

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
// Bun/Deno-style import.meta.main and Node's import.meta.dirname/filename show up in real
// bundles now (timonwong.shellcheck). A host-loaded module is never the entry point.
const metaOut = transpileEsModule("if (import.meta.main) run(); const d = import.meta.dirname; const f = import.meta.filename;", "file:///E:/x/dist/extension.js");
ok("import.meta.main becomes false", /if \(false\) run\(\)/.test(metaOut), metaOut);
ok("import.meta.dirname becomes the module folder", metaOut.includes('"E:/x/dist"'), metaOut);
ok("import.meta.filename becomes the module path", metaOut.includes('"E:/x/dist/extension.js"'), metaOut);
const metaResolveOut = transpileEsModule("const r = import.meta.resolve('./x.mjs'); const b = import.meta.resolve('prettier');", "file:///E:/x/dist/extension.js");
ok("import.meta.resolve becomes a function", /const r = \(\(s\) =>/.test(metaResolveOut), metaResolveOut);
ok("import.meta.resolve keeps bare specifiers", /if \(!v\.startsWith\("\."\)\) return v/.test(metaResolveOut), metaResolveOut);
ok("import.meta beyond the supported set is rejected", (() => {
  try {
    transpileEsModule("const x = import.meta.hot;", "file:///E:/x/a.js");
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
ok("sniff is called with the absolute path", /sniffBinaryTarget\(`\$\{extRoot\}\/\$\{rel\}`\)/.test(archSource));
ok("native scan descends into nested folders", /MAX_SCAN_DEPTH/.test(archSource) && /scanNativeDir\(rel, entryHint, depth \+ 1\)/.test(archSource) && /"binaries"/.test(archSource));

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

/* ------------------------------------------------------------------ VS Code API surface */
// gaps.log from real activations listed these as missing: createLanguageStatusItem (ruby-lsp),
// registerTextEditorCommand (shellcheck/errorlens), onDidSaveTextDocument, document link and
// range-formatting providers, CompletionItemKind.Snippet (markdown-all-in-one).
console.log("\n=== vscode API surface ===");
const vsSource = fs.readFileSync(path.join(IDE, "src/ext_host/mochi_modules/vscode/index.js"), "utf8");
ok("commands.registerTextEditorCommand exists", /registerTextEditorCommand\(id, handler\)/.test(vsSource));
ok("workspace save/file events exist", /onDidSaveTextDocument:/.test(vsSource) && /onWillSaveTextDocument:/.test(vsSource) && /onDidRenameFiles:/.test(vsSource));
ok("languages exposes status items, links, range formatting, diagnostics", /createLanguageStatusItem\(id, selector\)/.test(vsSource) && /registerDocumentLinkProvider:/.test(vsSource) && /registerDocumentRangeFormattingEditProvider:/.test(vsSource) && /onDidChangeDiagnostics:/.test(vsSource));
ok("LanguageStatusSeverity is exported", /LanguageStatusSeverity = \{ Error: 0/.test(vsSource) && /\n\s+LanguageStatusSeverity,/.test(vsSource));
ok("CompletionItemKind covers the full enum", /Snippet: 14/.test(vsSource) && /Issue: 26/.test(vsSource));
ok("chat.createChatParticipant is callable", /createChatParticipant: \(id, handler\)/.test(vsSource));
ok("output channels implement the log-level surface", /onDidChangeLogLevel:/.test(vsSource) && /info: log/.test(vsSource));
ok("tree views and editor events expose their listeners", /onDidChangeVisibility:/.test(vsSource) && /onDidChangeTextEditorSelection:/.test(vsSource) && /onDidChangeTextEditorVisibleRanges:/.test(vsSource));
ok("window terminal/tab/state surface exists", /onDidOpenTerminal:/.test(vsSource) && /tabGroups:/.test(vsSource) && /activeTerminal: undefined/.test(vsSource));
ok("webview serializer and uri handler are registrable", /registerWebviewPanelSerializer:/.test(vsSource) && /registerUriHandler:/.test(vsSource));
ok("workspace filesystem provider + getWorkspaceFolder exist", /registerFileSystemProvider:/.test(vsSource) && /getWorkspaceFolder: \(uri\) =>/.test(vsSource));
ok("QuickInputButtonLocation and lm MCP provider are present", /QuickInputButtonLocation = \{ Inline: 1/.test(vsSource) && /\n\s+QuickInputButtonLocation,/.test(vsSource) && /registerMcpServerDefinitionProvider:/.test(vsSource));
ok("window exposes color theme, decoration providers and env.appRoot", /activeColorTheme: \{ kind: 2 \}/.test(vsSource) && /registerFileDecorationProvider:/.test(vsSource) && /appRoot: workspaceRoot/.test(vsSource));
ok("tree views expose checkbox events", /onDidChangeCheckboxState:/.test(vsSource));
ok("config objects expose documentSelectors", /documentSelectors: \[\]/.test(vsSource));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
