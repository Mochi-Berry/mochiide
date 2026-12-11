/**
 * Minimal /api/extensions on the Node UI server: read-only listing of the
 * extensions installed under .ide/extensions (the same folder the mbjs server
 * manages), so the workbench and MCP ide_extensions can at least see what is
 * installed. Activation / vsix install / marketplace search are mbjs-only for now
 * and are reported as GAP.feature-unavailable so the debug ledger shows them.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { noteGap } from "../debug/debugLog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IDE_DIR = path.join(__dirname, "..", "..", ".ide");
const EXT_DIR = path.join(IDE_DIR, "extensions");
const REGISTRY_FILE = path.join(IDE_DIR, "extensions.json");

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function findManifest(root, depth = 0) {
  if (depth > 4) return null;
  const pkg = path.join(root, "package.json");
  if (fs.existsSync(pkg)) return { dir: root, manifest: readJson(pkg, null) };
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const found = findManifest(path.join(root, e.name), depth + 1);
    if (found && found.manifest && (found.manifest.name || found.manifest.publisher)) return found;
  }
  return null;
}

export function listInstalledExtensions() {
  if (!fs.existsSync(EXT_DIR)) return [];
  const registry = readJson(REGISTRY_FILE, { extensions: {} });
  const out = [];
  for (const entry of fs.readdirSync(EXT_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findManifest(path.join(EXT_DIR, entry.name));
    if (!found || !found.manifest) continue;
    const m = found.manifest;
    const reg = Object.values(registry.extensions || {}).find((r) => r && (r.dirName === entry.name || r.id === `${m.publisher || "local"}.${m.name || entry.name}`)) || {};
    const manifest = m || {};
    const id = reg.id || `${manifest.publisher || "local"}.${manifest.name || entry.name}`;
    out.push({
      id,
      name: manifest.displayName || manifest.name || entry.name,
      version: manifest.version || "0.0.0",
      publisher: manifest.publisher || "local",
      description: manifest.description || "",
      dirName: entry.name,
      enabled: reg.enabled !== false,
      engines: manifest.engines || {},
      categories: manifest.categories || [],
      icon: ""
    });
  }
  return out;
}

export function registerExtensionsCompatRoutes(app) {
  const unavailable = (feature) =>
    (c) => {
      noteGap("feature-unavailable", feature, { source: "node-server", detail: "extension host is only implemented on the mbjs server" });
      return c.json({ ok: false, error: `${feature} is only available on the mbjs server (Settings > Debug shows the GAP).` }, 501);
    };

  app.get("/api/extensions", (c) => c.json({ ok: true, host: "node", storeDir: EXT_DIR, extensions: listInstalledExtensions() }));
  app.get("/api/extensions/marketplace", (c) => c.json({ ok: true, online: false, error: "Marketplace search needs the mbjs server", results: [] }));
  app.get("/api/extensions/details", (c) => {
    const id = String(c.req.query("id") || "");
    const ext = listInstalledExtensions().find((e) => e.id === id);
    if (!ext) return c.json({ ok: false, error: `Not installed: ${id}` }, 404);
    return c.json({ ok: true, extension: ext });
  });
  app.get("/api/extensions/versions", unavailable("Open VSX version list"));
  app.post("/api/extensions/install-vsix", unavailable("Install .vsix"));
  app.post("/api/extensions/upload", unavailable("Upload .vsix"));
  app.post("/api/extensions/toggle", unavailable("Enable/disable extension"));
  app.post("/api/extensions/restart", unavailable("Restart extension host"));
  app.post("/api/extensions/activate", unavailable("Activate extension"));
  app.post("/api/extensions/command", unavailable("Extension host command"));
  app.delete("/api/extensions/:id", unavailable("Uninstall extension"));
}
