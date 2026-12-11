/**
 * Diagnostic logs for the Node UI server (ide/server).
 *
 * Mirrors src/server/debugLog.js (mbjs server) with node:fs, writing the same four
 * files so a checkout is self-explanatory either way:
 *
 *   .ide/logs/boot.log       boot stages, environment, tools inventory
 *   .ide/logs/ide.log        workbench DOM interaction trace (from /api/debug/ide-log)
 *   .ide/logs/parameter.log  every /api request, shell commands, console warnings
 *   .ide/logs/gaps.log       persistent GAP journal (JSONL, survives restarts)
 *
 * Feature registry + blocked/failing accounting work the same way (see src/server/debugLog.js).
 * If you change the file format there, mirror the change here.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IDE_ROOT = path.resolve(path.join(__dirname, "..", ".."));

export const LOG_DIR = path.join(IDE_ROOT, ".ide", "logs");
export const IDE_LOG = path.join(LOG_DIR, "ide.log");
export const PARAM_LOG = path.join(LOG_DIR, "parameter.log");
export const BOOT_LOG = path.join(LOG_DIR, "boot.log");
export const GAP_LOG = path.join(LOG_DIR, "gaps.log");
export const LOG_FILES = { ide: IDE_LOG, parameter: PARAM_LOG, boot: BOOT_LOG, gaps: GAP_LOG };
const MAX_BYTES = 4 * 1024 * 1024;
const CUT = 2000;
const BOOT_T0 = Date.now();
const IS_WINDOWS = process.platform === "win32";
export const RUN_ID = `app${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function ensureDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function rotate(file) {
  try {
    const st = fs.statSync(file);
    if (st.size > MAX_BYTES) {
      try { fs.rmSync(`${file}.1`, { force: true }); } catch { /* none */ }
      fs.renameSync(file, `${file}.1`);
    }
  } catch { /* first write */ }
}

const writes = {};
function append(file, text) {
  try {
    ensureDir();
    if (((writes[file] = (writes[file] || 0) + 1) % 50) === 1) rotate(file);
    fs.appendFileSync(file, text.endsWith("\n") ? text : `${text}\n`);
  } catch { /* logging must never break the IDE */ }
}

function stamp() { return new Date().toISOString(); }

export function cut(value, max = CUT) {
  let s;
  if (typeof value === "string") s = value;
  else if (value instanceof Error) s = `${value.name}: ${value.message}${value.stack ? ` @ ${String(value.stack).split("\n").slice(0, 4).join(" <- ")}` : ""}`;
  else { try { s = JSON.stringify(value); } catch { s = String(value); } }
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

export function logParam(kind, fields = {}) {
  append(PARAM_LOG, [stamp(), `run=${RUN_ID}`, kind, ...fieldsText(fields)].join(" | "));
}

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

export function bootStep(name, fn) {
  const t0 = Date.now();
  const done = (ok, extra = {}) => {
    const ms = Date.now() - t0;
    bootStages.push({ name, ms, ok });
    logBoot(ok ? `stage.ok ${name}` : `stage.FAIL ${name}`, { ms, ...extra });
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") {
      return out.then(
        (v) => { done(true, summarize(v)); return v; },
        (err) => { done(false, { error: err }); throw err; }
      );
    }
    done(true, summarize(out));
    return out;
  } catch (err) {
    done(false, { error: err });
    throw err;
  }
}
function summarize(v) {
  if (!v || typeof v !== "object") return {};
  const out = {};
  for (const k of ["ok", "error", "version", "binaryPath", "port", "count"]) if (v[k] !== undefined && typeof v[k] !== "object") out[k] = v[k];
  return out;
}

let bootDone = false;
const bootStages = [];

export function logBoot(stage, fields = {}) {
  append(BOOT_LOG, [stamp(), `run=${RUN_ID}`, `+${Date.now() - BOOT_T0}ms`, stage, ...fieldsText(fields)].join(" | "));
}

export function bootFinish(fields = {}) {
  if (bootDone) return;
  bootDone = true;
  const slowest = [...bootStages].sort((a, b) => b.ms - a.ms).slice(0, 5).map((s) => `${s.name}:${s.ms}ms`).join(", ");
  logBoot("boot.done", { totalMs: Date.now() - BOOT_T0, slowest, failed: bootStages.filter((s) => !s.ok).map((s) => s.name).join(", ") || undefined, ...fields });
}

