window.__MBB.define("services/preferencesBackup", (_require, exports) => {
  /*
   * Client half of Preferences backup / restore. The browser owns its localStorage keys, so
   * this module gathers them into a plain object (collect) and restores them with per-key
   * validation + fallback (apply). The server wraps that object into a versioned bundle
   * alongside workspace state + the active theme (src/server/preferencesService.js).
   *
   * Fallback model (a bundle from another machine / version never hard-fails):
   *   applied    key known + value valid            -> written, live-refreshed where possible
   *   fallback   key known + value invalid/unknown  -> that key keeps its current default
   *   skipped    key unknown to this IDE version    -> ignored (forward compatibility)
   * Each outcome is reported so the Settings UI can show a compatibility report.
   *
   * Secrets: hermes provider API keys are excluded from exports unless includeSecrets is set,
   * mirroring how VS Code keeps machine-scoped / credential data out of Settings Sync.
   */

  const PREFIX = "mbbide";
  const SENSITIVE_KEYS = new Set([`${PREFIX}_hermes_providers_v1`]);

  /* Every localStorage key we know, with the shape we accept. Keys added by a newer IDE are
   * simply "skipped" here — that is the version fallback. type "json" is parsed before use. */
  const MANIFEST = {
    [`${PREFIX}_theme_id`]: { type: "string", category: "appearance", live: true },
    [`${PREFIX}_panel_style`]: { type: "enum", values: ["auto", "y2k-pastel", "vscode-100"], category: "appearance", live: true },
    "mbbide_sidebar_width": { type: "number", min: 160, max: 800, category: "layout", live: false },
    "mbbide.extraKeys": { type: "enum", values: ["auto", "always", "off"], category: "layout", live: true },
    "mbbide.lang": { type: "string", category: "language", live: true },
    "mbbide.trace": { type: "enum", values: ["off", "normal", "verbose"], category: "diagnostics", live: true },
    "mbbide.feature.extensionHost": { type: "flag", category: "features", live: true },
    "mbbide.feature.editorMenuButton": { type: "flag", category: "features", live: true },
    "mbbide.feature.autoSave": { type: "flag", category: "features", live: true },
    [`${PREFIX}_agent_mode_v1`]: { type: "enum", values: ["host", "assistant", "hermes"], category: "agent", live: false },
    [`${PREFIX}_hermes_providers_v1`]: { type: "json", category: "agent", live: false, sensitive: true },
    [`${PREFIX}_hermes_settings_v1`]: { type: "json", category: "agent", live: false },
    [`${PREFIX}_hermes_models_cache_v1`]: { type: "json", category: "agent", live: false },
    [`${PREFIX}_editor_groups_v1`]: { type: "json", category: "layout", live: false }
  };

  const { reactive } = window.Vue;

  function lsGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function lsSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }

  /* ---------------- collect ---------------- */

  /**
   * Gather every preference this browser holds into a plain object for the bundle.
   * Unknown `mbbide*` keys ride along so a newer IDE can restore them (they are "skipped"
   * on an older target). Secrets are dropped unless includeSecrets is true.
   */
  function collect({ includeSecrets = false } = {}) {
    const out = {};
    let keys = [];
    try {
      keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)).filter(Boolean);
    } catch {
      keys = Object.keys(MANIFEST);
    }
    for (const key of keys) {
      const isKnown = Object.prototype.hasOwnProperty.call(MANIFEST, key);
      const isOurs = isKnown || key.startsWith(PREFIX) || key.startsWith(`${PREFIX}.`);
      if (!isOurs) continue;
      if (!includeSecrets && SENSITIVE_KEYS.has(key)) continue;
      const raw = lsGet(key);
      if (raw === null) continue;
      out[key] = raw;
    }
    return out;
  }

  /** Category -> count of keys collected, for the UI summary. */
  function summarize(preferences) {
    const categories = {};
    for (const key of Object.keys(preferences || {})) {
      const meta = MANIFEST[key];
      const cat = meta ? meta.category : "other";
      categories[cat] = (categories[cat] || 0) + 1;
    }
    return categories;
  }

  /* ---------------- validate + apply ---------------- */

  function validValue(meta, raw) {
    if (meta.type === "flag") return raw === "0" || raw === "1";
    if (meta.type === "enum") return meta.values.includes(raw);
    if (meta.type === "number") {
      if (!/^-?\d+(\.\d+)?$/.test(String(raw))) return false;
      const n = Number(raw);
      return !(meta.min !== undefined && n < meta.min) && !(meta.max !== undefined && n > meta.max);
    }
    if (meta.type === "json") {
      try {
        const v = JSON.parse(raw);
        return v !== null && typeof v === "object";
      } catch {
        return false;
      }
    }
    return typeof raw === "string" && raw.length <= 4096;
  }

  /**
   * Apply a preferences object (from a bundle) to localStorage with per-key fallback.
   * Returns a reactive report: { applied, fallback, skipped, sensitive }
   *   applied   [key]              written successfully
   *   fallback  [{ key, reason }]  invalid value -> current/default kept
   *   skipped   [key]              unknown to this IDE version (forward-compat)
   *   sensitive [key]              secret-bearing key not restored (excluded on export)
   */
  function apply(preferences) {
    const report = { applied: [], fallback: [], skipped: [], sensitive: [] };
    const prefs = preferences && typeof preferences === "object" ? preferences : {};
    for (const key of Object.keys(prefs)) {
      const meta = MANIFEST[key];
      if (!meta) {
        report.skipped.push(key);
        continue;
      }
      if (meta.sensitive && !SENSITIVE_KEYS.has(key)) { /* sensitive but allowed */ }
      const raw = prefs[key];
      if (!validValue(meta, raw)) {
        report.fallback.push({ key, reason: `expected ${meta.type}${meta.values ? ` (${meta.values.join("/")})` : ""}` });
        continue;
      }
      if (lsSet(key, raw)) report.applied.push(key);
      else report.fallback.push({ key, reason: "localStorage write failed (private mode?)" });
    }
    return reactive(report);
  }

  /** The live-refresh keys the modal should re-apply after import (theme, panel, lang, flags). */
  function liveKeys(report) {
    return (report.applied || []).filter((k) => MANIFEST[k] && MANIFEST[k].live);
  }

  exports.PREFIX = PREFIX;
  exports.MANIFEST = MANIFEST;
  exports.SENSITIVE_KEYS = SENSITIVE_KEYS;
  exports.collect = collect;
  exports.summarize = summarize;
  exports.apply = apply;
  exports.liveKeys = liveKeys;
});
