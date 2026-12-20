/*
 * extensionService.js — Real VSIX / ZIP / Local Extension Registry + Separate Theme Store
 * - Themes live cleanly in .ide/themes/ and are managed ONLY via Settings.
 * - Real Extensions live in .ide/extensions/ (zero pseudo/hardcoded entries),
 *   supporting real disk Uninstall, Enable/Disable, Host Restart, Open VSX version switch & upload.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import {
  detectHostPlatform,
  inspectNativeCompatibility
} from "../ext_host/mochi_modules/resolver/archGuard.js";
import {
  activateExtension,
  deactivateExtension,
  executeExtensionCommand,
  getActiveExtensionHostState
} from "./extensionHost.js";
import { IDE_ROOT, WORKSPACE_ROOT, TOOL, IS_WINDOWS } from "./paths.js";

/* ---- download / unzip helpers that work on a bare Alpine rootfs too ----
 * Windows ships curl.exe and tar.exe (bsdtar, which reads .zip/.vsix). A minimal Linux /
 * Android rootfs may have neither curl nor a zip-capable tar: busybox wget (https through
 * ssl_client) and busybox unzip are always there. */
const toolCache = new Map();
function hasTool(name) {
  if (IS_WINDOWS) return true;
  if (!toolCache.has(name)) {
    let ok = false;
    try { ok = exec(`command -v ${name} >/dev/null 2>&1`, { mergeStderr: true }).ok; } catch { ok = false; }
    if (ok) toolCache.set(name, true); // a missing tool is checked again later (apk add curl)
    return ok;
  }
  return true;
}

/** shell command that fetches url to stdout, or to outFile */
function httpGetCmd(url, { maxTime = 8, connectTimeout = 0, outFile = "" } = {}) {
  if (IS_WINDOWS || hasTool("curl")) {
    const ct = connectTimeout ? `--connect-timeout ${connectTimeout} ` : "";
    const out = outFile ? `-o "${outFile}" ` : "";
    return `${TOOL.curl} -fsSL ${ct}--max-time ${maxTime} ${out}"${url}"`;
  }
  const wget = hasTool("wget") ? "wget" : "busybox wget";
  return `${wget} -q -T ${maxTime} -O "${outFile || "-"}" "${url}"`;
}

/* Open VSX answers its metadata endpoint slowly at times (12 s+ measured from a phone), so
 * short timeouts left the details page empty. Successful answers are cached for 15 minutes. */
const OPEN_VSX_TTL_MS = 15 * 60 * 1000;
const openVsxCache = new Map();
function fetchOpenVsx(url, { maxTime = 30, connectTimeout = 10 } = {}) {
  const hit = openVsxCache.get(url);
  if (hit && Date.now() - hit.at < OPEN_VSX_TTL_MS) return { ok: true, stdout: hit.text };
  const res = exec(httpGetCmd(url, { maxTime, connectTimeout }), { mergeStderr: true });
  if (res.ok && res.stdout) {
    if (openVsxCache.size > 200) openVsxCache.clear();
    openVsxCache.set(url, { at: Date.now(), text: String(res.stdout) });
  }
  return res;
}

/** shell command that extracts a .zip / .vsix archive into destDir */
function unzipCmd(archive, destDir) {
  if (IS_WINDOWS) return `${TOOL.tar} -xf "${archive}" -C "${destDir}"`;
  if (hasTool("unzip")) return `unzip -oq "${archive}" -d "${destDir}"`;
  if (hasTool("bsdtar")) return `bsdtar -xf "${archive}" -C "${destDir}"`;
  return `busybox unzip -oq "${archive}" -d "${destDir}"`;
}

const IDE_DIR = `${IDE_ROOT}/.ide`;
const EXT_STORE_DIR = `${IDE_DIR}/extensions`;
const THEMES_STORE_DIR = `${IDE_DIR}/themes`;
/** themes shipped with the IDE (ide/themes): Mochi themes + VS Code's own built-in themes, read-only */
const BUILTIN_THEMES_DIR = `${IDE_ROOT}/themes`;
const EXT_REGISTRY_FILE = `${IDE_DIR}/extensions.json`;
/** built-in extensions: shipped with the IDE (ide/extensions/default) and the user's own
 *  (.ide/extensions/default). They are never downloaded; Install only switches them on. */
const BUILTIN_EXT_SUBDIR = "default";
const BUILTIN_EXT_DIRS = [`${IDE_ROOT}/extensions/${BUILTIN_EXT_SUBDIR}`, `${EXT_STORE_DIR}/${BUILTIN_EXT_SUBDIR}`];
const DOWNLOAD_TMP_DIR = `${IDE_DIR}/tmp`;
const MOCHI_MODULES_DIR = `${IDE_DIR}/mochi_modules`;
const NODE_MODULES_DIR = `${IDE_DIR}/node_modules`;

const BASE64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = BASE64_ALPHA.indexOf(clean[i]);
    const c2 = BASE64_ALPHA.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === "=" ? -1 : BASE64_ALPHA.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === "=" ? -1 : BASE64_ALPHA.indexOf(clean[i + 3]);
    if (c1 < 0 || c2 < 0) continue;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
  }
  return new Uint8Array(out);
}

/* mbjs std file read/write require a plain ArrayBuffer, not a Uint8Array. */
function arrayBufferOf(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) return view.buffer;
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

function bytesToBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHA[(n >>> 18) & 63];
    out += BASE64_ALPHA[(n >>> 12) & 63];
    out += has1 ? BASE64_ALPHA[(n >>> 6) & 63] : "=";
    out += has2 ? BASE64_ALPHA[n & 63] : "=";
  }
  return out;
}

function fileExists(target) {
  try {
    const st = os.stat(String(target));
    if (Array.isArray(st)) return st[0] !== null && Number(st[1] || 0) === 0;
    return Boolean(st);
  } catch {
    return false;
  }
}

function mkdirp(dirPath) {
  const clean = String(dirPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean || fileExists(clean)) return;
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) {
    mkdirp(clean.slice(0, idx));
  }
  try {
    os.mkdir(clean, 0o755);
  } catch {
    /* ignore */
  }
}

