import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { IS_WINDOWS, IDE_ROOT } from "./paths.js";

/**
 * Inside the app's Alpine rootfs (Android / proot) projects live on shared storage
 * (/sdcard -> /root/projects). Those files belong to the media uid, not to the (fake-root)
 * server process, so git >= 2.35 refuses every command there with "detected dubious
 * ownership" -- git looked "installed but broken". The rootfs is private to the app, so the
 * check is lifted there, once, in its own system config (/etc/gitconfig). A desktop's
 * own git config is never touched.
 */
let done = false;

export function insideAppRootfs() {
  return !IS_WINDOWS && String(IDE_ROOT || "").startsWith("/opt/mochi-ide");
}

export function ensureGitSafeDirectory() {
  if (done) return;
  done = true;
  if (!insideAppRootfs()) return;
  try {
    const has = exec("git config --system --get-all safe.directory", { mergeStderr: true });
    // 127: no git binary yet (it may be installed later with apk add git)
    if (has.code === 127 || /git: not found/i.test(String(has.stdout || ""))) {
      done = false; // git not installed yet: try again on the next call
      return;
    }
    if (String(has.stdout || "").split(/\r?\n/).some((l) => l.trim() === "*")) return;
    const add = exec("git config --system --add safe.directory '*'", { mergeStderr: true });
    if (!add.ok) done = false;
  } catch {
    done = false;
  }
}
