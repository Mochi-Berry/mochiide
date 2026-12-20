/*
 * tests/lazy-activation.test.mjs — extensions must activate on VS Code activation events,
 * not only when a human clicks "Activate".
 *
 * Reported symptom: after enabling/restarting an extension the workbench still looked
 * inactive, and ms-vscode.live-server did nothing until manually activated. VS Code fires
 * onStartupFinished / onLanguage:<id> / onCommand:<id>; the host only ever activated from
 * the button, so lazily-activated extensions never woke up.
 *
 *   node tests/lazy-activation.test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IDE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(IDE, rel), "utf8");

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

const service = read("src/server/extensionService.js");
const routes = read("src/server/routes.js");
const server = read("src/server.js");
const api = read("public/src/services/apiClient.js");
const useExt = read("public/src/composables/useExtensions.js");
const useWs = read("public/src/composables/useWorkspace.js");
const sidebar = read("public/src/components/workbench/ExtensionsSidebar.js");

console.log("\n=== activation events ===");
ok("service dispatches activation events", /export async function activateExtensionsForEvent/.test(service));
ok("event matches manifest activationEvents", /e\.activationEvents\.some\(\(ev\) => ev === wanted \|\| ev === "\*"\)/.test(service));
ok("startup activation happens at boot", /activateExtensionsForEvent\("onStartupFinished"\)/.test(server));
ok("command execution activates first", /invokeInstalledExtensionCommand[\s\S]{0,400}activateInstalledExtension\(id\)/.test(service));
ok("concurrent activations are deduped", /const activationInFlight = new Map\(\)/.test(service));
ok("event route registered", /app\.post\("\/api\/extensions\/event"/.test(routes));
ok("api client exposes extensionEvent", /extensionEvent\(event\)[\s\S]{0,150}\/api\/extensions\/event/.test(api));

console.log("\n=== language events from the workbench ===");
ok("opened files are announced", (useWs.match(/mbbide:file-opened/g) || []).length >= 2);
ok("useExtensions listens for opened files", /addEventListener\("mbbide:file-opened"/.test(useExt));
ok("language id comes from the installed manifests", /contributesFull\s*&&\s*ext\.contributesFull\.languages/.test(useExt));
ok("onLanguage event is dispatched", /onLanguage:\$\{id\}/.test(useExt));
ok("page reload replays startup activation", /extensionEvent\("onStartupFinished"\)/.test(useExt));

console.log("\n=== sidebar freshness ===");
ok("marketplace cards merge installed state", /installedById[\s\S]{0,300}\.\.\.ext, \.\.\.installed/.test(sidebar));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
