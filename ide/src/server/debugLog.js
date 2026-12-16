/*
 * Diagnostic logs (owner workspace), written under <IDE_ROOT>/.ide/logs/:
 *
 *   boot.log       one block per start: environment (paths, redacted env), tools on PATH, every
 *                  server boot stage with its duration and result, console output during boot,
 *                  and the workbench's own boot (page timing, modules, App mount, first workspace).
 *   ide.log        DOM interaction trace sent by the workbench (services/ideTrace.js): touch /
 *                  pointer / key / focus / selection / contextmenu decisions / menus / UI clicks
 *                  with labels / modals / API calls (with the trace id also in parameter.log) /
 *                  console + Vue errors and warnings.
 *   parameter.log  every /api request (trace id, body, status, time, response; SLOW / FAIL /
 *                  ERROR flags), terminal stdin/stdout, every shell command with exit code and
 *                  output, server warnings/errors, extension-host activations.
 *   gaps.log       one JSONL record per GAP event (persists across restarts, survives
 *                  rotation by counting itself), so "which features are still missing"
 *                  is answerable after any number of reboots. Also carries client usage
 *                  counters and feature-state transitions (blocked / failing / restored).
 *
 * GAP lines mark features that are missing or broken, in whichever log they happen:
 *   GAP.api-missing   the workbench called an /api route the server does not have
 *   GAP.tool-missing  a shell command was not found (exit 127)
 *   GAP.vscode-api    an extension used a `vscode` API member the shim does not implement
 *   GAP.node-module   an extension required a Node module the host cannot provide
 *   GAP.js-error / GAP.vue-warn / GAP.module-missing / GAP.asset-missing (workbench)
 *   GAP.feature-blocked  a feature whose required tools are not on PATH (boot.tools)
 *   GAP.feature-fail     a feature attempted and failed at runtime (client + server)
 * GET /api/debug/summary lists them (counts, first/last time, example) with recent failures.
 * GET /api/debug/gaps        raw journal (as JSONL) + cumulative counters
 * GET /api/debug/features    per-feature status (used / failing / blocked / restored)
 * GET /api/debug/search      grep across all four logs
 * GET /api/debug/report      human-readable digest of everything above
 *
 * Each file rotates at 4 MB (one .1 backup). Long values are cut so a log stays readable.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { IDE_ROOT } from "./paths.js";

export const LOG_DIR = `${IDE_ROOT}/.ide/logs`;
export const IDE_LOG = `${LOG_DIR}/ide.log`;
export const PARAM_LOG = `${LOG_DIR}/parameter.log`;
export const BOOT_LOG = `${LOG_DIR}/boot.log`;
export const GAP_LOG = `${LOG_DIR}/gaps.log`;
export const LOG_FILES = { ide: IDE_LOG, parameter: PARAM_LOG, boot: BOOT_LOG, gaps: GAP_LOG };
const MAX_BYTES = 4 * 1024 * 1024;
const CUT = 2000;
const BOOT_T0 = Date.now();
/* one id per server process, stamped into boot.log / gaps.log / the report, so
 * every log line of one session can be tied together */
