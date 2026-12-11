/**
 * Minimal /api/build/rspack/* for the Node UI server: status + one-shot build.
 * The mbjs server has the full implementation (dev-server middleware, preview);
 * this one runs the project's locally installed rspack and logs output to parameter.log.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getWorkspace } from "../services/workspaceService.js";
import { noteShellExec, noteGap } from "../debug/debugLog.js";

const RUN_TIMEOUT_MS = 5 * 60 * 1000;

function projectRoot() {
  try {
    return getWorkspace()?.diskWorkspaceRoot || "";
  } catch {
    return "";
  }
}

function findRspack(dir) {
  const bin = process.platform === "win32" ? "rspack.cmd" : "rspack";
  for (const base of [dir, path.join(dir, "..")]) {
    const candidate = path.join(base, "node_modules", ".bin", bin);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function registerBuildRoutes(app) {
  app.get("/api/build/rspack/status", (c) => {
    const dir = c.req.query("projectDir") || projectRoot();
    const bin = dir ? findRspack(dir) : null;
    return c.json({
      ok: true,
      available: Boolean(bin),
      projectDir: dir || "",
      binary: bin || null,
      note: bin ? undefined : "No local rspack (node_modules/.bin/rspack) in the project — build on the mbjs server or with npm run build:web."
    });
  });

  app.post("/api/build/rspack/run", async (c) => {
    let body = {};
    try { body = await c.req.json(); } catch { /* empty */ }
    const dir = String(body.projectDir || projectRoot() || "").trim();
    const bin = dir ? findRspack(dir) : null;
    if (!bin) {
      noteGap("feature-unavailable", "rspack-build", { detail: "no local rspack binary" });
      return c.json({ ok: false, error: "No local rspack found (node_modules/.bin/rspack). Run npm install in the project, or use the mbjs server." }, 400);
    }
    const mode = body.mode === "development" ? "development" : "production";
    const started = Date.now();
    const out = await new Promise((resolve) => {
      const child = spawn(bin, ["build", "--mode", mode], { cwd: dir, windowsHide: true });
      let buf = "";
      const push = (chunk) => { buf += String(chunk); if (buf.length > 20000) buf = buf.slice(-20000); };
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* already exited */ }
      }, RUN_TIMEOUT_MS);
      child.stdout.on("data", push);
      child.stderr.on("data", push);
      child.on("error", (err) => { clearTimeout(timer); resolve({ ok: false, code: -1, output: String(err.message || err) }); });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ ok: code === 0, code, output: buf.trim() });
      });
    });
    const ms = Date.now() - started;
    noteShellExec(`rspack build --mode ${mode}`, { exitCode: out.code, code: out.code, stdout: out.output, stderr: "", timedOut: ms >= RUN_TIMEOUT_MS }, ms);
    return c.json({ ok: out.ok, mode, ms, output: out.output.slice(-8000) });
  });

  app.post("/api/build/rspack/serve", () => {
    noteGap("feature-unavailable", "rspack-dev-serve", { detail: "dev-server middleware is only available on the mbjs server" });
    return new Response(
      JSON.stringify({ ok: false, error: "rspack serve is only available on the mbjs server (Settings > Debug shows the GAP)." }),
      { status: 501, headers: { "Content-Type": "application/json" } }
    );
  });
}
