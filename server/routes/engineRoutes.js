import { Router } from "express";
import { getEngineStatus, runCode } from "../services/mochiberryService.js";

const router = Router();

router.get("/status", async (_req, res) => {
  const status = await getEngineStatus();
  res.json(status);
});

router.post("/run", async (req, res) => {
  const { code, mode, target } = req.body || {};
  if (typeof code !== "string") {
    res.status(400).json({
      ok: false,
      stderr: "Request body must contain a string `code` field."
    });
    return;
  }

  const result = await runCode(code, { mode, target });
  res.status(result.ok ? 200 : 200).json(result);
});

export default router;