export const RUN_ID = `boot${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

let dirReady = false;
function ensureDir() {
  if (dirReady) return;
  let acc = "";
  for (const part of LOG_DIR.split("/")) {
    acc = acc ? `${acc}/${part}` : part || "/";
    if (!acc || acc === "/" || /^[A-Za-z]:$/.test(acc)) continue;
    try { os.mkdir(acc, 0o755); } catch { /* exists */ }
  }
  dirReady = true;
}

function rotate(file) {
  try {
    const [st, err] = os.stat(file);
    if (!err && st && st.size > MAX_BYTES) {
      try { os.remove(`${file}.1`); } catch { /* none */ }
      os.rename(file, `${file}.1`);
    }
  } catch { /* first write */ }
}

const writes = {};
function append(file, text) {
  try {
    ensureDir();
    if ((writes[file] = (writes[file] || 0) + 1) % 50 === 1) rotate(file);
    const f = std.open(file, "a");
    if (!f) return;
    f.puts(text.endsWith("\n") ? text : `${text}\n`);
    f.close();
  } catch { /* logging must never break the IDE */ }
}

function stamp() {
  return new Date().toISOString();
}

/* ---------------- gaps.log journal (JSONL, survives restarts) ---------------- */

/** append one JSONL record to gaps.log */
export function gapEvent(record) {
  append(GAP_LOG, cut(JSON.stringify({ at: stamp(), run: RUN_ID, ...record }), 1200));
}

/** compact stack of the first frame outside this module (where a gap was hit) */
function callSite() {
  try {
    const lines = String(new Error().stack || "").split("\n").slice(2)
      .map((l) => l.trim())
      .filter((l) => l && !/debugLog\.js|mbjs:std|\.internal/.test(l));
    return lines.slice(0, 3).join(" <- ").slice(0, 240);
  } catch {
    return "";
  }
}

/** replay gaps.log at boot: counts, first/last time and features continue across restarts */
export function loadGapJournal({ maxLines = 20000 } = {}) {
  let text = "";
  try {
    text = String(std.loadFile(GAP_LOG) || "");
  } catch {
    text = "";
  }
  const lines = text.split("\n");
  let restored = 0;
  for (const raw of lines.slice(-maxLines)) {
    const line = raw.trim();
    if (!line || line[0] !== "{") continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    restored += 1;
    if (rec.type === "gap" && rec.kind) {
      const key = `${rec.kind}|${String(rec.detail || "").slice(0, 300)}`;
      let g = gaps.get(key);
      if (!g) {
        if (gaps.size >= MAX_GAPS) gaps.delete(gaps.keys().next().value);
        g = { kind: rec.kind, detail: String(rec.detail || "").slice(0, 300), count: 0, first: rec.at || stamp(), last: "", source: rec.source || "journal", where: rec.where || "" };
        gaps.set(key, g);
      }
      g.count += 1;
      g.last = rec.at || g.last;
      if (rec.where && !g.where) g.where = rec.where;
    } else if (rec.type === "feature" && rec.feature && rec.state) {
      featureFlags.set(rec.feature, { state: rec.state, extra: rec.extra || {}, at: rec.at || stamp() });
      const c = featureCounters.get(rec.feature) || { used: 0, fail: 0, blocked: 0 };
      if (rec.state === "fail") c.fail += 1;
      else if (rec.state === "blocked") c.blocked += 1;
      featureCounters.set(rec.feature, c);
    } else if (rec.type === "usage" && rec.counts) {
      for (const [k, n] of Object.entries(rec.counts)) {
        clientUsage.set(k, (clientUsage.get(k) || 0) + (Number(n) || 0));
      }
    }
  }
  journalRestored = restored;
  return { restored, events: restored };
}

export function cut(value, max = CUT) {
  let s;
  if (typeof value === "string") s = value;
  else if (value instanceof Error) s = `${value.name}: ${value.message}${value.stack ? ` @ ${String(value.stack).split("\n").slice(0, 4).join(" <- ")}` : ""}`;
  else {
    try { s = JSON.stringify(value); } catch { s = String(value); }
  }
  if (s === undefined) return "";
  return s.length > max ? `${s.slice(0, max)}…(+${s.length - max} chars)` : s;
}

function fieldsText(fields) {
  const parts = [];
  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined || v === "" || v === null) continue;
    parts.push(`${k}=${typeof v === "string" ? cut(v).replace(/\r?\n/g, "\\n") : cut(v)}`);
  }
  return parts;
}

/** one line in parameter.log */
export function logParam(kind, fields = {}) {
  append(PARAM_LOG, [stamp(), `run=${RUN_ID}`, kind, ...fieldsText(fields)].join(" | "));
}

/** lines from the workbench (already formatted by services/ideTrace.js) */
export function logIde(lines, meta = {}) {
  const head = meta.session ? `[${meta.session}${meta.ua ? " " + meta.ua : ""}] ` : "";
  const list = Array.isArray(lines) ? lines : [String(lines || "")];
  if (!list.length) return;
  append(IDE_LOG, list.map((l) => head + String(l).slice(0, 4000)).join("\n"));
  for (const l of list) {
    const m = String(l).match(/\b(GAP\.[a-z-]+)\b(.*)$/);
    if (m) noteGap(m[1].slice(4), m[2].trim().slice(0, 300), { quiet: true, source: "workbench" });
  }
}

/* ---------------- boot.log ---------------- */
let bootDone = false;
const bootStages = [];

/** one line in boot.log: elapsed ms since the server process loaded this module */
export function logBoot(stage, fields = {}) {
  append(BOOT_LOG, [stamp(), `run=${RUN_ID}`, `+${Date.now() - BOOT_T0}ms`, stage, ...fieldsText(fields)].join(" | "));
}

/** run one boot stage, logging its duration and result (sync or async) */
export function bootStep(name, fn) {
  const t0 = Date.now();
  const done = (ok, extra) => {
    const ms = Date.now() - t0;
    bootStages.push({ name, ms, ok });
    logBoot(ok ? `stage.ok ${name}` : `stage.FAIL ${name}`, { ms, ...(extra || {}) });
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.then(
        (v) => { done(true, summarizeStageResult(v)); return v; },
        (err) => { done(false, { error: err }); throw err; }
      );
    }
    done(true, summarizeStageResult(out));
    return out;
  } catch (err) {
    done(false, { error: err });
    throw err;
  }
}

function summarizeStageResult(v) {
  if (!v || typeof v !== "object") return {};
  const out = {};
  for (const k of ["ok", "error", "version", "binaryPath", "port", "count", "buildId", "faviconUrl"]) {
    if (v[k] === undefined || typeof v[k] === "object") continue;
    const text = String(v[k]);
    out[k] = text.startsWith("data:") ? `<data url, ${text.length} chars>` : text.slice(0, 200);
  }
  return out;
}

export function bootFinish(fields = {}) {
  if (bootDone) return;
  bootDone = true;
  const slowest = [...bootStages].sort((a, b) => b.ms - a.ms).slice(0, 5).map((s) => `${s.name}:${s.ms}ms`).join(", ");
  logBoot("boot.done", { totalMs: Date.now() - BOOT_T0, slowest, failed: bootStages.filter((s) => !s.ok).map((s) => s.name).join(", ") || undefined, ...fields });
}

/** workbench boot lines (services/ideTrace.js bootMark) */
export function logBootClient(lines, meta = {}) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return;
  append(BOOT_LOG, list.map((l) => `${stamp()} | client[${meta.session || "?"}] | ${String(l).slice(0, 2000)}`).join("\n"));
}

const SECRET_ENV = /TOKEN|SECRET|PASS|PWD|KEY|AUTH|COOKIE|CREDENTIAL|SESSION/i;
const ENV_KEEP = /^(MBBIDE_|MOCHI|ADMIN_PORT|HOTSPOT|PATH$|HOME$|LANG$|LC_ALL$|SHELL$|TERM$|PREFIX$|TMPDIR$|TEMP$|ANDROID_|PROOT|LD_LIBRARY_PATH$|COMSPEC$|OS$|PROCESSOR_ARCHITECTURE$|NUMBER_OF_PROCESSORS$)/;

/** environment snapshot (only IDE-relevant variables; anything secret-looking is redacted) */
export function bootEnvironment(extra = {}) {
  append(BOOT_LOG, `\n========== boot ${stamp()} run=${RUN_ID} ==========`);
  let env = {};
  try {
    env = typeof std.getenviron === "function" ? std.getenviron() : {};
  } catch {
    env = {};
  }
  const picked = {};
  for (const k of Object.keys(env).sort()) {
    if (!ENV_KEEP.test(k)) continue;
    picked[k] = SECRET_ENV.test(k) && !/^(PATH|PWD)$/.test(k) ? "<redacted>" : String(env[k]).slice(0, 600);
  }
  let cwd = "";
  try {
    const c = os.getcwd();
    cwd = Array.isArray(c) ? String(c[0]) : String(c);
  } catch { /* unknown */ }
  logBoot("env", { platform: os.platform || "", cwd, ideRoot: IDE_ROOT, ...extra });
  for (const [k, v] of Object.entries(picked)) logBoot("env.var", { [k]: v });
}

/* ---------------- console capture ---------------- */
let consoleHooked = false;
export function captureConsole() {
  if (consoleHooked || typeof console === "undefined") return;
  consoleHooked = true;
  for (const level of ["log", "info", "warn", "error"]) {
    const orig = console[level] ? console[level].bind(console) : null;
    if (!orig) continue;
    console[level] = (...args) => {
      try {
        const text = args.map((a) => (typeof a === "string" ? a : cut(a, 600))).join(" ");
        if (!bootDone) logBoot(`console.${level}`, { msg: text });
        else if (level === "warn" || level === "error") logParam(`server.${level}`, { msg: text });
      } catch { /* ignore */ }
      return orig(...args);
    };
  }
}

/* ---------------- feature gaps ---------------- */
const gaps = new Map(); // "kind|detail" -> { kind, detail, count, first, last, source, where }
const MAX_GAPS = 400;
let journalRestored = 0;
/* client usage: "ui:Git" / "api:POST /api/..." -> count (this run) */
const clientUsage = new Map();
/* last-reported state per feature, so blocked / fail is only journalled on change */
const featureFlags = new Map();
const featureCounters = new Map();
const featureRegistry = new Map(); // feature -> { feature, tools: [...], why }
let toolState = { found: new Set(), missing: new Set(), known: false };

/** remember a missing / broken feature; the first occurrence (and every 25th) goes to parameter.log */
/* the vscode shim (ext_host/mochi_modules) is loaded apart from the server modules */
globalThis.__mbbNoteGap = (...args) => noteGap(...args);

export function noteGap(kind, detail, { quiet = false, source = "server", ...fields } = {}) {
  const d = String(detail || "").slice(0, 300);
  const key = `${kind}|${d}`;
  let g = gaps.get(key);
  if (!g) {
    if (gaps.size >= MAX_GAPS) gaps.delete(gaps.keys().next().value);
    g = { kind, detail: d, count: 0, first: stamp(), last: "", source, where: callSite() };
    gaps.set(key, g);
  }
  g.count += 1;
  g.last = stamp();
  if (!quiet && (g.count === 1 || g.count % 25 === 0)) logParam(`GAP.${kind}`, { detail: d, count: g.count, ...fields });
  // every event is journalled (JSONL) so counting survives restarts and greps
  gapEvent({ type: "gap", kind, detail: d, count: g.count, source, quiet: Boolean(quiet), ...fields });
  return g;
}

/* ---- feature registry ---- */

/**
 * Register what each IDE feature needs. `tools` are external binaries verified
 * against logToolInventory(); a feature whose tools are missing is reported
 * blocked (a feature that can never work) — i.e. "fitur yang masih kurang".
 */
export function registerFeatureRequirements(map, { prefix = "" } = {}) {
  for (const [feature, spec] of Object.entries(map || {})) {
    if (!feature) continue;
    const name = prefix ? `${prefix}.${feature}` : feature;
    const tools = Array.isArray(spec) ? spec : (spec.tools || []);
    const entry = featureRegistry.get(name) || { feature: name, tools: [], why: "" };
    entry.tools = [...new Set([...entry.tools, ...tools])];
    entry.why = (spec && spec.why) || entry.why || "";
    featureRegistry.set(name, entry);
  }
  if (toolState.known) applyToolAvailability([...toolState.found], [...toolState.missing]);
}

export function setToolAvailability(found = [], missing = []) {
  toolState = { found: new Set(found), missing: new Set(missing) };
  applyToolAvailability(found, missing);
}

/** boot.tools result -> mark features whose required binaries are absent */
/** tool token may be an alternative group: "curl|wget" means one of them satisfies the need */
function toolSatisfied(token, foundSet) {
  if (token.includes("|")) return token.split("|").some((t) => foundSet.has(t.trim()));
  return foundSet.has(token);
}

export function applyToolAvailability(found = [], missing = []) {
  toolState = { found: new Set(found), missing: new Set(missing || []) };
  for (const [name, entry] of featureRegistry) {
    const missingTools = entry.tools.filter((t) => !toolSatisfied(t, toolState.found));
    /* for plain tools report the raw missing name; for alternatives report the whole group */
    const human = missingTools.map((t) => t.replace(/\|/g, "|"));
    if (missingTools.length) noteFeature(entry.feature, "blocked", { missingTools: human.join(","), why: entry.why || undefined });
    else noteFeature(entry.feature, "ready");
  }
}

/** the set of missing tool names (for reports) */
export function missingTools() {
  return [...(toolState.missing || new Set())].sort();
}

/**
 * Record a feature's observed state: used (counter) / ok / ready / blocked / fail.
 * `used` is only counted in memory (the client flushes its counters here every
 * ~1.5 s); state changes are journalled to gaps.log.
 */
export function noteFeature(feature, state, extra = {}) {
  if (!feature || !state) return null;
  const counters = featureCounters.get(feature) || { used: 0, fail: 0, blocked: 0 };
  if (state === "used") counters.used += Math.max(1, Number(extra.n) || 0);
  else if (state === "fail") counters.fail += Math.max(1, Number(extra.n) || 0);
  else if (state === "blocked") counters.blocked += 1;
  featureCounters.set(feature, counters);
  const prev = featureFlags.get(feature);
  if (state === "used") return { feature, state, ...counters };
  if (prev && prev.state === state) return { feature, state, ...counters };
  featureFlags.set(feature, { state, extra, at: stamp() });
  if (state === "fail" || state === "blocked") {
    gapEvent({ type: "feature", feature, state, extra });
    if (state === "fail") noteGap("feature-fail", feature, { source: "feature", quiet: true, ...extra });
  }
  return { feature, state, ...counters };
}

/** client usage counters flushed by services/ideTrace.js (boot of the workbench) */
let usageJournalBuffer = {};
let usageJournalAt = 0;
export function noteClientUsage(counts = {}) {
  for (const [k, n] of Object.entries(counts || {})) {
    const n1 = Number(n) || 0;
    if (!n1) continue;
    clientUsage.set(k, (clientUsage.get(k) || 0) + n1);
    usageJournalBuffer[k] = (usageJournalBuffer[k] || 0) + n1;
    const label = k.slice(k.indexOf(":") + 1);
    if (k.startsWith("ui:")) noteFeature(label || "unknown-ui", "used", { n: n1 });
    else if (k.startsWith("api:")) noteFeature(`api ${label}`, "used", { n: n1 });
  }
  /* flush the journal at most every 30 s so a busy client doesn't spam gaps.log */
  if (Object.keys(usageJournalBuffer).length && Date.now() - usageJournalAt > 30000) {
    gapEvent({ type: "usage", counts: usageJournalBuffer });
    usageJournalBuffer = {};
    usageJournalAt = Date.now();
  }
  return [...clientUsage.entries()].sort((a, b) => b[1] - a[1]);
}

/** per-feature status for /api/debug/features and the report */
export function featureReport() {
  const byName = new Map();
  for (const [feature, counters] of featureCounters) byName.set(feature, { feature, ...counters });
  for (const [feature, flag] of featureFlags) {
    const row = byName.get(feature) || { feature, used: 0, fail: 0, blocked: 0 };
    row.state = flag.state;
    row.at = flag.at;
    row.extra = flag.extra;
    byName.set(feature, row);
  }
  const list = [...byName.values()].map((f) => ({
    ...f,
    needs: (featureRegistry.get(f.feature) || {}).tools || [],
    why: (featureRegistry.get(f.feature) || {}).why || undefined
  }));
  const isBlocked = (f) => f.state === "blocked";
  return {
    registry: [...featureRegistry.values()],
    blocked: list.filter(isBlocked),
    failing: list.filter((f) => f.state === "fail"),
    restored: list.filter((f) => f.state === "ready"),
    used: list.filter((f) => f.used > 0).sort((a, b) => b.used - a.used),
    all: list.sort((a, b) => (b.used + b.fail * 100 + (b.state === "blocked" ? 1000 : 0)) - (a.used + a.fail * 100 + (a.state === "blocked" ? 1000 : 0)))
  };
}

const recentFailures = []; // last API failures (FAIL / ERROR)
function rememberFailure(entry) {
  recentFailures.push(entry);
  if (recentFailures.length > 60) recentFailures.shift();
}

/* ---- shell commands (mochinode exec hook) ---- */
globalThis.__mbbExecHook = (command, result, ms, mode = "exec") => {
  const r = result || {};
  const exit = r.code !== undefined ? r.code : r.exitCode;
  const out = String(r.stdout !== undefined ? r.stdout : r.output || "");
  logParam(`shell.${mode}`, {
    cmd: command,
    exit,
    ms,
    stdout: out,
    stderr: r.stderr,
    timedOut: r.timedOut ? "yes" : undefined,
    slow: ms > 3000 ? "yes" : undefined
  });
  const nf = out.match(/(?:^|\n)(?:sh|bash|\/bin\/sh)?:?\s*(?:line \d+:\s*)?([\w.+-]+): (?:command )?not found/) ||
    out.match(/'([\w.+-]+)' is not recognized as an internal or external command/);
  if (exit === 127 || nf) {
    // "command -v pwsh" / "which pwsh" probes: the missing tool is the argument, not "command"
    const probe = String(command).trim().match(/^(?:command\s+-v|which|type)\s+([\w.+-]+)/);
    const tool = probe ? probe[1] : nf ? nf[1] : String(command).trim().split(/\s+/)[0];
    noteGap("tool-missing", tool, { cmd: command, probe: probe ? "yes" : undefined });
  }
};

/* ---------------- /api request middleware ---------------- */
const QUIET_PATHS = new Set([
  "/api/debug/ide-log", "/api/debug/summary", "/api/debug/logs", "/api/debug/gaps", "/api/debug/features", "/api/debug/search", "/api/debug/report", "/api/agent/bridge/poll"
]);
const lastPoll = new Map(); // path -> last response text (identical polls are not repeated)
const inflight = new Map(); // id -> { req, since, trace }
let reqSeq = 0;
const apiStats = { total: 0, failed: 0, errors: 0, slow: 0 };

function failText(text) {
  if (!text || text[0] !== "{") return "";
  try {
    const j = JSON.parse(text);
    if (j && (j.ok === false || j.error)) return String(j.error || j.stderr || "ok:false").slice(0, 300);
  } catch { /* not JSON */ }
  return "";
}

/* The Hermes gateway body carries the provider apiKey; a log file must never store it. */
function redactProviderKeys(path, body) {
  if (!/^\/api\/hermes(?:\/|$)/.test(path) || body == null) return body;
  let obj = body;
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (!trimmed.startsWith("{")) return body;
    try { obj = JSON.parse(trimmed); } catch { return body; }
  }
  if (!obj || typeof obj !== "object") return body;
  const copy = { ...obj };
  if ("apiKey" in copy) copy.apiKey = copy.apiKey ? "***" : "";
  return typeof body === "string" ? JSON.stringify(copy) : copy;
}

export function apiLogMiddleware(req, res, next) {
  const path = String(req.path || req.url || "");
  if (!path.startsWith("/api") || QUIET_PATHS.has(path)) return next();
  const id = ++reqSeq;
  const trace = String((req.headers && req.headers["x-mbb-trace"]) || "").slice(0, 40);
  const t0 = Date.now();
  inflight.set(id, { req: `${req.method} ${path}`, since: t0, trace });
  let status = 200;
  let done = false;
  // the response shim's json() ends through an internal closure, so json / send / end / status
  // are all wrapped; `done` keeps send(object) -> json() from logging twice
  const origStatus = res.status;
  res.status = function patchedStatus(code) {
    status = Number(code) || 200;
    return origStatus.call(this, code);
  };
  const capture = (body) => {
    if (done) return;
    done = true;
    inflight.delete(id);
    try {
      const ms = Date.now() - t0;
      const text = typeof body === "string" ? body : body == null ? "" : `<${body.byteLength || body.length || 0} bytes>`;
      const isPoll = /\/poll$|\/status$/.test(path);
      const same = isPoll && lastPoll.get(path) === text && status < 400;
      if (isPoll) lastPoll.set(path, text);
      apiStats.total += 1;
      const fail = status >= 400 || failText(text) ? failText(text) || `HTTP ${status}` : "";
      const missing = status === 404 && /API endpoint not found/.test(text);
      if (missing) noteGap("api-missing", `${req.method} ${path}`, { trace });
      if (fail) {
        apiStats.failed += 1;
        if (status >= 500) apiStats.errors += 1;
        rememberFailure({ at: stamp(), id, trace, req: `${req.method} ${path}`, status, ms, error: fail });
      }
      if (ms > 2000) apiStats.slow += 1;
      if (same) return;
      const kind = path === "/api/terminal/mbjs/send" ? "terminal.stdin"
        : path === "/api/terminal/mbjs/poll" ? "terminal.stdout"
        : status >= 500 ? "api.ERROR"
        : fail ? "api.FAIL"
        : "api";
      logParam(kind, {
        id: `#${id}`,
        trace: trace || undefined,
        req: `${req.method} ${req.url || path}`,
        body: req.method === "GET" ? undefined : redactProviderKeys(path, req.body),
        status,
        ms,
        slow: ms > 2000 ? "yes" : undefined,
        error: fail || undefined,
        res: text
      });
    } catch { /* never break a response */ }
  };
  const origJson = res.json;
  res.json = function patchedJson(data) {
    let text = "";
    try { text = JSON.stringify(data); } catch { text = String(data); }
    capture(text);
    return origJson.call(this, data);
  };
  const origSend = res.send;
  res.send = function patchedSend(data) {
    if (data === null || typeof data !== "object" || data instanceof Uint8Array || data instanceof ArrayBuffer) capture(data);
    return origSend.call(this, data);
  };
  const origEnd = res.end;
  res.end = function patchedEnd(body, contentType) {
    capture(body);
    return origEnd.call(this, body, contentType);
  };
  return next();
}

