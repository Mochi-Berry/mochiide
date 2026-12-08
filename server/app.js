import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { DIST_DIR } from "./config/env.js";
import { registerEngineRoutes } from "./routes/engineRoutes.js";
import { registerWorkspaceRoutes } from "./routes/workspaceRoutes.js";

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
  ".woff2": "font/woff2"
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

  app.notFound((c) => c.json({ error: "Not Found", path: c.req.path }, 404));

  app.get("/healthz", (c) => c.json({ ok: true, stack: "HVM (Hono + VueJS + MochiBerry)" }));

  registerEngineRoutes(app);
  registerWorkspaceRoutes(app);

  // Serve the built Vue SPA (production mode)
  app.get("*", (c) => {
    if (!fs.existsSync(DIST_DIR)) return c.notFound();

    const file = resolveDistFile(c.req.path);
    if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return new Response(fs.readFileSync(file), {
        headers: { "content-type": mimeFor(file) }
      });
    }

    const index = path.join(DIST_DIR, "index.html");
    if (fs.existsSync(index)) {
      return new Response(fs.readFileSync(index), {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }

    return c.notFound();
  });

  return app;
}
