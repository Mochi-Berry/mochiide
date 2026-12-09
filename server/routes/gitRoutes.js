import * as git from "../services/gitService.js";
import { cloneAndOpen, listRemoteWorkspaces, recentRemotes } from "../services/remoteWorkspaceService.js";
import { getWorkspace, openFolder } from "../services/workspaceService.js";

async function readJson(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function rootFromQuery(c, body = {}) {
  return String(body.root || c.req.query("root") || "").trim();
}

export function registerGitRoutes(app) {
  app.get("/api/git/availability", async (c) => c.json(await git.gitAvailable()));

  app.get("/api/git/status", async (c) => {
    const root = rootFromQuery(c);
    const ws = getWorkspaceRoot(c, root);
    return c.json(await git.status(ws));
  });

  app.post("/api/git/init", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.init(root));
  });

  app.post("/api/git/stage", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.stage(root, body.paths));
  });

  app.post("/api/git/unstage", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.unstage(root, body.paths));
  });

  app.post("/api/git/discard", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.discard(root, body.paths));
  });

  app.post("/api/git/commit", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.commit(root, body.message, { all: Boolean(body.all) }));
  });

  app.get("/api/git/diff", async (c) => {
    const root = getWorkspaceRoot(c, c.req.query("root"));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    const staged = c.req.query("staged") === "1" || c.req.query("staged") === "true";
    const filePath = c.req.query("path") || "";
    return c.json(await git.diff(root, { staged, path: filePath }));
  });

  app.get("/api/git/branches", async (c) => {
    const root = getWorkspaceRoot(c, c.req.query("root"));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    const remote = c.req.query("remote") === "1";
    return c.json(await git.listBranches(root, { remote }));
  });

  app.post("/api/git/branch", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    const action = String(body.action || "create");
    if (action === "checkout") return c.json(await git.checkoutBranch(root, body.name));
    if (action === "delete")
      return c.json(await git.deleteBranch(root, body.name, { force: Boolean(body.force) }));
    return c.json(await git.createBranch(root, body.name, { checkout: body.checkout !== false }));
  });

  app.get("/api/git/remotes", async (c) => {
    const root = getWorkspaceRoot(c, c.req.query("root"));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.listRemotes(root));
  });

  app.post("/api/git/remote", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    const action = String(body.action || "add");
    if (action === "remove") return c.json(await git.removeRemote(root, body.name));
    if (action === "set-url") return c.json(await git.setRemoteUrl(root, body.name, body.url));
    return c.json(await git.addRemote(root, body.name, body.url));
  });

  app.post("/api/git/fetch", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.fetchRemote(root, body.remote || "origin"));
  });

  app.post("/api/git/pull", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.pull(root, { remote: body.remote, branch: body.branch }));
  });

  app.post("/api/git/push", async (c) => {
    const body = await readJson(c);
    const root = getWorkspaceRoot(c, rootFromQuery(c, body));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    return c.json(await git.push(root, { remote: body.remote, branch: body.branch, setUpstream: Boolean(body.setUpstream) }));
  });

  app.get("/api/git/log", async (c) => {
    const root = getWorkspaceRoot(c, c.req.query("root"));
    if (!root) return c.json({ ok: false, error: "No disk workspace is open." }, 400);
    const limit = Number(c.req.query("limit") || 20);
    return c.json(await git.log(root, limit));
  });

  app.post("/api/remote/clone", async (c) => {
    const body = await readJson(c);
    const result = await cloneAndOpen(body);
    if (!result.ok) {
      return c.json(result, 400);
    }
    if (result.ok && result.diskPath && body.open !== false) {
      try {
        openFolder(result.diskPath);
      } catch (err) {
        return c.json({ ...result, openError: String(err && err.message ? err.message : err) });
      }
    }
    return c.json(result);
  });

  app.get("/api/remote/list", (c) => c.json(listRemoteWorkspaces()));
  app.get("/api/remote/recent", (c) => c.json(recentRemotes()));
}

function getWorkspaceRoot(c, explicit) {
  if (explicit) return explicit;
  const ws = getWorkspace();
  return ws?.diskWorkspaceRoot || "";
}