function removeDirRecursive(dirPath, allowedParent) {
  const clean = String(dirPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const cleanParent = String(allowedParent || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean || !clean.startsWith(`${cleanParent}/`) || clean === cleanParent) {
    return false;
  }
  if (!fileExists(clean)) return false;

  const winTarget = clean.replace(/\//g, "\\");
  if (os.platform === "win32") {
    exec(`cmd /c rmdir /s /q "${winTarget}"`, { mergeStderr: true });
  } else {
    exec(`rm -rf "${clean}"`, { mergeStderr: true });
  }
  return !fileExists(clean);
}

function ensureStoreDirs() {
  mkdirp(IDE_DIR);
  mkdirp(EXT_STORE_DIR);
  mkdirp(THEMES_STORE_DIR);
  mkdirp(DOWNLOAD_TMP_DIR);
  mkdirp(MOCHI_MODULES_DIR);
  mkdirp(NODE_MODULES_DIR);
}

function listDirSafe(dirPath) {
  try {
    const res = os.readdir(dirPath);
    const arr = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
    return Array.isArray(arr) ? arr.filter((n) => n !== "." && n !== "..") : [];
  } catch {
    return [];
  }
}

function readJsonFile(filePath, fallback) {
  try {
    const raw = std.loadFile(filePath);
    if (!raw) return fallback;
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function stripJsonComments(text) {
  return String(text || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,\s*([}\]])/g, "$1");
}

function readJsoncFile(filePath, fallback) {
  try {
    const raw = std.loadFile(filePath);
    if (!raw) return fallback;
    return JSON.parse(stripJsonComments(String(raw)));
  } catch {
    return readJsonFile(filePath, fallback);
  }
}

function writeJsonFile(filePath, data) {
  ensureStoreDirs();
  const f = std.open(filePath, "w");
  if (!f) throw new Error(`Unable to write ${filePath}`);
  f.puts(JSON.stringify(data, null, 2));
  f.close();
}

function loadRegistryState() {
  ensureStoreDirs();
  return readJsonFile(EXT_REGISTRY_FILE, { extensions: {} });
}

function saveRegistryState(state) {
  writeJsonFile(EXT_REGISTRY_FILE, state);
}

function resolveThemeIncludePath(currentThemeFile, includeRel) {
  const cleanFile = String(currentThemeFile).replace(/\\/g, "/");
  const dir = cleanFile.slice(0, cleanFile.lastIndexOf("/"));
  const cleanRel = String(includeRel || "").replace(/\\/g, "/").replace(/^\.\//, "");
  return `${dir}/${cleanRel}`;
}

function mergeVsCodeThemeChain(themeFilePath, visited = new Set()) {
  const cleanPath = String(themeFilePath || "").replace(/\\/g, "/");
  if (!cleanPath || visited.has(cleanPath) || !fileExists(cleanPath)) {
    return { colors: {}, tokenColors: [], semanticTokenColors: {}, semanticHighlighting: true };
  }
  visited.add(cleanPath);
  const raw = /\.tmTheme$/i.test(cleanPath) ? readTmTheme(cleanPath) : readJsoncFile(cleanPath, {});
  let base = { colors: {}, tokenColors: [], semanticTokenColors: {}, semanticHighlighting: false };
  if (raw && typeof raw.include === "string" && raw.include.trim()) {
    base = mergeVsCodeThemeChain(resolveThemeIncludePath(cleanPath, raw.include), visited);
  }

  return {
    name: raw.name || base.name || "",
    type: raw.type || base.type || "",
    mochi: raw.mochi || base.mochi || null,
    colors: { ...(base.colors || {}), ...(raw.colors || {}) },
    tokenColors: [...(base.tokenColors || []), ...(Array.isArray(raw.tokenColors) ? raw.tokenColors : [])],
    semanticTokenColors: { ...(base.semanticTokenColors || {}), ...(raw.semanticTokenColors || {}) },
    semanticHighlighting:
      raw.semanticHighlighting !== undefined ? Boolean(raw.semanticHighlighting) : base.semanticHighlighting
  };
}

/* ---- TextMate .tmTheme (XML plist) -> VS Code theme JSON ---- */
function parsePlistValue(xml, pos) {
  const tag = /<(dict|array|string|integer|real|true|false)\s*(\/?)>/g;
  tag.lastIndex = pos;
  const m = tag.exec(xml);
  if (!m) return [null, xml.length];
  const name = m[1];
  let at = tag.lastIndex;
  if (name === "true" || name === "false") return [name === "true", at];
  if (m[2] === "/") return [name === "dict" ? {} : name === "array" ? [] : "", at];
  if (name === "string" || name === "integer" || name === "real") {
    const end = xml.indexOf(`</${name}>`, at);
    const text = xml.slice(at, end).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
    return [name === "string" ? text : Number(text), end + name.length + 3];
  }
  if (name === "array") {
    const out = [];
    for (;;) {
      const close = xml.indexOf("</array>", at);
      const next = xml.slice(at).search(/<(dict|array|string|integer|real|true|false)\b/);
      if (next < 0 || at + next > close) return [out, close + 8];
      const [v, after] = parsePlistValue(xml, at + next);
      out.push(v);
      at = after;
    }
  }
  const out = {};
  for (;;) {
    const close = xml.indexOf("</dict>", at);
    const keyAt = xml.indexOf("<key>", at);
    if (keyAt < 0 || keyAt > close) return [out, close + 7];
    const keyEnd = xml.indexOf("</key>", keyAt);
    const key = xml.slice(keyAt + 5, keyEnd);
    const [v, after] = parsePlistValue(xml, keyEnd + 6);
    out[key] = v;
    at = after;
  }
}

function readTmTheme(filePath) {
  try {
    const xml = String(std.loadFile(filePath) || "").replace(/<!--[\s\S]*?-->/g, "");
    const start = xml.indexOf("<dict>");
    if (start < 0) return {};
    const [plist] = parsePlistValue(xml, start);
    const rules = Array.isArray(plist.settings) ? plist.settings : [];
    const global = (rules.find((r) => r && !r.scope) || {}).settings || {};
    const colors = {};
    const put = (k, v) => { if (v) colors[k] = v; };
    put("editor.background", global.background);
    put("editor.foreground", global.foreground);
    put("editorCursor.foreground", global.caret);
    put("editor.selectionBackground", global.selection);
    put("editor.lineHighlightBackground", global.lineHighlight);
    put("editorWhitespace.foreground", global.invisibles);
    return {
      name: plist.name || "",
      colors,
      tokenColors: rules.filter((r) => r && r.scope && r.settings).map((r) => ({ name: r.name, scope: r.scope, settings: r.settings }))
    };
  } catch {
    return {};
  }
}

/** a few colors that sum a theme up, for the theme picker */
function themeSwatch(colors, mochi) {
  const v = (mochi && mochi.vars) || {};
  return [
    v["--mochi-page-1"] || colors["titleBar.activeBackground"] || colors["activityBar.background"] || "",
    colors["editor.background"] || v["--mochi-editor-bg"] || "",
    v["--pink-300"] || colors["statusBar.background"] || colors["button.background"] || "",
    v["--blue-300"] || colors["activityBar.activeBorder"] || colors["focusBorder"] || colors["tab.activeBorderTop"] || "",
    v["--ink"] || colors["editor.foreground"] || colors["foreground"] || ""
  ];
}

function extractThemesFromContributes(extRoot, manifest, dirName, builtin = false, source = "custom") {
  const themes = [];
  const rawThemes = manifest?.contributes?.themes;
  if (!Array.isArray(rawThemes)) return themes;
  for (const item of rawThemes) {
    if (!item || !item.path) continue;
    const themePath = `${extRoot}/${String(item.path).replace(/^\.\//, "")}`;
    const merged = mergeVsCodeThemeChain(themePath);
    // a theme with a mochi block paints the scrapbook workbench; any other VS Code theme
    // (vs, vs-dark, hc-black, hc-light) gets the VS Code panel style
    const panelStyle = merged.mochi
      ? "y2k-pastel"
      : item.panelStyle || manifest.mbbide?.panelStyle || "vscode-100";
    const uiTheme = item.uiTheme || (merged.type === "light" ? "vs" : merged.type === "hcLight" ? "hc-light" : merged.type === "hc" ? "hc-black" : "vs-dark");
    const category = merged.mochi?.category || item.mochiCategory || manifest.mbbide?.category || source;

    themes.push({
      id: item.id || item.label || "custom-theme",
      extId: manifest.publisher ? `${manifest.publisher}.${manifest.name}` : dirName,
      dirName,
      builtin,
      label: item.label || item.id || merged.name || "Custom Theme",
      uiTheme,
      panelStyle,
      source,
      category,
      description: merged.mochi?.description || "",
      packageName: manifest.displayName || manifest.name || dirName,
      mochi: merged.mochi || null,
      swatch: themeSwatch(merged.colors || {}, merged.mochi),
      colors: merged.colors || {},
      tokenColors: merged.tokenColors || [],
      semanticTokenColors: merged.semanticTokenColors || {},
      semanticHighlighting: merged.semanticHighlighting !== false
    });
  }
  return themes;
}

function locateManifestRoot(baseDir, allowRawThemeFallback = false) {
  const cleanBase = String(baseDir).replace(/\\/g, "/").replace(/\/+$/, "");
  const rootCandidates = [
    { root: `${cleanBase}/extension`, manifest: `${cleanBase}/extension/package.json`, format: "vsix" },
    { root: cleanBase, manifest: `${cleanBase}/package.json`, format: "zip-pkg" },
    { root: cleanBase, manifest: `${cleanBase}/manifest.json`, format: "zip-manifest" },
    { root: cleanBase, manifest: `${cleanBase}/mochi.json`, format: "mochi" },
    { root: cleanBase, manifest: `${cleanBase}/berry.json`, format: "berry" }
  ];

  for (const item of rootCandidates) {
    if (fileExists(item.manifest)) {
      const manifest = readJsonFile(item.manifest, {});
      return {
        extRoot: item.root,
        manifestPath: item.manifest,
        format: item.format,
        manifest
      };
    }
  }

  if (allowRawThemeFallback) {
    const themeJsonFiles = listDirSafe(cleanBase).filter((f) => f.toLowerCase().endsWith(".json"));
    const discoveredThemes = [];
    for (const fileName of themeJsonFiles) {
      const parsed = readJsoncFile(`${cleanBase}/${fileName}`, null);
      if (parsed && (parsed.tokenColors || parsed.colors || parsed.semanticTokenColors)) {
        discoveredThemes.push({
          id: fileName.replace(/\.json$/i, ""),
          label: parsed.name || fileName.replace(/\.json$/i, ""),
          uiTheme: /light/i.test(fileName + (parsed.name || "")) ? "vs" : "vs-dark",
          panelStyle: "vscode-100",
          path: `./${fileName}`
        });
      }
    }
    if (discoveredThemes.length > 0) {
      return {
        extRoot: cleanBase,
        manifestPath: "",
        format: "zip-themes",
        manifest: {
          name: cleanBase.split("/").pop() || "custom-theme",
          publisher: "zip-theme",
          version: "1.0.0",
          mbbide: { panelStyle: "vscode-100" },
          contributes: { themes: discoveredThemes }
        }
      };
    }
  }
  return null;
}

function migrateLegacyThemesOutOfExtensions() {
  ensureStoreDirs();
  for (const dirName of [
    "ms-vscode.theme-dark-modern-2026",
    "ms-vscode.theme-light-modern",
    "sample.hybrid-hello"
  ]) {
    const legacyDir = `${EXT_STORE_DIR}/${dirName}`;
    if (fileExists(legacyDir)) {
      removeDirRecursive(legacyDir, EXT_STORE_DIR);
    }
  }

  // Prune any orphan registry entries without a physical folder in .ide/extensions/
  const reg = loadRegistryState();
  let changed = false;
  for (const [key, meta] of Object.entries(reg.extensions || {})) {
    if (!meta?.dirName || !fileExists(`${EXT_STORE_DIR}/${meta.dirName}`)) {
      delete reg.extensions[key];
      changed = true;
    }
  }
  if (changed) {
    saveRegistryState(reg);
  }
}

function ensureDefaultThemePlugins() {
  ensureStoreDirs();
  migrateLegacyThemesOutOfExtensions();
  // older builds generated stand-ins for VS Code's dark/light modern themes in .ide/themes;
  // the real ones ship in ide/themes now (vscode.theme-defaults)
  for (const dirName of ["ms-vscode.theme-dark-modern-2026", "ms-vscode.theme-light-modern"]) {
    const dir = `${THEMES_STORE_DIR}/${dirName}`;
    if (fileExists(`${dir}/package.json`) && readJsonFile(`${dir}/package.json`, {}).builtin) {
      removeDirRecursive(dir, THEMES_STORE_DIR);
    }
  }
}

let builtinThemesCache = null;

function themesInDir(root, { builtin, source }) {
  const out = [];
  for (const dirName of listDirSafe(root)) {
    const located = locateManifestRoot(`${root}/${dirName}`, !builtin);
    if (!located) continue;
    const src = source || (located.manifest?.publisher === "vscode" ? "vscode-builtin" : located.manifest?.publisher === "mochiberry" ? "mochi" : "custom");
    out.push(...extractThemesFromContributes(located.extRoot, located.manifest, dirName, builtin || Boolean(located.manifest?.builtin), src));
  }
  return out;
}

/** color themes of installed (and enabled) VS Code extensions: a theme .vsix from Open VSX works as-is */
function themesOfInstalledExtensions() {
  const reg = loadRegistryState();
  const out = [];
  for (const dirName of listDirSafe(EXT_STORE_DIR)) {
    const meta = Object.values(reg.extensions || {}).find((e) => e.dirName === dirName) || {};
    if (meta.enabled === false) continue;
    const located = locateManifestRoot(`${EXT_STORE_DIR}/${dirName}`, false);
    if (!located || !Array.isArray(located.manifest?.contributes?.themes)) continue;
    const themes = extractThemesFromContributes(located.extRoot, located.manifest, dirName, false, "extension");
    for (const t of themes) {
      t.extId = meta.id || t.extId;
      t.removable = false; // uninstall it from Extensions
    }
    out.push(...themes);
  }
  return out;
}

const summarizeTheme = (t) => {
  const { colors, tokenColors, semanticTokenColors, ...rest } = t;
  return { ...rest, mochi: t.mochi ? { ...t.mochi, vars: undefined } : null };
};

/** every theme: shipped (Mochi + VS Code built-in), imported (.ide/themes) and from installed extensions */
function collectThemes() {
  ensureDefaultThemePlugins();
  if (!builtinThemesCache) builtinThemesCache = themesInDir(BUILTIN_THEMES_DIR, { builtin: true });
  return [...builtinThemesCache, ...themesInDir(THEMES_STORE_DIR, { builtin: false, source: "custom" }), ...themesOfInstalledExtensions()];
}

/** full theme (colors, tokenColors, mochi vars) by id */
export function getThemeById(id) {
  const want = String(id || "");
  const theme = collectThemes().find((t) => t.id === want || t.label === want);
  if (!theme) throw new Error(`Theme not found: ${want}`);
  return { ok: true, theme };
}

/**
 * Theme list. Summaries by default (no colors: 130+ themes would weigh ~1.5 MB); full=true for
 * everything. The picker loads one full theme with getThemeById when it is applied.
 */
export function listAllThemes({ full = false } = {}) {
  const themes = collectThemes();
  return { ok: true, themesStoreDir: THEMES_STORE_DIR, builtinDir: BUILTIN_THEMES_DIR, themes: full ? themes : themes.map(summarizeTheme) };
}

export function uploadThemeZipPackage({ filename = "custom-theme.zip", base64 = "" }) {
  ensureDefaultThemePlugins();
  const safeName = String(filename || "custom-theme.zip").replace(/[^A-Za-z0-9._-]/g, "_");
  const lower = safeName.toLowerCase();

  if (lower.endsWith(".json")) {
    const bytes = base64ToBytes(base64);
    let rawChars = "";
    for (let i = 0; i < bytes.length; i += 1) rawChars += String.fromCharCode(bytes[i]);
    const jsonText = typeof TextDecoder === "function"
      ? new TextDecoder().decode(bytes)
      : decodeURIComponent(escape(rawChars));
    const parsed = JSON.parse(stripJsonComments(jsonText));
    const slug = safeName.replace(/\.json$/i, "") || `theme-${Date.now()}`;
    const dir = `${THEMES_STORE_DIR}/custom.${slug}`;
    mkdirp(`${dir}/themes`);
    writeJsonFile(`${dir}/package.json`, {
      name: slug,
      displayName: parsed.name || slug,
      publisher: "local-theme",
      version: "1.0.0",
      builtin: false,
      mbbide: { panelStyle: "vscode-100" },
      contributes: {
        themes: [
          {
            id: `custom.${slug}`,
            label: parsed.name || slug,
            uiTheme: /light/i.test(safeName + (parsed.name || "")) ? "vs" : "vs-dark",
            panelStyle: "vscode-100",
            path: `./themes/${safeName}`
          }
        ]
      }
    });
    writeJsonFile(`${dir}/themes/${safeName}`, parsed);
    return listAllThemes();
  }

  const destZip = `${DOWNLOAD_TMP_DIR}/${safeName}`;
  const bytes = base64ToBytes(base64);
  const f = std.open(destZip, "wb");
  if (!f) throw new Error(`Unable to write uploaded zip: ${destZip}`);
  f.write(arrayBufferOf(bytes), 0, bytes.length);
  f.close();

  const baseName = safeName.replace(/\.(vsix|zip)$/i, "") || `theme-${Date.now()}`;
  const destDir = `${THEMES_STORE_DIR}/${baseName}`;
  mkdirp(destDir);
  const out = exec(unzipCmd(destZip, destDir), { mergeStderr: true });
  if (!out.ok) {
    removeDirRecursive(destDir, THEMES_STORE_DIR);
    throw new Error(`Failed to extract theme zip: ${out.stdout}`);
  }
  const located = locateManifestRoot(destDir, true);
  if (!located || !located.manifest?.contributes?.themes?.length) {
    removeDirRecursive(destDir, THEMES_STORE_DIR);
    throw new Error("Uploaded archive does not contain VS Code theme JSON files or contributes.themes.");
  }
  return listAllThemes();
}

export function deleteCustomTheme(dirName) {
  const clean = String(dirName || "").replace(/[^A-Za-z0-9._-]/g, "");
  if (!clean) throw new Error("Theme directory name is required.");
  const targetDir = `${THEMES_STORE_DIR}/${clean}`;
  const located = locateManifestRoot(targetDir, true);
  if (!located || located?.manifest?.builtin) {
    throw new Error("Built-in themes cannot be deleted.");
  }
  removeDirRecursive(targetDir, THEMES_STORE_DIR);
  return listAllThemes();
}

export function exportThemeZipPackage(themeIdOrDir = "") {
  ensureDefaultThemePlugins();
  const want = String(themeIdOrDir || "");
  let root = "";
  let targetDirName = "";
  for (const base of [THEMES_STORE_DIR, BUILTIN_THEMES_DIR]) {
    for (const dirName of listDirSafe(base)) {
      const located = locateManifestRoot(`${base}/${dirName}`, true);
      if (!located) continue;
      const match = (located.manifest?.contributes?.themes || []).some((t) => t.id === want || t.label === want);
      if (dirName === want || match) {
        root = base;
        targetDirName = dirName;
        break;
      }
    }
    if (targetDirName) break;
  }

  // one theme as a VS Code color theme .json (imports back here, works in VS Code): used for
  // themes of installed extensions and where no zip tool exists (Android has no zip)
  const zipTool = IS_WINDOWS ? `${TOOL.tar} -a -cf` : hasTool("zip") ? "zip" : "";
  if (!targetDirName || !zipTool) {
    const { theme } = getThemeById(want || "mochi.y2k-scrapbook-default");
    const json = JSON.stringify(
      { $schema: "vscode://schemas/color-theme", name: theme.label, type: theme.uiTheme === "vs" || theme.uiTheme === "hc-light" ? "light" : "dark", semanticHighlighting: theme.semanticHighlighting, colors: theme.colors, tokenColors: theme.tokenColors, semanticTokenColors: theme.semanticTokenColors, ...(theme.mochi ? { mochi: theme.mochi } : {}) },
      null,
      2
    );
    // UTF-8 bytes without TextEncoder (not every mbjs build has it)
    const utf8 = unescape(encodeURIComponent(json));
    const bytes = new Uint8Array(utf8.length);
    for (let i = 0; i < utf8.length; i += 1) bytes[i] = utf8.charCodeAt(i);
    return {
      ok: true,
      filename: `${String(theme.id).replace(/[^A-Za-z0-9._-]/g, "_")}.json`,
      sizeBytes: bytes.length,
      base64: bytesToBase64(bytes)
    };
  }

  const zipName = `${targetDirName}.zip`;
  const zipPath = `${DOWNLOAD_TMP_DIR}/${zipName}`;
  const cmd = IS_WINDOWS
    ? `${TOOL.tar} -a -cf "${zipPath}" -C "${root}" "${targetDirName}"`
    : `cd "${root}" && rm -f "${zipPath}" && zip -qr "${zipPath}" "${targetDirName}"`;
  const res = exec(cmd, { mergeStderr: true });
  if (!res.ok || !fileExists(zipPath)) {
    throw new Error(`Failed to package .zip: ${res.stdout || "zip error"}`);
  }

  const f = std.open(zipPath, "rb");
  if (!f) throw new Error(`Cannot read exported zip: ${zipPath}`);
  try {
    f.seek(0, std.SEEK_END);
    const size = Number(f.tell());
    f.seek(0, std.SEEK_SET);
    const ab = new ArrayBuffer(size);
    if (size > 0) f.read(ab, 0, size);
    return {
      ok: true,
      filename: zipName,
      sizeBytes: size,
      base64: bytesToBase64(new Uint8Array(ab))
    };
  } finally {
    f.close();
  }
}

function readTextCapped(filePath, maxChars = 24000) {
  try {
    if (!fileExists(filePath)) return "";
    const text = String(std.loadFile(filePath) || "");
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } catch {
    return "";
  }
}

function readIconDataUrl(extRoot, relIconPath) {
  if (!relIconPath) return "";
  const cleanRel = String(relIconPath).replace(/\\/g, "/").replace(/^\.\//, "");
  const fullPath = `${extRoot}/${cleanRel}`;
  if (!fileExists(fullPath)) return "";
  const ext = cleanRel.split(".").pop().toLowerCase();
  const mime =
    ext === "svg" ? "image/svg+xml"
      : ext === "jpg" || ext === "jpeg" ? "image/jpeg"
      : ext === "webp" ? "image/webp"
      : ext === "gif" ? "image/gif"
      : "image/png";
  try {
    const f = std.open(fullPath, "rb");
    if (!f) return "";
    try {
      f.seek(0, std.SEEK_END);
      const size = Number(f.tell());
      f.seek(0, std.SEEK_SET);
      if (!Number.isFinite(size) || size <= 0 || size > 512 * 1024) return "";
      const ab = new ArrayBuffer(size);
      f.read(ab, 0, size);
      return `data:${mime};base64,${bytesToBase64(new Uint8Array(ab))}`;
    } finally {
      f.close();
    }
  } catch {
    return "";
  }
}

/* ---------- extension details like VS Code (More Info, Features, README assets) ---------- */

const asArray = (v) => (Array.isArray(v) ? v : []);

/** "%key%" strings from package.nls.json (VS Code localizes the manifest the same way) */
function localizeManifest(manifest, nls) {
  if (!nls || typeof nls !== "object") return manifest;
  const sub = (v) => {
    if (typeof v === "string") {
      const m = v.match(/^%(.+)%$/);
      if (m && nls[m[1]] !== undefined) {
        const t = nls[m[1]];
        return typeof t === "string" ? t : (t && t.message) || v;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(sub);
    if (v && typeof v === "object") {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = sub(x);
      return o;
    }
    return v;
  };
  return sub(manifest);
}

function cleanRepoUrl(url) {
  return String(url || "")
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "");
}

const textOf = (v) => (typeof v === "string" ? v : (v && (v.value || v.original)) || "");

/** Every contribution point VS Code shows on its Features tab */
export function summarizeContributes(manifest = {}) {
  const c = manifest.contributes || {};
  const commands = asArray(c.commands);
  const languages = asArray(c.languages);
  const grammars = asArray(c.grammars);
  const debuggers = asArray(c.debuggers);
  const settings = [];
  for (const section of Array.isArray(c.configuration) ? c.configuration : c.configuration ? [c.configuration] : []) {
    for (const [key, p] of Object.entries((section && section.properties) || {})) {
      let def = "";
      try { def = p.default === undefined ? "" : JSON.stringify(p.default); } catch { def = ""; }
      settings.push({
        key,
        type: Array.isArray(p.type) ? p.type.join(" | ") : String(p.type || (p.enum ? "enum" : "")),
        default: def.length > 80 ? `${def.slice(0, 80)}…` : def,
        description: textOf(p.markdownDescription || p.description).slice(0, 240)
      });
    }
  }
  const keybindings = asArray(c.keybindings);
  const themes = asArray(c.themes);
  const iconThemes = asArray(c.iconThemes);
  const productIconThemes = asArray(c.productIconThemes);
  const snippets = asArray(c.snippets);
  const views = Object.values(c.views || {}).flat().filter(Boolean);
  const viewsContainers = Object.values(c.viewsContainers || {}).flat().filter(Boolean);
  const taskDefinitions = asArray(c.taskDefinitions);
  return {
    commandsCount: commands.length,
    commands: commands.slice(0, 60).map((x) => ({ command: x.command || "", title: textOf(x.title), category: textOf(x.category) })),
    languagesCount: languages.length,
    languages: languages.slice(0, 30),
    grammarsCount: grammars.length,
    grammars: grammars.slice(0, 30),
    debuggersCount: debuggers.length,
    debuggers: debuggers.slice(0, 8).map((d) => ({ type: d.type || "", label: textOf(d.label) })),
    settingsCount: settings.length,
    settings: settings.slice(0, 120),
    keybindingsCount: keybindings.length,
    keybindings: keybindings.slice(0, 60).map((k) => ({ key: k.key || "", mac: k.mac || "", command: k.command || "", when: k.when || "" })),
    themes: themes.slice(0, 40).map((t) => ({ label: textOf(t.label) || t.id || t.path || "", uiTheme: t.uiTheme || "" })),
    iconThemes: iconThemes.slice(0, 20).map((t) => ({ label: textOf(t.label) || t.id || "" })),
    productIconThemes: productIconThemes.slice(0, 20).map((t) => ({ label: textOf(t.label) || t.id || "" })),
    snippets: snippets.slice(0, 40).map((s) => ({ language: s.language || "", path: s.path || "" })),
    views: views.slice(0, 40).map((v) => ({ id: v.id || "", name: textOf(v.name) || v.id || "" })),
    viewsContainers: viewsContainers.slice(0, 20).map((v) => ({ id: v.id || "", title: textOf(v.title) || v.id || "" })),
    taskDefinitions: taskDefinitions.slice(0, 20).map((t) => ({ type: t.type || "" })),
    activationEvents: asArray(manifest.activationEvents).slice(0, 40)
  };
}

const depId = (d) => (typeof d === "string" ? d : d && (d.namespace || d.publisher) ? `${d.namespace || d.publisher}.${d.extension || d.name}` : "");

/** VS Code's "More Info" / "Resources" panel */
function buildMoreInfo({ meta = {}, manifest = {}, id = "", namespace = "", extName = "", installedAt = "", sizeBytes = 0 }) {
  const repo = cleanRepoUrl(
    (typeof manifest.repository === "string" ? manifest.repository : manifest.repository && manifest.repository.url) || meta.repository || ""
  );
  const bugs = (typeof manifest.bugs === "string" ? manifest.bugs : manifest.bugs && manifest.bugs.url) || meta.bugs || "";
  const ns = namespace || meta.namespace || "";
  const nm = extName || meta.name || "";
  return {
    identifier: id,
    lastUpdated: meta.timestamp || "",
    published: meta.publishedDate || "",
    installedAt,
    sizeBytes,
    homepage: manifest.homepage || meta.homepage || "",
    repository: repo,
    bugs,
    qna: meta.qnaLink || (typeof manifest.qna === "string" ? manifest.qna : ""),
    licenseUrl: (meta.files && meta.files.license) || "",
    marketplaceUrl: ns && nm ? `https://open-vsx.org/extension/${encodeURIComponent(ns)}/${encodeURIComponent(nm)}` : "",
    engine: (manifest.engines && manifest.engines.vscode) || (meta.engines && meta.engines.vscode) || "",
    tags: asArray(meta.tags && meta.tags.length ? meta.tags : manifest.keywords).filter((t) => typeof t === "string" && !t.startsWith("__")).slice(0, 30),
    dependencies: asArray(manifest.extensionDependencies || meta.dependencies).map(depId).filter(Boolean),
    extensionPack: asArray(manifest.extensionPack || meta.bundledExtensions).map(depId).filter(Boolean),
    verified: meta.verified === true,
    publisherName: (meta.publishedBy && (meta.publishedBy.fullName || meta.publishedBy.loginName)) || "",
    reviewCount: Number(meta.reviewCount || 0),
    preRelease: meta.preRelease === true || manifest.preview === true,
    targetPlatform: meta.targetPlatform || "",
    pricing: manifest.pricing || ""
  };
}

/** Local README: relative images (images/demo.gif) become data URLs so they show offline. */
function inlineLocalReadmeImages(markdown, extRoot) {
  let budget = 16;
  const toData = (rel) => {
    const clean = String(rel || "").trim().replace(/^\.\//, "").split(/[?#]/)[0];
    if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith("/") || clean.includes("..") || budget <= 0) return "";
    const url = readIconDataUrl(extRoot, decodeURIComponent(clean));
    if (url) budget -= 1;
    return url;
  };
  return String(markdown || "")
    .replace(/(!\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (m, a, src, b) => {
      const d = toData(src);
      return d ? `${a}${d}${b}` : m;
    })
    .replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi, (m, a, src, b) => {
      const d = toData(src);
      return d ? `${a}${d}${b}` : m;
    });
}

function dirSizeBytes(dir, budget = { n: 4000 }) {
  let total = 0;
  let entries = [];
  try {
    const res = os.readdir(dir);
    entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : [];
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (name === "." || name === ".." || budget.n-- <= 0) continue;
    const full = `${dir}/${name}`;
    try {
      const [st, err] = os.stat(full);
      if (err || !st) continue;
      if ((st.mode & os.S_IFMT) === os.S_IFDIR) total += dirSizeBytes(full, budget);
      else total += Number(st.size || 0);
    } catch {
      /* skip */
    }
  }
  return total;
}

function inspectInstalledExtensionDir(dirName, regMeta = {}, baseDir = EXT_STORE_DIR) {
  const fullDir = `${baseDir}/${dirName}`;
  const located = locateManifestRoot(fullDir, false);
  if (!located) return null;

  const { extRoot, format } = located;
  const manifest = localizeManifest(located.manifest, readJsonFile(`${extRoot}/package.nls.json`, null));
  const publisher = manifest.publisher || regMeta.publisher || "local";
  const name = manifest.name || dirName;
  const id = regMeta.id || `${publisher}.${name}`;
  const entryPoint = manifest.mbjs || manifest.main || manifest.browser || "";
  const native = inspectNativeCompatibility(extRoot, manifest);
  const hasNodeModules = fileExists(`${extRoot}/node_modules`);
  const hasMochiModules = fileExists(`${extRoot}/mochi_modules`);
  const commands = Array.isArray(manifest.contributes?.commands) ? manifest.contributes.commands : [];
  const languages = Array.isArray(manifest.contributes?.languages) ? manifest.contributes.languages : [];
  const grammars = Array.isArray(manifest.contributes?.grammars) ? manifest.contributes.grammars : [];
  const debuggers = Array.isArray(manifest.contributes?.debuggers) ? manifest.contributes.debuggers : [];
  const activationEvents = Array.isArray(manifest.activationEvents) ? manifest.activationEvents : [];
  const hostState = getActiveExtensionHostState(id);
  const iconCandidates = [
    manifest.icon,
    "icon.png",
    "icon.svg",
    "resources/Icon128.png",
    "resources/icon.png",
    "images/icon.png",
    "media/icon.png"
  ].filter(Boolean);
  let iconUrl = "";
  for (const candidate of iconCandidates) {
    iconUrl = readIconDataUrl(extRoot, candidate);
    if (iconUrl) break;
  }
  if (!iconUrl && regMeta.iconUrl) {
    iconUrl = regMeta.iconUrl;
  }
  const readmeMarkdown = inlineLocalReadmeImages(
    readTextCapped(`${extRoot}/README.md`) ||
    readTextCapped(`${extRoot}/readme.md`), extRoot);
  const changelogMarkdown =
    readTextCapped(`${extRoot}/CHANGELOG.md`, 12000) ||
    readTextCapped(`${extRoot}/changelog.md`, 12000);
  const repoUrl = typeof manifest.repository === "string"
    ? manifest.repository
    : (manifest.repository?.url || "");

  return {
    id,
    namespace: regMeta.namespace || publisher,
    extName: regMeta.extName || manifest.name || name,
    dirName,
    extRoot,
    format,
    name: manifest.displayName || manifest.name || id,
    publisher,
    version: manifest.version || "1.0.0",
    license: manifest.license || "",
    repository: repoUrl,
    categories: Array.isArray(manifest.categories) ? manifest.categories : [],
    icon: manifest.iconEmoji || "📦",
    iconUrl,
    downloads: regMeta.downloads || "",
    rating: regMeta.rating || "",
    description: manifest.description || `Loaded (${format}) from ${dirName}`,
    installed: true,
    enabled: regMeta.enabled !== false,
    autoUpdate: Boolean(regMeta.autoUpdate),
    trusted: regMeta.trusted === true || !native.requiresTrust,
    compatible: native.compatible,
    native,
    entryPoint,
    hasNodeModules,
    hasMochiModules,
    activationEvents,
    readmeMarkdown,
    readmeBase: "",
    changelogMarkdown,
    moreInfo: buildMoreInfo({
      meta: regMeta,
      manifest,
      id,
      namespace: regMeta.namespace || publisher,
      extName: regMeta.extName || manifest.name || name,
      installedAt: regMeta.installedAt || ""
    }),
    contributesFull: summarizeContributes(manifest),
    contributes: {
      commandsCount: commands.length,
      commands: commands.slice(0, 20),
      languagesCount: languages.length,
      languages: languages.slice(0, 12),
      grammarsCount: grammars.length,
      grammars: grammars.slice(0, 12),
      debuggersCount: debuggers.length,
      debuggers: debuggers.slice(0, 8)
    },
    hostState,
    tags: [
      format,
      native.host.triple,
      ...(hasNodeModules ? ["node_modules"] : []),
      ...(hasMochiModules ? ["mochi_modules"] : [])
    ]
  };
}

export function listAllExtensions() {
  ensureDefaultThemePlugins();
  const reg = loadRegistryState();
  const installedList = [];

  for (const dirName of listDirSafe(EXT_STORE_DIR)) {
    if (dirName === BUILTIN_EXT_SUBDIR) continue;
    const meta = Object.values(reg.extensions).find((e) => e.dirName === dirName) || reg.extensions[dirName] || {};
    const inspected = inspectInstalledExtensionDir(dirName, meta);
    if (inspected) {
      installedList.push(inspected);
    }
  }

  return {
    host: detectHostPlatform(),
    storeDir: EXT_STORE_DIR,
    extensions: installedList,
    builtin: listBuiltinExtensions(reg)
  };
}

/** Built-in extensions, read from their folders like any installed extension (manifest, README,
 *  CHANGELOG, icon, contributes). reg.builtin[id] = { installed, enabled }. */
export function listBuiltinExtensions(reg = loadRegistryState()) {
  const out = [];
  const seen = new Set();
  const states = (reg && reg.builtin) || {};
  for (const base of BUILTIN_EXT_DIRS) {
    for (const dirName of listDirSafe(base)) {
      let inspected = null;
      try { inspected = inspectInstalledExtensionDir(dirName, {}, base); } catch { inspected = null; }
      if (!inspected || seen.has(inspected.id)) continue;
      seen.add(inspected.id);
      const st = states[inspected.id] || {};
      const installed = st.installed === true;
      out.push({
        ...inspected,
        builtin: true,
        builtinSource: base === BUILTIN_EXT_DIRS[0] ? "ide" : "user",
        format: "built-in",
        installed,
        enabled: installed && st.enabled !== false,
        trusted: true,
        hostState: installed ? inspected.hostState : null,
        moreInfo: {
          ...inspected.moreInfo,
          marketplaceUrl: "",
          installedAt: st.installedAt || "",
          sizeBytes: dirSizeBytes(inspected.extRoot),
          builtinPath: inspected.extRoot
        }
      });
    }
  }
  return out;
}

function findBuiltin(id, reg) {
  return listBuiltinExtensions(reg).find((e) => e.id === id) || null;
}

/** Install / uninstall / enable / disable a built-in extension (files are never touched). */
export function setBuiltinExtensionState({ id, installed, enabled }) {
  ensureStoreDirs();
  const reg = loadRegistryState();
  if (!findBuiltin(id, reg)) throw new Error(`Built-in extension '${id}' not found.`);
  reg.builtin = reg.builtin || {};
  const cur = reg.builtin[id] || {};
  const next = { ...cur };
  if (installed !== undefined) {
    next.installed = Boolean(installed);
    if (next.installed && !cur.installed) { next.installedAt = new Date().toISOString(); next.enabled = true; }
  }
  if (enabled !== undefined) next.enabled = Boolean(enabled);
  if (next.installed === false || next.enabled === false) deactivateExtension(id);
  reg.builtin[id] = next;
  saveRegistryState(reg);
  return listAllExtensions();
}

export function searchOpenVsxMarketplace(query = "", limit = 12) {
  const q = String(query || "").trim();
  const safeLimit = Math.max(1, Math.min(25, Number(limit) || 12));
  const url = `https://open-vsx.org/api/-/search?query=${encodeURIComponent(q)}&size=${safeLimit}`;

  try {
    const res = exec(httpGetCmd(url, { maxTime: 15 }), { mergeStderr: true });
    if (!res.ok || !res.stdout) {
      return { online: false, error: res.stdout || "Open VSX unreachable", results: [] };
    }
    const data = JSON.parse(String(res.stdout));
    const list = Array.isArray(data.extensions) ? data.extensions : [];
    return {
      online: true,
      error: "",
      results: list.map((item) => ({
        id: `${item.namespace}.${item.name}`,
        namespace: item.namespace,
        extName: item.name,
        name: item.displayName || item.name,
        publisher: item.namespace,
        version: item.version || "latest",
        icon: "📦",
        iconUrl: item.files?.icon || "",
        description: item.description || "Open VSX extension package (.vsix)",
        downloads: String(item.downloadCount || 0),
        rating: item.averageRating ? String(Number(item.averageRating).toFixed(1)) : "—",
        downloadUrl: item.files?.download || "",
        format: "vsix",
        fromOpenVsx: true
      }))
    };
  } catch (err) {
    return {
      online: false,
      error: String(err && err.message ? err.message : err),
      results: []
    };
  }
}

export function getExtensionDetails({ id = "", namespace = "", name = "" } = {}) {
  const { extensions, builtin } = listAllExtensions();
  const builtinMatch = builtin.find((e) => e.id === id);
  if (builtinMatch) return { ok: true, details: builtinMatch };
  const localMatch = extensions.find((e) => e.id === id);
  if (localMatch) {
    const moreInfo = { ...(localMatch.moreInfo || {}), sizeBytes: localMatch.extRoot ? dirSizeBytes(localMatch.extRoot) : 0 };
    return { ok: true, details: { ...localMatch, moreInfo } };
  }

  const ns = String(namespace || "").trim();
  const extName = String(name || "").trim();
  if (!ns || !extName) {
    throw new Error("Extension namespace and name are required.");
  }

  const metaUrl = `https://open-vsx.org/api/${encodeURIComponent(ns)}/${encodeURIComponent(extName)}`;
  const metaRes = fetchOpenVsx(metaUrl, { maxTime: 30 });
  if (!metaRes.ok || !metaRes.stdout) {
    throw new Error(`Unable to fetch Open VSX details for ${ns}.${extName}`);
  }
  const meta = JSON.parse(String(metaRes.stdout));

  let readmeMarkdown = "";
  if (meta.files?.readme) {
    const r = fetchOpenVsx(meta.files.readme, { maxTime: 20 });
    if (r.ok && r.stdout) readmeMarkdown = String(r.stdout).slice(0, 60000);
  }
  // relative README links / images resolve against the package's file URL (VS Code does the same)
  const readmeBase = meta.files?.readme ? String(meta.files.readme).replace(/[^/]*$/, "") : "";

  // Features tab before installing: the package.json (and its package.nls.json) from Open VSX
  let manifest = {};
  if (meta.files?.manifest) {
    const m = fetchOpenVsx(meta.files.manifest, { maxTime: 20 });
    if (m.ok && m.stdout) {
      try { manifest = JSON.parse(String(m.stdout)); } catch { manifest = {}; }
    }
    if (JSON.stringify(manifest.contributes || {}).includes("%")) {
      const nlsUrl = String(meta.files.manifest).replace(/[^/]*$/, "package.nls.json");
      const n = fetchOpenVsx(nlsUrl, { maxTime: 15 });
      if (n.ok && n.stdout) {
        try { manifest = localizeManifest(manifest, JSON.parse(String(n.stdout))); } catch { /* keep raw */ }
      }
    }
  }

  let changelogMarkdown = "";
  if (meta.files?.changelog) {
    const c = fetchOpenVsx(meta.files.changelog, { maxTime: 20 });
    if (c.ok && c.stdout) changelogMarkdown = String(c.stdout).slice(0, 12000);
  }

  const versions = meta.allVersions && typeof meta.allVersions === "object"
    ? Object.keys(meta.allVersions).filter((v) => v !== "latest" && v !== "pre-release").slice(0, 40)
    : [];
  const contributesFull = summarizeContributes(manifest);

  return {
    ok: true,
    details: {
      id: `${meta.namespace}.${meta.name}`,
      namespace: meta.namespace,
      extName: meta.name,
      name: meta.displayName || meta.name,
      publisher: meta.namespace,
      version: meta.version || "latest",
      license: meta.license || "",
      repository: meta.repository || "",
      categories: Array.isArray(meta.categories) ? meta.categories : [],
      icon: "📦",
      iconUrl: meta.files?.icon || "",
      description: meta.description || "",
      downloads: String(meta.downloadCount || 0),
      rating: meta.averageRating ? String(Number(meta.averageRating).toFixed(1)) : "—",
      installed: false,
      fromOpenVsx: true,
      format: "vsix",
      versions,
      readmeMarkdown,
      readmeBase,
      changelogMarkdown,
      moreInfo: buildMoreInfo({ meta, manifest, id: `${meta.namespace}.${meta.name}`, namespace: meta.namespace, extName: meta.name }),
      contributesFull,
      contributes: {
        commandsCount: contributesFull.commandsCount,
        commands: contributesFull.commands.slice(0, 20),
        languagesCount: contributesFull.languagesCount,
        languages: contributesFull.languages.slice(0, 12),
        grammarsCount: contributesFull.grammarsCount,
        grammars: contributesFull.grammars.slice(0, 12)
      },
      activationEvents: contributesFull.activationEvents
    }
  };
}

export function getOpenVsxVersions(namespace, name) {
  const ns = String(namespace || "").trim();
  const extName = String(name || "").trim();
  if (!ns || !extName) throw new Error("Namespace and extension name are required.");

  const metaUrl = `https://open-vsx.org/api/${encodeURIComponent(ns)}/${encodeURIComponent(extName)}`;
  const metaRes = fetchOpenVsx(metaUrl, { maxTime: 30 });
  if (!metaRes.ok || !metaRes.stdout) {
    throw new Error(`Unable to fetch versions from Open VSX for ${ns}.${extName}`);
  }
  const meta = JSON.parse(String(metaRes.stdout));
  const allMap = meta.allVersions && typeof meta.allVersions === "object" ? meta.allVersions : {};
  const versions = Object.keys(allMap).filter((v) => v !== "latest").slice(0, 20);
  if (!versions.length && meta.version) versions.push(meta.version);
  return { ok: true, id: `${ns}.${extName}`, current: meta.version || "", versions };
}

function installArchiveRaw({ archivePath, trust = false, overrideMeta = {} }) {
  ensureStoreDirs();
  const cleanArchive = String(archivePath || "").trim().replace(/\\/g, "/");
  if (!cleanArchive || !fileExists(cleanArchive)) {
    throw new Error(`Archive or folder not found: ${cleanArchive}`);
  }

  const baseName = cleanArchive.split("/").pop().replace(/\.(vsix|zip)$/i, "") || `ext-${Date.now()}`;
  const destDir = `${EXT_STORE_DIR}/${baseName}`;
  if (fileExists(destDir)) {
    removeDirRecursive(destDir, EXT_STORE_DIR);
  }
  mkdirp(destDir);

  if (cleanArchive.toLowerCase().endsWith(".vsix") || cleanArchive.toLowerCase().endsWith(".zip")) {
    const out = exec(unzipCmd(cleanArchive, destDir), { mergeStderr: true });
    if (!out.ok) {
      removeDirRecursive(destDir, EXT_STORE_DIR);
      throw new Error(`Failed to extract archive: ${out.stdout}`);
    }
  } else {
    const out = exec(`xcopy "${cleanArchive.replace(/\//g, "\\")}" "${destDir.replace(/\//g, "\\")}" /E /I /Y`, {
      mergeStderr: true
    });
    if (!out.ok) {
      removeDirRecursive(destDir, EXT_STORE_DIR);
      throw new Error(`Failed to copy folder extension: ${out.stdout}`);
    }
  }

  const reg = loadRegistryState();
  const inspected = inspectInstalledExtensionDir(baseName, {
    dirName: baseName,
    trusted: trust,
    ...overrideMeta
  });
  if (!inspected) {
    removeDirRecursive(destDir, EXT_STORE_DIR);
    throw new Error("No package.json / manifest.json / berry.json / mochi.json found inside package.");
  }

  const oldMeta = reg.extensions[inspected.id];
  if (oldMeta?.dirName && oldMeta.dirName !== baseName) {
    deactivateExtension(inspected.id);
    removeDirRecursive(`${EXT_STORE_DIR}/${oldMeta.dirName}`, EXT_STORE_DIR);
  }

  reg.extensions[inspected.id] = {
    id: inspected.id,
    namespace: inspected.namespace,
    extName: inspected.extName,
    dirName: baseName,
    iconUrl: overrideMeta.iconUrl || oldMeta?.iconUrl || inspected.iconUrl || "",
    downloads: overrideMeta.downloads || oldMeta?.downloads || "",
    rating: overrideMeta.rating || oldMeta?.rating || "",
    // marketplace facts for the details "More Info" panel (VS Code keeps the gallery data too)
    timestamp: overrideMeta.timestamp || oldMeta?.timestamp || "",
    verified: overrideMeta.verified === true || oldMeta?.verified === true,
    publishedBy: overrideMeta.publishedBy || oldMeta?.publishedBy || null,
    reviewCount: overrideMeta.reviewCount || oldMeta?.reviewCount || 0,
    tags: overrideMeta.tags || oldMeta?.tags || [],
    files: overrideMeta.files || oldMeta?.files || null,
    installedAt: new Date().toISOString(),
    installed: true,
    enabled: inspected.compatible,
    trusted: inspected.trusted,
    autoUpdate: Boolean(oldMeta?.autoUpdate)
  };
  saveRegistryState(reg);
  return inspected;
}

function extensionIdParts(id) {
  const clean = String(id || "").trim();
  const dot = clean.indexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return null;
  return { namespace: clean.slice(0, dot), name: clean.slice(dot + 1) };
}

function installRelatedExtensions(extension, state) {
  const failures = [];
  const related = [
    ...(extension.moreInfo?.dependencies || []),
    ...(extension.moreInfo?.extensionPack || [])
  ];

  for (const rawId of related) {
    const id = String(rawId || "").trim();
    const parts = extensionIdParts(id);
    if (!parts) {
      if (id) failures.push(`${id}: expected publisher.extension`);
      continue;
    }
    if (state.seen.has(id) || state.installed.has(id)) continue;
    state.seen.add(id);
    try {
      const installed = installOpenVsxPackageRaw(parts);
      state.installed.add(installed.id);
      failures.push(...installRelatedExtensions(installed, state));
    } catch (err) {
      failures.push(`${id}: ${String(err && err.message ? err.message : err)}`);
    }
  }

  return failures;
}

function installRelatedMetadata(extension) {
  const { extensions, builtin } = listAllExtensions();
  const state = {
    seen: new Set([extension.id]),
    installed: new Set([
      ...extensions.filter((item) => item.installed).map((item) => item.id),
      ...builtin.filter((item) => item.installed).map((item) => item.id)
    ])
  };
  return installRelatedExtensions(extension, state);
}

export function installFromArchivePath(options) {
  const installed = installArchiveRaw(options);
  return { ...installed, relatedInstallErrors: installRelatedMetadata(installed) };
}

export function uploadExtensionArchive({ filename = "extension.vsix", base64 = "", trust = false }) {
  ensureStoreDirs();
  const safeName = String(filename || "extension.vsix").replace(/[^A-Za-z0-9._-]/g, "_");
  const destFile = `${DOWNLOAD_TMP_DIR}/${safeName}`;
  const bytes = base64ToBytes(base64);
  const f = std.open(destFile, "wb");
  if (!f) throw new Error(`Unable to write extension archive: ${destFile}`);
  f.write(arrayBufferOf(bytes), 0, bytes.length);
  f.close();
  return installFromArchivePath({ archivePath: destFile, trust });
}

/* ---- Open VSX platform selection ---- */
const OPENVSX_OS_KEYS = {
  win32: "win32",
  windows: "win32",
  cygwin: "win32",
  darwin: "darwin",
  macos: "darwin",
  osx: "darwin",
  linux: "linux",
  ubernix: "linux",
  uberrynix: "linux"
};
const OPENVSX_ARCH_KEYS = {
  x64: "x64",
  x86_64: "x64",
  amd64: "x64",
  win64: "x64",
  arm64: "arm64",
  aarch64: "arm64",
  ia32: "ia32",
  x86: "ia32"
};

/** Open VSX platform key (e.g. "win32-x64") derived from a runtime's platform/arch. */
export function openVsxPlatformKey(rawPlatform, rawArch) {
  const platform = String(rawPlatform || "").trim().toLowerCase();
  const arch = String(rawArch || "").trim().toLowerCase();
  const osKey = OPENVSX_OS_KEYS[platform] || platform;
  const archKey = OPENVSX_ARCH_KEYS[arch] || arch || (osKey === "win32" ? "x64" : "");
  if (!osKey && !archKey) return "";
  return archKey ? `${osKey}-${archKey}` : osKey;
}

/** Pick the host-platform VSIX URL from Open VSX metadata, else the universal fallback. */
export function selectVsixDownload(meta, platformKey) {
  if (!meta || typeof meta !== "object") return null;
  const fallback = typeof meta.files?.download === "string" && meta.files.download.trim() ? meta.files.download.trim() : null;
  const key = typeof platformKey === "string" ? platformKey.trim() : "";
  if (key && meta.downloads && typeof meta.downloads === "object" && !Array.isArray(meta.downloads)) {
    const specific = meta.downloads[key];
    if (typeof specific === "string" && specific.trim() && specific.trim() !== fallback) return specific.trim();
  }
  return fallback;
}
/* ---- end Open VSX platform selection ---- */

function installOpenVsxPackageRaw({ namespace, name, version = "" }) {
  ensureStoreDirs();
  const ns = String(namespace || "").trim();
  const extName = String(name || "").trim();
  const ver = String(version || "").trim();
  if (!ns || !extName) throw new Error("Namespace and extension name are required.");

  const metaUrl = ver
    ? `https://open-vsx.org/api/${encodeURIComponent(ns)}/${encodeURIComponent(extName)}/${encodeURIComponent(ver)}`
    : `https://open-vsx.org/api/${encodeURIComponent(ns)}/${encodeURIComponent(extName)}`;
  const metaRes = fetchOpenVsx(metaUrl, { maxTime: 30 });
  if (!metaRes.ok) {
    throw new Error(`Failed to fetch Open VSX metadata: ${metaRes.stdout}`);
  }
  const meta = JSON.parse(String(metaRes.stdout));
  /* mbjs:os has os.platform but NOT os.arch (undefined here), so reading the arch from
   * os.arch() silently defaulted to x64 on every win32 host — on a Windows ARM64 machine
   * that would fetch the win32-x64 build. detectHostPlatform() reads PROCESSOR_ARCHITECTURE
   * and normalises x86_64 / aarch64 / x86, which openVsxPlatformKey maps to Open VSX keys. */
  let hostArch = "";
  try {
    const host = detectHostPlatform();
    hostArch = host && host.arch ? String(host.arch) : "";
  } catch {
    hostArch = "";
  }
  const downloadUrl = selectVsixDownload(meta, openVsxPlatformKey(os.platform, hostArch));
  if (!downloadUrl) {
    throw new Error("Open VSX metadata did not include a .vsix download URL.");
  }

  const resolvedVer = meta.version || ver || "latest";
  const vsixFile = `${DOWNLOAD_TMP_DIR}/${ns}.${extName}-${resolvedVer}.vsix`;
  const dlRes = exec(httpGetCmd(downloadUrl, { connectTimeout: 15, maxTime: 300, outFile: vsixFile }), { mergeStderr: true });
  if (!dlRes.ok || !fileExists(vsixFile)) {
    throw new Error(`Failed to download .vsix: ${dlRes.stdout}`);
  }

  return installArchiveRaw({
    archivePath: vsixFile,
    trust: false,
    overrideMeta: {
      id: `${ns}.${extName}`,
      namespace: ns,
      extName,
      iconUrl: meta.files?.icon || "",
      downloads: meta.downloadCount ? String(meta.downloadCount) : "",
      rating: meta.averageRating ? String(Number(meta.averageRating).toFixed(1)) : "",
      timestamp: meta.timestamp || "",
      verified: meta.verified === true,
      publishedBy: meta.publishedBy ? { loginName: meta.publishedBy.loginName || "", fullName: meta.publishedBy.fullName || "" } : null,
      reviewCount: Number(meta.reviewCount || 0),
      tags: Array.isArray(meta.tags) ? meta.tags.slice(0, 30) : [],
      files: meta.files && meta.files.license ? { license: meta.files.license } : null
    }
  });
}

export function installFromOpenVsx(options) {
  const installed = installOpenVsxPackageRaw(options);
  return { ...installed, relatedInstallErrors: installRelatedMetadata(installed) };
}

export function toggleExtensionState({ id, enabled, autoUpdate, trusted, installed }) {
  ensureStoreDirs();
  const reg = loadRegistryState();
  if (findBuiltin(id, reg)) return setBuiltinExtensionState({ id, installed, enabled });
  const cur = reg.extensions[id] || {};
  reg.extensions[id] = {
    ...cur,
    id,
    ...(enabled !== undefined ? { enabled: Boolean(enabled) } : {}),
    ...(autoUpdate !== undefined ? { autoUpdate: Boolean(autoUpdate) } : {}),
    ...(trusted !== undefined ? { trusted: Boolean(trusted) } : {})
  };
  if (enabled === false) {
    deactivateExtension(id);
  }
  saveRegistryState(reg);
  return listAllExtensions();
}

export function uninstallExtension(id) {
  deactivateExtension(id);
  const reg = loadRegistryState();
  if (findBuiltin(id, reg)) return setBuiltinExtensionState({ id, installed: false });
  const meta = reg.extensions[id];
  if (meta?.dirName) {
    removeDirRecursive(`${EXT_STORE_DIR}/${meta.dirName}`, EXT_STORE_DIR);
  } else {
    for (const dirName of listDirSafe(EXT_STORE_DIR)) {
      const inspected = inspectInstalledExtensionDir(dirName, {});
      if (inspected && inspected.id === id) {
        removeDirRecursive(`${EXT_STORE_DIR}/${dirName}`, EXT_STORE_DIR);
      }
    }
  }
  delete reg.extensions[id];
  saveRegistryState(reg);
  return listAllExtensions();
}

/* One activation per extension at a time: boot (onStartupFinished), a page reload and
 * onLanguage/onCommand can ask for the same extension while the first is still running,
 * and a second activate would register the same commands twice. */
const activationInFlight = new Map();

export async function activateInstalledExtension(id) {
  const prior = activationInFlight.get(id);
  if (prior) return await prior;
  const run = (async () => {
    const { extensions, builtin } = listAllExtensions();
    const target = extensions.find((e) => e.id === id) || builtin.find((e) => e.id === id && e.installed);
    if (!target) throw new Error(`Extension '${id}' not found on disk.`);
    if (!target.enabled) throw new Error(`Extension '${id}' is disabled.`);
    return await activateExtension(target, WORKSPACE_ROOT);
  })();
  activationInFlight.set(id, run);
  try {
    return await run;
  } finally {
    activationInFlight.delete(id);
  }
}

/* Lazy activation, like VS Code's activation events: onStartupFinished at boot,
 * onLanguage:<id> when a file of that language opens, onCommand before a command runs.
 * Only the events the workbench can observe are dispatched; the rest stay dormant. */
export async function activateExtensionsForEvent(event) {
  const wanted = String(event || "");
  if (!wanted) return [];
  const { extensions, builtin } = listAllExtensions();
  const targets = [...extensions, ...builtin.filter((e) => e.installed)].filter(
    (e) =>
      e.enabled !== false &&
      Array.isArray(e.activationEvents) &&
      e.activationEvents.some((ev) => ev === wanted || ev === "*")
  );
  const activated = [];
  for (const target of targets) {
    if (getActiveExtensionHostState(target.id)) continue;
    try {
      await activateInstalledExtension(target.id);
      activated.push(target.id);
    } catch {
      /* one broken extension must not stop the others from activating */
    }
  }
  return activated;
}

export async function restartInstalledExtension(id) {
  deactivateExtension(id);
  return await activateInstalledExtension(id);
}

export async function invokeInstalledExtensionCommand(id, commandId) {
  // VS Code fires onCommand:<id> before running it; without this the command is
  // "not registered" whenever the extension was not manually activated first.
  if (!getActiveExtensionHostState(id)) {
    try {
      await activateInstalledExtension(id);
    } catch {
      /* let execute fail with the real error */
    }
  }
  return await executeExtensionCommand(id, commandId);
}
