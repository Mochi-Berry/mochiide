import {
  applySetup,
  closeProject,
  createFile,
  createFolder,
  createProject,
  deleteFile,
  getWorkspace,
  listDirectories,
  loadProject,
  openFolder,
  readDiskFile,
  renamePath,
  updateFile
} from "../services/workspaceService.js";

async function readJson(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export function registerWorkspaceRoutes(app) {
  app.get("/api/workspace", (c) => c.json(getWorkspace()));

  app.put("/api/workspace/files", async (c) => {
    const { key, content } = await readJson(c);
    if (!key || typeof content !== "string") {
      return c.json({ error: "Both `key` and string `content` are required." }, 400);
    }
    const updated = updateFile(key, content);
    if (!updated) {
      return c.json({ error: `File '${key}' not found.` }, 404);
    }
    return c.json({ key, file: updated });
  });

  app.post("/api/workspace/files", async (c) => {
    const { path: filePath } = await readJson(c);
    const created = createFile(filePath);
    if (!created) {
      return c.json({ error: "A valid file path is required." }, 400);
    }
    return c.json(created, 201);
  });

  app.delete("/api/workspace/files/:key", (c) => {
    const removed = deleteFile(c.req.param("key"));
    if (!removed) {
      return c.json({ error: "Cannot delete missing file or folder." }, 400);
    }
    return c.json({ ok: true });
  });

  app.delete("/api/workspace/file", (c) => {
    const key = c.req.query("key");
    if (!key) return c.json({ error: "`key` query parameter is required." }, 400);
    const removed = deleteFile(key);
    if (!removed) {
      return c.json({ error: "Cannot delete missing file or folder." }, 400);
    }
    return c.json({ ok: true });
  });

  app.put("/api/workspace/files/rename", async (c) => {
    const { key, newPath } = await readJson(c);
    if (!key || !newPath) {
      return c.json({ error: "Both `key` and `newPath` are required." }, 400);
    }
    const renamed = renamePath({ key, newPath });
    if (!renamed) {
      return c.json({ error: `Cannot rename '${key}'.` }, 400);
    }
    return c.json(renamed);
  });

  app.post("/api/workspace/folders", async (c) => {
    const { path: folderPath } = await readJson(c);
    const created = createFolder(folderPath);
    if (!created) {
      return c.json({ error: "A valid folder path is required." }, 400);
    }
    return c.json(created, 201);
  });

  app.post("/api/workspace/setup", async (c) => {
    const state = applySetup(await readJson(c));
    return c.json(state);
  });

  app.post("/api/workspace/project", async (c) => {
    const state = createProject(await readJson(c));
    return c.json(state);
  });

  app.post("/api/workspace/project/load", async (c) => {
    const state = loadProject(await readJson(c));
    if (!state) return c.json({ error: "Project not found." }, 404);
    return c.json(state);
  });

  app.post("/api/workspace/project/close", (c) => c.json(closeProject()));

  app.get("/api/workspace/browse-folders", (c) => {
    const dir = c.req.query("path") || "";
    return c.json(listDirectories(dir));
  });

  app.post("/api/workspace/open-folder", async (c) => {
    const { folderPath } = await readJson(c);
    if (!folderPath) return c.json({ error: "folderPath is required." }, 400);
    try {
      return c.json({ ok: true, workspace: openFolder(folderPath) });
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) }, 400);
    }
  });

  app.get("/api/workspace/read-disk-file", (c) => {
    const filePath = c.req.query("path") || "";
    const file = readDiskFile(filePath);
    if (!file) return c.json({ error: "File not found or unreadable." }, 404);
    return c.json(file);
  });
}
