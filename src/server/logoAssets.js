/*
 * logoAssets.js — Syncs the 6 MochiBerry BundleIDE logo PNGs into workspace assets/logos/
 * and prepares an inline data-URI + ASCII SVG wrapper for browser favicon serving.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { IDE_ROOT, WORKSPACE_ROOT } from "./paths.js";

const BASE64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export const LOGO_FILES = [
  {
    srcName: "Tak berjudul200_20261208115555-aligned-1280x1280.png",
    destName: "mochiide-logo-1.png",
    title: "Logo 1 — Notebook Split & Mascot Badge (Pink)",
    style: "Aligned 1280×1280 icon"
  },
  {
    srcName: "Tak berjudul200_20261208120557-aligned-1280x1280.png",
    destName: "mochiide-logo-2.png",
    title: "Logo 2 — Notebook Split & Mascot Variant",
    style: "Aligned 1280×1280 icon"
  },
  {
    srcName: "Tak berjudul203_20261208122535.png",
    destName: "mochiide-logo-3.png",
    title: "Logo 3 — MochiBerry Art Variant A",
    style: "Square illustration"
  },
  {
    srcName: "Tak berjudul203_20261208122539.png",
    destName: "mochiide-logo-4.png",
    title: "Logo 4 — MochiBerry Art Variant B",
    style: "Square illustration"
  },
  {
    srcName: "Tak berjudul203_20261208122548.png",
    destName: "mochiide-logo-5.png",
    title: "Logo 5 — MochiBerry Art Variant C",
    style: "Square illustration"
  },
  {
    srcName: "Tak berjudul203_20261208122554.png",
    destName: "mochiide-logo-6.png",
    title: "Logo 6 — MochiBerry Art Variant D",
    style: "Square illustration"
  }
];

const DEST_LOGO_DIRS = [
  `${WORKSPACE_ROOT}/assets/logos`,
  `${IDE_ROOT}/public/assets/logos`
];

let cachedFaviconDataUrl = "";
let cachedFaviconSvg = "";

function normalizeSlashes(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

/* mbjs std file read/write require a plain ArrayBuffer, not a Uint8Array. */
function arrayBufferOf(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) return view.buffer;
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

function statSafe(target) {
  try {
    const st = os.stat(normalizeSlashes(target));
    if (Array.isArray(st) && st[0] && Number(st[1] || 0) === 0) return st[0];
    return null;
  } catch {
    return null;
  }
}

function mkdirp(dirPath) {
  const clean = normalizeSlashes(dirPath);
  if (!clean || statSafe(clean)) return;
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) {
    mkdirp(clean.slice(0, idx));
  }
  try {
    os.mkdir(clean, 0o755);
  } catch {
    /* exists */
  }
}

function readBinaryBytes(filePath) {
  const f = std.open(filePath, "rb");
  if (!f) return null;
  try {
    f.seek(0, std.SEEK_END);
    const size = Number(f.tell());
    f.seek(0, std.SEEK_SET);
    if (!Number.isFinite(size) || size <= 0 || size > 10 * 1024 * 1024) return null;
    const ab = new ArrayBuffer(size);
    const read = f.read(ab, 0, size);
    const buf = new Uint8Array(ab);
    return read > 0 ? buf.subarray(0, read) : null;
  } catch {
    return null;
  } finally {
    f.close();
  }
}

function writeBinaryBytes(filePath, bytes) {
  const f = std.open(filePath, "wb");
  if (!f) return false;
  try {
    f.write(arrayBufferOf(bytes), 0, bytes.length);
    return true;
  } catch {
    return false;
  } finally {
    f.close();
  }
}

function bytesToBase64(bytes) {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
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

function sourceDirs() {
  const dirs = [
    "C:/Users/Administrator/OneDrive/Dokumen/WindowsPowerShell",
    "C:/Users/Administrator/OneDrive/Documents/WindowsPowerShell",
    "C:/Users/Administrator/Documents/WindowsPowerShell"
  ];
  try {
    const profile = typeof std.getenv === "function" ? std.getenv("USERPROFILE") : "";
    if (profile) {
      const p = normalizeSlashes(profile);
      dirs.unshift(
        `${p}/OneDrive/Dokumen/WindowsPowerShell`,
        `${p}/OneDrive/Documents/WindowsPowerShell`,
        `${p}/Documents/WindowsPowerShell`
      );
    }
  } catch {
    /* ignore */
  }
  return [...new Set(dirs)];
}

export function syncBrandLogos() {
  for (const dir of DEST_LOGO_DIRS) {
    mkdirp(dir);
  }

  const candidates = sourceDirs();
  let primaryBytes = null;

  for (const item of LOGO_FILES) {
    let bytes = null;
    for (const srcDir of candidates) {
      const srcPath = `${srcDir}/${item.srcName}`;
      if (statSafe(srcPath)) {
        bytes = readBinaryBytes(srcPath);
        if (bytes) break;
      }
    }

    // Fallback to already-synced repo copy if source PowerShell folder isn't present
    if (!bytes) {
      for (const destDir of DEST_LOGO_DIRS) {
        const existingPath = `${destDir}/${item.destName}`;
        if (statSafe(existingPath)) {
          bytes = readBinaryBytes(existingPath);
          if (bytes) break;
        }
      }
    }

    if (!bytes) continue;

    for (const destDir of DEST_LOGO_DIRS) {
      const destPath = `${destDir}/${item.destName}`;
      const curStat = statSafe(destPath);
      if (!curStat || Number(curStat.size || 0) !== bytes.length) {
        writeBinaryBytes(destPath, bytes);
      }
    }

    if (!primaryBytes) {
      primaryBytes = bytes;
    }
  }

  if (primaryBytes) {
    const b64 = bytesToBase64(primaryBytes);
    cachedFaviconDataUrl = `data:image/png;base64,${b64}`;
    cachedFaviconSvg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 1280">` +
      `<image width="1280" height="1280" href="${cachedFaviconDataUrl}"/>` +
      `</svg>`;
  }

  const logoSummary = LOGO_FILES.map((item) => ({
    ...item,
    repoPath: `assets/logos/${item.destName}`,
    publicPath: `/assets/logos/${item.destName}`,
    present: Boolean(statSafe(`${WORKSPACE_ROOT}/assets/logos/${item.destName}`))
  }));
  const presentCount = logoSummary.filter((l) => l.present).length;
  console.log(`[mbbide] Brand logos ready (${presentCount}/${LOGO_FILES.length} in ${WORKSPACE_ROOT}/assets/logos)`);

  return {
    faviconUrl: cachedFaviconDataUrl || "/favicon.svg",
    logos: logoSummary
  };
}

export function getFaviconDataUrl() {
  return cachedFaviconDataUrl || "/favicon.svg";
}

export function getFaviconSvg() {
  if (cachedFaviconSvg) return cachedFaviconSvg;
  try {
    const fallback = std.loadFile(`${IDE_ROOT}/public/favicon.svg`);
    if (fallback) return String(fallback);
  } catch {
    /* ignore */
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="6" y="14" width="52" height="42" rx="10" fill="#a29b58"/><rect x="10" y="18" width="20" height="34" rx="5" fill="#fff3c9"/><rect x="34" y="18" width="20" height="34" rx="5" fill="#fff3c9"/><path d="M32 16C24 4 14 7 18 15c3 4 10 3 14 1zm0 0c8-12 18-9 14-1-3 4-10 3-14 1z" fill="#9dff68"/></svg>';
}