export function bootEnvironment(extra = {}) {
  append(BOOT_LOG, `\n========== boot ${stamp()} run=${RUN_ID} ==========`);
  const picked = {};
  const ENV_KEEP = /^(PATH$|HOME$|USERPROFILE|LANG$|LC_ALL$|SHELL$|TERM$|PREFIX$|TMPDIR$|TEMP$|COMSPEC$|OS$|PROCESSOR_ARCHITECTURE$|NUMBER_OF_PROCESSORS$)/;
  for (const k of Object.keys(process.env).sort()) {
    if (!ENV_KEEP.test(k)) continue;
    if (/TOKEN|SECRET|PASS|PWD|KEY|AUTH|COOKIE|CREDENTIAL/i.test(k)) { picked[k] = "<redacted>"; continue; }
    picked[k] = String(process.env[k]).slice(0, 600);
  }
  logBoot("env", { platform: process.platform, cwd: process.cwd(), ideRoot: IDE_ROOT, node: process.version, ...extra });
  for (const [k, v] of Object.entries(picked)) logBoot("env.var", { [k]: v });
}

export function logBootClient(lines, meta = {}) {
  const list = Array.isArray(lines) ? lines : [];
  if (!list.length) return;
  append(BOOT_LOG, list.map((l) => `${stamp()} | client[${meta.session || "?"}] | ${String(l).slice(0, 2000)}`).join("\n"));
}

export function captureConsole() {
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

/* ---------------- gaps.log journal (JSONL, survives restarts) ---------------- */
export function gapEvent(record) {
  append(GAP_LOG, cut(JSON.stringify({ at: stamp(), run: RUN_ID, ...record }), 1200));
}

function callSite() {
  try {
    const lines = String(new Error().stack || "").split("\n").slice(2)
      .map((l) => l.trim())
      .filter((l) => l && !/debugLog\.js|node:/.test(l));
    return lines.slice(0, 3).join(" <- ").slice(0, 240);
  } catch { return ""; }
}

const gaps = new Map();
const MAX_GAPS = 400;
let journalRestored = 0;
const clientUsage = new Map();
const featureFlags = new Map();
const featureCounters = new Map();
const featureRegistry = new Map();
let toolState = { found: new Set(), missing: new Set(), known: false };
const recentFailures = [];

export function loadGapJournal({ maxLines = 20000 } = {}) {
  let text = "";
  try { text = fs.readFileSync(GAP_LOG, "utf8"); } catch { text = ""; }
  const lines = text.split("\n");
  let restored = 0;
  for (const raw of lines.slice(-maxLines)) {
    const line = raw.trim();
    if (!line || line[0] !== "{") continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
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
      for (const [k, n] of Object.entries(rec.counts)) clientUsage.set(k, (clientUsage.get(k) || 0) + (Number(n) || 0));
    }
  }
  journalRestored = restored;
  return { restored, events: restored };
}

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
  gapEvent({ type: "gap", kind, detail: d, count: g.count, source, quiet: Boolean(quiet), ...fields });
  return g;
}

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
  toolState = { found: new Set(found), missing: new Set(missing || []), known: true };
  applyToolAvailability(found, missing);
}

function toolSatisfied(token, foundSet) {
  if (token.includes("|")) return token.split("|").some((t) => foundSet.has(t.trim()));
  return foundSet.has(token);
}

export function applyToolAvailability(found = [], missing = []) {
  toolState = { found: new Set(found), missing: new Set(missing || []), known: true };
  for (const [, entry] of featureRegistry) {
    const missingTools = entry.tools.filter((t) => !toolSatisfied(t, toolState.found));
    if (missingTools.length) noteFeature(entry.feature, "blocked", { missingTools: missingTools.join(","), why: entry.why || undefined });
    else noteFeature(entry.feature, "ready");
  }
}

export function missingTools() {
  return [...(toolState.missing || new Set())].sort();
}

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
  if (Object.keys(usageJournalBuffer).length && Date.now() - usageJournalAt > 30000) {
    gapEvent({ type: "usage", counts: usageJournalBuffer });
    usageJournalBuffer = {};
    usageJournalAt = Date.now();
  }
  return [...clientUsage.entries()].sort((a, b) => b[1] - a[1]);
}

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
  return {
    registry: [...featureRegistry.values()],
    blocked: list.filter((f) => f.state === "blocked"),
    failing: list.filter((f) => f.state === "fail"),
    restored: list.filter((f) => f.state === "ready"),
    used: list.filter((f) => f.used > 0).sort((a, b) => b.used - a.used),
    all: list.sort((a, b) => (b.used + b.fail * 100 + (b.state === "blocked" ? 1000 : 0)) - (a.used + a.fail * 100 + (a.state === "blocked" ? 1000 : 0)))
  };
}

function rememberFailure(entry) { recentFailures.push(entry); if (recentFailures.length > 60) recentFailures.shift(); }

