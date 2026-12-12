#!/usr/bin/env node
/*
 * Builds ide/themes/mochiberry.mochi-themes — every Mochi IDE theme as a real VS Code theme
 * extension (package.json + contributes.themes + themes/*.json):
 *   - "colors": the VS Code workbench colors (editor, side bar, tabs, status bar, terminal + ANSI,
 *     lists, inputs, buttons ...), so the package also works in VS Code itself
 *   - "tokenColors" / "semanticTokenColors": syntax colors derived from the palette and pushed
 *     until they reach a readable contrast against the editor background (WCAG ratio)
 *   - "mochi": what only Mochi IDE paints — the Y2K scrapbook palette (CSS variables of
 *     public/styles/tokens.css), decorations, featured mascot and shape
 * Source palettes: mochi-palettes.cjs. Run:  node ide/scripts/themes/build-mochi-themes.cjs
 */
const fs = require("fs");
const path = require("path");
const palettes = require("./mochi-palettes.cjs");
const { CATEGORIES } = palettes;

const OUT = path.resolve(__dirname, "../../themes/mochiberry.mochi-themes");
const VERSION = "1.0.0";

/* ---------------- color helpers ---------------- */
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
function hexToRgb(h) {
  let s = h.replace("#", "");
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}
const rgbToHex = (r) => "#" + r.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");
function mix(a, b, t) {
  // t = share of a
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x.map((v, i) => v * t + y[i] * (1 - t)));
}
function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb([h, s, l]) {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
const hsl = (hex) => rgbToHsl(hexToRgb(hex));
const fromHsl = (h, s, l) => rgbToHex(hslToRgb([((h % 1) + 1) % 1, clamp(s), clamp(l)]));
function luminance(hex) {
  const c = hexToRgb(hex).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** move the lightness of fg away from bg until the contrast ratio reaches min */
function readable(fg, bg, min) {
  let [h, s, l] = hsl(fg);
  const darkBg = luminance(bg) < 0.3;
  s = Math.max(s, 0.35);
  for (let i = 0; i < 60 && contrast(fromHsl(h, s, l), bg) < min; i += 1) l = clamp(l + (darkBg ? 0.02 : -0.02));
  return fromHsl(h, s, l);
}
const alpha = (hex, a) => hex + Math.round(clamp(a) * 255).toString(16).padStart(2, "0");
const shiftHue = (hex, deg, sMul = 1, lAdd = 0) => {
  const [h, s, l] = hsl(hex);
  return fromHsl(h + deg / 360, s * sMul, l + lAdd);
};

/* ---------------- the default (identity) Y2K scrapbook — today's look, exactly ---------------- */
const DEFAULT_VARS = {
  "--ink": "#4b3652",
  "--ink-soft": "#7b6285",
  "--pink-100": "#fff2f8",
  "--pink-200": "#ffd9ec",
  "--pink-300": "#ffb8dc",
  "--blue-100": "#eff9ff",
  "--blue-200": "#d4f0ff",
  "--blue-300": "#a8e0ff",
  "--lavender-100": "#f6f1ff",
  "--lavender-200": "#e5d8ff",
  "--cream-100": "#fffdf9",
  "--yellow-100": "#fff8d6",
  "--yellow-200": "#ffefad",
  "--mint-100": "#e6fbf0",
  "--mint-200": "#c7f5dd",
  "--white": "#ffffff",
  "--mochi-page-1": "#ffe2f1",
  "--mochi-page-2": "#efe8ff",
  "--mochi-page-3": "#daf3ff",
  "--mochi-titlebar-1": "#f7d6ff",
  "--mochi-titlebar-2": "#ffe0f0",
  "--mochi-titlebar-3": "#d4f1ff",
  "--mochi-editor-bg": "#fffcfe",
  "--mochi-gutter-bg": "#fcf4fa",
  "--mochi-gutter-fg": "#a88cb5",
  "--mochi-caret": "#ff5ca8",
  "--mochi-code-fg": "#462d52"
};
const DEFAULT_TOKENS = [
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
];
const DEFAULT_SEMANTIC = { function: "#2563eb", type: "#0f766e", "variable.readonly": "#1d4ed8", property: "#9333ea" };

const STYLES = {
  y2k: { main: "2.5px", soft: "2px", hard: "3px 3px 0px", xs: "2px 2px 0px", radius: "12px" },
  brutal: { main: "3.5px", soft: "3px", hard: "5px 5px 0px", xs: "3px 3px 0px", radius: "10px" },
  soft: { main: "1.5px", soft: "1.5px", hard: "0 3px 10px", xs: "0 1px 4px", radius: "16px", blur: true },
  retro: { main: "2px", soft: "2px", hard: "2px 2px 0px", xs: "1px 1px 0px", radius: "3px" },
  neon: { main: "1.5px", soft: "1.5px", hard: "0 0 10px", xs: "0 0 6px", radius: "10px", glow: true },
  flat: { main: "1px", soft: "1px", hard: "0 0 0", xs: "0 0 0", radius: "6px" }
};

/* ---------------- palette -> Mochi CSS variables ---------------- */
function mochiVars(p) {
  const dark = Boolean(p.d);
  const pn = p.pn;
  const t = dark ? { p1: 0.14, p2: 0.3, p3: 0.48, b1: 0.12, b2: 0.28, b3: 0.45, l1: 0.16, l2: 0.36, y1: 0.18, y2: 0.4, m1: 0.16, m2: 0.36 }
    : { p1: 0.16, p2: 0.5, p3: 0.85, b1: 0.18, b2: 0.5, b3: 0.85, l1: 0.3, l2: 0.85, y1: 0.45, y2: 0.95, m1: 0.45, m2: 0.95 };
  const tb = p.tb || [mix(p.c, pn, dark ? 0.35 : 0.55), mix(p.a, pn, dark ? 0.35 : 0.45), mix(p.b, pn, dark ? 0.35 : 0.5)];
  const st = STYLES[p.st || "y2k"];
  const shadowColor = st.glow ? alpha(p.a, 0.65) : st.blur ? alpha(p.k, 0.18) : "var(--ink)";
  return {
    "--ink": p.k,
    "--ink-soft": p.ks || mix(p.k, pn, 0.68),
    "--pink-100": mix(p.a, pn, t.p1),
    "--pink-200": mix(p.a, pn, t.p2),
    "--pink-300": mix(p.a, pn, t.p3),
    "--blue-100": mix(p.b, pn, t.b1),
    "--blue-200": mix(p.b, pn, t.b2),
    "--blue-300": mix(p.b, pn, t.b3),
    "--lavender-100": mix(p.c, pn, t.l1),
    "--lavender-200": mix(p.c, pn, t.l2),
    "--cream-100": p.cr || mix(p.y, pn, dark ? 0.06 : 0.12),
    "--yellow-100": mix(p.y, pn, t.y1),
    "--yellow-200": mix(p.y, pn, t.y2),
    "--mint-100": mix(p.m, pn, t.m1),
    "--mint-200": mix(p.m, pn, t.m2),
    "--white": pn,
    "--mochi-page-1": p.pg[0],
    "--mochi-page-2": p.pg[1],
    "--mochi-page-3": p.pg[2],
    "--mochi-titlebar-1": tb[0],
    "--mochi-titlebar-2": tb[1],
    "--mochi-titlebar-3": tb[2],
    "--mochi-editor-bg": p.e,
    "--mochi-gutter-bg": mix(p.c, p.e, dark ? 0.08 : 0.12),
    "--mochi-gutter-fg": readable(mix(p.k, p.e, 0.5), p.e, 2.6),
    "--mochi-caret": readable(p.a, p.e, 3),
    "--mochi-code-fg": readable(p.k, p.e, p.lowContrast ? 6 : 9),
    "--border-main": `${st.main} solid var(--ink)`,
    "--border-soft": `${st.soft} solid var(--ink)`,
    "--shadow-hard": `${st.hard} ${shadowColor}`,
    "--shadow-xs": `${st.xs} ${shadowColor}`,
    "--mochi-radius": st.radius,
    "--mochi-glow": st.glow ? alpha(p.a, 0.55) : "transparent"
  };
}

/* ---------------- palette -> syntax colors ---------------- */
function syntax(p) {
  const e = p.e;
  const min = p.lowContrast ? 3.2 : 4.6;
  const dark = Boolean(p.d);
  const warm = shiftHue(p.a, 18, 1.1, dark ? 0.05 : -0.05); // strings lean orange/coral
  const s = {
    keyword: readable(p.a, e, min),
    control: readable(p.c, e, min),
    func: readable(p.b, e, min),
    string: readable(warm, e, min),
    number: readable(shiftHue(p.c, -25), e, min),
    type: readable(p.m === p.a ? shiftHue(p.m, 140) : p.m, e, min),
    constant: readable(shiftHue(p.a, -12, 1.1), e, min),
    tag: readable(shiftHue(p.a, -6), e, min),
    attr: readable(shiftHue(p.b, 12), e, min),
    property: readable(shiftHue(p.c, 15), e, min),
    comment: readable(mix(p.k, e, 0.55), e, p.lowContrast ? 2.4 : 3.2),
    variable: readable(p.k, e, p.lowContrast ? 6 : 9),
    ...(p.syn || {})
  };
  const tokenColors = [
    { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: s.comment, fontStyle: "italic" } },
    { scope: ["string", "string.quoted", "string.template", "string.regexp"], settings: { foreground: s.string } },
    { scope: ["constant.numeric", "constant.character"], settings: { foreground: s.number } },
    { scope: ["constant.language", "support.constant"], settings: { foreground: s.constant } },
    { scope: ["keyword", "storage.type", "storage.modifier", "keyword.operator.new"], settings: { foreground: s.keyword } },
    { scope: ["keyword.control", "keyword.operator.expression"], settings: { foreground: s.control } },
    { scope: ["keyword.operator"], settings: { foreground: s.variable } },
    { scope: ["entity.name.function", "support.function", "meta.function-call"], settings: { foreground: s.func } },
    { scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"], settings: { foreground: s.type } },
    { scope: ["variable", "variable.parameter"], settings: { foreground: s.variable } },
    { scope: ["variable.other.constant", "variable.other.enummember"], settings: { foreground: s.constant } },
    { scope: ["variable.other.property", "support.type.property-name", "support.type.property-name.json"], settings: { foreground: s.property } },
    { scope: ["entity.name.tag", "punctuation.definition.tag"], settings: { foreground: s.tag } },
    { scope: ["entity.other.attribute-name"], settings: { foreground: s.attr } },
    { scope: ["meta.preprocessor", "keyword.control.directive", "entity.name.function.preprocessor"], settings: { foreground: s.control } },
    { scope: ["markup.heading", "entity.name.section"], settings: { foreground: s.keyword, fontStyle: "bold" } },
    { scope: ["markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
    { scope: ["markup.inline.raw", "markup.fenced_code"], settings: { foreground: s.string } },
    { scope: ["markup.underline.link"], settings: { foreground: s.func } },
    { scope: ["invalid"], settings: { foreground: readable("#e5484d", e, min) } }
  ];
  const semanticTokenColors = { function: s.func, method: s.func, type: s.type, class: s.type, "variable.readonly": s.constant, property: s.property, parameter: s.variable };
  return { s, tokenColors, semanticTokenColors };
}

/* ---------------- palette -> VS Code workbench colors ---------------- */
function workbench(p, v, s) {
  const dark = Boolean(p.d);
  const e = p.e;
  const fg = v["--mochi-code-fg"];
  const pn = v["--white"];
  const side = v["--lavender-100"];
  const accent = readable(p.a, pn, 3);
  const onAccent = luminance(p.a) > 0.45 ? (dark ? "#14101a" : p.k) : "#ffffff";
  const border = mix(p.k, pn, dark ? 0.3 : 0.35);
  const sel = alpha(p.b, dark ? 0.35 : 0.45);
  const red = readable("#e5484d", e, 3.5);
  const green = readable("#30a46c", e, 3.5);
  const yellow = readable("#f5a524", e, 3);
  const blue = readable("#3b82f6", e, 3.5);
  const magenta = readable("#d946ef", e, 3.5);
  const cyan = readable("#06b6d4", e, 3.5);
  return {
    focusBorder: accent,
    foreground: fg,
    descriptionForeground: v["--ink-soft"],
    errorForeground: red,
    "icon.foreground": fg,
    "selection.background": sel,
    "widget.shadow": alpha(p.k, 0.25),
    "textLink.foreground": s.func,
    "textLink.activeForeground": s.keyword,
    "editor.background": e,
    "editor.foreground": fg,
    "editorLineNumber.foreground": v["--mochi-gutter-fg"],
    "editorLineNumber.activeForeground": fg,
    "editorGutter.background": v["--mochi-gutter-bg"],
    "editorCursor.foreground": v["--mochi-caret"],
    "editor.selectionBackground": sel,
    "editor.inactiveSelectionBackground": alpha(p.b, 0.22),
    "editor.selectionHighlightBackground": alpha(p.c, 0.3),
    "editor.wordHighlightBackground": alpha(p.c, 0.25),
    "editor.findMatchBackground": alpha(p.y, 0.7),
    "editor.findMatchHighlightBackground": alpha(p.y, 0.4),
    "editor.lineHighlightBackground": alpha(p.a, dark ? 0.1 : 0.08),
    "editor.lineHighlightBorder": "#00000000",
    "editorIndentGuide.background1": alpha(p.k, 0.12),
    "editorIndentGuide.activeBackground1": alpha(p.k, 0.32),
    "editorWhitespace.foreground": alpha(p.k, 0.2),
    "editorBracketMatch.background": alpha(p.m, 0.35),
    "editorBracketMatch.border": accent,
    "editorWidget.background": pn,
    "editorWidget.border": border,
    "editorSuggestWidget.background": pn,
    "editorSuggestWidget.selectedBackground": v["--pink-200"],
    "editorHoverWidget.background": pn,
    "editorError.foreground": red,
    "editorWarning.foreground": yellow,
    "editorInfo.foreground": blue,
    "editorGroupHeader.tabsBackground": v["--pink-100"],
    "editorGroup.border": border,
    "tab.activeBackground": e,
    "tab.activeForeground": fg,
    "tab.inactiveBackground": v["--pink-100"],
    "tab.inactiveForeground": v["--ink-soft"],
    "tab.border": border,
    "tab.activeBorderTop": accent,
    "tab.hoverBackground": v["--pink-200"],
    "sideBar.background": side,
    "sideBar.foreground": fg,
    "sideBar.border": border,
    "sideBarTitle.foreground": fg,
    "sideBarSectionHeader.background": v["--lavender-200"],
    "sideBarSectionHeader.foreground": fg,
    "activityBar.background": v["--pink-100"],
    "activityBar.foreground": fg,
    "activityBar.inactiveForeground": v["--ink-soft"],
    "activityBar.activeBorder": accent,
    "activityBar.border": border,
    "activityBarBadge.background": accent,
    "activityBarBadge.foreground": onAccent,
    "titleBar.activeBackground": v["--mochi-titlebar-2"],
    "titleBar.activeForeground": fg,
    "titleBar.inactiveBackground": v["--mochi-titlebar-1"],
    "titleBar.inactiveForeground": v["--ink-soft"],
    "titleBar.border": border,
    "menu.background": pn,
    "menu.foreground": fg,
    "menu.selectionBackground": v["--yellow-200"],
    "menu.selectionForeground": fg,
    "menu.separatorBackground": border,
    "statusBar.background": v["--pink-300"],
    "statusBar.foreground": readable(fg, v["--pink-300"], 4.5),
    "statusBar.border": border,
    "statusBar.noFolderBackground": v["--lavender-200"],
    "statusBar.debuggingBackground": v["--yellow-200"],
    "statusBarItem.remoteBackground": accent,
    "statusBarItem.remoteForeground": onAccent,
    "panel.background": e,
    "panel.border": border,
    "panelTitle.activeForeground": fg,
    "panelTitle.activeBorder": accent,
    "panelTitle.inactiveForeground": v["--ink-soft"],
    "terminal.background": e,
    "terminal.foreground": fg,
    "terminalCursor.foreground": v["--mochi-caret"],
    "terminal.selectionBackground": sel,
    "terminal.ansiBlack": dark ? mix(p.k, e, 0.25) : p.k,
    "terminal.ansiRed": red,
    "terminal.ansiGreen": green,
    "terminal.ansiYellow": yellow,
    "terminal.ansiBlue": blue,
    "terminal.ansiMagenta": magenta,
    "terminal.ansiCyan": cyan,
    "terminal.ansiWhite": dark ? fg : mix(p.k, e, 0.35),
    "terminal.ansiBrightBlack": v["--ink-soft"],
    "terminal.ansiBrightRed": shiftHue(red, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightGreen": shiftHue(green, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightYellow": shiftHue(yellow, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightBlue": shiftHue(blue, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightMagenta": shiftHue(magenta, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightCyan": shiftHue(cyan, 0, 1, dark ? 0.1 : -0.06),
    "terminal.ansiBrightWhite": dark ? "#ffffff" : p.k,
    "list.activeSelectionBackground": v["--yellow-200"],
    "list.activeSelectionForeground": readable(fg, v["--yellow-200"], 4.5),
    "list.inactiveSelectionBackground": v["--yellow-100"],
    "list.hoverBackground": v["--pink-100"],
    "list.focusOutline": accent,
    "list.highlightForeground": accent,
    "tree.indentGuidesStroke": alpha(p.k, 0.25),
    "input.background": pn,
    "input.foreground": fg,
    "input.border": border,
    "input.placeholderForeground": v["--ink-soft"],
    "inputOption.activeBorder": accent,
    "dropdown.background": pn,
    "dropdown.foreground": fg,
    "dropdown.border": border,
    "button.background": v["--pink-300"],
    "button.foreground": readable(fg, v["--pink-300"], 4.5),
    "button.hoverBackground": v["--pink-200"],
    "button.secondaryBackground": v["--blue-200"],
    "button.secondaryForeground": readable(fg, v["--blue-200"], 4.5),
    "badge.background": accent,
    "badge.foreground": onAccent,
    "progressBar.background": accent,
    "scrollbarSlider.background": alpha(p.k, 0.18),
    "scrollbarSlider.hoverBackground": alpha(p.k, 0.3),
    "scrollbarSlider.activeBackground": alpha(p.k, 0.42),
    "notifications.background": pn,
    "notifications.foreground": fg,
    "notifications.border": border,
    "quickInput.background": pn,
    "quickInput.foreground": fg,
    "quickInputList.focusBackground": v["--yellow-200"],
    "gitDecoration.modifiedResourceForeground": yellow,
    "gitDecoration.addedResourceForeground": green,
    "gitDecoration.deletedResourceForeground": red,
    "gitDecoration.untrackedResourceForeground": green,
    "diffEditor.insertedTextBackground": alpha(green, 0.18),
    "diffEditor.removedTextBackground": alpha(red, 0.18),
    "breadcrumb.foreground": v["--ink-soft"],
    "breadcrumb.focusForeground": fg,
    "peekView.border": accent,
    "peekViewEditor.background": e,
    "peekViewResult.background": side
  };
}

/* ---------------- build ---------------- */
const slug = (s) => s.toLowerCase().replace(/[()']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const catName = Object.fromEntries(CATEGORIES);

fs.rmSync(path.join(OUT, "themes"), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "themes"), { recursive: true });

const contributed = [];
const report = [];
/* every Y2K Scrapbook theme also comes as a "(with only emoji)" variant: its toolbars show the
 * sticker emoji alone, the text moves into the tooltip / alt text (mochi.toolbar = "emoji-only") */
const allPalettes = [];
for (const p of palettes) {
  allPalettes.push(p);
  if (p.cat === "y2k") {
    allPalettes.push({ ...p, id: (p.id || slug(p.label)) + "-emoji-only", label: p.label + " (with only emoji)", toolbar: "emoji-only" });
  }
}
for (const p of allPalettes) {
  const id = `mochi.${p.id || slug(p.label)}`;
  const file = `${p.id || slug(p.label)}.json`;
  let vars;
  let tokenColors;
  let semanticTokenColors;
  let colors;
  let dark = Boolean(p.d);
  if (p.identity) {
    // today's Y2K scrapbook: the CSS defaults are the theme
    vars = { ...DEFAULT_VARS };
    tokenColors = DEFAULT_TOKENS;
    semanticTokenColors = DEFAULT_SEMANTIC;
    const pal = { d: false, pg: [vars["--mochi-page-1"], vars["--mochi-page-2"], vars["--mochi-page-3"]], pn: "#ffffff", a: "#ffb8dc", b: "#a8e0ff", c: "#e5d8ff", y: "#ffefad", m: "#c7f5dd", k: "#4b3652", e: "#fffcfe" };
    const sx = { func: "#2563eb", keyword: "#c0268d" };
    colors = workbench(pal, { ...vars, "--mochi-code-fg": "#462d52" }, sx);
  } else {
    vars = mochiVars(p);
    const syn = syntax(p);
    tokenColors = syn.tokenColors;
    semanticTokenColors = syn.semanticTokenColors;
    colors = workbench(p, vars, syn.s);
    const worst = Math.min(...Object.entries(syn.s).filter(([k]) => k !== "comment").map(([, c]) => contrast(c, p.e)));
    report.push(`${id.padEnd(34)} min syntax contrast ${worst.toFixed(2)}`);
  }
  const theme = {
    $schema: "vscode://schemas/color-theme",
    name: p.label,
    type: dark ? "dark" : "light",
    semanticHighlighting: true,
    colors,
    tokenColors,
    semanticTokenColors,
    mochi: {
      version: 1,
      category: p.cat,
      categoryLabel: catName[p.cat] || p.cat,
      description: p.desc,
      identity: Boolean(p.identity),
      dark,
      style: p.st || "y2k",
      mascot: p.ms || "duo",
      decor: String(p.x || "").split(/\s+/).filter(Boolean),
      toolbar: p.toolbar || "text-icon",
      vars
    }
  };
  fs.writeFileSync(path.join(OUT, "themes", file), JSON.stringify(theme, null, 2) + "\n");
  contributed.push({ id, label: p.label, uiTheme: dark ? "vs-dark" : "vs", path: `./themes/${file}`, panelStyle: "y2k-pastel", mochiCategory: p.cat });
}

const pkg = {
  name: "mochi-themes",
  displayName: "Mochi IDE Themes",
  description: "Mochi Berry, Yolk Mochi, Y2K Scrapbook, Yogurt, Moon Mochi, Chibi, Pastel Dream, Retro, Sid-tan and Berry Garden color themes. Standard VS Code color themes; Mochi IDE also paints its scrapbook workbench from the \"mochi\" block.",
  publisher: "mochiberry",
  version: VERSION,
  engines: { vscode: "^1.60.0" },
  categories: ["Themes"],
  keywords: ["theme", "pastel", "kawaii", "y2k", "mochi"],
  builtin: true,
  mbbide: { panelStyle: "y2k-pastel", categories: CATEGORIES.map(([id, label]) => ({ id, label })) },
  contributes: { themes: contributed }
};
fs.writeFileSync(path.join(OUT, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
fs.writeFileSync(
  path.join(OUT, "README.md"),
  `# Mochi IDE Themes\n\n${contributed.length} color themes in ${CATEGORIES.length} groups, generated by \`ide/scripts/themes/build-mochi-themes.cjs\` from \`mochi-palettes.cjs\`.\n\n` +
    "Every file in `themes/` is a regular VS Code color theme (`colors`, `tokenColors`, `semanticTokenColors`). " +
    "The extra `mochi` block is read only by Mochi IDE: the Y2K scrapbook palette (CSS variables), decorations, the featured mascot and the panel shape.\n\n" +
    "To make your own: copy any theme file, change the colors, zip it with a package.json like this one (or as a single .json) and import it in Settings > Theme Studio — or package it as a .vsix for VS Code.\n\n" +
    CATEGORIES.map(([cid, label]) => `## ${label}\n\n` + palettes.filter((p) => p.cat === cid).map((p) => `- **${p.label}** — ${p.desc}`).join("\n")).join("\n\n") +
    "\n"
);
console.log(`${contributed.length} themes -> ${OUT}`);
console.log(report.sort((a, b) => parseFloat(a.split("contrast ")[1]) - parseFloat(b.split("contrast ")[1])).slice(0, 6).join("\n"));