/* ---------------- extension host: unimplemented vscode API ---------------- */
const SKIP_PROPS = new Set(["then", "toJSON", "constructor", "prototype", "__esModule", "default", "inspect", "length", "name", "valueOf", "toString", "$$typeof", "asymmetricMatch", "nodeType", "tagName"]);

/**
 * Wrap the vscode API shim: reading a member the shim does not define logs GAP.vscode-api
 * (e.g. "window.createWebviewPanel" used by ms-python.python), so missing host features
 * show up in the summary instead of as an obscure "undefined is not a function".
 */
function makeApiStub(label) {
  const fn = function () { return makeApiStub(`${label}()`); };
  const own = Object.create(null); // values the extension assigns (item.name = "Ruby Version")
  return new Proxy(fn, {
    get(t, prop) {
      if (prop in own) return own[prop];
      if (prop === "prototype") return t.prototype;
      if (prop === "then") return undefined; // never look like a Promise
      if (prop === Symbol.toPrimitive) return () => "";
      if (prop === Symbol.iterator) return function* () {};
      if (prop === "toString" || prop === "toJSON") return () => "";
      if (prop === "dispose") return () => {};
      if (prop === "__mbbStub") return label;
      if (typeof prop === "string" && /^on[A-Z]/.test(prop)) return () => ({ dispose() {} });
      return makeApiStub(`${label}.${String(prop)}`);
    },
    set(_t, prop, value) { own[prop] = value; return true; },
    construct() { return makeApiStub(`new ${label}`); }
  });
}

