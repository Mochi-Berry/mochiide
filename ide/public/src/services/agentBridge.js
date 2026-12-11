window.__MBB.define("services/agentBridge", (require, exports) => {
  /**
   * Agent bridge: lets an MCP client (Claude Code ...) run MochiCode Inspector commands in
   * this open workbench. The server queues jobs from the MCP tools ide_inspector /
   * ide_ui_state / ide_write_file (src/server/mcpServer.js); this page picks them up on
   * GET /api/agent/bridge/poll, runs them like the "mochicode" terminal does and posts the
   * output to /api/agent/bridge/result. Every job is traced as agent.job / agent.done in ide.log.
   */
  const POLL_MS = 1500;
  let ctx = null;
  let echo = null; // (type, text) -> mochicode terminal tabs
  let timer = 0;
  let busy = false;
  // own scope (variables an agent defines survive between its commands), separate from the user's tabs
  const agentTab = { id: "agent-bridge", title: "agent", mochiScope: null };

  const trace = (kind, data) => {
    try { require("services/ideTrace").trace(kind, data); } catch { /* no trace */ }
  };

  async function runJob(job) {
    const started = performance.now();
    trace("agent.job", { id: job.id, code: String(job.code).slice(0, 200) });
    if (echo && !job.silent) echo("prompt", `🤖 agent > ${String(job.code).slice(0, 400)}`);
    let res;
    try {
      const { executeMochiCodeCommand } = require("services/mochicodeShell");
      res = ctx ? await executeMochiCodeCommand(job.code, { ...ctx, tab: agentTab }) : { ok: false, output: "IDE context is still initializing." };
    } catch (err) {
      res = { ok: false, output: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
    }
    if (echo && !job.silent && res.output) echo(res.ok ? "stdout" : "stderr", String(res.output).slice(0, 4000));
    trace(res.ok ? "agent.done" : "agent.FAIL", { id: job.id, ms: Math.round(performance.now() - started), out: String(res.output || "").slice(0, 160) });
    await fetch("/api/agent/bridge/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: job.id, ok: res.ok !== false, output: String(res.output ?? "") })
    }).catch(() => {});
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const visible = document.visibilityState === "visible" ? 1 : 0;
      const r = await fetch(`/api/agent/bridge/poll?visible=${visible}`, { cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        for (const job of (j && j.jobs) || []) await runJob(job);
      }
    } catch {
      /* server restarting */
    } finally {
      busy = false;
    }
  }

  /** called by useTerminal once the MochiCode context (workspace, engine, modals ...) exists */
  function start(context, opts = {}) {
    ctx = context;
    if (typeof opts.echo === "function") echo = opts.echo;
    if (timer) return;
    timer = window.setInterval(tick, POLL_MS);
    // back on screen: take the jobs that waited at once
    document.addEventListener("visibilitychange", () => { tick(); });
    tick();
  }

  /** inspector -> agent: mochi.agent("text") lands in the MCP tool ide_inspector_inbox */
  async function say(message) {
    const r = await fetch("/api/agent/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: String(message) })
    });
    return r.json();
  }
  async function history() {
    return (await fetch("/api/agent/activity")).json();
  }

  Object.assign(exports, { start, say, history });
});
