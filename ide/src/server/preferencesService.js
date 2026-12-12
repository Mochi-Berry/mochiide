/*
 * preferencesService.js — backup / restore of user preferences ("Settings & Theme Studio"),
 * modelled on VS Code: a versioned bundle you can save to a file or share by URL, plus local
 * timestamped snapshots. The SAME bundle works both ways (hybrid):
 *
 *   file     POST /api/preferences/import   (upload the .mbbide-prefs.json you downloaded)
 *   internet POST /api/preferences/import-url (server fetches a URL that serves the bundle)
 *
 * Version gating + fallback (never hard-fail on a mismatch):
 *   - schemaVersion newer than SUPPORTED  -> still imported, but every unknown / future key is
 *     skipped and reported, so a bundle from a newer IDE degrades gracefully.
 *   - ideVersion older / newer            -> informational only; per-key fallback decides.
 *   - corrupt / missing pieces            -> that category is skipped, the rest still applies.
 *
 * What lives where:
 *   client (localStorage)  theme id, panel style, sidebar width, extra keys, language, trace
 *                          level, feature flags, agent mode, hermes providers/settings. The
 *                          browser owns these — the frontend collector/applier (services/
 *                          preferencesBackup.js) gathers and restores them with per-key
 *                          validation; the server only ferries them inside the bundle.
 *   server (disk)          workspace state (.mbbide-workspace.json: saved projects + history,
 *                          advisory on import — absolute paths rarely transfer between machines)
 *                          and custom themes (embedded as portable VS Code color-theme JSON).
 */

import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { IDE_ROOT, IS_WINDOWS, PLATFORM, TOOL, exists } from "./paths.js";
import { MOCHI_IDE_VERSION } from "../version.js";
import { exportThemeZipPackage, uploadThemeZipPackage, listAllThemes } from "./extensionService.js";

export const SCHEMA_VERSION = 1;
export const BUNDLE_FILENAME = "mbbide-preferences.json";

const BACKUP_DIR = `${IDE_ROOT}/.ide/preferences/backups`;
const MAX_SNAPSHOTS = 20;
const MAX_BUNDLE_BYTES = 512 * 1024;

/* ------------------------------------------------------------------ */
/* small fs / json helpers (match the other services' style)          */
/* ------------------------------------------------------------------ */

function mkdirp(dirPath) {
  const clean = String(dirPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean || exists(clean)) return;
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) mkdirp(clean.slice(0, idx));
  try {
    os.mkdir(clean, 0o755);
  } catch { /* exists */ }
}

