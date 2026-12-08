import { Router } from "express";
import {
  applySetup,
  createFile,
  createProject,
  deleteFile,
  getWorkspace,
  updateFile
} from "../services/workspaceService.js";

const router = Router();

router.get("/", (_req, res) => {
  res.json(getWorkspace());
});

router.put("/files", (req, res) => {
  const { key, content } = req.body || {};
  if (!key || typeof content !== "string") {
    res.status(400).json({ error: "Both `key` and string `content` are required." });
    return;
  }
  const updated = updateFile(key, content);
  if (!updated) {
    res.status(404).json({ error: `File '${key}' not found.` });
    return;
  }
  res.json({ key, file: updated });
});

router.post("/files", (req, res) => {
  const { path: filePath } = req.body || {};
  const created = createFile(filePath);
  if (!created) {
    res.status(400).json({ error: "A valid file path is required." });
    return;
  }
  res.status(201).json(created);
});

router.delete("/files/:key", (req, res) => {
  const removed = deleteFile(req.params.key);
  if (!removed) {
    res.status(400).json({ error: "Cannot delete missing or last remaining file." });
    return;
  }
  res.json({ ok: true });
});

router.post("/setup", (req, res) => {
  const state = applySetup(req.body || {});
  res.json(state);
});

router.post("/project", (req, res) => {
  const state = createProject(req.body || {});
  res.json(state);
});

export default router;
