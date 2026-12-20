/*
 * paths.js — where the IDE lives, on any host the mbjs server runs on.
 *
 * Nothing here is hard-coded to one machine: every root comes from an env var or
 * from this file's own location, so the same tree runs from E:/mochiide/ide on the
 * Windows dev box, /opt/mochi-ide inside the Android app's Alpine, or any Linux/macOS
 * checkout.
 *
 *   MBBIDE_IDE_ROOT        the ide/ directory           (default: two levels above this file)
 *   MBBIDE_WORKSPACE_ROOT  the folder opened by default (default: parent of the ide/ directory)
 *   MOCHI_SEVM_ROOT        sevm runtime with mochi_modules/ native plugins
 *                          (default: ide/vendor/sevm when it has native plugins for this host,
 *                          else E:/bcf/sevm when present, else ide/vendor/sevm)
 *   MBJS_BIN               the mbjs executable          (default: search below)
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";

export const PLATFORM = String(os.platform || "win32");
export const IS_WINDOWS = PLATFORM === "win32" || PLATFORM === "cygwin";

export function envVar(name, fallback = "") {
  try {
    const v = typeof std.getenv === "function" ? std.getenv(name) : undefined;
    return v === undefined || v === null || v === "" ? fallback : String(v);
  } catch {
    return fallback;
  }
}

const slash = (p) => String(p || "").replace(/\\/g, "/");
const trimEnd = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p);

export function exists(path) {
  try {
    const st = os.stat(String(path));
    return Array.isArray(st) ? Boolean(st[0]) && Number(st[1] || 0) === 0 : Boolean(st);
  } catch {
    return false;
  }
}

export function isDir(path) {
  try {
    const st = os.stat(String(path));
    const info = Array.isArray(st) ? (Number(st[1] || 0) === 0 ? st[0] : null) : st;
    return Boolean(info) && (Number(info.mode) & 0xf000) === 0x4000;
  } catch {
    return false;
  }
}

export function fileUrlToPath(url) {
  let p = slash(String(url || "")).replace(/^file:\/\/\/?/i, "");
  try { p = decodeURIComponent(p); } catch { /* keep raw */ }
  // file:///E:/x -> E:/x on Windows; file:///opt/x -> /opt/x on POSIX
  if (!/^[A-Za-z]:\//.test(p) && !p.startsWith("/")) p = "/" + p;
  return p;
}

function parent(p, levels = 1) {
  let out = trimEnd(slash(p));
  for (let i = 0; i < levels; i += 1) {
    const at = out.lastIndexOf("/");
    if (at <= 0) return at === 0 ? "/" : out;
    out = out.slice(0, at);
    if (/^[A-Za-z]:$/.test(out)) return out + "/";
  }
  return out;
}

/* src/server/paths.js -> ide/ */
const SELF = fileUrlToPath(import.meta.url);
export const IDE_ROOT = trimEnd(slash(envVar("MBBIDE_IDE_ROOT", parent(SELF, 3))));
export const WORKSPACE_ROOT = trimEnd(slash(envVar("MBBIDE_WORKSPACE_ROOT", parent(IDE_ROOT))));
export const VENDOR_SEVM = `${IDE_ROOT}/vendor/sevm`;

/** The native plugin extension of this host. */
// the engine import()s native modules by its native suffix: .dll on Windows, .so on every POSIX
// system (macOS included)
export const NATIVE_EXT = IS_WINDOWS ? ".dll" : ".so";

function hasNativePlugins(root) {
  const dir = `${root}/mochi_modules`;
  if (!isDir(dir)) return false;
  try {
    const [names] = os.readdir(dir);
    return (names || []).some((n) => n.endsWith(NATIVE_EXT) || isDir(`${dir}/${n}/lib`));
  } catch {
    return false;
  }
}

export const SEVM_ROOT = trimEnd(
  slash(
    envVar("MOCHI_SEVM_ROOT", "") ||
      (hasNativePlugins(VENDOR_SEVM) ? VENDOR_SEVM : IS_WINDOWS && isDir("E:/bcf/sevm") ? "E:/bcf/sevm" : VENDOR_SEVM)
  )
);

/** Every place an mbjs binary may live, most specific first. */
export function mbjsCandidates() {
  const exe = IS_WINDOWS ? "mbjs.exe" : "mbjs";
  const list = [envVar("MBJS_BIN", ""), envVar("MOCHIBERRY_BIN", "")];
  if (IS_WINDOWS) {
    list.push(
      "E:/bcf/mochiberry/build_manual/mbjs.exe",
      "E:/bcf/mochiberry/build/mbjs.exe",
      "E:/bcf/mochiberry/dist/mbjs.exe",
      `${IDE_ROOT}/bin/${exe}`
    );
  } else {
    list.push("/usr/bin/mbjs", "/usr/local/bin/mbjs", `${IDE_ROOT}/bin/mbjs`, "/opt/mochiberry/usr/bin/mbjs");
  }
  return list.filter(Boolean).map(slash);
}

/** First match of `name` in the PATH directories, "" when absent. */
export function findOnPath(name) {
  const dirs = envVar("PATH", "").split(IS_WINDOWS ? ";" : ":").filter(Boolean);
  const names = IS_WINDOWS && !/\.\w+$/.test(name) ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const d of dirs) for (const n of names) {
    const p = `${trimEnd(slash(d))}/${n}`;
    if (exists(p)) return p;
  }
  return "";
}

export function resolveMbjs() {
  for (const c of mbjsCandidates()) if (exists(c)) return c;
  return findOnPath(IS_WINDOWS ? "mbjs.exe" : "mbjs") || (IS_WINDOWS ? "mbjs.exe" : "mbjs");
}

/** Locate a program on PATH (where / command -v), "" when absent. */
export function which(name, execFn) {
  try {
    const res = execFn(IS_WINDOWS ? `where ${name}` : `command -v ${name}`, { mergeStderr: true });
    if (!res || !res.ok) return "";
    const first = String(res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first ? slash(first) : "";
  } catch {
    return "";
  }
}

/** Prefer a Windows system binary over whatever PATH resolves first.
 *
 *  On a machine with Git for Windows installed, `where tar.exe` answers
 *  C:\Program Files\Git\usr\bin\tar.exe — an MSYS build that reads "E:/..." as
 *  `tar cf host:path` and fails with "Cannot connect to E: resolve failed". Every
 *  .vsix install then dies while extracting, even though the archive is fine.
 *  C:\Windows\System32\tar.exe is bsdtar and handles Windows paths correctly.
 *  Same story for curl.exe (Git ships its own). */
function nativeWinTool(exe) {
  const root = envVar("SystemRoot", "C:\\Windows");
  const candidate = slash(`${root}/System32/${exe}`);
  return exists(candidate) ? candidate : exe;
}

/** Bare tool names: curl/tar ship as curl.exe/tar.exe on Windows 10+, plain names elsewhere. */
export const TOOL = IS_WINDOWS
  ? { curl: nativeWinTool("curl.exe"), tar: nativeWinTool("tar.exe") }
  : { curl: "curl", tar: "tar" };

export default {
  PLATFORM, IS_WINDOWS, IDE_ROOT, WORKSPACE_ROOT, SEVM_ROOT, VENDOR_SEVM, NATIVE_EXT, TOOL,
  envVar, exists, isDir, mbjsCandidates, resolveMbjs, which
};
