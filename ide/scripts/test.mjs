/*
 * scripts/test.mjs — the canonical verification entry point (`npm test`).
 *
 * Runs the offline test suite with plain Node (no native mbjs runtime required):
 *   - tests/mcp-tools.test.mjs             MCP core tools (prefs / devtools / fingerprint)
 *   - tests/mochicode-prefs.test.mjs       MochiCode shell commands (livesync / prefs.*)
 *   - tests/mochibrowser-forms.test.mjs    MochiBrowser GET form and submitter handling
 *   - tests/preferences-bundle-offline.mjs the served bundle parses, executes, and the
 *                                          SettingsModal template compiles (Vue compiler)
 *
 * Tests that need a booted server (bundle-check, hotspot-isolation, rsbuild) stay separate:
 * run them with `node tests/<name>.mjs [baseUrl]` against a running IDE.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TESTS = [
  "tests/mcp-tools.test.mjs",
  "tests/node-compat-buffer.test.mjs",
  "tests/extension-host-compat.test.mjs",
  "tests/web-compat.test.mjs",
  "tests/openvsx-platform-select.test.mjs",
  "tests/command-palette-extensions.test.mjs",
  "tests/lazy-activation.test.mjs",
  "tests/mochicode-prefs.test.mjs",
  "tests/mochibrowser-forms.test.mjs",
  "tests/preferences-bundle-offline.mjs"
];

let failed = 0;
for (const rel of TESTS) {
  console.log(`\n=== ${rel} ===`);
  const res = spawnSync(process.execPath, [path.join(IDE, rel)], { cwd: IDE, stdio: "inherit" });
  if (res.status !== 0) {
    failed += 1;
    console.log(`FAILED: ${rel} (exit ${res.status})`);
  }
}

console.log(`\n${failed === 0 ? "All test files passed." : `${failed} test file(s) failed.`}`);
process.exit(failed === 0 ? 0 : 1);
