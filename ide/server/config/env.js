import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..", "..");
export const DIST_DIR = path.join(ROOT_DIR, "dist");
export const LANG_DIR = path.join(ROOT_DIR, "lang");

export const PORT = Number(process.env.PORT || 3001);
export const HOST = process.env.HOST || "127.0.0.1";

const DEFAULT_MBJS_CANDIDATES = [
  process.env.MBJS_PATH,
  "E:/bcf/mochiberry/build_manual/mbjs.exe",
  "E:/bcf/mochiberry/build/mbjs.exe",
  "E:/bcf/mochiberry/build/mbjs",
  "E:/bcf/mochiberry/dist/mbjs.exe",
  "E:/bcf/mochiberry/dist/mbjs"
].filter(Boolean);

/**
 * Resolves the first existing MochiBerry (`mbjs`) binary path on disk,
 * falling back to the primary manual build path if none exist yet.
 */
export function resolveMbjsPath() {
  for (const candidate of DEFAULT_MBJS_CANDIDATES) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_MBJS_CANDIDATES[0];
}
