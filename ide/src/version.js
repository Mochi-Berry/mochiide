/*
 * Single source of truth for the MochiBerry BundleIDE (Mochi IDE) version.
 * The server, the web UI (via the bootstrap payload / /api/version), the KMP host
 * (gradle.properties at the repository root: mochi.version) and package.json all carry this value.
 * Bump them together with: npm run version:bump -- <new_version>
 */
export const MOCHI_IDE_VERSION = "0.0.3_alpha";
export const MOCHI_IDE_NAME = "Mochi IDE";
