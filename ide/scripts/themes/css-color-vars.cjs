#!/usr/bin/env node
/*
 * Makes every literal color of the workbench CSS themeable without changing how it looks:
 *   Y2K scrapbook rules      #ffe8a3  ->  var(--mc-ffe8a3, #ffe8a3)
 *   VS Code panel rules      #252526  ->  var(--vc-252526, #252526)   (selectors with theme-vscode)
 * The fallback is the original color, so nothing changes until a theme sets the variable:
 * services/vscodeThemeEngine.js maps each --mc-* from the default Y2K palette to the active
 * Mochi theme's palette and each --vc-* from VS Code's Dark/Light Modern to the active VS Code
 * theme (nearest reference color + the same lightness offset).
 * Re-run after adding CSS: colors already inside var() are left alone.
 *
 *   node ide/scripts/themes/css-color-vars.cjs public/styles/workbench.css public/styles/tokens.css
 */
const fs = require("fs");
const path = require("path");

const files = process.argv.slice(2);
if (!files.length) {
  console.error("usage: css-color-vars.cjs <file.css> ...");
  process.exit(1);
}

const norm = (hex) => {
  let h = hex.slice(1).toLowerCase();
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  return h;
};

/**
 * rgba(r, g, b, a) cannot take a variable color, so a declaration that uses one gets a twin right
 * after it with color-mix(in srgb, var(--mc-rrggbb, #rrggbb) A%, transparent): browsers without
 * color-mix keep the original line, the others follow the theme. Declarations with url() are skipped.
 */
function twinRgba(body) {
  const decls = body.split(";");
  const out = [];
  for (let i = 0; i < decls.length; i += 1) {
    const d = decls[i];
    out.push(d);
    if (!/rgba?\(/.test(d) || /url\(|color-mix/.test(d) || d.indexOf(":") < 0) continue;
    const prop = d.slice(0, d.indexOf(":")).trim();
    const next = decls[i + 1] || "";
    if (next.indexOf(":") > 0 && next.slice(0, next.indexOf(":")).trim() === prop && /color-mix/.test(next)) continue; // already twinned
    const twin = d.replace(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+%?)\s*)?\)/g, (m, r, g, b, al) => {
      const hex = [r, g, b].map((v) => Number(v).toString(16).padStart(2, "0")).join("");
      let pct = 100;
      if (al !== undefined) pct = al.endsWith("%") ? parseFloat(al) : Math.round(parseFloat(al) * 1000) / 10;
      return `color-mix(in srgb, var(--mc-${hex}, #${hex}) ${pct}%, transparent)`;
    });
    if (twin !== d) out.push(twin.replace(/^\s*/, " "));
  }
  return out.join(";");
}

for (const file of files) {
  const full = path.resolve(file);
  const css = fs.readFileSync(full, "utf8");
  let out = "";
  let i = 0;
  let changed = 0;
  // walk rule by rule; comments are copied as they are
  const re = /\/\*[\s\S]*?\*\/|([^{}]*)\{([^{}]*)\}|[{}]/g;
  let m;
  while ((m = re.exec(css))) {
    out += css.slice(i, m.index);
    i = re.lastIndex;
    if (m[0].startsWith("/*") || m[1] === undefined) {
      out += m[0];
      continue;
    }
    const sel = m[1];
    if (/^\s*:root\s*$/.test(sel)) {
      out += m[0]; // the palette variables themselves: themes set these directly
      continue;
    }
    const prefix = /theme-vscode/.test(sel) ? "vc" : "mc";
    // keep var(...) fallbacks and url(...) as they are
    const body = m[2].replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)|url\([^)]*\)|(#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b)/g, (x, hex) => {
      if (!hex) return x;
      changed += 1;
      return `var(--${prefix}-${norm(hex)}, ${hex})`;
    });
    out += `${sel}{${prefix === "mc" ? twinRgba(body) : body}}`;
  }
  out += css.slice(i);
  fs.writeFileSync(full, out);
  console.log(`${file}: ${changed} colors -> variables`);
}
