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
  const packs = [];
  const listeners = new Set();
  let current = null; // active pack
  let english = null;
  let choice = "auto";
  let textIndex = new Map(); // normalized text of any pack -> key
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
  function rebuildIndex() {
    textIndex = new Map();
    for (const p of packs) {
      for (const [k, v] of Object.entries(p.strings)) {
        const n = norm(v);
        if (n && !textIndex.has(n)) textIndex.set(n, k);
        const c = norm(splitCore(n).core);
        if (c && !textIndex.has(c)) textIndex.set(c, k);
      }
    }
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
      // keep the original spacing around the text
      return text.replace(n, out);
    }
    const { lead, core, tail } = splitCore(n);
    key = core && textIndex.get(norm(core));
    if (!key) return null;
    const out = current.strings[key] ?? english?.strings[key];
    if (!out) return null;
    return text.replace(n, lead + out + tail);
  }

  /* ---------- DOM ---------- */
  const SKIP = [
    "[data-i18n-skip]", ".code-workspace", ".xterm", ".terminal-lines", ".term-line", ".terminal-body",
    ".ext-readme", ".md-body", ".markdown-body", ".chat-message", ".agent-msg", ".hermes-msg",
    ".tree-row .tree-label", ".file-name", ".breadcrumbs", "textarea", "pre", "code", "script", "style",
    ".mbb-debug-summary", ".search-result-line", ".diff-view", ".git-diff"
  ].join(",");
  const ATTRS = ["title", "placeholder", "aria-label", "alt"];
  const nodeState = new WeakMap(); // node -> { source, shown } ; attrs: el -> { attr: {source, shown} }
  const attrState = new WeakMap();
  let applying = false;

  const skipped = (el) => !el || (el.closest && el.closest(SKIP));
  const looksLikeUiText = (s) => /\p{L}{2}/u.test(s) && s.length <= 120 && !/[\\/]\w|\.\w{1,4}$|^[\w.-]+@|^\$|^--?\w|[{}<>=;]/.test(s);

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

  function localizeAttrs(el) {
    if (skipped(el)) return;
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
    if (root.nodeType !== 1 || skipped(root)) return;
    localizeAttrs(root);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 && skipped(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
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
    try { return window.localStorage.getItem(STORE) || "auto"; } catch { return "auto"; }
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
