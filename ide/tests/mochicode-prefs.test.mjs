/*
 * tests/mochicode-prefs.test.mjs — run with Node:
 *
 *   node tests/mochicode-prefs.test.mjs
 *
 * Executes REAL MochiCode commands (services/mochicodeShell.js executeMochiCodeCommand) in a VM
 * against stubbed /api routes, proving the new Inspector commands behave end-to-end:
 *   mochi.livesync()            -> formats the workspace fingerprint
 *   mochi.prefs.snapshots()     -> lists local snapshots
 *   mochi.prefs.import(bundle)  -> applies with per-key fallback + reports the gate
 *   mochi.prefs.export()        -> returns the bundle object
 *   mochi.prefs.help()          -> documents the commands
 */
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}

/* --- build the same served bundle the IDE ships (module registry) --- */
const cacheSrc = fs.readFileSync(path.join(IDE, "src/server/frontendCache.js"), "utf8");
const mods = [.../const BUNDLE_MODULE_FILES = \[([\s\S]*?)\];/.exec(cacheSrc)[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
/* built-in extension web modules are served from ide/extensions, not ide/public */
const readServed = (rel) => {
  const pub = path.join(IDE, "public", rel);
  return fs.readFileSync(fs.existsSync(pub) ? pub : path.join(IDE, rel), "utf8");
};
const bundle = mods.map(readServed).join("\n");

const sandbox = {};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.console = console;
sandbox.performance = { now: () => Date.now() };
sandbox.setTimeout = setTimeout;
sandbox.clearTimeout = clearTimeout;
sandbox.setInterval = () => 0;
sandbox.clearInterval = () => {};
sandbox.requestAnimationFrame = (fn) => setTimeout(fn, 0);
sandbox.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
sandbox.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
sandbox.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.getComputedStyle = () => ({ getPropertyValue: () => "rgb(255,255,255)", backgroundColor: "rgb(255,255,255)" });
sandbox.navigator = { clipboard: { writeText: async () => {} }, userAgent: "Mozilla/5.0 (mochicode test)" };
sandbox.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, get length() { return 0; } };
sandbox.location = { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080", host: "127.0.0.1:8080" };
sandbox.addEventListener = () => {};
sandbox.removeEventListener = () => {};
sandbox.dispatchEvent = () => {};
sandbox.HTMLElement = class {};
sandbox.Event = class {};
sandbox.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
sandbox.Blob = class {};
sandbox.URL = URL;
sandbox.document = {
  createElement: () => ({ style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" }, dataset: {}, setAttribute() {}, getAttribute: () => null, appendChild() {}, remove() {}, removeChild() {}, addEventListener() {}, classList: { add() {}, remove() {}, contains: () => false, toggle() {} }, children: [], getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }) }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  readyState: "complete",
  fonts: null,
  body: { appendChild() {}, classList: { contains: () => false } },
  documentElement: { classList: { contains: () => false, add() {}, remove() {}, toggle() {} }, style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => "" } },
  visibilityState: "visible",
  activeElement: null
};

/* Stub the /api routes the new commands hit. */
const routes = {
  "/api/workspace/fingerprint": { ok: true, hash: "fnv1a-12345678", entries: 7, truncated: false, root: "E:/demo" },
  "/api/preferences/snapshots": { ok: true, snapshots: [{ name: "snap-a.mbbide-prefs.json", ideVersion: "0.0.3_alpha" }] },
  "/api/preferences/export": { ok: true, bundle: { schemaVersion: 1, preferences: { mbbide_theme_id: "t" } } },
  "/api/preferences/import": { ok: true, gate: "compatible", appliedThemeId: "", workspaceApplied: false, preferences: { mbbide_theme_id: "t" }, notes: [] }
};
sandbox.fetch = async (url, opts = {}) => {
  const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0];
  const json = routes[p] !== undefined ? routes[p] : { ok: false, error: `no route ${p}` };
  return { ok: true, status: 200, text: async () => JSON.stringify(json), json: async () => json };
};
sandbox.URL = URL;
sandbox.Blob = class {};
sandbox.Headers = Headers;
sandbox.Request = Request;
sandbox.Response = Response;
const vueSrc = fs.readFileSync(path.join(IDE, "public/vendor/vue.global.prod.js"), "utf8");
const context = vm.createContext(sandbox);
vm.runInContext(vueSrc, context, { filename: "vue.js" });
sandbox.Vue = sandbox.window.Vue;
vm.runInContext(bundle, context, { filename: "bundle.js" });

/* --- executeMochiCodeCommand needs a minimal ctx (workspace, modals, engine, terminal) --- */
const workspace = {
  projectName: { value: "demo" },
  projectOpen: { value: true },
  activeFileKey: { value: "a.js" },
  activeFile: { value: { path: "a.js", content: "" } },
  openTabs: { value: [{ path: "a.js" }] },
  cursorLine: { value: 1 },
  cursorCol: { value: 1 },
  setupState: { execMode: "mbjs", targetOs: "auto", packages: [] },
  files: { value: { "a.js": { path: "a.js", content: "" } } },
  folders: { value: ["src"] },
  createNewFile: async () => true,
  createNewFolder: async () => true,
  closeTab: () => {}
};
const ctx = {
  workspace,
  modals: { openModal: () => {}, activeModal: { value: null } },
  engine: {},
  terminal: {
    isTerminalOpen: { value: false },
    isTerminalMaximized: { value: false },
    terminalHeight: { value: 0 },
    activeTerminal: { value: null },
    terminals: { value: [] }
  },
  mascots: { mascotMood: { value: "calm" }, bubbleBerry: { value: "" }, bubbleChan: { value: "" } },
  tab: { id: "t", title: "t" }
};
const { executeMochiCodeCommand } = sandbox.__MBB.require("services/mochicodeShell");
ok("mochicodeShell loads", typeof executeMochiCodeCommand === "function");

const run = (code) => executeMochiCodeCommand(code, ctx);

/* mochi.livesync() */
const ls = await run("await mochi.livesync()");
ok("mochi.livesync() formats the fingerprint", /fnv1a-12345678/.test(String(ls.output)) && /7 entries/.test(String(ls.output)), String(ls.output).slice(0, 80));

/* mochi.prefs.snapshots() */
const snaps = await run("await mochi.prefs.snapshots()");
ok("mochi.prefs.snapshots() lists snapshots", /snap-a\.mbbide-prefs\.json/.test(String(snaps.output)), String(snaps.output).slice(0, 80));

/* mochi.prefs.import(bundle) */
const imp = await run('await mochi.prefs.import({ schemaVersion: 1, preferences: { mbbide_theme_id: "t" } })');
ok("mochi.prefs.import() applies + reports gate", /gate: compatible/.test(String(imp.output)) && /settings applied: 1/.test(String(imp.output)), String(imp.output).slice(0, 120));

/* mochi.prefs.export() returns a bundle */
const exp = await run("await mochi.prefs.export()");
ok("mochi.prefs.export() returns a bundle", /schemaVersion/.test(String(exp.output)) && /mbbide_theme_id/.test(String(exp.output)), String(exp.output).slice(0, 80));

/* mochi.prefs.help() documents the commands */
const hp = await run("mochi.prefs.help()");
ok("mochi.prefs.help() documents commands", /prefs\.export/.test(String(hp.output)) && /prefs\.restore/.test(String(hp.output)));

/* main help mentions the new commands */
const main = await run("mochi.help()");
ok("mochi.help() lists livesync + prefs", /mochi\.livesync\(\)/.test(String(main.output)) && /mochi\.prefs\.export/.test(String(main.output)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
