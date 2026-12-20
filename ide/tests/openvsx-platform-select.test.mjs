/*
 * tests/openvsx-platform-select.test.mjs — Open VSX installs must pick the host-platform
 * VSIX build from meta.downloads instead of always downloading the universal package.
 *
 * The metadata for timonwong.shellcheck carries both:
 *   files.download                -> universal VSIX
 *   downloads["win32-x64"]        -> Windows x64 native VSIX
 * On win32-x64 the old code always fetched files.download, so extensions shipping native
 * binaries got the wrong package. The helpers live in extensionService.js, which imports
 * mbjs:std and cannot be imported under plain Node, so the pure section is extracted.
 *
 *   node tests/openvsx-platform-select.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVICE = path.join(IDE, "src/server/extensionService.js");

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const source = fs.readFileSync(SERVICE, "utf8");
const START = "/* ---- Open VSX platform selection ---- */";
const END = "/* ---- end Open VSX platform selection ---- */";
const start = source.indexOf(START);
const end = source.indexOf(END, start);
if (start < 0 || end < 0) throw new Error("Open VSX platform selection section markers missing");
const section = source.slice(start + START.length, end).replace(/^export /gm, "");
const { openVsxPlatformKey, selectVsixDownload } = new Function(
  `${section}; return { openVsxPlatformKey, selectVsixDownload };`
)();

const UNIVERSAL = "https://open-vsx.org/api/timonwong/shellcheck/0.48.8/file/timonwong.shellcheck-0.48.8.vsix";
const WIN64 = "https://open-vsx.org/api/timonwong/shellcheck/win32-x64/0.48.8/file/timonwong.shellcheck-0.48.8@win32-x64.vsix";
const DARWIN_ARM64 = "https://open-vsx.org/api/timonwong/shellcheck/darwin-arm64/0.48.8/file/timonwong.shellcheck-0.48.8@darwin-arm64.vsix";
const LINUX_X64 = "https://open-vsx.org/api/timonwong/shellcheck/linux-x64/0.48.8/file/timonwong.shellcheck-0.48.8@linux-x64.vsix";

console.log("\n=== host platform key ===");
ok("win32 + x64 -> win32-x64", openVsxPlatformKey("win32", "x64") === "win32-x64", openVsxPlatformKey("win32", "x64"));
ok("win32 + x86_64 -> win32-x64", openVsxPlatformKey("win32", "x86_64") === "win32-x64");
ok("win32 + missing arch falls back to x64", openVsxPlatformKey("win32", "") === "win32-x64", openVsxPlatformKey("win32", ""));
ok("darwin + arm64 -> darwin-arm64", openVsxPlatformKey("darwin", "arm64") === "darwin-arm64");
ok("darwin + aarch64 -> darwin-arm64", openVsxPlatformKey("darwin", "aarch64") === "darwin-arm64");
ok("linux + amd64 -> linux-x64", openVsxPlatformKey("linux", "amd64") === "linux-x64");

console.log("\n=== selectVsixDownload ===");
const meta = {
  files: { download: UNIVERSAL },
  downloads: {
    "win32-x64": WIN64,
    "linux-x64": LINUX_X64,
    "darwin-arm64": DARWIN_ARM64
  }
};
ok("host win32-x64 with matching downloads entry picks it", selectVsixDownload(meta, "win32-x64") === WIN64, String(selectVsixDownload(meta, "win32-x64")));
ok("host darwin-arm64 picks its own entry, not win32", selectVsixDownload(meta, "darwin-arm64") === DARWIN_ARM64);
ok("no host key in downloads falls back to universal", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "darwin-arm64": DARWIN_ARM64 } }, "win32-x64") === UNIVERSAL);
ok("foreign platform only never chosen", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "linux-x64": LINUX_X64 } }, "win32-x64") === UNIVERSAL);
ok("specific version metadata without downloads uses universal", selectVsixDownload({ files: { download: UNIVERSAL } }, "win32-x64") === UNIVERSAL);
ok("downloads entry equal to default still returns universal", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "win32-x64": UNIVERSAL } }, "win32-x64") === UNIVERSAL);
ok("empty downloads string falls back", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "win32-x64": "" } }, "win32-x64") === UNIVERSAL);
ok("non-string downloads value falls back", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "win32-x64": { url: WIN64 } } }, "win32-x64") === UNIVERSAL);
ok("missing downloads and files returns null", selectVsixDownload({}, "win32-x64") === null);
ok("null meta returns null", selectVsixDownload(null, "win32-x64") === null);
ok("missing platform key does not probe another platform", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: { "win32-x64": WIN64 } }, "") === UNIVERSAL);
ok("null meta downloads tolerated", selectVsixDownload({ files: { download: UNIVERSAL }, downloads: null }, "win32-x64") === UNIVERSAL);

console.log("\n=== installOpenVsxPackageRaw wiring ===");
const fnStart = source.indexOf("function installOpenVsxPackageRaw(");
const fnEnd = source.indexOf("\nexport function installFromOpenVsx", fnStart);
const raw = fnStart >= 0 && fnEnd > fnStart ? source.slice(fnStart, fnEnd) : "";
ok("installOpenVsxPackageRaw found", raw.length > 0);
ok("calls selectVsixDownload with the host platform key", /selectVsixDownload\(\s*meta\s*,\s*openVsxPlatformKey\(/.test(raw));
ok("derives host key from os.platform + detected host arch, not process", /openVsxPlatformKey\(os\.platform/.test(raw) && /detectHostPlatform\(\)/.test(raw) && !/process\.(platform|arch)/.test(raw));
// mbjs:os exposes no os.arch (probed: typeof os.arch === "undefined"), so relying on it
// made every win32 host fall back to x64 — an ARM64 Windows box would fetch the x64 build.
// Check executable code only: the explanatory comment in extensionService.js names os.arch.
const rawCode = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
ok("does not rely on os.arch in code (undefined in mbjs)", !/os\.arch/.test(rawCode));
ok("does not read meta.files.download directly anymore", !/meta\.files\?\.download/.test(raw));
ok("keeps the version-specific metadata URL", /const metaUrl = ver\s*\?/.test(raw) && /\/\$\{encodeURIComponent\(ver\)\}/.test(raw));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