export function watchMissingApi(api, { extensionId = "", root = "vscode", depth = 2 } = {}) {
  if (!api || typeof api !== "object" || typeof Proxy !== "function") return api;
  const stubs = new Map();
  const isPlainObject = (v) => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
  const tolerant = (obj, label) => new Proxy(obj, {
    get(t, prop, receiver) {
      if (typeof prop !== "string" || prop in t || SKIP_PROPS.has(prop) || prop.startsWith("_")) return Reflect.get(t, prop, receiver);
      noteGap("vscode-api", `${label}.${prop}`, { extension: extensionId });
      if (/^on[A-Z]/.test(prop)) return () => ({ dispose() {} });
      return makeApiStub(`${label}.${prop}`);
    }
  });
  const wrap =(target, path, level) => new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof prop !== "string" || SKIP_PROPS.has(prop) || prop.startsWith("_")) return value;
      if (value === undefined && !(prop in t)) {
        noteGap("vscode-api", `${path}.${prop}`, { extension: extensionId });
        // A missing class (vscode.TypeHierarchyItem ...) would kill the whole activation at
        // "class X extends vscode.TypeHierarchyItem": hand out an empty stand-in class so the
        // extension can start; the gap stays listed in the summary.
        if (/^[A-Z]/.test(prop)) {
          if (!stubs.has(`${path}.${prop}`)) {
            const Stub = class {
              constructor(...args) { this.__mbbStub = `${path}.${prop}`; this.args = args; }
            };
            Object.defineProperty(Stub, "name", { value: prop });
            stubs.set(`${path}.${prop}`, Stub);
          }
          return stubs.get(`${path}.${prop}`);
        }
        // a missing event (vscode.extensions.onDidChange ...): subscribing does nothing and
        // returns a Disposable, as an event that never fires would
        if (/^on[A-Z]/.test(prop)) {
          return () => ({ dispose() {} });
        }
        // a missing function inside a namespace (vscode.languages.createLanguageStatusItem ...):
        // hand out a do-nothing stand-in whose results accept any property read, write or call
        if (level >= 2) return makeApiStub(`${path}.${prop}`);
        return undefined;
      }
      if (level < depth && value && typeof value === "object" && !Array.isArray(value)) return wrap(value, `${path}.${prop}`, level + 1);
      // objects a namespace function hands back (createTreeView(), createLanguageStatusItem() ...)
      // get the same tolerance: a member the shim lacks becomes a logged do-nothing stand-in
      if (level >= 2 && typeof value === "function" && !/^[A-Z]/.test(prop)) {
        return function (...args) {
          const result = Reflect.apply(value, t, args);
          return isPlainObject(result) ? tolerant(result, `${path}.${prop}()`) : result;
        };
      }
      return value;
    }
  });
  return wrap(api, root, 1);
}

