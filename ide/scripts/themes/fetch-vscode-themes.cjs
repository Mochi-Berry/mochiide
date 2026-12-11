#!/usr/bin/env node
/*
 * Fetches VS Code's own built-in color themes (MIT, published under the "vscode" namespace on
 * Open VSX) into ide/themes/vscode.<name>/ so Mochi IDE ships them offline:
 *   Dark/Light Modern, Dark+/Light+, Dark/Light High Contrast (theme-defaults), Monokai,
 *   Monokai Dimmed, Solarized Dark/Light, Quiet Light, Tomorrow Night Blue, Abyss, Kimbie Dark, Red.
 * Each folder keeps the extension's package.json, themes/ and license file unchanged, so it is
 * the same package VS Code itself loads.
 *
 *   node ide/scripts/themes/fetch-vscode-themes.cjs [version]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const VERSION = process.argv[2] || "1.95.3";
const NAMES = [
  "theme-defaults",
  "theme-monokai",
  "theme-monokai-dimmed",
  "theme-solarized-dark",
  "theme-solarized-light",
  "theme-quietlight",
  "theme-tomorrow-night-blue",
  "theme-abyss",
  "theme-kimbie-dark",
  "theme-red"
];
const outRoot = path.resolve(__dirname, "../../themes");

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mbb-vscode-themes-"));
  for (const name of NAMES) {
    const url = `https://open-vsx.org/api/vscode/${name}/${VERSION}/file/vscode.${name}-${VERSION}.vsix`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const vsix = path.join(tmp, `${name}.vsix`);
    fs.writeFileSync(vsix, Buffer.from(await res.arrayBuffer()));
    const unpack = path.join(tmp, name);
    fs.mkdirSync(unpack, { recursive: true });
    // Windows: the system bsdtar (reads zip), not a GNU tar from Git Bash on PATH
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "bsdtar";
    execFileSync(tar, ["-xf", vsix, "-C", unpack]);
    const ext = path.join(unpack, "extension");
    const dest = path.join(outRoot, `vscode.${name}`);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    const pkg = JSON.parse(fs.readFileSync(path.join(ext, "package.json"), "utf8"));
    // display strings are %keys% resolved from package.nls.json
    const nlsFile = path.join(ext, "package.nls.json");
    const nls = fs.existsSync(nlsFile) ? JSON.parse(fs.readFileSync(nlsFile, "utf8")) : {};
    const unNls = (v) => (typeof v === "string" ? v.replace(/^%(.+)%$/, (m, k) => (nls[k] !== undefined ? nls[k] : m)) : v);
    pkg.displayName = unNls(pkg.displayName);
    pkg.description = unNls(pkg.description);
    for (const t of pkg.contributes?.themes || []) t.label = unNls(t.label);
    pkg.builtin = true;
    pkg.mbbide = { ...(pkg.mbbide || {}), category: "vscode-builtin", panelStyle: "vscode-100" };
    fs.writeFileSync(path.join(dest, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    fs.cpSync(path.join(ext, "themes"), path.join(dest, "themes"), { recursive: true });
    for (const f of fs.readdirSync(ext)) if (/^licen[sc]e/i.test(f)) fs.copyFileSync(path.join(ext, f), path.join(dest, f));
    console.log(`vscode.${name}: ${(pkg.contributes?.themes || []).map((t) => t.label).join(", ")}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
