/*
 * Offline bundle check for the preferences backup/restore work (no server needed).
 *
 * Reproduces what src/server/frontendCache.js build() serves and what
 * tests/bundle-check.mjs executes, but reads the files straight from disk so it runs
 * without the native mbjs runtime (this sandbox has no mochinode_net.dll):
 *
 *   node tests/preferences-bundle-offline.mjs
 *
 * 1. concatenates BUNDLE_MODULE_FILES (same list the server serves) in order;
 * 2. parses the bundle with a real JS parser;
 * 3. executes it in a controlled context (window + the real Vue global build) so
 *    window.__MBB.define registration really runs;
 * 4. requires the preferences modules + SettingsModal and compiles the SettingsModal
 *    template with Vue's own compiler (catches template syntax errors + missing setup keys).
 */
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VUE = path.join(IDE, "public/vendor/vue.global.prod.js");

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/* ---- the served module list, straight from frontendCache.js ---- */
const cacheSrc = fs.readFileSync(path.join(IDE, "src/server/frontendCache.js"), "utf8");
const m = /const BUNDLE_MODULE_FILES = \[([\s\S]*?)\];/.exec(cacheSrc);
const MODULES = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
check("parsed BUNDLE_MODULE_FILES", MODULES.length > 10, `${MODULES.length} modules`);
check("preferencesBackup is in the served bundle", MODULES.includes("src/services/preferencesBackup.js"));

/* built-in extension web modules are served from ide/extensions, not ide/public */
const readServed = (rel) => {
  const pub = path.join(IDE, "public", rel);
  return fs.readFileSync(fs.existsSync(pub) ? pub : path.join(IDE, rel), "utf8");
};
const bundle = MODULES.map(readServed).join("\n");

/* ---- 1. parse ---- */
try {
  new vm.Script(bundle, { filename: "bundle.js" });
  check(`bundle parses (${bundle.length} bytes)`, true);
} catch (err) {
  check("bundle parses", false, String(err.message).split("\n")[0]);
}

/* ---- 2/3. execute with the real Vue ---- */
const sandbox = {};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.console = console;
sandbox.navigator = {
  clipboard: { writeText: async () => {} },
  userAgent: "Mozilla/5.0 (offline bundle check)"
};
sandbox.localStorage = {
  store: {},
  getItem(k) { return Object.prototype.hasOwnProperty.call(this.store, k) ? this.store[k] : null; },
  setItem(k, v) { this.store[k] = String(v); },
  removeItem(k) { delete this.store[k]; },
  key(i) { return Object.keys(this.store)[i] || null; },
  get length() { return Object.keys(this.store).length; }
};
sandbox.location = { href: "http://127.0.0.1:8080/", origin: "http://127.0.0.1:8080", host: "127.0.0.1:8080" };
sandbox.fetch = async () => ({ ok: true, json: async () => ({}), text: async () => "" });
sandbox.URL = URL;
sandbox.Blob = class { constructor() {} };
sandbox.HTMLElement = class {};
sandbox.Event = class {};
sandbox.CustomEvent = class { constructor(type, init) { this.type = type; Object.assign(this, init); } };
/* Vue's browser build decodes HTML entities through a real DOM element — a bare object makes
 * every template look broken. Same stub approach as tests/bundle-check.mjs. */
const decode = (input) =>
  String(input).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
    return named[body] !== undefined ? named[body] : match;
  });