/* ---------------- readers for /api/debug/* ---------------- */
export function logSizes() {
  const sizes = {};
  for (const [name, file] of Object.entries(LOG_FILES)) {
    try {
      const [st, err] = os.stat(file);
      sizes[name] = err || !st ? 0 : st.size;
    } catch {
      sizes[name] = 0;
    }
  }
  return sizes;
}

export function debugSummary() {
  const list = [...gaps.values()].sort((a, b) => b.count - a.count);
  const byKind = {};
  for (const g of list) byKind[g.kind] = (byKind[g.kind] || 0) + g.count;
  return {
    ok: true,
    runId: RUN_ID,
    files: LOG_FILES,
    logSizes: logSizes(),
    journalRestored,
    uptimeMs: Date.now() - BOOT_T0,
    boot: { done: bootDone, stages: bootStages.slice(0, 60) },
    api: { ...apiStats, inflight: [...inflight.entries()].map(([id, v]) => ({ id, ...v, ageMs: Date.now() - v.since })) },
    tools: { missing: missingTools() },
    features: featureReport(),
    clientUsage: [...clientUsage.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, n]) => ({ key: k, count: n })),
    gapsByKind: byKind,
    gaps: list.slice(0, 120),
    recentFailures: recentFailures.slice(-30).reverse()
  };
}

