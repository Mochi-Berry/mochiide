/*
 * tests/command-palette-extensions.test.mjs — the command palette must list and run commands
 * contributed by installed extensions.
 *
 * Reported symptom: pressing F1 / Ctrl+Shift+P and typing ">" only ever showed Mochi's own
 * menu commands. The palette itself supported commands, but `paletteCommands` in App.js was a
 * hardcoded array and never merged `contributes.commands` from the extension registry, so
 * ESLint/GitLens/C3 commands were invisible even when the extension was installed and active.
 *
 *   node tests/command-palette-extensions.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP = path.join(IDE, "public/src/App.js");
const PALETTE = path.join(IDE, "public/src/components/modals/CommandPalette.js");
const API = path.join(IDE, "public/src/services/apiClient.js");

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

const app = fs.readFileSync(APP, "utf8");
const palette = fs.readFileSync(PALETTE, "utf8");
const api = fs.readFileSync(API, "utf8");

console.log("\n=== palette merges extension commands ===");
ok("paletteCommands reads contributes.commands", /contributes\s*&&\s*ext\.contributes\.commands/.test(app));
ok("extension entries carry the ext: id prefix", /id:\s*`ext:\$\{ext\.id\}:\$\{cmd\.command\}`/.test(app));
ok("disabled/uninstalled extensions are filtered out", /ext\.installed\s*!==\s*false\s*&&\s*ext\.enabled\s*!==\s*false/.test(app));
ok("both extensionId and commandId are kept on the row", /extensionId:\s*ext\.id/.test(app) && /commandId:\s*cmd\.command/.test(app));
ok("title is prefixed with the manifest category", /\$\{cmd\.category \? `\$\{cmd\.category\}: ` : ""\}/.test(app));

console.log("\n=== running a command ===");
ok("runPaletteCommand handles the ext: prefix", /startsWith\("ext:"\)/.test(app));
ok("the extension is activated before the command runs", /await apiClient\.activateExtension\(extensionId\)/.test(app));
ok("the command is invoked through the host API", /apiClient\.runExtensionCommand\(extensionId, commandId\)/.test(app));
ok("a failure is surfaced with notify()", /notify\(\{\s*message:\s*res\.error/.test(app));
ok("notify is the imported helper (not a missing modals.notify)",
  /const \{ notify \} = require\("services\/notifications"\)/.test(app) && !/modals\.notify/.test(app));

console.log("\n=== host API surface ===");
ok("apiClient exposes activateExtension", /activateExtension\(id\)/.test(api));
ok("apiClient exposes runExtensionCommand", /runExtensionCommand\(id, commandId\)/.test(api));
ok("runExtensionCommand posts id + commandId", /body:\s*JSON\.stringify\(\{ id, commandId \}\)/.test(api));

console.log("\n=== the palette still behaves like a palette ===");
ok("items listen on mousedown (not click)", /@mousedown\.prevent="onRowClick\(row\)"/.test(palette));
ok("picking a row emits run-command for command rows", /row\.kind === "command"[\s\S]{0,60}emit\("run-command", row\.ref\.id\)/.test(palette));

// The extension id contains a dot ("eamodio.gitlens") so splitting on the FIRST colon after the
// prefix is what keeps "ext:ns.name:cmd.with.dots" unambiguous.
const parse = (id) => {
  const rest = String(id).slice(4);
  const sep = rest.indexOf(":");
  return { extensionId: rest.slice(0, sep), commandId: rest.slice(sep + 1) };
};
const parsed = parse("ext:eamodio.gitlens:gitlens.showCommitGraph");
ok("id parsing splits on the first colon only", parsed.extensionId === "eamodio.gitlens", JSON.stringify(parsed));
ok("command ids containing dots survive", parsed.commandId === "gitlens.showCommitGraph", parsed.commandId);

console.log("\n=== runtime-registered commands ===");
// GitLens declares 20 commands in its manifest but registers 802 through
// commands.registerCommand(). Reading only contributes.commands left 786 unreachable.
ok("palette also reads hostState.commands", /ext\.hostState\s*&&\s*ext\.hostState\.commands/.test(app));
ok("runtime ids are deduplicated against the manifest", /const seen = new Set\(\)/.test(app));
ok("runtime-only commands get a readable title from the id", /replace\(\/\[\.:\]\/g, " "\)/.test(app));
ok("camelCase is split in derived titles", /replace\(\/\(\[a-z0-9\]\)\(\[A-Z\]\)\/g, "\$1 \$2"\)/.test(app));

// verify the derivation itself behaves
const deriveTitle = (id) => String(id).replace(/[.:]/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2");
ok("derives a readable title", deriveTitle("gitlens.action.openPullRequest") === "gitlens action open Pull Request", deriveTitle("gitlens.action.openPullRequest"));
ok("plain ids pass through", deriveTitle("eslint.restart") === "eslint restart", deriveTitle("eslint.restart"));

console.log("\n=== extension titles are not localised ===");
ok("extension commands skip the translator", /const fromExtension = Boolean\(cmd\.extensionId\)/.test(palette));
ok("palette rows opt out of DOM localisation", /class="mbb-cp-item-label" data-i18n-skip/.test(palette));
ok("descriptions opt out too", /class="mbb-cp-item-desc" data-i18n-skip/.test(palette));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
