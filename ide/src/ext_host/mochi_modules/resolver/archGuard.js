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

/* Extensionless native launchers (pyrefly ships `bin/pyrefly`, no suffix) were invisible to
 * the suffix-based scan, so an ELF aarch64 binary on an x86_64 Windows host was reported
 * as `compatible: true` and activation only failed later with a cryptic
 * "Launching server using command ... failed." Read the first bytes instead. */
function sniffBinaryTarget(relPath) {
  let handle = null;
  try {
    handle = std.open(relPath, "rb");
    if (!handle) return null;
    /* Read enough to reach the PE header: e_lfanew (offset 0x3C) points at the "PE\0\0"
     * signature, and on real Windows binaries that offset sits well past 64 bytes
     * (notepad.exe: 256, mbjs.exe: 128). A 20-byte sample cannot classify a PE at all,
     * so reading only that much is why the PE branch had to guess the architecture. */
    const buffer = new ArrayBuffer(1024);
    const n = handle.read(buffer, 0, 1024);
    if (!n || n < 4) return null;
    const b = new Uint8Array(buffer);
    const u16 = (at) => b[at] | (b[at + 1] << 8);
    const u32 = (at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

    // ELF: 7F 45 4C 46. EI_DATA (byte 5): 1 = little endian, 2 = big endian.
    // e_machine sits at 18 (LE) and is a 16-bit word.
    if (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) {
      const little = b[5] !== 2;
      const machine = little ? u16(18) : (b[18] << 8) | b[19];
      const arch = machine === 0xb7 ? "aarch64" : machine === 0x3e ? "x86_64" : machine === 0x03 ? "x86" : "";
      return arch ? { os: "linux", arch, format: "elf" } : null;
    }

    // PE: "MZ" then the COFF machine word at e_lfanew + 4.
    if (b[0] === 0x4d && b[1] === 0x5a) {
      const peOff = u32(0x3c);
      if (peOff > 0 && peOff + 6 < n && b[peOff] === 0x50 && b[peOff + 1] === 0x45) {
        const machine = u16(peOff + 4);
        const arch =
          machine === 0x8664 ? "x86_64" :
          machine === 0xaa64 ? "aarch64" :
          machine === 0x014c ? "x86" :
          machine === 0x01c4 ? "arm64ec" : "";
        if (arch) return { os: "windows", arch, format: "pe" };
      }
      // A truncated read (or a very large e_lfanew) still proves it is a Windows image.
      return { os: "windows", arch: "x86_64", format: "pe", uncertain: true };
    }

    // Mach-O: thin (FE ED FA CE / CF FA ED FE) or universal (CA FE BA BE).
    const cpuType = (littleEndian) =>
      littleEndian ? u32(4) : ((b[4] << 24) | (b[5] << 16) | (b[6] << 8) | (b[7] >>> 0)) >>> 0;
    const machoArch = (cpu) => (cpu === 0x0100000c ? "aarch64" : cpu === 0x01000007 ? "x86_64" : cpu === 7 ? "x86" : "");
    if (b[0] === 0xcf && b[1] === 0xfa && b[2] === 0xed && b[3] === 0xfe) {
      const arch = machoArch(cpuType(true));
      if (arch) return { os: "darwin", arch, format: "macho" };
    }
    if (b[0] === 0xfe && b[1] === 0xed && b[2] === 0xfa && (b[3] === 0xce || b[3] === 0xcf)) {
      const arch = machoArch(cpuType(false));
      if (arch) return { os: "darwin", arch, format: "macho" };
    }
    if (b[0] === 0xca && b[1] === 0xfe && b[2] === 0xba && b[3] === 0xbe) {
      // fat binary: first slice's cputype, big endian, at offset 8
      const cpu = ((b[8] << 24) | (b[9] << 16) | (b[10] << 8) | b[11]) >>> 0;
      const arch = machoArch(cpu);
      if (arch) return { os: "darwin", arch, format: "macho-universal" };
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      handle?.close();
    } catch {
      /* ignore */
    }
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

  // 2. Scan common native directories. Real packages nest deeper than one level:
  //    shellcheck ships binaries/win32/x64/shellcheck.exe, ruff bundled/libs/bin/ruff.exe.
  //    Walk recursively with a depth cap, and keep the target label of arch-named folders
  //    (prebuilds/win32-x64) as a hint for files that cannot be sniffed.
  const probeDirs = ["prebuilds", "native", "bin", "lib", "build/Release", "binaries", "bundled"];
  const MAX_SCAN_DEPTH = 4;
  const sniffableSuffixes = [".exe", ".bin", ".librct", ".elf", ".out"];
  const scanNativeDir = (relDir, hint, depth) => {
    for (const entry of listDirSafe(`${extRoot}/${relDir}`)) {
      const rel = `${relDir}/${entry}`;
      const lower = entry.toLowerCase();
      if (lower.endsWith(".c") || lower.endsWith(".h")) {
        hasCSource = true;
        continue;
      }
      const parsed = parseTargetLabel(entry);
      const entryHint = parsed.arch ? { label: entry, os: parsed.os || hint.os, arch: parsed.arch } : hint;
      // A directory has entries, a file does not.
      if (listDirSafe(`${extRoot}/${rel}`).length > 0) {
        if (depth < MAX_SCAN_DEPTH) scanNativeDir(rel, entryHint, depth + 1);
        continue;
      }
      if (lower.endsWith(".node")) {
        hasNodeAddon = true;
        hasNativeBinary = true;
        binaryFiles.push(rel);
        if (entryHint.arch) {
          declaredTargets.push({
            label: entryHint.label,
            os: entryHint.os || host.os,
            arch: entryHint.arch,
            path: rel
          });
        }
        continue;
      }
      if (lower.endsWith(".dll") || lower.endsWith(".so") || lower.endsWith(".dylib")) {
        hasNativeBinary = true;
        binaryFiles.push(rel);
        declaredTargets.push({
          label: entryHint.arch ? entryHint.label : entry,
          os: entryHint.os || host.os,
          arch: entryHint.arch || normalizeArch(entry),
          path: rel
        });
        continue;
      }
      // Extensionless launchers (bin/pyrefly) and .exe files. Skip ordinary source and
      // asset files so a bundled tree does not get sniffed file by file.
      const dot = lower.lastIndexOf(".");
      const suffix = dot > 0 ? lower.slice(dot) : "";
      if (suffix && !sniffableSuffixes.includes(suffix)) continue;
      const sniffed = sniffBinaryTarget(`${extRoot}/${rel}`);
      if (!sniffed) continue;
      hasNativeBinary = true;
      binaryFiles.push(rel);
      declaredTargets.push({
        label: entryHint.arch ? entryHint.label : `${sniffed.format}:${entry}`,
        os: entryHint.os || sniffed.os,
        arch: entryHint.arch || sniffed.arch,
        path: rel
      });
    }
  };
  for (const dir of probeDirs) {
    if (fileExists(`${extRoot}/${dir}`)) scanNativeDir(dir, {}, 0);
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
