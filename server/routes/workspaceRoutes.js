import {
  applySetup,
  createFile,
  createProject,
  deleteFile,
  getWorkspace,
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
      return c.json({ error: "Cannot delete missing or last remaining file." }, 400);
    }
    return c.json({ ok: true });
  });

  app.post("/api/workspace/setup", async (c) => {
    const state = applySetup(await readJson(c));
    return c.json(state);
  });

  app.post("/api/workspace/project", async (c) => {
    const state = createProject(await readJson(c));
    return c.json(state);
  });
}
