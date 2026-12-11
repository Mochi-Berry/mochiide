/**
 * /api/scm/* and /api/remote/* compatibility for the Node UI server.
 *
 * The SFC workbench uses /api/git/* (native to this server, see gitRoutes.js); the
 * legacy public/ UI and the MCP tools (ide_scm_status / ide_scm_diff) use /api/scm/*,
 * which existed only on the mbjs server. These routes delegate to the same
 * server/services/gitService.js so both stacks behave the same.
 */
import * as git from "../services/gitService.js";
import { getWorkspace } from "../services/workspaceService.js";
import { listRemoteWorkspaces, recentRemotes } from "../services/remoteWorkspaceService.js";
import { noteGap } from "../debug/debugLog.js";

async function readJson(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function rootOf() {
  try {
    return getWorkspace()?.diskWorkspaceRoot || "";
  } catch {
    return "";
  }
}

function adaptStatus(r) {
  if (!r || r.ok === false) return r;
  const changes = Array.isArray(r.changes) ? r.changes : [];
  return {
    ...r,
    files: changes.map((c) => ({ status: c.status, path: c.path, staged: Boolean(c.staged), untracked: Boolean(c.untracked) }))
  };
}

export function registerScmCompatRoutes(app) {
  app.get("/api/scm/status", async (c) => c.json(adaptStatus(await git.status(rootOf()))));
  app.post("/api/scm/init", async () => c.json(await git.init(rootOf())));
  app.post("/api/scm/stage", async (c) => c.json(await git.stage(rootOf(), (await readJson(c)).paths)));
  app.post("/api/scm/unstage", async (c) => c.json(await git.unstage(rootOf(), (await readJson(c)).paths)));
  app.post("/api/scm/discard", async (c) => c.json(await git.discard(rootOf(), (await readJson(c)).paths)));
  app.post("/api/scm/commit", async (c) => {
    const body = await readJson(c);
    return c.json(await git.commit(rootOf(), body.message, { all: Boolean(body.all) }));
  });
  app.get("/api/scm/diff", async (c) => c.json(await git.diff(rootOf(), { staged: c.req.query("staged") === "1", path: c.req.query("path") || "" })));
  app.get("/api/scm/log", async (c) => c.json(await git.log(rootOf(), Number(c.req.query("limit")) || 20)));
  app.post("/api/scm/branch", async (c) => {
    const body = await readJson(c);
    const action = String(body.action || body.mode || "create");
    const root = rootOf();
    try {
      if (action === "switch" || action === "checkout" || action === "checkoutBranch") return c.json(await git.checkoutBranch(root, body.name));
      if (action === "delete") return c.json(await git.deleteBranch(root, body.name, { force: Boolean(body.force) }));
      return c.json(await git.createBranch(root, body.name, { checkout: body.checkout !== false }));
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
  app.get("/api/scm/remote", async (c) => c.json(await git.listRemotes(rootOf())));
  app.post("/api/scm/remote", async (c) => {
    const body = await readJson(c);
    const root = rootOf();
    try {
      if (body.action === "remove" || body.action === "delete") return c.json(await git.removeRemote(root, body.name));
      if (body.action === "setUrl" || body.action === "url") return c.json(await git.setRemoteUrl(root, body.name, body.url));
      return c.json(await git.addRemote(root, body.name, body.url));
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
  app.post("/api/scm/sync", async (c) => {
    const body = await readJson(c);
    const root = rootOf();
    try {
      const pull = await git.pull(root, { remote: body.remote || "", branch: body.branch || "" });
      if (pull.ok === false) return c.json(pull);
      const push = await git.push(root, { remote: body.remote || "", branch: body.branch || "", setUpstream: Boolean(body.setUpstream) });
      return c.json(push);
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
  app.post("/api/scm/checkout", async (c) => {
    const body = await readJson(c);
    try {
      return c.json(await git.checkoutBranch(rootOf(), body.branch || body.name));
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* ---- remote workspaces (read-only; ssh host editing is mbjs-only) ---- */
  app.get("/api/remote/repos", (c) => c.json({ ok: true, repos: listRemoteWorkspaces() }));
  app.get("/api/remote/recent", (c) => c.json({ ok: true, recent: recentRemotes() }));
  app.get("/api/remote/info", (c) => c.json({ ok: true, hosts: [], configPath: "", note: "SSH host list is only available on the mbjs server." }));
  app.post("/api/remote/ssh", (c) => {
    noteGap("feature-unavailable", "api/remote/ssh", { detail: "SSH host editing is only available on the mbjs server" });
    return c.json({ ok: false, error: "SSH host editing is only available on the mbjs server (Settings > Debug shows the GAP)." }, 400);
  });
}
