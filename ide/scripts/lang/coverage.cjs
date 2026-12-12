/* temporary: how many visible UI strings of the Hermes panel are missing from the packs */
const fs = require("fs");
const path = require("path");
const IDE = path.resolve(__dirname, "../..");

function packStrings(file) {
  const src = fs.readFileSync(path.join(IDE, "lang", file), "utf8");
  const start = src.indexOf('"strings"');
  const body = src.slice(start);
  const out = new Set();
  const re = /"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(body))) out.add(m[2].replace(/\\n/g, "\n"));
  return out;
}

const en = packStrings("english.js");
console.log("pack entries:", en.size);

const files = process.argv.slice(2);
const cands = new Map();
for (const rel of files) {
  const src = fs.readFileSync(path.join(IDE, rel), "utf8");
  const re = /"((?:[A-Z][A-Za-z0-9 ,.'!?…—/&()-]{3,80}))"/g;
  let x;
  while ((x = re.exec(src))) {
    const t = x[1].trim();
    if (!t || /\\n|https?:|\{|\$[A-Za-z_]|^\s*$/.test(t)) continue;
    if (!/[a-z]/.test(t)) continue;
    if (/^[A-Z]{2,}$/.test(t)) continue;
    cands.set(t, (cands.get(t) || 0) + 1);
  }
}
const norm = (s) => s.replace(/\s+/g, " ").trim();
const enNorm = new Set([...en].map(norm));
const missing = [...cands.entries()].filter(([t]) => !enNorm.has(norm(t))).sort((a, b) => b[1] - a[1]);
console.log("candidates:", cands.size, "missing:", missing.length);
for (const [t, n] of missing) console.log(String(n).padStart(2), t);
