/*
 * Smoke test for preferencesService (runs on mbjs, not Node):
 *   node scripts/mbjs.js mbjs -m tests/preferences-smoke.js   (from ide/)
 * or: mbjs.exe -m tests/preferences-smoke.js
 * Exercises version gating, per-key fallback validation and snapshot save/list/read/delete
 * against the REAL module. Server-side theme/workspace application is skipped (no server boot).
 */
import { applyImportBundle, buildExportBundle, saveSnapshot, listSnapshots, readSnapshot, deleteSnapshot, SCHEMA_VERSION } from "../src/server/preferencesService.js";

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) { pass += 1; console.log(`  ok   ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`); }
}

console.log(`# preferences smoke (schema v${SCHEMA_VERSION})`);

/* ---- 1. a normal bundle imports cleanly ---- */
const good = {
  $schema: "mbbide/preferences",
  schemaVersion: SCHEMA_VERSION,
  ideVersion: "0.0.3_alpha",
  preferences: {
    mbbide_theme_id: "mochi.y2k-scrapbook-default",
    mbbide_panel_style: "vscode-100",
    "mbbide.trace": "verbose",
    "mbbide.feature.autoSave": "1",
    mbbide_sidebar_width: "240"
  },
  workspace: null,
  theme: null
};
const r1 = applyImportBundle(good, { restoreWorkspace: false, restoreTheme: false });
ok("good bundle ok", r1.ok === true);
ok("good bundle gate compatible", r1.gate === "compatible", `got ${r1.gate}`);
ok("theme_id applied", r1.preferences.mbbide_theme_id === "mochi.y2k-scrapbook-default");

/* ---- 2. version gating: newer schema still imports, flagged ---- */
const newer = { ...good, schemaVersion: SCHEMA_VERSION + 5, preferences: { ...good.preferences, brand_new_key: "x" } };
const r2 = applyImportBundle(newer, { restoreWorkspace: false, restoreTheme: false });
ok("newer schema ok (no hard fail)", r2.ok === true);
ok("newer schema gated 'newer'", r2.gate === "newer", `got ${r2.gate}`);
ok("newer schema has notes", Array.isArray(r2.notes) && r2.notes.some((n) => /newer/i.test(n)));

/* ---- 3. unknown schema (missing) -> 'unknown', best-effort ---- */
const unknown = { preferences: { mbbide_theme_id: "t" } };
const r3 = applyImportBundle(unknown, { restoreWorkspace: false, restoreTheme: false });
ok("unknown schema ok", r3.ok === true);
ok("unknown schema gated 'unknown'", r3.gate === "unknown", `got ${r3.gate}`);

/* ---- 4. corrupt JSON throws a clear error ---- */
let threw = "";
try { applyImportBundle("{ not json ", { restoreWorkspace: false, restoreTheme: false }); }
catch (e) { threw = String(e && e.message || e); }
ok("corrupt JSON throws", /valid JSON/i.test(threw), threw);

/* ---- 5. wrong $schema rejected ---- */
let wrong = "";
try { applyImportBundle({ $schema: "something/else", preferences: {} }, { restoreWorkspace: false, restoreTheme: false }); }
catch (e) { wrong = String(e && e.message || e); }
ok("wrong $schema rejected", /not a mochi ide/i.test(wrong), wrong);

/* ---- 6. build + snapshot round-trip ---- */
const bundle = buildExportBundle({ client: { mbbide_theme_id: "t" }, activeThemeId: "", includeWorkspace: false, includeTheme: false });
ok("build bundle has schemaVersion", bundle.schemaVersion === SCHEMA_VERSION);
ok("build bundle has preferences", bundle.preferences && bundle.preferences.mbbide_theme_id === "t");
const snap = saveSnapshot(bundle, "smoke");
ok("snapshot saved", snap.ok === true && !!snap.name, JSON.stringify(snap));
const listed = listSnapshots();
ok("snapshot listed", listed.snapshots.some((s) => s.name === snap.name));
const readBack = readSnapshot(snap.name);
ok("snapshot reads back equal", JSON.stringify(readBack) === JSON.stringify(bundle));
const del = deleteSnapshot(snap.name);
ok("snapshot deleted", del.ok === true);
ok("snapshot gone", !listSnapshots().snapshots.some((s) => s.name === snap.name));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) throw new Error(`${fail} preferences smoke assertion(s) failed`);