function readJsonFile(path) {
  try {
    const raw = std.loadFile(String(path));
    if (!raw) return null;
    const data = JSON.parse(String(raw));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function writeTextFile(path, text) {
  mkdirp(String(path).slice(0, String(path).lastIndexOf("/")));
  const f = std.open(String(path), "w");
  if (!f) throw new Error(`Unable to write ${path}`);
  f.puts(String(text));
  f.close();
}

function listDirSafe(dir) {
  try {
    const res = os.readdir(String(dir));
    const arr = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
    return Array.isArray(arr) ? arr.filter((n) => n !== "." && n !== "..").sort() : [];
  } catch {
    return [];
  }
}

function removeFile(path) {
  try { os.remove(String(path)); } catch { /* ignore */ }
}

/** shell command that fetches url to stdout (curl on Windows / busybox wget fallback). */
function httpGetCmd(url, { maxTime = 15, connectTimeout = 8 } = {}) {
  if (IS_WINDOWS || hasTool(TOOL.curl)) {
    const ct = connectTimeout ? `--connect-timeout ${connectTimeout} ` : "";
    return `${TOOL.curl} -fsSL ${ct}--max-time ${maxTime} "${url}"`;
  }
  const ct = connectTimeout ? `-T ${connectTimeout} ` : "";
  return `wget -q -O - ${ct}-T ${maxTime} "${url}" 2>/dev/null`;
}

function hasTool(name) {
  try {
    const probe = IS_WINDOWS ? `where ${name}` : `command -v ${name}`;
    const res = exec(probe, { mergeStderr: true });
    return Boolean(res && res.ok && String(res.stdout || "").trim());
  } catch {
    return false;
  }
}

function httpGet(url, opts) {
  const res = exec(httpGetCmd(url, opts), { mergeStderr: true });
  if (!res || !res.ok) throw new Error(`Fetch failed (exit ${res ? res.code : "?"})`);
  const out = String(res.stdout || "");
  if (!out.trim()) throw new Error("Fetch returned an empty body");
  return out;
}

/* ------------------------------------------------------------------ */
/* workspace state (server-owned, advisory on import)                 */
/* ------------------------------------------------------------------ */

export function getWorkspaceState() {
  const ownerFile = `${IDE_ROOT}/.mbbide-workspace.json`;
  const guestDir = `${IDE_ROOT}/projects/.mbbide-workspace.json`;
  for (const f of [ownerFile, guestDir]) {
    const data = readJsonFile(f);
    if (data) return data;
  }
  return null;
}

/** Strip volatile fields; keep only what is meaningful to carry to another machine. */
function portableWorkspaceState(state) {
  if (!state || typeof state !== "object") return null;
  const saved = Array.isArray(state.savedProjects) ? state.savedProjects : [];
  const history = Array.isArray(state.recentHistory) ? state.recentHistory : [];
  return {
    savedProjects: saved
      .filter((p) => p && typeof p === "object" && p.name)
      .map((p) => ({
        name: String(p.name),
        starterKit: String(p.starterKit || "Local Folder"),
        source: String(p.source || ""),
        ...(p.diskPath ? { diskPath: String(p.diskPath) } : {}),
        ...(p.branch ? { branch: String(p.branch) } : {})
      }))
      .slice(0, 60),
    recentHistory: history.slice(0, 15)
  };
}

/* ------------------------------------------------------------------ */
/* themes (server-owned) — embed the active theme as portable JSON    */
/* ------------------------------------------------------------------ */

/** The active theme, as a VS Code color-theme .json the target can re-install. */
function portableTheme(themeId) {
  try {
    const res = exportThemeZipPackage(String(themeId || ""));
    if (res && res.ok && res.base64) {
      return { filename: res.filename, sizeBytes: res.sizeBytes, base64: res.base64 };
    }
  } catch { /* theme export is best-effort */ }
  return null;
}

/** Re-install an embedded theme, then return the id it landed under. */
function installTheme(themeFile) {
  if (!themeFile || typeof themeFile !== "object" || !themeFile.base64) return null;
  // Deterministic name: dots -> "_", so "custom.foo" exports/imports back as custom.custom_foo
  // (never custom.custom.foo). uploadThemeZipPackage registers a .json theme as custom.<slug>.
  const base = String(themeFile.filename || "imported-theme.json")
    .replace(/\.(json|zip|vsix)$/i, "")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^custom\./, "")
    .replace(/\./g, "_") || "imported-theme";
  const safe = `${base}.json`;
  uploadThemeZipPackage({ filename: safe, base64: String(themeFile.base64) });
  return `custom.${base}`;
}

/* ------------------------------------------------------------------ */
/* version gating                                                     */
/* ------------------------------------------------------------------ */

function compareVersions(a, b) {
  const pa = String(a || "").split(/[.\-_]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "").split(/[.\-_]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/**
 * Decide how to treat an incoming bundle relative to this IDE.
 *   compatible  same schema -> import normally
 *   older       bundle from an older schema -> migrate what we can (currently a no-op passthrough)
 *   newer       bundle from a NEWER schema -> import per-key with fallback; unknown keys skipped
 */
function gateVersion(bundle) {
  const schema = Number(bundle && bundle.schemaVersion);
  const ide = String((bundle && bundle.ideVersion) || "");
  const notes = [];
  let status = "compatible";
  if (!Number.isFinite(schema)) {
    status = "unknown";
    notes.push("Bundle has no schemaVersion — importing best-effort with fallback.");
  } else if (schema > SCHEMA_VERSION) {
    status = "newer";
    notes.push(`Bundle schema v${schema} is newer than this IDE (v${SCHEMA_VERSION}). Extra keys are skipped.`);
  } else if (schema < SCHEMA_VERSION) {
    status = "older";
    notes.push(`Bundle schema v${schema} migrated to v${SCHEMA_VERSION}.`);
  }
  if (ide && MOCHI_IDE_VERSION && compareVersions(ide, MOCHI_IDE_VERSION) > 0) {
    notes.push(`Bundle came from IDE ${ide} (this IDE is ${MOCHI_IDE_VERSION}). Settings may not all match.`);
  }
  return { status, notes };
}

/* ------------------------------------------------------------------ */
/* build / export                                                     */
/* ------------------------------------------------------------------ */

/**
 * Assemble a portable bundle. `client` is the browser-collected preference object
 * (see services/preferencesBackup.js collect()); the server adds metadata, workspace
 * state and the active theme.
 */
export function buildExportBundle({
  client = null,
  activeThemeId = "",
  includeWorkspace = true,
  includeTheme = true
} = {}) {
  const theme = includeTheme ? portableTheme(activeThemeId) : null;
  const bundle = {
    $schema: "mbbide/preferences",
    schemaVersion: SCHEMA_VERSION,
    ideVersion: MOCHI_IDE_VERSION,
    platform: PLATFORM,
    exportedAt: new Date().toISOString(),
    preferences: client && typeof client === "object" ? client : {},
    workspace: includeWorkspace ? portableWorkspaceState(getWorkspaceState()) : null,
    theme
  };
  return bundle;
}

/* ------------------------------------------------------------------ */
/* validate / import                                                  */
/* ------------------------------------------------------------------ */

/**
 * Validate + gate an incoming bundle and apply the server-owned parts (theme, workspace).
 * Returns { ok, gate, notes, appliedThemeId, workspace, preferences } where `preferences`
 * is the client preference object the frontend should apply with fallback.
 */
export function applyImportBundle(raw, { restoreWorkspace = true, restoreTheme = true } = {}) {
  let bundle;
  try {
    bundle = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (err) {
    throw new Error(`Bundle is not valid JSON: ${err && err.message ? err.message : err}`);
  }
  if (!bundle || typeof bundle !== "object") throw new Error("Bundle is empty or not an object.");
  if (bundle.$schema && bundle.$schema !== "mbbide/preferences") {
    throw new Error(`Not a Mochi IDE preferences bundle ($schema ${bundle.$schema}).`);
  }

  const gate = gateVersion(bundle);
  const notes = [...gate.notes];
  const preferences = bundle.preferences && typeof bundle.preferences === "object" ? bundle.preferences : {};
  if (!bundle.preferences) notes.push("No client preferences in bundle — only server data (if any) applied.");

  let appliedThemeId = null;
  if (restoreTheme && bundle.theme) {
    try {
      appliedThemeId = installTheme(bundle.theme);
      if (appliedThemeId) notes.push(`Theme installed as "${appliedThemeId}".`);
      else notes.push("Theme could not be installed — the existing theme is kept.");
    } catch (err) {
      notes.push(`Theme install failed: ${err && err.message ? err.message : err}`);
    }
  }

  let workspaceApplied = false;
  if (restoreWorkspace && bundle.workspace) {
    workspaceApplied = applyWorkspaceState(bundle.workspace, notes);
  }

  return {
    ok: true,
    gate: gate.status,
    notes,
    appliedThemeId,
    workspaceApplied,
    workspace: bundle.workspace || null,
    preferences,
    ideVersion: String(bundle.ideVersion || ""),
    exportedAt: String(bundle.exportedAt || "")
  };
}

/**
 * Merge imported saved-projects / history into the live workspace state file without
 * dropping what is already there. Absolute disk paths are kept as-is (advisory): if the
 * path does not exist on this machine the project simply won't open, which is the
 * sensible fallback rather than a failure.
 */
function applyWorkspaceState(incoming, notes) {
  const state = getWorkspaceState();
  if (!state) {
    notes.push("No local workspace state file — imported projects recorded but not merged.");
    return false;
  }
  try {
    const beforeSaved = Array.isArray(state.savedProjects) ? state.savedProjects : [];
    const beforeHistory = Array.isArray(state.recentHistory) ? state.recentHistory : [];
    const incSaved = Array.isArray(incoming.savedProjects) ? incoming.savedProjects : [];
    const incHistory = Array.isArray(incoming.recentHistory) ? incoming.recentHistory : [];

    const byName = new Map(beforeSaved.map((p) => [String(p.name), p]));
    let added = 0;
    for (const p of incSaved) {
      if (!p || !p.name || byName.has(String(p.name))) continue;
      byName.set(String(p.name), p);
      added += 1;
    }
    const savedProjects = [...byName.values()].slice(0, 60);

    const seen = new Set(beforeHistory.map((h) => `${h.kind}|${h.name}|${h.projectName}`));
    const recentHistory = [...beforeHistory];
    for (const h of incHistory) {
      const key = `${h && h.kind}|${h && h.name}|${h && h.projectName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      recentHistory.push(h);
    }

    const merged = { ...state, savedProjects, recentHistory: recentHistory.slice(0, 15) };
    writeWorkspaceState(merged);
    notes.push(`Workspace: merged ${added} new saved project(s), kept existing ones.`);
    return true;
  } catch (err) {
    notes.push(`Workspace merge failed: ${err && err.message ? err.message : err}`);
    return false;
  }
}

function writeWorkspaceState(state) {
  const ownerFile = `${IDE_ROOT}/.mbbide-workspace.json`;
  writeTextFile(ownerFile, JSON.stringify({
    lastDiskWorkspaceRoot: state.lastDiskWorkspaceRoot || "",
    lastProjectName: state.lastProjectName || "",
    lastProjectOpen: Boolean(state.lastProjectOpen),
    savedProjects: state.savedProjects || [],
    recentHistory: state.recentHistory || []
  }));
}

/* ------------------------------------------------------------------ */
/* snapshots (local timestamped backups, like VS Code)                */
/* ------------------------------------------------------------------ */

export function saveSnapshot(bundle, label = "") {
  mkdirp(BACKUP_DIR);
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const safeLabel = String(label || "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40);
  const name = `${ts}${safeLabel ? `_${safeLabel}` : ""}.mbbide-prefs.json`;
  const path = `${BACKUP_DIR}/${name}`;
  writeTextFile(path, typeof bundle === "string" ? bundle : JSON.stringify(bundle, null, 2));
  pruneSnapshots();
  return { ok: true, name, path };
}

function pruneSnapshots() {
  const files = listDirSafe(BACKUP_DIR).filter((n) => n.endsWith(".mbbide-prefs.json"));
  // names start with the ISO timestamp so lexicographic sort == chronological
  for (const old of files.slice(0, Math.max(0, files.length - MAX_SNAPSHOTS))) {
    removeFile(`${BACKUP_DIR}/${old}`);
  }
}

export function listSnapshots() {
  const files = listDirSafe(BACKUP_DIR).filter((n) => n.endsWith(".mbbide-prefs.json")).reverse();
  const snapshots = files.map((name) => {
    const data = readJsonFile(`${BACKUP_DIR}/${name}`);
    return {
      name,
      exportedAt: (data && data.exportedAt) || "",
      ideVersion: (data && data.ideVersion) || "",
      schemaVersion: (data && data.schemaVersion) ?? null
    };
  });
  return { ok: true, dir: BACKUP_DIR, snapshots };
}

export function readSnapshot(name) {
  const safe = String(name || "").replace(/[^A-Za-z0-9._-]/g, "");
  if (!safe) throw new Error("Snapshot name is required.");
  const path = `${BACKUP_DIR}/${safe}`;
  if (!exists(path)) throw new Error(`Snapshot not found: ${safe}`);
  const data = readJsonFile(path);
  if (!data) throw new Error(`Snapshot is not valid JSON: ${safe}`);
  return data;
}

export function deleteSnapshot(name) {
  const safe = String(name || "").replace(/[^A-Za-z0-9._-]/g, "");
  if (!safe) throw new Error("Snapshot name is required.");
  const path = `${BACKUP_DIR}/${safe}`;
  if (!exists(path)) throw new Error(`Snapshot not found: ${safe}`);
  removeFile(path);
  return { ok: true, name: safe };
}

/* ------------------------------------------------------------------ */
/* URL import (the "internet" half of the hybrid)                     */
/* ------------------------------------------------------------------ */

/** Fetch a preferences bundle from a URL. Only http(s), small, JSON. */
export function fetchBundleFromUrl(url) {
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u)) throw new Error("Only http(s) URLs are supported.");
  const text = httpGet(u, { maxTime: 20, connectTimeout: 10 });
  if (text.length > MAX_BUNDLE_BYTES) throw new Error("Fetched bundle exceeds the size limit.");
  return text;
}

/** List the installed themes (used by the UI to know the active theme id to embed). */
export function listThemesForExport() {
  try {
    const res = listAllThemes({ full: false });
    return Array.isArray(res.themes) ? res.themes : [];
  } catch {
    return [];
  }
}

export const preferenceMeta = {
  schemaVersion: SCHEMA_VERSION,
  bundleFilename: BUNDLE_FILENAME,
  backupDir: BACKUP_DIR,
  maxSnapshots: MAX_SNAPSHOTS,
  ideVersion: MOCHI_IDE_VERSION
};
