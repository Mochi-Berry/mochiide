/* temporary: visible template strings (attrs + text nodes) of a component vs the EN pack,
   using the same core-splitting as lang/auto.js */
const fs = require("fs");
const path = require("path");
const IDE = path.resolve(__dirname, "../..");
const file = process.argv[2];
const src = fs.readFileSync(path.join(IDE, file), "utf8");
const at = src.indexOf("template:");
const tpl = at >= 0 ? src.slice(at) : src;
const pack = fs.readFileSync(path.join(IDE, "lang/english.js"), "utf8");
const norm = (s) => String(s).replace(/\s+/g, " ").trim();
function splitCore(text) {
  const m = /^([^\p{L}\p{N}]*)([\s\S]*?)([\s(:：…·—-]*)$/u.exec(text);
  return m ? { lead: m[1], core: m[2], tail: m[3] } : { lead: "", core: text, tail: "" };
}
const known = new Set();
const re = /"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
let m;
while ((m = re.exec(pack))) {
  const n = norm(m[2].replace(/\\n/g, "\n"));
  if (!n) continue;
  known.add(n);
  const c = norm(splitCore(n).core);
  if (c) known.add(c);
}
const ok = (t) => known.has(norm(t)) || known.has(norm(splitCore(t).core));
const seen = new Set();
const miss = [];
function check(t, where) {
  t = norm(t);
  if (!t || t.length < 2 || !/[a-z]/.test(t)) return;
  const k = where + "|" + t;
  if (seen.has(k)) return;
  seen.add(k);
  if (!ok(t) && !/\$|\{\{|\(|\?|'/.test(t)) miss.push(`[${where}] ${t}`);
}
for (const a of tpl.matchAll(/(?:title|placeholder|aria-label)="([^"]+)"/g)) check(a[1], "attr");
for (const a of tpl.matchAll(/>([^<>{}]+)</g)) check(a[1], "text");
console.log(miss.join("\n") || "(no missing template strings)");
