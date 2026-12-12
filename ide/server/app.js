import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { DIST_DIR, LANG_DIR } from "./config/env.js";
import { MOCHI_IDE_NAME, MOCHI_IDE_VERSION } from "../src/version.js";
import { registerEngineRoutes } from "./routes/engineRoutes.js";
import { registerWorkspaceRoutes } from "./routes/workspaceRoutes.js";
import { registerGitRoutes } from "./routes/gitRoutes.js";
import { registerTerminalRoutes } from "./routes/terminalRoutes.js";
import { registerScmCompatRoutes } from "./routes/scmCompatRoutes.js";
import { registerExtensionsCompatRoutes } from "./routes/extensionsCompatRoutes.js";
import { registerBuildRoutes } from "./routes/buildRoutes.js";
import { registerDebugRoutes } from "./routes/debugRoutes.js";
import { registerMcpRoutes } from "./routes/mcpRoutes.js";
import { apiLogMiddleware } from "./debug/debugLog.js";
import { createFrontendCache } from "../src/server/frontendCache.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf"
};

function mimeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function resolveDistFile(urlPath) {
  const relative = decodeURIComponent(urlPath).replace(/^\/+/, "") || "index.html";
  const full = path.resolve(DIST_DIR, relative);
  const root = path.resolve(DIST_DIR);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

export function createApp() {
  const app = new Hono();

  app.onError((err, c) => {
    console.error("[HVM] Request error:", err);
    return c.json({ error: String(err && err.message ? err.message : err) }, 500);
  });

  app.notFound((c) => {
    if (String(c.req.path).startsWith("/api")) {
      return c.json({ error: `API endpoint not found (${c.req.method} ${c.req.path}) — restart server if newly updated.` }, 404);
    }
    return c.json({ error: "Not Found", path: c.req.path }, 404);
  });

  app.get("/healthz", (c) => c.json({ ok: true, stack: "HRVM (HonoJS + Rspack + VueJS + MochiBerry)" }));

  // parameter.log: every /api call (skips the chatty /api/debug/* and /api/agent/bridge/poll)
  app.use("/api/*", apiLogMiddleware());

  registerMcpRoutes(app);   // /mcp + /api/agent/*
  registerEngineRoutes(app);
  registerWorkspaceRoutes(app);
  registerGitRoutes(app);
  registerTerminalRoutes(app);
  registerScmCompatRoutes(app);
  registerExtensionsCompatRoutes(app);
  registerBuildRoutes(app);
  registerDebugRoutes(app);

  /* MBBIDE_UI=public serves the full workbench (public/src, same UI as the mbjs server) instead
   * of the dist/ SPA. Used by the KMP hosts (Linux/macOS desktop and Android/Alpine). */
  const usePublicUi = process.env.MBBIDE_UI === "public";
  const frontend = usePublicUi
    ? createFrontendCache({ readFileSync: (p) => fs.readFileSync(p, "utf8") }, { version: MOCHI_IDE_VERSION })
    : null;
  const startedAt = Date.now();

  app.get("/api/version", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, name: MOCHI_IDE_NAME, backend: "node", ...(frontend ? frontend.buildInfo() : { version: MOCHI_IDE_VERSION, buildId: "dist" }), serverStartedAt: startedAt });
  });
  /* Delete cache: rebuild the in-memory public/ bundle, or (dist/ mode) report the static
   * build so the client clears browser caches and reloads with a cache-busting query. */
  app.post("/api/cache/flush", (c) => {
    c.header("Cache-Control", "no-store");
    if (!frontend) {
      const files = fs.existsSync(DIST_DIR) ? fs.readdirSync(DIST_DIR).length : 0;
      return c.json({ ok: true, mode: "static-dist", version: MOCHI_IDE_VERSION, previousBuildId: "dist", buildId: "dist", changed: false, filesDropped: files, buildMs: 0 });
    }
    return c.json(frontend.flush());
  });

  /* ide/lang packs — the SPA (dist) loads the same auto.js/english.js/indonesian.js as the
   * public workbench. Registered before the SPA fallback so /lang is never answered with HTML. */
  app.get("/lang/*", (c) => {
    const base = decodeURIComponent(c.req.path).replace(/^\/+/, "").replace(/^lang\//, "");
    if (!/^[\w-]+\.js$/.test(base)) return c.notFound();
    const file = path.join(LANG_DIR, base);
    if (!fs.existsSync(file)) return c.notFound();
    c.header("Cache-Control", "no-cache");
    return new Response(fs.readFileSync(file), { headers: { "content-type": "application/javascript; charset=utf-8" } });
  });

  if (frontend) {
    app.get("/", (c) => {
      c.header("Cache-Control", "no-store");
      return c.html(frontend.renderHtml({ hotspot: { role: "owner", enabled: false } }));
    });
    app.get("/*", (c) => {
      const rel = decodeURIComponent(c.req.path).replace(/^\/+/, "");
      const data = rel && !rel.startsWith("api/") ? frontend.readPublic(rel) : null;
      if (data === null) return c.notFound();
      c.header("Cache-Control", c.req.query("v") ? "public, max-age=31536000, immutable" : "no-cache");
      return new Response(data, { headers: { "content-type": mimeFor(rel) } });
    });
  }

  // Serve the built Vue SPA (production mode)
  app.get("*", (c) => {
    if (!fs.existsSync(DIST_DIR)) return c.notFound();

    const file = resolveDistFile(c.req.path);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return new Response(fs.readFileSync(file), {
        headers: { "content-type": mimeFor(file), "cache-control": "no-cache" }
      });
    }

    const index = path.join(DIST_DIR, "index.html");
    if (fs.existsSync(index)) {
      return new Response(fs.readFileSync(index), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }
      });
    }

    return c.notFound();
  });

  return app;
}