/* ---- shell command capture (used by /api/terminal/exec and friends) ---- */
export function noteShellExec(cmd, result, ms) {
  const r = result || {};
  const exit = r.code !== undefined ? r.code : r.exitCode;
  const out = String(r.stdout !== undefined ? r.stdout : r.output || "");
  logParam("shell.exec", { cmd, exit, ms, stdout: out, stderr: r.stderr, timedOut: r.timedOut ? "yes" : undefined, slow: ms > 3000 ? "yes" : undefined });
  const nf = out.match(/(?:^|\n)(?:sh|bash|\/bin\/sh)?:?\s*(?:line \d+:\s*)?([\w.+-]+): (?:command )?not found/) ||
    out.match(/'([\w.+-]+)' is not recognized as an internal or external command/);
  if (exit === 127 || nf) noteGap("tool-missing", nf ? nf[1] : String(cmd).trim().split(/\s+/)[0], { cmd });
}

/* ================ /api request middleware for parameter.log ================ */
const QUIET_PATHS = new Set([
  "/api/debug/ide-log", "/api/debug/summary", "/api/debug/logs", "/api/debug/gaps", "/api/debug/features", "/api/debug/search", "/api/debug/report", "/api/agent/bridge/poll"
]);
const lastPoll = new Map();
let reqSeq = 0;
const apiStats = { total: 0, failed: 0, errors: 0, slow: 0 };
const inflight = new Map();

function failText(text) {
  if (!text || text[0] !== "{") return "";
  try {
    const j = JSON.parse(text);
    if (j && (j.ok === false || j.error)) return String(j.error || j.stderr || "ok:false").slice(0, 300);
  } catch { /* not JSON */ }
  return "";
}

export function apiLogMiddleware() {
  return async function apiLog(c, next) {
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/api") || QUIET_PATHS.has(path)) return next();
    const id = ++reqSeq;
    const trace = String(c.req.header("x-mbb-trace") || "").slice(0, 40);
    const t0 = Date.now();
    inflight.set(id, { req: `${c.req.method} ${path}`, since: t0, trace });
    let bodyText = "";
    try { const cloned = c.req.clone(); bodyText = await cloned.text(); } catch { bodyText = ""; }
    await next();
    inflight.delete(id);
    try {
      const res = c.res;
      const ms = Date.now() - t0;
      const status = res.status;
      const text = await res.clone().text().catch(() => "");
      const isPoll = /\/poll$|\/status$/.test(path);
      const same = isPoll && lastPoll.get(path) === text && status < 400;
      if (isPoll) lastPoll.set(path, text);
      apiStats.total += 1;
      const fail = status >= 400 || failText(text) ? failText(text) || `HTTP ${status}` : "";
      const missing = status === 404 && /API endpoint not found/.test(text);
      if (missing) noteGap("api-missing", `${c.req.method} ${path}`, { trace });
      if (fail) {
        apiStats.failed += 1;
        if (status >= 500) apiStats.errors += 1;
        rememberFailure({ at: stamp(), id, trace, req: `${c.req.method} ${path}`, status, ms, error: fail });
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
        req: `${c.req.method} ${path}${new URL(c.req.url).search || ""}`,
        body: bodyText && c.req.method !== "GET" ? cut(bodyText, 600) : undefined,
        status,
        ms,
        slow: ms > 2000 ? "yes" : undefined,
        error: fail || undefined,
        res: cut(text, 400)
      });
    } catch { /* never break a response */ }
  };
}

