import fs from "node:fs";
import path from "node:path";
import express from "express";
import { DIST_DIR } from "./config/env.js";
import engineRoutes from "./routes/engineRoutes.js";
import workspaceRoutes from "./routes/workspaceRoutes.js";

export function createApp() {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, stack: "EVM (ExpressJS + VueJS + MochiBerry)" });
  });

  app.use("/api/engine", engineRoutes);
  app.use("/api/workspace", workspaceRoutes);

  // Serve built Vue SPA in production mode
  if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  return app;
}
