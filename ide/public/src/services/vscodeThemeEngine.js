window.__MBB.define("services/vscodeThemeEngine", (_require, exports) => {
  /*
   * Themes live in ide/themes (Mochi themes + VS Code's built-in ones), .ide/themes (imported) and
   * installed theme extensions. The default — Y2K Scrapbook — is
   * ide/themes/mochiberry.mochi-themes/themes/y2k-scrapbook-default.json; the server inlines it as
   * window.__MBB_DEFAULT_THEME so the first paint (and syntax colors) need no request.
   */
  const DEFAULT_THEME_ID = "mochi.y2k-scrapbook-default";
  const inlined = window.__MBB_DEFAULT_THEME || null;
  const Y2K_PASTEL_THEME = {
    id: DEFAULT_THEME_ID,
    label: (inlined && inlined.name) || "Y2K Scrapbook (Default)",
    uiTheme: "vs",
    panelStyle: "y2k-pastel",
    source: "mochi",
    category: "y2k",
    builtin: true,
    semanticHighlighting: true,
    colors: (inlined && inlined.colors) || {},
    tokenColors: (inlined && inlined.tokenColors) || [],
    semanticTokenColors: (inlined && inlined.semanticTokenColors) || {},
    mochi: (inlined && inlined.mochi) || { identity: true, decor: [], vars: {} }
  };
  /** theme ids of older builds -> today's */
  const LEGACY_THEME_IDS = {
    "y2k-pastel-default": DEFAULT_THEME_ID,
    "vscode-dark-2026": "Default Dark Modern",
    "vscode-dark-modern": "Default Dark Modern",
    "vscode-light-modern": "Default Light Modern"
  };

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function scopeMatchScore(ruleScope, targetScopes) {
    const ruleParts = Array.isArray(ruleScope)
      ? ruleScope
      : String(ruleScope || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

    let best = 0;
    for (const candidate of ruleParts) {
      for (const target of targetScopes) {
        if (target === candidate || target.startsWith(`${candidate}.`)) {
          best = Math.max(best, candidate.length);
        }
      }
    }
    return best;
  }

  function resolveTokenStyle(theme, scopes, semanticType) {
    const active = theme && (theme.tokenColors?.length || theme.semanticTokenColors)
      ? theme
      : Y2K_PASTEL_THEME;

    let foreground = "";
    let fontStyle = "";
    let bestScore = -1;

    for (const rule of active.tokenColors || []) {
      if (!rule || !rule.scope || !rule.settings) continue;
      const score = scopeMatchScore(rule.scope, scopes);
      if (score > 0 && score >= bestScore) {
        bestScore = score;
        if (rule.settings.foreground) foreground = rule.settings.foreground;
        if (rule.settings.fontStyle !== undefined) fontStyle = rule.settings.fontStyle;
      }
    }

    if (active.semanticHighlighting !== false && semanticType && active.semanticTokenColors) {
      const sem = active.semanticTokenColors[semanticType];
      if (typeof sem === "string") {
        foreground = sem;
      } else if (sem && typeof sem === "object") {
        if (sem.foreground) foreground = sem.foreground;
        if (sem.fontStyle !== undefined) fontStyle = sem.fontStyle;
      }
    }

    let styleStr = "";
    if (foreground) styleStr += `color:${foreground};`;
    if (fontStyle && fontStyle.includes("italic")) styleStr += "font-style:italic;";
    if (fontStyle && fontStyle.includes("bold")) styleStr += "font-weight:700;";
    return styleStr;
  }

  const CONTROL_WORDS = new Set([
    "if", "else", "return", "export", "from", "as", "for", "while", "do",
    "switch", "case", "default", "break", "continue", "try", "catch",
    "finally", "throw", "await", "async", "yield", "import"
  ]);
  const STRUCT_WORDS = new Set([
    "const", "let", "var", "function", "class", "extends", "implements",
    "interface", "type", "enum", "struct", "typedef", "union", "sizeof",
    "static", "extern", "inline", "new", "typeof", "instanceof", "delete",
    "void", "in", "of", "public", "private", "protected", "readonly",
    "unsigned", "signed", "auto", "register", "volatile"
  ]);
  const TYPE_WORDS = new Set([
    "int", "long", "short", "char", "float", "double", "bool", "size_t",
    "uint8_t", "uint16_t", "uint32_t", "uint64_t", "int8_t", "int16_t",
    "int32_t", "int64_t", "FILE", "string", "number", "boolean", "any",
    "unknown", "never", "Promise", "Array", "Map", "Set", "Object", "JSON",
    "Math", "console", "window", "document"
  ]);
  const CONST_WORDS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity", "NULL"]);

  function wrapSpan(text, style) {
    const safe = escapeHtml(text);
    return style ? `<span style="${style}">${safe}</span>` : safe;
  }

  function highlightCodeToHtml(code, lang = "JS", activeTheme = null) {
    const src = String(code || "");
    const upperLang = String(lang || "JS").toUpperCase();
    const isJson = upperLang === "JSON" || upperLang === "SETUP";
    const isMarkup = upperLang === "VUE" || upperLang === "HTML" || upperLang === "XML" || upperLang === "SVG";
    const theme = activeTheme || Y2K_PASTEL_THEME;

    let out = "";
    let i = 0;
    const len = src.length;

    while (i < len) {
      const ch = src[i];
      const next = src[i + 1];

      // C / JS Line comments
      if (ch === "/" && next === "/") {
        const end = src.indexOf("\n", i);
        const slice = end === -1 ? src.slice(i) : src.slice(i, end);
        out += wrapSpan(slice, resolveTokenStyle(theme, ["comment"], "comment"));
        i += slice.length;
        continue;
      }

      // C / JS / CSS Block comments
      if (ch === "/" && next === "*") {
        const closeIdx = src.indexOf("*/", i + 2);
        const slice = closeIdx === -1 ? src.slice(i) : src.slice(i, closeIdx + 2);
        out += wrapSpan(slice, resolveTokenStyle(theme, ["comment"], "comment"));
        i += slice.length;
        continue;
      }

      // HTML / Vue comments
      if (isMarkup && src.startsWith("<!--", i)) {
        const closeIdx = src.indexOf("-->", i + 4);
        const slice = closeIdx === -1 ? src.slice(i) : src.slice(i, closeIdx + 3);
        out += wrapSpan(slice, resolveTokenStyle(theme, ["comment"], "comment"));
        i += slice.length;
        continue;
      }

      // C Preprocessor directive (#include, #define, etc.)
      if (!isMarkup && ch === "#" && (i === 0 || src[i - 1] === "\n")) {
        const m = src.slice(i).match(/^#[ \t]*[A-Za-z_]+/);
        if (m) {
          out += wrapSpan(m[0], resolveTokenStyle(theme, ["meta.preprocessor", "keyword.control"]));
          i += m[0].length;
          continue;
        }
      }

      // Strings ("...", '...', `...`)
      if (ch === '"' || ch === "'" || (!isJson && ch === "`")) {
        const quote = ch;
        let j = i + 1;
        while (j < len) {
          if (src[j] === "\\") {
            j += 2;
            continue;
          }
          if (src[j] === quote) {
            j += 1;
            break;
          }
          if (quote !== "`" && src[j] === "\n") break;
          j += 1;
        }
        const slice = src.slice(i, j);
        // Check if JSON property key ("foo":)
        let look = j;
        while (look < len && (src[look] === " " || src[look] === "\t")) look += 1;
        if (src[look] === ":" && (isJson || quote === '"')) {
          out += wrapSpan(slice, resolveTokenStyle(theme, ["support.type.property-name.json", "meta.object-literal.key"], "property"));
        } else {
          out += wrapSpan(slice, resolveTokenStyle(theme, ["string", "string.quoted"], "string"));
        }
        i = j;
        continue;
      }

      // HTML/Vue tag start (<tag or </tag)
      if (isMarkup && ch === "<" && /[A-Za-z!/]/.test(next || "")) {
        const m = src.slice(i).match(/^<\/?[A-Za-z0-9:_-]+/);
        if (m) {
          out += wrapSpan(m[0].slice(0, m[0].startsWith("</") ? 2 : 1), resolveTokenStyle(theme, ["punctuation"]));
          const tagName = m[0].replace(/^<\/?/, "");
          out += wrapSpan(tagName, resolveTokenStyle(theme, ["entity.name.tag"]));
          i += m[0].length;
          continue;
        }
      }

      // Numbers (hex, bin, bigint, float)
      if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
        const m = src.slice(i).match(/^(?:0x[0-9a-fA-F_]+n?|0b[01_]+n?|[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?n?)/);
        if (m) {
          out += wrapSpan(m[0], resolveTokenStyle(theme, ["constant.numeric"], "number"));
          i += m[0].length;
          continue;
        }
      }

      // Identifiers & Keywords
      if (/[A-Za-z_$@]/.test(ch)) {
        const m = src.slice(i).match(/^[@A-Za-z_$][A-Za-z0-9_$-]*/);
        if (m) {
          const word = m[0];
          let look = i + word.length;
          while (look < len && (src[look] === " " || src[look] === "\t")) look += 1;

          if (CONTROL_WORDS.has(word)) {
            out += wrapSpan(word, resolveTokenStyle(theme, ["keyword.control", "keyword"], "keyword"));
          } else if (STRUCT_WORDS.has(word)) {
            out += wrapSpan(word, resolveTokenStyle(theme, ["keyword", "storage.type"], "keyword"));
          } else if (CONST_WORDS.has(word)) {
            out += wrapSpan(word, resolveTokenStyle(theme, ["constant.language"], "keyword"));
          } else if (TYPE_WORDS.has(word) || (/^[A-Z][A-Za-z0-9]+$/.test(word) && src[look] !== "(")) {
            out += wrapSpan(word, resolveTokenStyle(theme, ["entity.name.type", "support.type"], "type"));
          } else if (isMarkup && src[look] === "=") {
            out += wrapSpan(word, resolveTokenStyle(theme, ["entity.other.attribute-name"]));
          } else if (src[look] === "(") {
            out += wrapSpan(word, resolveTokenStyle(theme, ["entity.name.function", "support.function"], "function"));
          } else if (/^[A-Z0-9_]{3,}$/.test(word)) {
            out += wrapSpan(word, resolveTokenStyle(theme, ["variable.other.constant"], "variable.readonly"));
          } else {
            out += wrapSpan(word, resolveTokenStyle(theme, ["variable", "variable.other.readwrite"], "variable"));
          }
          i += word.length;
          continue;
        }
      }

      // Operators & Punctuation
      if (/[=+\-*/<>!&|^~%?:]/.test(ch)) {
        out += wrapSpan(ch, resolveTokenStyle(theme, ["keyword.operator"]));
        i += 1;
        continue;
      }

      if (/[{}()[\].,;]/.test(ch)) {
        out += wrapSpan(ch, resolveTokenStyle(theme, ["punctuation"]));
        i += 1;
        continue;
      }

      out += escapeHtml(ch);
      i += 1;
    }

    // Trailing newline keeps <pre> scrollHeight identical to <textarea>
    if (src.endsWith("\n") || src.length === 0) {
      out += "\n";
    }
    return out;
  }

  const CSS_VAR_KEYS = [
    "--theme-editor-bg",
    "--theme-editor-fg",
    "--theme-gutter-bg",
    "--theme-gutter-fg",
    "--theme-editor-caret",
    "--theme-editor-sel",
    "--theme-sidebar-bg",
    "--theme-sidebar-fg",
    "--theme-sidebar-border",
    "--theme-actbar-bg",
    "--theme-actbar-fg",
    "--theme-actbar-active",
    "--theme-titlebar-bg",
    "--theme-titlebar-fg",
    "--theme-tab-active-bg",
    "--theme-tab-inactive-bg",
    "--theme-tab-fg",
    "--theme-tab-border",
    "--theme-statusbar-bg",
    "--theme-statusbar-fg",
    "--theme-statusbar-accent",
    "--theme-panel-bg",
    "--theme-terminal-bg",
    "--theme-terminal-fg"
  ];

  /* ---------- color math ---------- */
  function parseColor(c) {
    const m = /^#([0-9a-f]{3,8})$/i.exec(String(c || "").trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? h.slice(6, 8) : "" };
  }
  function toHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s2 = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s2 = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h /= 6;
    }
    return [h, s2, l];
  }
  function fromHsl(h, s2, l) {
    const clamp = (v) => Math.min(1, Math.max(0, v));
    s2 = clamp(s2); l = clamp(l); h = ((h % 1) + 1) % 1;
    if (s2 === 0) { const v = Math.round(l * 255); return [v, v, v]; }
    const q = l < 0.5 ? l * (1 + s2) : l + s2 - l * s2;
    const p = 2 * l - q;
    const f = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255));
  }
  const hex2 = (n) => n.toString(16).padStart(2, "0");
  const rgbHex = ([r, g, b]) => "#" + hex2(r) + hex2(g) + hex2(b);
  function distance(a, b) {
    // weighted RGB ("redmean") distance: cheap and close enough to perception for this
    const rm = (a.r + b.r) / 2;
    const dr = a.r - b.r;
    const dg = a.g - b.g;
    const db = a.b - b.b;
    return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
  }

  /**
   * Re-color a literal CSS color for another palette: take the nearest reference anchor, and put
   * the color at the same place relative to that anchor's counterpart in the new palette (same
   * lightness offset — flipped on a dark palette — and same saturation ratio).
   * Strong status colors (errors, git add/modify) keep their hue and only gain contrast.
   */
  function remapColor(hex, anchors, darkTarget) {
    const c = parseColor(hex);
    if (!c || !anchors.length) return null;
    const [h, s2, l] = toHsl(c);
    if (s2 > 0.55 && l > 0.22 && l < 0.62 && anchors.semantic !== false) {
      const out = darkTarget ? fromHsl(h, s2, Math.max(l, 0.62)) : fromHsl(h, s2, l);
      return rgbHex(out) + c.a;
    }
    let best = null;
    let bestD = Infinity;
    for (const a of anchors) {
      const d = distance(c, a.from);
      if (d < bestD) { bestD = d; best = a; }
    }
    if (!best) return null;
    const [fh, fs, fl] = best.fromHsl;
    const [th, ts, tl] = best.toHsl;
    const dl = (l - fl) * (best.flip ? -1 : 1);
    const sat = fs > 0.04 ? ts * (s2 / fs) : ts;
    const hue = fs > 0.04 && s2 > 0.04 ? th + (h - fh) : th;
    return rgbHex(fromHsl(hue, sat, tl + dl)) + c.a;
  }

  function makeAnchors(pairs, flip) {
    const out = [];
    for (const [fromHex, toHex] of pairs) {
      const from = parseColor(fromHex);
      const to = parseColor(toHex);
      if (!from || !to) continue;
      out.push({ from, fromHsl: toHsl(from), toHsl: toHsl(to), flip });
    }
    return out;
  }

  /** every --mc-* / --vc-* variable the stylesheets use (literal colors made themeable) */
  let literalVars = null;
  function collectLiteralVars() {
    if (literalVars) return literalVars;
    const found = new Set();
    function visitRules(rules) {
      for (const rule of Array.from(rules || [])) {
        const text = rule.cssText || "";
        if (text.indexOf("--") >= 0) {
          const re = /--(mc|vc)-([0-9a-f]{6}(?:[0-9a-f]{2})?)/g;
          let m;
          while ((m = re.exec(text))) found.add(m[1] + "-" + m[2]);
        }
        if (rule.cssRules) visitRules(rule.cssRules);
      }
    }
    for (const sheet of Array.from(document.styleSheets || [])) {
      try { visitRules(sheet.cssRules); } catch { continue; }
    }
    literalVars = [...found];
    return literalVars;
  }

  /* VS Code's own default colors that the VS Code panel style was written with (Dark/Light Modern):
     each one is paired with the color key a theme sets for the same job */
  const VSCODE_REFERENCE = {
    dark: [
      ["#1e1e1e", "editor.background"], ["#1f1f1f", "editor.background"], ["#181818", "sideBar.background"],
      ["#252526", "editorWidget.background"], ["#202020", "panel.background"], ["#2a2a2a", "input.background"],
      ["#2d2d2d", "editorGroupHeader.tabsBackground"], ["#2b2b2b", "panel.border"], ["#3c3c3c", "input.background"],
      ["#454545", "editorWidget.border"], ["#555555", "input.border"], ["#cccccc", "foreground"],
      ["#e0e0e0", "editor.foreground"], ["#ffffff", "editor.foreground"], ["#9da5b4", "descriptionForeground"],
      ["#007fd4", "focusBorder"], ["#0078d4", "focusBorder"], ["#04395e", "list.activeSelectionBackground"],
      ["#094771", "list.activeSelectionBackground"], ["#0e639c", "button.background"], ["#37373d", "list.hoverBackground"],
      ["#2a2d2e", "list.hoverBackground"]
    ],
    light: [
      ["#ffffff", "editor.background"], ["#f8f8f8", "sideBar.background"], ["#f3f3f3", "sideBar.background"],
      ["#e5e5e5", "panel.border"], ["#cecece", "input.border"], ["#3b3b3b", "foreground"],
      ["#616161", "descriptionForeground"], ["#005fb8", "focusBorder"], ["#0078d4", "focusBorder"],
      ["#e8e8e8", "list.hoverBackground"], ["#0060c0", "list.activeSelectionBackground"]
    ]
  };
  const isDarkUi = (t) => t.uiTheme === "vs-dark" || t.uiTheme === "hc-black";

  /** VS Code sets a default for every color a theme leaves out: the same here */
  const UI_DEFAULTS = {
    dark: { "editor.background": "#1f1f1f", "editor.foreground": "#cccccc", foreground: "#cccccc", "sideBar.background": "#181818", "panel.border": "#2b2b2b", focusBorder: "#0078d4", "editorWidget.background": "#202020", "input.background": "#313131", "list.activeSelectionBackground": "#04395e", "button.background": "#0078d4", "descriptionForeground": "#9d9d9d" },
    light: { "editor.background": "#ffffff", "editor.foreground": "#3b3b3b", foreground: "#3b3b3b", "sideBar.background": "#f8f8f8", "panel.border": "#e5e5e5", focusBorder: "#005fb8", "editorWidget.background": "#f8f8f8", "input.background": "#ffffff", "list.activeSelectionBackground": "#e8e8e8", "button.background": "#005fb8", "descriptionForeground": "#616161" }
  };
  function themeColor(c, key, dark) {
    const pick = (k) => (c[k] && /^#/.test(c[k]) ? c[k] : "");
    const fall = {
      "editorWidget.background": ["editorWidget.background", "sideBar.background", "editor.background"],
      "panel.background": ["panel.background", "editor.background"],
      "input.background": ["input.background", "dropdown.background", "editorWidget.background", "sideBar.background"],
      "editorWidget.border": ["editorWidget.border", "widget.border", "panel.border", "contrastBorder"],
      "input.border": ["input.border", "dropdown.border", "panel.border", "contrastBorder"],
      "panel.border": ["panel.border", "sideBar.border", "editorGroup.border", "contrastBorder"],
      "editorGroupHeader.tabsBackground": ["editorGroupHeader.tabsBackground", "tab.inactiveBackground", "sideBar.background"],
      "list.activeSelectionBackground": ["list.activeSelectionBackground", "list.inactiveSelectionBackground", "editor.selectionBackground"],
      "list.hoverBackground": ["list.hoverBackground", "list.inactiveSelectionBackground"],
      "button.background": ["button.background", "focusBorder", "activityBar.activeBorder"],
      "descriptionForeground": ["descriptionForeground", "tab.inactiveForeground", "editorLineNumber.foreground"],
      foreground: ["foreground", "sideBar.foreground", "editor.foreground"]
    }[key] || [key];
    for (const k of fall) {
      const v = pick(k);
      if (v) return v.length === 9 ? v.slice(0, 7) : v; // drop alpha: these are surfaces
    }
    return (dark ? UI_DEFAULTS.dark : UI_DEFAULTS.light)[key] || "";
  }

  const MOCHI_DECOR = ["polkadot", "polkadot-strong", "spiral", "washi", "washi-strong", "polaroid", "polaroid-tilt", "stars", "city", "paper", "grid", "scanline", "crt", "glitch", "neon", "pixel", "rain", "sakura", "bubbles", "leaves", "glitter", "bevel", "cat-ears", "mascot-big", "big-icons"];
  const MOCHI_STYLES = ["y2k", "brutal", "soft", "retro", "neon", "flat"];
  let appliedVars = [];
  let appliedWorkbenchVars = [];

  /* terminal colors of the theme (VS Code terminal.ansi*), read by the xterm instances */
  const ANSI_NAMES = ["Black", "Red", "Green", "Yellow", "Blue", "Magenta", "Cyan", "White",
    "BrightBlack", "BrightRed", "BrightGreen", "BrightYellow", "BrightBlue", "BrightMagenta", "BrightCyan", "BrightWhite"];
  function applyThemeToDocument(theme) {
    applyThemeToDocumentInner(theme);
    const root = document.documentElement;
    const c = (theme && theme.colors) || {};
    const extra = { "--theme-term-cursor": c["terminalCursor.foreground"], "--theme-term-selection": c["terminal.selectionBackground"] };
    for (const n of ANSI_NAMES) extra["--theme-term-ansi-" + n.toLowerCase()] = c["terminal.ansi" + n];
    for (const [k, v] of Object.entries(extra)) {
      root.style.removeProperty(k);
      if (v) { root.style.setProperty(k, v); appliedVars.push(k); }
    }
    try { window.dispatchEvent(new CustomEvent("mbb-theme-applied", { detail: { id: theme && theme.id } })); } catch { /* old engines */ }
  }

  function applyThemeToDocumentInner(theme) {
    const root = document.documentElement;
    const body = document.body;
    for (const k of appliedVars) root.style.removeProperty(k);
    appliedVars = [];
    const setVar = (name, val) => {
      if (!val) return;
      root.style.setProperty(name, val);
      appliedVars.push(name);
    };
    for (const k of appliedWorkbenchVars) root.style.removeProperty(k);
    appliedWorkbenchVars = [];
    for (const k of CSS_VAR_KEYS) root.style.removeProperty(k);
    body.classList.remove("theme-vscode-100", "theme-vscode-dark", "theme-vscode-light", "mochi-dark", "mochi-themed", "mochi-icons-emoji-only");
    for (const d of MOCHI_DECOR) body.classList.remove("mochi-decor-" + d);
    for (const st of MOCHI_STYLES) body.classList.remove("mochi-style-" + st);
    const t = theme || Y2K_PASTEL_THEME;
    const mochi = t.mochi || null;
    body.dataset.mochiMascot = (mochi && mochi.mascot) || "duo";
    body.dataset.mochiCategory = (mochi && mochi.category) || "";
    body.dataset.themeId = t.id || "";

    // decorations: Mochi themes list theirs; plain VS Code themes in the scrapbook style keep the default set
    const decor = mochi ? mochi.decor || [] : (Y2K_PASTEL_THEME.mochi.decor || []);
    if (t.panelStyle !== "vscode-100") {
      for (const d of decor) body.classList.add("mochi-decor-" + d);
      body.classList.add("mochi-style-" + ((mochi && mochi.style) || "y2k"));
    }
    if (mochi && mochi.dark) body.classList.add("mochi-dark");
    // icons: VS Code panel style = codicons (+ text); scrapbook = emoji + text, or emoji alone for
    // the "(with only emoji)" themes (the text is then only the tooltip / aria-label)
    if (t.panelStyle !== "vscode-100" && mochi && mochi.toolbar === "emoji-only") body.classList.add("mochi-icons-emoji-only");
    // pattern overlays and shapes are for the other Mochi themes: the default stays pixel-identical
    if (t.panelStyle !== "vscode-100" && !(mochi && mochi.identity)) body.classList.add("mochi-themed");

    // the default theme is the stylesheet itself: nothing to override
    if (mochi && mochi.identity && t.panelStyle !== "vscode-100") return;

    const c = t.colors || {};
    const dark = isDarkUi(t) || Boolean(mochi && mochi.dark);
    const setThemeVar = (name, val) => {
      if (!val) return;
      root.style.setProperty(name, val);
      appliedWorkbenchVars.push(name);
    };
    setThemeVar("--theme-editor-bg", c["editor.background"]);
    setThemeVar("--theme-editor-fg", c["editor.foreground"]);
    setThemeVar("--theme-gutter-bg", c["editorGutter.background"] || c["editor.background"]);
    setThemeVar("--theme-gutter-fg", c["editorLineNumber.foreground"]);
    setThemeVar("--theme-editor-caret", c["editorCursor.foreground"]);
    setThemeVar("--theme-editor-sel", c["editor.selectionBackground"]);
    setThemeVar("--theme-sidebar-bg", c["sideBar.background"]);
    setThemeVar("--theme-sidebar-fg", c["sideBar.foreground"] || c["foreground"] || c["editor.foreground"]);
    setThemeVar("--theme-sidebar-border", c["sideBar.border"] || c["panel.border"] || c["contrastBorder"]);
    setThemeVar("--theme-actbar-bg", c["activityBar.background"] || c["sideBar.background"]);
    setThemeVar("--theme-actbar-fg", c["activityBar.foreground"] || c["editor.foreground"]);
    setThemeVar("--theme-actbar-active", c["activityBar.activeBorder"] || c["focusBorder"] || c["statusBar.background"] || "#0078d4");
    setThemeVar("--theme-titlebar-bg", c["titleBar.activeBackground"] || c["sideBar.background"]);
    setThemeVar("--theme-titlebar-fg", c["titleBar.activeForeground"] || c["editor.foreground"]);
    setThemeVar("--theme-tab-active-bg", c["tab.activeBackground"] || c["editor.background"]);
    setThemeVar("--theme-tab-inactive-bg", c["tab.inactiveBackground"] || c["editorGroupHeader.tabsBackground"] || c["sideBar.background"]);
    setThemeVar("--theme-tab-fg", c["tab.activeForeground"] || c["editor.foreground"]);
    setThemeVar("--theme-tab-border", c["tab.border"] || c["sideBar.border"] || c["panel.border"]);
    setThemeVar("--theme-statusbar-bg", c["statusBar.background"] || c["sideBar.background"]);
    setThemeVar("--theme-statusbar-fg", c["statusBar.foreground"] || c["editor.foreground"]);
    setThemeVar("--theme-statusbar-accent", c["statusBar.accent"] || c["activityBar.activeBorder"] || c["focusBorder"] || "#0078d4");
    setThemeVar("--theme-panel-bg", c["panel.background"] || c["editor.background"]);
    setThemeVar("--theme-terminal-bg", c["terminal.background"] || c["panel.background"] || c["editor.background"]);
    setThemeVar("--theme-terminal-fg", c["terminal.foreground"] || c["editor.foreground"]);

    const vars = collectLiteralVars();
    if (t.panelStyle === "vscode-100") {
      body.classList.add("theme-vscode-100");
      body.classList.toggle("theme-vscode-dark", dark);
      body.classList.toggle("theme-vscode-light", !dark);
      // literal Dark/Light Modern colors of the VS Code panel rules -> this theme's colors
      const ref = dark ? VSCODE_REFERENCE.dark : VSCODE_REFERENCE.light;
      const anchors = makeAnchors(ref.map(([from, key]) => [from, themeColor(c, key, dark)]), false);
      for (const v of vars) {
        if (!v.startsWith("vc-")) continue;
        const out = remapColor("#" + v.slice(3), anchors, dark);
        if (out) setVar("--" + v, out);
      }
      // the scrapbook rules the VS Code layer does not override (welcome page, launcher cards,
      // recent lists, title bar...) still use Y2K literals: paint them from this theme too, so a
      // dark VS Code theme has no white or pastel islands left
      const vpal = mochi && mochi.vars && Object.keys(mochi.vars).length ? mochi.vars : paletteFromVsColors(c, dark);
      for (const [k, v] of Object.entries(vpal)) setVar(k, v);
      const vbase = Y2K_PASTEL_THEME.mochi.vars || {};
      const vpairs = Object.keys(vbase).filter((k) => /^#/.test(vbase[k]) && /^#/.test(vpal[k] || "")).map((k) => [vbase[k], vpal[k]]);
      const vanchors = makeAnchors(vpairs, dark);
      for (const v of vars) {
        if (!v.startsWith("mc-")) continue;
        const out = remapColor("#" + v.slice(3), vanchors, dark);
        if (out) setVar("--" + v, out);
      }
      // named VS Code workbench colors for the VS Code-exact explorer, SCM, breadcrumbs and settings
      const raw = (k) => (c[k] && /^#/.test(c[k]) ? c[k] : "");
      const named = {
        "--vs-fg": themeColor(c, "foreground", dark),
        "--vs-desc-fg": themeColor(c, "descriptionForeground", dark),
        "--vs-focus": raw("focusBorder") || (dark ? "#0078d4" : "#005fb8"),
        "--vs-list-active-bg": themeColor(c, "list.activeSelectionBackground", dark),
        "--vs-list-active-fg": raw("list.activeSelectionForeground") || themeColor(c, "foreground", dark),
        "--vs-list-inactive-bg": raw("list.inactiveSelectionBackground") || themeColor(c, "list.hoverBackground", dark),
        "--vs-list-hover-bg": raw("list.hoverBackground") || (dark ? "#2a2d2e" : "#e8e8e8"),
        "--vs-section-bg": raw("sideBarSectionHeader.background") || themeColor(c, "sideBar.background", dark) || (dark ? "#181818" : "#f8f8f8"),
        "--vs-section-fg": raw("sideBarSectionHeader.foreground") || raw("sideBarTitle.foreground") || themeColor(c, "foreground", dark),
        "--vs-section-border": raw("sideBarSectionHeader.border") || (dark ? "#2b2b2b" : "#e5e5e5"),
        "--vs-indent-guide": raw("tree.indentGuidesStroke") || (dark ? "#585858" : "#a9a9a9"),
        "--vs-input-bg": themeColor(c, "input.background", dark),
        "--vs-input-fg": raw("input.foreground") || themeColor(c, "foreground", dark),
        "--vs-input-border": themeColor(c, "input.border", dark) || (dark ? "#3c3c3c" : "#cecece"),
        "--vs-button-bg": themeColor(c, "button.background", dark),
        "--vs-button-fg": raw("button.foreground") || "#ffffff",
        "--vs-button-hover-bg": raw("button.hoverBackground") || themeColor(c, "button.background", dark),
        "--vs-button2-bg": raw("button.secondaryBackground") || (dark ? "#313131" : "#e5e5e5"),
        "--vs-button2-fg": raw("button.secondaryForeground") || themeColor(c, "foreground", dark),
        "--vs-badge-bg": raw("badge.background") || raw("activityBarBadge.background") || (dark ? "#616161" : "#cccccc"),
        "--vs-badge-fg": raw("badge.foreground") || raw("activityBarBadge.foreground") || (dark ? "#f8f8f8" : "#3b3b3b"),
        "--vs-widget-bg": themeColor(c, "editorWidget.background", dark),
        "--vs-widget-border": themeColor(c, "editorWidget.border", dark) || (dark ? "#454545" : "#c8c8c8"),
        "--vs-widget-shadow": raw("widget.shadow") || (dark ? "rgba(0,0,0,.36)" : "rgba(0,0,0,.16)"),
        "--vs-breadcrumb-fg": raw("breadcrumb.foreground") || themeColor(c, "descriptionForeground", dark),
        "--vs-breadcrumb-focus-fg": raw("breadcrumb.focusForeground") || themeColor(c, "foreground", dark),
        "--vs-breadcrumb-bg": raw("breadcrumb.background") || themeColor(c, "editor.background", dark),
        "--vs-panel-border": themeColor(c, "panel.border", dark),
        "--vs-link": raw("textLink.foreground") || (dark ? "#4daafc" : "#005fb8"),
        "--vs-git-added": raw("gitDecoration.addedResourceForeground") || (dark ? "#81b88b" : "#587c0c"),
        "--vs-git-modified": raw("gitDecoration.modifiedResourceForeground") || (dark ? "#e2c08d" : "#895503"),
        "--vs-git-deleted": raw("gitDecoration.deletedResourceForeground") || (dark ? "#c74e39" : "#ad0707"),
        "--vs-git-untracked": raw("gitDecoration.untrackedResourceForeground") || (dark ? "#73c991" : "#007100"),
        "--vs-git-conflict": raw("gitDecoration.conflictingResourceForeground") || (dark ? "#e4676b" : "#ad0707")
      };
      for (const [k, v] of Object.entries(named)) setVar(k, v);
      return;
    }

    // scrapbook workbench painted with a palette: a Mochi theme's own, or one made from VS Code colors
    const pal = mochi && mochi.vars && Object.keys(mochi.vars).length ? mochi.vars : paletteFromVsColors(c, dark);
    for (const [k, v] of Object.entries(pal)) setVar(k, v);
    const base = Y2K_PASTEL_THEME.mochi.vars || {};
    const pairs = Object.keys(base).filter((k) => /^#/.test(base[k]) && /^#/.test(pal[k] || "")).map((k) => [base[k], pal[k]]);
    const anchors = makeAnchors(pairs, dark);
    for (const v of vars) {
      if (!v.startsWith("mc-")) continue;
      const out = remapColor("#" + v.slice(3), anchors, dark);
      if (out) setVar("--" + v, out);
    }
  }

  /** a scrapbook palette for a plain VS Code theme shown with the Y2K panel style */
  function paletteFromVsColors(c, dark) {
    const bg = themeColor(c, "editor.background", dark);
    const side = themeColor(c, "sideBar.background", dark) || bg;
    const fg = themeColor(c, "foreground", dark);
    const accent = c["focusBorder"] || c["activityBar.activeBorder"] || c["button.background"] || (dark ? "#0078d4" : "#005fb8");
    const mixHex = (a, b, t2) => {
      const x = parseColor(a);
      const y = parseColor(b);
      if (!x || !y) return a;
      return rgbHex([x.r * t2 + y.r * (1 - t2), x.g * t2 + y.g * (1 - t2), x.b * t2 + y.b * (1 - t2)].map(Math.round));
    };
    const a7 = (h) => (h && h.length === 9 ? h.slice(0, 7) : h);
    const acc = a7(accent);
    return {
      "--ink": a7(fg), "--ink-soft": mixHex(a7(fg), a7(side), 0.65), "--white": a7(side),
      "--pink-100": mixHex(acc, a7(side), 0.12), "--pink-200": mixHex(acc, a7(side), 0.3), "--pink-300": mixHex(acc, a7(side), 0.5),
      "--blue-100": mixHex(acc, a7(bg), 0.1), "--blue-200": mixHex(acc, a7(bg), 0.25), "--blue-300": mixHex(acc, a7(bg), 0.45),
      "--lavender-100": a7(side), "--lavender-200": mixHex(a7(fg), a7(side), 0.12), "--cream-100": a7(bg),
      "--yellow-100": mixHex(acc, a7(bg), 0.15), "--yellow-200": mixHex(acc, a7(bg), 0.32),
      "--mint-100": mixHex(acc, a7(bg), 0.08), "--mint-200": mixHex(acc, a7(bg), 0.2),
      "--mochi-page-1": a7(bg), "--mochi-page-2": a7(side), "--mochi-page-3": a7(bg),
      "--mochi-titlebar-1": a7(c["titleBar.activeBackground"] || side), "--mochi-titlebar-2": a7(c["titleBar.activeBackground"] || side), "--mochi-titlebar-3": a7(c["titleBar.activeBackground"] || side)
    };
  }

  /** a saved theme id from an older build -> today's id */
  function migrateThemeId(id) {
    return LEGACY_THEME_IDS[id] || id;
  }

  exports.Y2K_PASTEL_THEME = Y2K_PASTEL_THEME;
  exports.highlightCodeToHtml = highlightCodeToHtml;
  exports.applyThemeToDocument = applyThemeToDocument;
  exports.migrateThemeId = migrateThemeId;
  exports.DEFAULT_THEME_ID = DEFAULT_THEME_ID;
  exports.remapColor = remapColor;
});
