/**
 * /api/debug/* on the Node UI server — the same endpoints the mbjs server serves,
 * backed by server/debug/debugLog.js (same log files under .ide/logs).
 */
import * as d from "../debug/debugLog.js";

export function registerDebugRoutes(app) {
  app.post("/api/debug/ide-log", async (c) => {
    let body = {};
    try { body = await c.req.json(); } catch { body = {}; }
    const meta = { session: String(body.session || "").slice(0, 16), ua: String(body.ua || "").slice(0, 40) };
    d.logIde(Array.isArray(body.lines) ? body.lines.slice(0, 500) : [], meta);
    if (Array.isArray(body.boot) && body.boot.length) d.logBootClient(body.boot.slice(0, 200), meta);
    if (body.usage && typeof body.usage === "object") d.noteClientUsage(body.usage);
    if (Array.isArray(body.features)) {
      for (const f of body.features.slice(0, 100)) {
        if (f && f.name) d.noteFeature(String(f.name).slice(0, 80), f.state === "fail" ? "fail" : "used", { error: f.error, source: "workbench" });
      }
    }
    return c.json({ ok: true, files: d.LOG_FILES });
  });

  app.get("/api/debug/summary", (c) => c.json(d.debugSummary()));
  app.get("/api/debug/logs", (c) => c.json(d.readLogTail(String(c.req.query("file") || "ide"), { tail: c.req.query("tail"), grep: c.req.query("grep") || "" })));
  app.get("/api/debug/gaps", (c) => c.json(d.gapJournal({ tail: Number(c.req.query("tail")) || 500 })));
  app.get("/api/debug/features", (c) => c.json({ ok: true, runId: d.RUN_ID, features: d.featureReport() }));
  app.get("/api/debug/search", (c) => c.json(d.searchLogs({ query: c.req.query("q") || "", file: c.req.query("file") || "all", limit: c.req.query("limit") })));
  app.get("/api/debug/report", (c) => {
    const fmt = String(c.req.query("format") || "text");
    const report = d.debugReport();
    if (fmt === "json") return c.json({ ok: true, report, summary: d.debugSummary() });
    return new Response(report, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  });
  app.post("/api/debug/mark", async (c) => {
    let body = {};
    try { body = await c.req.json(); } catch { /* empty */ }
    return c.json({ ok: true, line: d.markLogs(body.label || "") });
  });
}
