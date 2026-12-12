/*
 * Mochi IDE — automatic localization (ide/lang/auto.js)
 *
 * Language packs are the other files of this folder (english.js, indonesian.js, ...). Each one
 * calls mochiLang({ id, name, nativeName, locales, strings: { key: text } }) with strict JSON
 * inside, so the Android app (Kotlin, i18n/Lang.kt) reads the same files. Drop a new pack
 * here (e.g. japanese.js) and it appears in Settings > Language: nothing else to change.
 *
 * This file:
 *   - collects the packs (window.mochiLang) and exposes window.__MBB_I18N
 *   - "auto": takes the system language (Android Locale through MochiAndroid.systemLanguage(),
 *     else navigator.languages) and picks the best pack, falling back to English
 *   - t(key, params) with {name} placeholders, falling back to English, then the key
 *   - localizes the workbench DOM by itself: every text node, title, placeholder and
 *     aria-label whose text is a string of ANY pack is shown in the chosen language, also when
 *     it appears later (menus, modals) — the components keep their source text
 *   - never touches the code editor, terminals, READMEs, chats or anything under [data-i18n-skip]
 *   - records UI text that no pack knows yet as GAP.i18n-missing (ide.log / mochi.gaps())
 */
(function () {
  "use strict";
  const STORE = "mbbide.lang";
  /* first run without a stored choice defaults to Indonesian (the workbench's primary
     audience); "auto" (system language) remains selectable in Settings. */
  const DEFAULT_CHOICE = "id";
  const packs = [];
  const listeners = new Set();
  let current = null; // active pack
  let english = null;
  let choice = DEFAULT_CHOICE;
  let textIndex = new Map(); // normalized text of any pack -> key
  let patterns = [];         // entries with {placeholders}: { re, key, names } (dynamic text: "{count} items")
  const missing = new Map(); // text -> count (UI text no pack knows)

  /* ---------- packs ---------- */
  function addPack(pack) {
    if (!pack || !pack.id || !pack.strings) return;
    const at = packs.findIndex((p) => p.id === pack.id);
    if (at >= 0) packs[at] = pack;
    else packs.push(pack);
    if (pack.id === "en") english = pack;
    rebuildIndex();
    if (booted) apply(choice); // a pack that arrives later (or a new one) takes effect at once
  }
  let booted = false;
  // packs loaded before this file queued themselves in __MBB_LANG_PACKS
  const queued = window.__MBB_LANG_PACKS || [];
  window.mochiLang = addPack;
  window.__MBB_LANG_PACKS = { push: addPack };
  queued.forEach(addPack);

  const norm = (s) => String(s).replace(/\s+/g, " ").trim();
  /** the translatable core of a UI text: without leading icons and trailing " (", ":", "…" */
  function splitCore(text) {
    const m = /^([^\p{L}\p{N}]*)([\s\S]*?)([\s(:：…·—-]*)$/u.exec(text);
    return m ? { lead: m[1], core: m[2], tail: m[3] } : { lead: "", core: text, tail: "" };
  }
  const escRe = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  function rebuildIndex() {
    textIndex = new Map();
    patterns = [];
    const seen = new Set();
    for (const p of packs) {
      for (const [k, v] of Object.entries(p.strings)) {
        const n = norm(v);
        if (n && !textIndex.has(n)) textIndex.set(n, k);
        const c = norm(splitCore(n).core);
        if (c && !textIndex.has(c)) textIndex.set(c, k);
        // "{count} items" also matches "11 items": placeholders capture the values
        if (/\{\w+\}/.test(n) && /\p{L}{2}/u.test(n.replace(/\{\w+\}/g, "")) && !seen.has(n)) {
          seen.add(n);
          const names = [];
          const src = n.split(/(\{\w+\})/).map((part) => {
            const m = /^\{(\w+)\}$/.exec(part);
            if (m) { names.push(m[1]); return "(.+?)"; }
            return escRe(part);
          }).join("");
          try { patterns.push({ re: new RegExp("^" + src + "$", "u"), key: k, names }); } catch { /* skip */ }
        }
      }
    }
    // longer (more literal text) patterns first, so "{n} files changed" wins over "{n} files"
    patterns.sort((a, b) => b.re.source.length - a.re.source.length);
  }
  function matchPattern(n) {
    for (const p of patterns) {
      const m = p.re.exec(n);
      if (!m) continue;
      const out = current.strings[p.key] ?? english?.strings[p.key];
      if (!out) return null;
      const params = {};
      p.names.forEach((name, i) => { params[name] = m[i + 1]; });
      return format(out, params);
    }
    return null;
  }

  /* ---------- system language ---------- */
  function systemLanguages() {
    const out = [];
    try {
      if (window.MochiAndroid && typeof window.MochiAndroid.systemLanguage === "function") {
        out.push(String(window.MochiAndroid.systemLanguage()));
      }
    } catch {
      /* old APK */
    }
    for (const l of navigator.languages || [navigator.language || "en"]) out.push(String(l));
    return out.filter(Boolean);
  }

  function packFor(tag) {
    const t = String(tag || "").toLowerCase().replace("_", "-");
    const base = t.split("-")[0];
    return (
      packs.find((p) => p.id.toLowerCase() === t) ||
      packs.find((p) => (p.locales || []).some((l) => l.toLowerCase() === t)) ||
      packs.find((p) => p.id.toLowerCase() === base || (p.locales || []).some((l) => l.toLowerCase().split("-")[0] === base)) ||
      null
    );
  }

  function resolve(want) {
    if (want && want !== "auto") {
      const p = packFor(want);
      if (p) return p;
    }
    for (const tag of systemLanguages()) {
      const p = packFor(tag);
      if (p) return p;
    }
    return english || packs[0] || null;
  }

  /* ---------- translate ---------- */
  function format(text, params) {
    if (!params) return text;
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
  }

  function t(key, params, fallback) {
    const s = (current && current.strings[key]) ?? (english && english.strings[key]) ?? fallback ?? key;
    return format(s, params);
  }

  /** any known UI text (in any language) -> the chosen language; unknown text -> null */
  function translateText(text) {
    if (!current) return null;
    const n = norm(text);
    if (!n) return null;
    let key = textIndex.get(n);
    if (key) {
      const out = current.strings[key] ?? english?.strings[key];
      if (!out) return null;
      // keep the original spacing around the text (multi-line text: whitespace differs, use the pack text)
      return text.includes(n) ? text.replace(n, out) : out;
    }
    const { lead, core, tail } = splitCore(n);
    key = core && textIndex.get(norm(core));
    if (!key) {
      const whole = matchPattern(n);
      if (whole !== null) return text.replace(n, whole);
      const part = core && matchPattern(norm(core));
      return part !== null && part !== undefined && core ? text.replace(n, lead + part + tail) : null;
    }
    const out = current.strings[key] ?? english?.strings[key];
    if (!out) return null;
    // matched on the core: put the core of the translation between the source's own lead and
    // tail, so "⚙ Setup…" -> "⚙ Atur…" (not "⚙ Atur……") and the icons are not doubled
    const o = splitCore(norm(out));
    return text.replace(n, lead + (lead.trim() ? o.core : o.lead + o.core) + tail);
  }

  /* ---------- DOM ---------- */
  const SKIP = [
    "[data-i18n-skip]", ".code-workspace", ".xterm", ".terminal-lines", ".term-line", ".terminal-body",
    ".ext-readme", ".md-body", ".markdown-body", ".chat-message", ".agent-msg", ".hermes-msg",
    ".tree-row .tree-label", ".file-name", ".breadcrumbs", "textarea", "pre", "code", "script", "style",
    ".mbb-debug-summary", ".search-result-line", ".diff-view", ".git-diff",
    // data, not UI text: names of projects/files, terminal tabs, version, keyboard keys, mascot names
    ".recent-name", ".recent-proj", ".term-tab", ".status-version", ".mbb-xkeys-key", ".polaroid-label",
    ".ext-name", ".ext-publisher", ".scm-path", ".launcher-recent-name", ".ag-session-title", ".ag-tool-name",
    ".ag-attach-chip", ".theme-card-name", "kbd", ".menu-shortcut", ".shortcut"
  ].join(",");
  const ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const nodeState = new WeakMap(); // node -> { source, shown } ; attrs: el -> { attr: {source, shown} }
  const attrState = new WeakMap();
  let applying = false;

  // [data-i18n-allow] opts a node back in inside a skipped area (IDE notices in the agent chat)
  const skipped = (el) => {
    if (!el || !el.closest) return true;
    const s = el.closest(SKIP);
    if (!s) return false;
    const a = el.closest("[data-i18n-allow]");
    return !(a && s.contains(a));
  };
  // shortcuts (Ctrl+S), versions (v0.0.4_alpha), single keys (ESC, PGUP) and bare names are not UI text
  const NOT_UI = /^(?:(?:Ctrl|Shift|Alt|Cmd|Meta|⌘|⇧)\s*[+-]|v?\d+(?:\.\d+)+|[A-Z]{1,5}\d{0,2}$|[\p{So}\p{Sk}\s]*[\w.-]+$)/u;
  const looksLikeUiText = (s) => /\p{L}{2}/u.test(s) && s.length <= 300 && !/[\\/]\w|\.\w{1,4}$|^[\w.-]+@|^\$|^--?\w|[{}<>=;]/.test(s)
    && !(NOT_UI.test(s) && !/^[\p{So}\p{Sk}\s]*\p{Ll}{3,}$/u.test(s));

  function noteMissing(text, where) {
    if (!current || current.id === "en") return; // English UI: the source text is English already
    const n = norm(text);
    if (!looksLikeUiText(n)) return;
    const c = (missing.get(n) || 0) + 1;
    missing.set(n, c);
    if (c === 1) {
      try { window.__MBB.require("services/ideTrace").trace("GAP.i18n-missing", { lang: current.id, text: n.slice(0, 120), where }); } catch { /* no trace */ }
    }
  }

  /** force: the language changed, so re-translate from the source text even if we wrote this node */
  function localizeTextNode(node, force) {
    const parent = node.parentElement;
    if (!parent || skipped(parent)) return;
    const now = node.nodeValue;
    let st = nodeState.get(node);
    if (st && now === st.shown && !force) return; // our own output
    if (!st || now !== st.shown) st = { source: now, shown: now }; // the app wrote new text
    const out = translateText(st.source);
    if (out === null) {
      if (/\p{L}{2}/u.test(st.source)) noteMissing(st.source, parent.tagName.toLowerCase() + (parent.className && typeof parent.className === "string" ? "." + parent.className.split(" ")[0] : ""));
      nodeState.set(node, st);
      return;
    }
    st.shown = out;
    nodeState.set(node, st);
    if (now !== out) node.nodeValue = out;
  }

  // a form field's own content is user data (skipped), but its placeholder/title is UI text:
  // for fields, the attributes follow the parent's skip state
  const FIELD = "textarea,input,select";
  const attrSkipped = (el) => (el.matches && el.matches(FIELD) ? skipped(el.parentElement) : skipped(el));
  function localizeAttrs(el) {
    if (attrSkipped(el)) return;
    let st = attrState.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const now = el.getAttribute(a);
      st = st || {};
      const prev = st[a];
      const source = prev && now === prev.shown ? prev.source : now;
      const out = translateText(source);
      st[a] = { source, shown: out === null ? source : out };
      if (out !== null && now !== out) el.setAttribute(a, out);
    }
    if (st) attrState.set(el, st);
  }

  function localizeTree(root, force) {
    if (!root) return;
    if (root.nodeType === 3) { localizeTextNode(root, force); return; }
    if (root.nodeType !== 1) return;
    if (skipped(root)) { if (root.matches && root.matches(FIELD)) localizeAttrs(root); return; }
    localizeAttrs(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType !== 1 || !skipped(n)) return NodeFilter.FILTER_ACCEPT;
        if (n.matches(FIELD)) localizeAttrs(n); // its placeholder/title, not its content
        return NodeFilter.FILTER_REJECT;
      }
    });
    let n = walker.nextNode();
    while (n) {
      if (n.nodeType === 3) localizeTextNode(n, force);
      else localizeAttrs(n);
      n = walker.nextNode();
    }
  }

  let observer = null;
  function startDom() {
    if (observer || !document.body) return;
    applying = true;
    localizeTree(document.body);
    applying = false;
    observer = new MutationObserver((records) => {
      if (applying) return;
      applying = true;
      try {
        for (const r of records) {
          if (r.type === "characterData") localizeTextNode(r.target);
          else if (r.type === "attributes") localizeAttrs(r.target);
          else for (const n of r.addedNodes) localizeTree(n);
        }
      } finally {
        applying = false;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  /* ---------- choice ---------- */
  function readChoice() {
    try { return window.localStorage.getItem(STORE) || DEFAULT_CHOICE; } catch { return DEFAULT_CHOICE; }
  }

  function apply(want) {
    choice = want || "auto";
    current = resolve(choice);
    if (current) {
      document.documentElement.lang = current.id;
      document.documentElement.dir = current.dir || "ltr";
    }
    if (document.body) {
      applying = true;
      try { localizeTree(document.body, true); } finally { applying = false; }
      // the observer saw our own writes as mutations: drop them so they are not re-handled
      if (observer) observer.takeRecords();
    }
    for (const fn of listeners) {
      try { fn(current); } catch { /* listener error */ }
    }
  }

  function setLanguage(want) {
    const v = want || "auto";
    try { window.localStorage.setItem(STORE, v); } catch { /* private mode */ }
    // the Android app localizes its own UI (selection "Menu", splash, notification) too
    try {
      if (window.MochiAndroid && typeof window.MochiAndroid.setLanguage === "function") window.MochiAndroid.setLanguage(v);
    } catch { /* old APK */ }
    apply(v);
    return current ? current.id : "en";
  }

  window.__MBB_I18N = {
    t,
    translateText,
    setLanguage,
    getChoice: () => choice,
    current: () => current,
    packs: () => packs.map((p) => ({ id: p.id, name: p.name, nativeName: p.nativeName || p.name, keys: Object.keys(p.strings).length })),
    systemLanguages,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** UI text without a translation in the chosen language (most frequent first) */
    missing: () => [...missing.entries()].sort((a, b) => b[1] - a[1]).map(([text, count]) => ({ text, count })),
    coverage() {
      const en = english ? Object.keys(english.strings) : [];
      return packs.map((p) => ({ id: p.id, translated: en.filter((k) => p.strings[k] !== undefined).length, of: en.length }));
    },
    startDom,
    relocalize: () => apply(choice)
  };

  booted = true;
  apply(readChoice());
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startDom, { once: true });
  else startDom();
})();