export function readLogTail(which, { tail = 300, grep = "" } = {}) {
  const file = LOG_FILES[which];
  if (!file) return { ok: false, error: `Unknown log: ${which} (ide | parameter | boot | gaps)` };
  let text = "";
  try {
    text = String(std.loadFile(file) || "");
  } catch {
    text = "";
  }
  let lines = text.split("\n");
  if (grep) {
    // a regular expression ("GAP|FAIL"), or plain text when it is not a valid one
    let keep;
    try {
      const re = new RegExp(String(grep), "i");
      keep = (l) => re.test(l);
    } catch {
      const needle = String(grep).toLowerCase();
      keep = (l) => l.toLowerCase().includes(needle);
    }
    lines = lines.filter(keep);
  }
  const n = Math.max(1, Math.min(5000, Number(tail) || 300));
  return { ok: true, file, totalLines: lines.length, lines: lines.slice(-n) };
}

/** raw gaps.log journal (JSONL records, oldest last) + a per-kind tally */
export function gapJournal({ tail = 500 } = {}) {
  let text = "";
  try {
    text = String(std.loadFile(GAP_LOG) || "");
  } catch {
    text = "";
  }
  const lines = text.split("\n").filter((l) => l.trim());
  const tally = {};
  let parsed = 0;
  for (const l of lines) {
    try {
      const rec = JSON.parse(l);
      parsed += 1;
      const key = rec.type === "gap" ? `gap.${rec.kind}` : rec.type === "feature" ? `feature.${rec.state}` : rec.type || "?";
      tally[key] = (tally[key] || 0) + 1;
    } catch { /* skip broken line */ }
  }
  const n = Math.max(1, Math.min(5000, Number(tail) || 500));
  return { ok: true, file: GAP_LOG, totalRecords: lines.length, parsedRecords: parsed, tallyByType: tally, records: lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return l; } }) };
}

