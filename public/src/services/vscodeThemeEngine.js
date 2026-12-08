window.__MBB.define("services/vscodeThemeEngine", (_require, exports) => {
  const Y2K_PASTEL_THEME = {
    id: "y2k-pastel-default",
    label: "Y2K Pastel Scrapbook (Default)",
    uiTheme: "vs",
    panelStyle: "y2k-pastel",
    semanticHighlighting: true,
    colors: {},
    tokenColors: [
      { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#6a8a5e", fontStyle: "italic" } },
      { scope: ["string", "string.quoted", "string.template"], settings: { foreground: "#c2593f" } },
      { scope: ["constant.numeric"], settings: { foreground: "#7c3aed" } },
      { scope: ["constant.language"], settings: { foreground: "#d63384" } },
      { scope: ["keyword", "storage.type", "storage.modifier"], settings: { foreground: "#c0268d" } },
      { scope: ["keyword.control"], settings: { foreground: "#8b5cf6" } },
      { scope: ["entity.name.function", "support.function"], settings: { foreground: "#2563eb" } },
      { scope: ["entity.name.type", "support.type"], settings: { foreground: "#0f766e" } },
      { scope: ["variable"], settings: { foreground: "#462d52" } },
      { scope: ["variable.other.constant"], settings: { foreground: "#1d4ed8" } },
      { scope: ["support.type.property-name.json"], settings: { foreground: "#9333ea" } },
      { scope: ["entity.name.tag"], settings: { foreground: "#be185d" } },
      { scope: ["entity.other.attribute-name"], settings: { foreground: "#2563eb" } },
      { scope: ["meta.preprocessor"], settings: { foreground: "#7e22ce" } }
    ],
    semanticTokenColors: {
      function: "#2563eb",
      type: "#0f766e",
      "variable.readonly": "#1d4ed8",
      property: "#9333ea"
    }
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

  function applyThemeToDocument(theme) {
    const root = document.documentElement;
    if (!theme || theme.id === "y2k-pastel-default") {
      for (const k of CSS_VAR_KEYS) root.style.removeProperty(k);
      document.body.classList.remove("theme-vscode-100", "theme-vscode-dark", "theme-vscode-light");
      return;
    }

    const c = theme.colors || {};
    const setVar = (name, val) => {
      if (val) root.style.setProperty(name, val);
      else root.style.removeProperty(name);
    };

    setVar("--theme-editor-bg", c["editor.background"]);
    setVar("--theme-editor-fg", c["editor.foreground"]);
    setVar("--theme-gutter-bg", c["editorGutter.background"] || c["editor.background"]);
    setVar("--theme-gutter-fg", c["editorLineNumber.foreground"]);
    setVar("--theme-editor-caret", c["editorCursor.foreground"]);
    setVar("--theme-editor-sel", c["editor.selectionBackground"]);
    setVar("--theme-sidebar-bg", c["sideBar.background"]);
    setVar("--theme-sidebar-fg", c["sideBar.foreground"] || c["editor.foreground"]);
    setVar("--theme-sidebar-border", c["sideBar.border"]);
    setVar("--theme-actbar-bg", c["activityBar.background"] || c["sideBar.background"]);
    setVar("--theme-actbar-fg", c["activityBar.foreground"] || c["editor.foreground"]);
    setVar("--theme-actbar-active", c["activityBar.activeBorder"] || c["statusBar.accent"] || "#0078d4");
    setVar("--theme-titlebar-bg", c["titleBar.activeBackground"] || c["sideBar.background"]);
    setVar("--theme-titlebar-fg", c["titleBar.activeForeground"] || c["editor.foreground"]);
    setVar("--theme-tab-active-bg", c["tab.activeBackground"] || c["editor.background"]);
    setVar("--theme-tab-inactive-bg", c["tab.inactiveBackground"] || c["sideBar.background"]);
    setVar("--theme-tab-fg", c["tab.activeForeground"] || c["editor.foreground"]);
    setVar("--theme-tab-border", c["tab.border"] || c["sideBar.border"]);
    setVar("--theme-statusbar-bg", c["statusBar.background"] || c["sideBar.background"]);
    setVar("--theme-statusbar-fg", c["statusBar.foreground"] || c["editor.foreground"]);
    setVar("--theme-statusbar-accent", c["statusBar.accent"] || c["activityBar.activeBorder"] || "#0078d4");
    setVar("--theme-panel-bg", c["panel.background"] || c["sideBar.background"]);
    setVar("--theme-terminal-bg", c["terminal.background"] || c["editor.background"]);
    setVar("--theme-terminal-fg", c["terminal.foreground"] || c["editor.foreground"]);

    const isVs = theme.panelStyle === "vscode-100";
    document.body.classList.toggle("theme-vscode-100", isVs);
    document.body.classList.toggle("theme-vscode-dark", theme.uiTheme === "vs-dark" || theme.uiTheme === "hc-black");
    document.body.classList.toggle("theme-vscode-light", theme.uiTheme === "vs");
  }

  exports.Y2K_PASTEL_THEME = Y2K_PASTEL_THEME;
  exports.highlightCodeToHtml = highlightCodeToHtml;
  exports.applyThemeToDocument = applyThemeToDocument;
});