/* ================ log readers ================ */
export function logSizes() {
  const sizes = {};
  for (const [name, file] of Object.entries(LOG_FILES)) {
    try { sizes[name] = fs.statSync(file).size; } catch { sizes[name] = 0; }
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
  try { text = fs.readFileSync(file, "utf8"); } catch { text = ""; }
  let lines = text.split("\n");
  if (grep) {
    let keep;
    try { const re = new RegExp(String(grep), "i"); keep = (l) => re.test(l); }
    catch { const needle = String(grep).toLowerCase(); keep = (l) => l.toLowerCase().includes(needle); }
    lines = lines.filter(keep);
  }
  const n = Math.max(1, Math.min(5000, Number(tail) || 300));
  return { ok: true, file, totalLines: lines.length, lines: lines.slice(-n) };
}

export function gapJournal({ tail = 500 } = {}) {
  let text = "";
  try { text = fs.readFileSync(GAP_LOG, "utf8"); } catch { text = ""; }
  const lines = text.split("\n").filter((l) => l.trim());
  const tally = {};
  let parsed = 0;
  for (const l of lines) {
    try {
      const rec = JSON.parse(l);
      parsed += 1;
      const key = rec.type === "gap" ? `gap.${rec.kind}` : rec.type === "feature" ? `feature.${rec.state}` : rec.type || "?";
      tally[key] = (tally[key] || 0) + 1;
    } catch { /* skip */ }
  }
  const n = Math.max(1, Math.min(5000, Number(tail) || 500));
  return { ok: true, file: GAP_LOG, totalRecords: lines.length, parsedRecords: parsed, tallyByType: tally, records: lines.slice(-n).map((l) => { try { return JSON.parse(l); } catch { return l; } }) };
}

export function searchLogs({ query = "", file = "all", kind = "", limit = 200 } = {}) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, error: "query is required (?q=...)" };
  let tester;
  try { const re = new RegExp(q, "i"); tester = (l) => re.test(l); }
  catch { const needle = q.toLowerCase(); tester = (l) => l.toLowerCase().includes(needle); }
  const kinds = kind ? [String(kind)] : Object.keys(LOG_FILES);
  const max = Math.max(1, Math.min(2000, Number(limit) || 200));
  const hits = [];
  for (const name of kinds) {
    const f = LOG_FILES[name];
    if (!f) continue;
    let text = "";
    try { text = fs.readFileSync(f, "utf8"); } catch { text = ""; }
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

export function debugReport() {
  const s = debugSummary();
  const L = [];
  const pad = (t, w) => String(t || "").padEnd(w, " ");
  L.push("# MochiBerry IDE — Debug Report");
  L.push(`run ${s.runId} · ${stamp()} · uptime ${Math.round(s.uptimeMs / 1000)}s · journal lines restored: ${s.journalRestored}`);
  L.push(`logs: ${Object.entries(s.files).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  const failedStages = (s.boot.stages || []).filter((st) => !st.ok);
  L.push("");
  L.push(`## Boot (${s.boot.done ? "done" : "in progress"})`);
  L.push(...(s.boot.stages || []).slice(0, 40).map((st) => `- ${st.ok ? "ok  " : "FAIL"} ${pad(st.name, 22)} ${st.ms}ms`));
  if (failedStages.length) L.push(`- failed stages: ${failedStages.map((st) => st.name).join(", ")}`);
  L.push("");
  L.push("## Missing tools (PATH)");
  const miss = s.tools.missing || [];
  L.push(miss.length ? miss.map((t) => `- ${t}`).join("\n") : "- none");
  L.push("");
  L.push("## Feature status");
  const fr = s.features || { blocked: [], failing: [], used: [] };
  if (fr.blocked.length) {
    L.push("Blocked (required tools absent):");
    L.push(...fr.blocked.map((f) => `- ${f.feature} needs [${(f.needs || []).join(", ")}]${f.why ? ` — ${f.why}` : ""}`));
  }
  if (fr.failing.length) {
    L.push("Failing at runtime:");
    L.push(...fr.failing.slice(0, 20).map((f) => `- ${f.feature} × ${f.fail}${f.extra && f.extra.error ? ` — ${cut(f.extra.error, 160)}` : ""}`));
  }
  if (fr.used.length) L.push(`Used most this run: ${fr.used.slice(0, 10).map((f) => `${f.feature}(${f.used})`).join(", ")}`);
  if (!fr.blocked.length && !fr.failing.length) L.push("- nothing blocked or failing");
  L.push("");
  L.push("## Gaps (missing / broken features)");
  const kinds = Object.keys(s.gapsByKind || {});
  if (!kinds.length) L.push("- none recorded");
  else {
    L.push(kinds.map((k) => `- ${k} × ${s.gapsByKind[k]}`).join("\n"));
    L.push("");
    L.push(...(s.gaps || []).slice(0, 30).map((g) => `- [${g.kind}] ${g.detail} × ${g.count}${g.where ? ` @ ${cut(g.where, 140)}` : ""}`));
  }
  L.push("");
  L.push("## Recent API failures");
  const fails = s.recentFailures || [];
  L.push(fails.length ? fails.slice(0, 15).map((r) => `- ${r.req} → ${r.status} (${r.ms}ms) ${r.error}`).join("\n") : "- none");
  L.push("");
  L.push("## API usage");
  L.push(`- total ${s.api.total} · failed ${s.api.failed} · errors ${s.api.errors} · slow ${s.api.slow}`);
  if ((s.clientUsage || []).length) L.push(`- client: ${s.clientUsage.slice(0, 12).map((c) => `${c.key}(${c.count})`).join(", ")}`);
  L.push("");
  L.push("Grep the raw logs: GET /api/debug/search?q=...&file=all · tails: GET /api/debug/logs?file=gaps");
  return L.join("\n");
}

export function markLogs(label) {
  const line = `===== MARK ${stamp()} [run ${RUN_ID}] ${String(label || "").slice(0, 200)} =====`;
  for (const f of Object.values(LOG_FILES)) append(f, line);
  gapEvent({ type: "mark", label: String(label || "").slice(0, 200) });
  return line;
}