/** grep across one or all log files (case-insensitive substring or /regex/) */
export function searchLogs({ query = "", file = "all", kind = "", limit = 200 } = {}) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, error: "query is required (?q=...)" };
  let tester;
  try {
    const re = new RegExp(q, "i");
    tester = (l) => re.test(l);
  } catch {
    const needle = q.toLowerCase();
    tester = (l) => l.toLowerCase().includes(needle);
  }
  const kinds = kind ? [String(kind)] : Object.keys(LOG_FILES);
  const max = Math.max(1, Math.min(2000, Number(limit) || 200));
  const hits = [];
  for (const name of kinds) {
    const f = LOG_FILES[name];
    if (!f) continue;
    let text = "";
    try {
      text = String(std.loadFile(f) || "");
    } catch {
      text = "";
    }
    const lines = text.split("\n");
    for (let i = Math.max(0, lines.length - 8000); i < lines.length; i += 1) {
      if (tester(lines[i])) {
        hits.push({ file: name, line: i + 1, text: lines[i].slice(0, 600) });
        if (hits.length >= max) return { ok: true, query: q, files: kinds, truncated: true, hits };
      }
    }
  }
  return { ok: true, query: q, files: kinds, truncated: false, hits };
}

/** one human-readable digest for tracing missing features (GET /api/debug/report) */
export function debugReport() {
  const s = debugSummary();
  const L = [];
  const pad = (t, w) => String(t || "").padEnd(w, " ");
  L.push(`# MochiBerry IDE — Debug Report`);
  L.push(`run ${s.runId} · ${stamp()} · uptime ${Math.round(s.uptimeMs / 1000)}s · journal lines restored: ${s.journalRestored}`);
  L.push(`logs: ${Object.entries(s.files).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  const failedStages = (s.boot.stages || []).filter((st) => !st.ok);
  L.push("");
  L.push(`## Boot (${s.boot.done ? "done" : "in progress"})`);
  L.push(...(s.boot.stages || []).slice(0, 40).map((st) => `- ${st.ok ? "ok  " : "FAIL"} ${pad(st.name, 22)} ${st.ms}ms`));
  if (failedStages.length) L.push(`- failed stages: ${failedStages.map((st) => st.name).join(", ")}`);
  L.push("");
  L.push(`## Missing tools (PATH)`);
  const miss = s.tools.missing || [];
  L.push(miss.length ? miss.map((t) => `- ${t}`).join("\n") : "- none");
  L.push("");
  L.push(`## Feature status`);
  const fr = s.features || { blocked: [], failing: [], used: [] };
  if (fr.blocked.length) {
    L.push(`Blocked (required tools absent):`);
    L.push(...fr.blocked.map((f) => `- ${f.feature} needs [${(f.needs || []).join(", ")}]${f.why ? ` — ${f.why}` : ""}`));
  }
  if (fr.failing.length) {
    L.push(`Failing at runtime:`);
    L.push(...fr.failing.slice(0, 20).map((f) => `- ${f.feature} × ${f.fail}${f.extra && f.extra.error ? ` — ${cut(f.extra.error, 160)}` : ""}`));
  }
  if (fr.used.length) {
    L.push(`Used most this run: ${fr.used.slice(0, 10).map((f) => `${f.feature}(${f.used})`).join(", ")}`);
  }
  if (!fr.blocked.length && !fr.failing.length) L.push("- nothing blocked or failing");
  L.push("");
  L.push(`## Gaps (missing / broken features)`);
  const kinds = Object.keys(s.gapsByKind || {});
  if (!kinds.length) L.push("- none recorded");
  else {
    L.push(kinds.map((k) => `- ${k} × ${s.gapsByKind[k]}`).join("\n"));
    L.push("");
    L.push(...(s.gaps || []).slice(0, 30).map((g) => `- [${g.kind}] ${g.detail} × ${g.count}${g.where ? ` @ ${cut(g.where, 140)}` : ""}`));
  }
  L.push("");
  L.push(`## Recent API failures`);
  const fails = s.recentFailures || [];
  L.push(fails.length ? fails.slice(0, 15).map((r) => `- ${r.req} → ${r.status} (${r.ms}ms) ${r.error}`).join("\n") : "- none");
  L.push("");
  L.push(`## API usage`);
  L.push(`- total ${s.api.total} · failed ${s.api.failed} · errors ${s.api.errors} · slow ${s.api.slow}`);
  if ((s.clientUsage || []).length) {
    L.push(`- client: ${s.clientUsage.slice(0, 12).map((c) => `${c.key}(${c.count})`).join(", ")}`);
  }
  L.push("");
  L.push(`Grep the raw logs: GET /api/debug/search?q=...&file=all · tails: GET /api/debug/logs?file=gaps`);
  return L.join("\n");
}

/** a visible separator in all four logs ("about to reproduce bug X") */
export function markLogs(label) {
  const line = `===== MARK ${stamp()} [run ${RUN_ID}] ${String(label || "").slice(0, 200)} =====`;
  for (const f of Object.values(LOG_FILES)) append(f, line);
  gapEvent({ type: "mark", label: String(label || "").slice(0, 200) });
  return line;
}
