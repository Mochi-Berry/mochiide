/*
 * archGuard.js — Architecture & OS Normalizer + Proprietary C-ABI Safety Guard
 * Handles x86_64 / amd64 / x64, aarch64 / arm64, riscv64 across VSIX, ZIP & mochi_modules.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";

const ARCH_ALIASES = {
  x64: "x86_64",
  amd64: "x86_64",
  x86_64: "x86_64",
  win64: "x86_64",
  arm64: "aarch64",
  aarch64: "aarch64",
  riscv64: "riscv64",
  ia32: "x86",
  x86: "x86"
};

const OS_ALIASES = {
  win32: "windows",
  windows: "windows",
  win: "windows",
  linux: "linux",
  ubernix: "linux",
  uberrynix: "linux",
  darwin: "darwin",
  macos: "darwin",
  osx: "darwin"
};

export function normalizeArch(rawArch) {
  const clean = String(rawArch || "").trim().toLowerCase();
  return ARCH_ALIASES[clean] || clean || "x86_64";
}

export function normalizeOs(rawOs) {
  const clean = String(rawOs || "").trim().toLowerCase();
  return OS_ALIASES[clean] || clean || "linux";
}

export function detectHostPlatform() {
  const rawPlatform = String(os.platform || "win32").toLowerCase();
  const hostOs = normalizeOs(rawPlatform);

  let rawArch = "";
  try {
    rawArch =
      (typeof std.getenv === "function" &&
        (std.getenv("PROCESSOR_ARCHITEW6432") ||
          std.getenv("PROCESSOR_ARCHITECTURE") ||
          std.getenv("HOSTTYPE") ||
          std.getenv("ARCH"))) ||
      "";
  } catch {
    rawArch = "";
  }

  const hostArch = normalizeArch(rawArch || (hostOs === "windows" ? "x86_64" : "x86_64"));
  return {
    os: hostOs,
    arch: hostArch,
    triple: `${hostOs}-${hostArch}`,
    rawPlatform
  };
}

export function parseTargetLabel(label) {
  const clean = String(label || "").trim().toLowerCase();
  const parts = clean.split(/[-_/]+/).filter(Boolean);
  let targetOs = "";
  let targetArch = "";

  for (const part of parts) {
    if (OS_ALIASES[part]) targetOs = OS_ALIASES[part];
    if (ARCH_ALIASES[part]) targetArch = ARCH_ALIASES[part];
  }
  return {
    raw: label,
    os: targetOs,
    arch: targetArch,
    triple: targetOs && targetArch ? `${targetOs}-${targetArch}` : ""
  };
}

function listDirSafe(dirPath) {
  try {
    const res = os.readdir(dirPath);
    if (Array.isArray(res) && Array.isArray(res[0])) {
      return res[0].filter((n) => n !== "." && n !== "..");
    }
    return Array.isArray(res) ? res.filter((n) => n !== "." && n !== "..") : [];
  } catch {
    return [];
  }
}

function fileExists(path) {
  try {
    const st = os.stat(String(path));
    if (Array.isArray(st)) return st[0] !== null && Number(st[1] || 0) === 0;
    return Boolean(st);
  } catch {
    return false;
  }
}

export function inspectNativeCompatibility(extRoot, manifest = {}) {
  const host = detectHostPlatform();
  const declaredTargets = [];
  const binaryFiles = [];
  let hasNodeAddon = false;
  let hasCSource = false;
  let hasNativeBinary = false;

  // 1. Inspect manifest native declarations (Mochi/hybrid or VS Code targetPlatform)
  const nativeSpec = manifest.native && typeof manifest.native === "object" ? manifest.native : null;
  if (nativeSpec && nativeSpec.targets && typeof nativeSpec.targets === "object") {
    for (const [key, relPath] of Object.entries(nativeSpec.targets)) {
      const parsed = parseTargetLabel(key);
      declaredTargets.push({
        label: key,
        os: parsed.os || host.os,
        arch: parsed.arch || normalizeArch(key),
        path: String(relPath)
      });
    }
  }

  // 2. Scan common native directories (prebuilds/, bin/, native/, lib/, build/Release/)
  const probeDirs = ["prebuilds", "native", "bin", "lib", "build/Release"];
  for (const dir of probeDirs) {
    const fullDir = `${extRoot}/${dir}`;
    if (!fileExists(fullDir)) continue;
    for (const entry of listDirSafe(fullDir)) {
      const lower = entry.toLowerCase();
      if (lower.endsWith(".c") || lower.endsWith(".h")) {
        hasCSource = true;
      } else if (lower.endsWith(".node")) {
        hasNodeAddon = true;
        hasNativeBinary = true;
        binaryFiles.push(`${dir}/${entry}`);
      } else if (lower.endsWith(".dll") || lower.endsWith(".so") || lower.endsWith(".dylib")) {
        hasNativeBinary = true;
        binaryFiles.push(`${dir}/${entry}`);
        const parsed = parseTargetLabel(entry);
        if (parsed.arch) {
          declaredTargets.push({
            label: entry,
            os: parsed.os || host.os,
            arch: parsed.arch,
            path: `${dir}/${entry}`
          });
        }
      } else {
        // Check arch subfolder e.g. prebuilds/win32-x64 or prebuilds/linux-aarch64
        const subDir = `${fullDir}/${entry}`;
        const parsed = parseTargetLabel(entry);
        for (const subFile of listDirSafe(subDir)) {
          const sl = subFile.toLowerCase();
          if (sl.endsWith(".c")) hasCSource = true;
          if (sl.endsWith(".node")) hasNodeAddon = true;
          if (sl.endsWith(".dll") || sl.endsWith(".so") || sl.endsWith(".dylib") || sl.endsWith(".node")) {
            hasNativeBinary = true;
            const rel = `${dir}/${entry}/${subFile}`;
            binaryFiles.push(rel);
            declaredTargets.push({
              label: entry,
              os: parsed.os || host.os,
              arch: parsed.arch || normalizeArch(entry),
              path: rel
            });
          }
        }
      }
    }
  }

  const proprietary =
    String(manifest.license || "").toLowerCase().includes("proprietary") ||
    (hasNativeBinary && !hasCSource);

  // Check if host is supported when binary targets exist
  let compatible = true;
  let reason = "";
  let matchedBinary = null;

  if (declaredTargets.length > 0) {
    matchedBinary = declaredTargets.find(
      (t) => (!t.os || t.os === host.os) && t.arch === host.arch
    );
    if (!matchedBinary && !hasCSource) {
      compatible = false;
      const availableLabels = [...new Set(declaredTargets.map((t) => `${t.os || "?"}-${t.arch}`))].join(", ");
      reason = `Incompatible native arch: ships [${availableLabels}], host is ${host.triple}`;
    }
  }

  if (hasNodeAddon && compatible && !hasCSource && !nativeSpec) {
    reason = "Contains V8 .node binary addon (requires mochi_modules adapter or compatible prebuild).";
  }

  return {
    host,
    hasNativeBinary,
    hasNodeAddon,
    hasCSource,
    proprietary,
    requiresTrust: proprietary || hasNativeBinary || Boolean(nativeSpec),
    compatible,
    reason,
    matchedBinary: matchedBinary ? matchedBinary.path : null,
    declaredTargets,
    binaryFiles: binaryFiles.slice(0, 12)
  };
}
