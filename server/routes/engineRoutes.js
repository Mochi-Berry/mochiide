import { getEngineStatus, runCode } from "../services/mochiberryService.js";

async function readJson(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

export function registerEngineRoutes(app) {
  app.get("/api/engine/status", async (c) => {
    const status = await getEngineStatus();
    return c.json(status);
  });

  app.post("/api/engine/run", async (c) => {
    const { code, mode, target } = await readJson(c);
    if (typeof code !== "string") {
      return c.json(
        { ok: false, stderr: "Request body must contain a string `code` field." },
        400
      );
    }

    const result = await runCode(code, { mode, target });
    return c.json(result);
  });
}