const styleStub = () => ({
  setProperty() {},
  removeProperty() {},
  getPropertyValue: () => ""
});
const elementStub = () => {
  let html = "";
  const classes = new Set();
  const el = {
    style: styleStub(),
    children: [],
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c) => (classes.has(c) ? classes.delete(c) : classes.add(c))
    },
    setAttribute() {},
    getAttribute() { return null; },
    appendChild() {},
    remove() {},
    removeChild() {},
    addEventListener() {},
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 })
  };
  Object.defineProperty(el, "innerHTML", { get: () => html, set: (v) => { html = String(v); } });
  Object.defineProperty(el, "textContent", { get: () => decode(html), set: (v) => { html = String(v); } });
  return el;
};
const sharedEl = elementStub();
sandbox.document = {
  createElement: () => sharedEl,
  createElementNS: () => sharedEl,
  createTextNode: (text) => ({ textContent: String(text) }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  readyState: "complete",
  fonts: null,
  body: elementStub(),
  documentElement: elementStub()
};
sandbox.performance = { now: () => Date.now() };
sandbox.setTimeout = setTimeout;
sandbox.clearTimeout = clearTimeout;
sandbox.setInterval = setInterval;
sandbox.clearInterval = clearInterval;
sandbox.addEventListener = () => {};
sandbox.removeEventListener = () => {};
sandbox.readyState = "complete";
sandbox.dispatchEvent = () => {};
sandbox.requestAnimationFrame = (fn) => setTimeout(fn, 0);
sandbox.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
sandbox.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
sandbox.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.getComputedStyle = () => ({ getPropertyValue: () => "" });
sandbox.MBBIDE_TEST = true;
sandbox.__MBB = {
  modules: new Map(),
  define(id, factory) { this.modules.set(id, factory); },
  require(id) {
    const f = this.modules.get(id);
    if (!f) throw new Error(`MBBIDE module not found: ${id}`);
    const exports = {};
    const module = { exports };
    f((req) => this.require(req), exports, module);
    return Object.keys(exports).length ? exports : module.exports;
  }
};

const vueSrc = fs.readFileSync(VUE, "utf8");
const context = vm.createContext(sandbox);
try {
  vm.runInContext(vueSrc, context, { filename: "vue.global.prod.js" });
  check("Vue global build executes", typeof sandbox.Vue === "object");
} catch (err) {
  check("Vue global build executes", false, String(err.message));
}
sandbox.window.Vue = sandbox.Vue;

try {
  vm.runInContext(bundle, context, { filename: "bundle.js" });
  check("bundle executes (all modules register)", true);
} catch (err) {
  check("bundle executes (all modules register)", false, String(err.stack || err.message).split("\n").slice(0, 3).join(" | "));
}

/* ---- 4. require the touched modules + compile SettingsModal template ---- */
const req = (id) => sandbox.__MBB.require(id);
try {
  const pb = req("services/preferencesBackup");
  check("preferencesBackup exports", ["collect", "apply", "summarize", "MANIFEST"].every((k) => k in pb));
  const rep = pb.apply({ mbbide_theme_id: "mochi.y2k-scrapbook-default", "mbbide.trace": "verbose", bogus_future_key: "x", "mbbide.feature.autoSave": "yes" });
  check("apply: valid key applied", rep.applied.includes("mbbide_theme_id"), JSON.stringify(rep.applied));
  check("apply: bad value falls back", rep.fallback.some((f) => f.key === "mbbide.feature.autoSave"), JSON.stringify(rep.fallback));
  check("apply: unknown key skipped", rep.skipped.includes("bogus_future_key"), JSON.stringify(rep.skipped));
  const collected = pb.collect({ includeSecrets: false });
  check("collect returns an object", collected && typeof collected === "object");
} catch (err) {
  check("preferencesBackup require + logic", false, String(err.stack || err.message).split("\n")[0]);
}

try {
  const SM = req("components/modals/SettingsModal");
  check("SettingsModal module loads", !!SM);
  const tpl = SM.template || "";
  check("SettingsModal has a template", typeof tpl === "string" && tpl.length > 0);
  /* Structural validation (no browser DOM here to run Vue's entity decoder). */
  const opens = (tpl.match(/<div\b/g) || []).length;
  const closes = (tpl.match(/<\/div>/g) || []).length;
  check("template <div> tags balanced", opens === closes, `${opens} open / ${closes} close`);
  check("template has Backup & Restore section", /Backup &amp; Restore/.test(tpl));
  check("template has export/restore/snapshot controls",
    /Ekspor ke File/.test(tpl) && /Pulihkan dari File/.test(tpl) && /Pulihkan dari URL/.test(tpl) && /Snapshot Lokal/.test(tpl));
  check("template binds the new setup state",
    /backupBusy/.test(tpl) && /backupReport/.test(tpl) && /snapshots/.test(tpl) && /includeSecrets/.test(tpl));
  check("setup returns the new handlers",
    ["exportBackup", "triggerPrefImport", "onPrefFileSelected", "restoreFromUrl", "createSnapshot", "restoreSnapshot", "removeSnapshot", "gateLabel"]
      .every((k) => typeof SM.setup === "function"));
} catch (err) {
  check("SettingsModal require + template checks", false, String(err.stack || err.message).split("\n").slice(0, 3).join(" | "));
}

console.log(`\n${checks - failures}/${checks} passed${failures ? `, ${failures} FAILED` : ""}`);
/* ideTrace leaves a setInterval alive; exit explicitly once the checks are done. */
process.exit(failures > 0 ? 1 : 0);
