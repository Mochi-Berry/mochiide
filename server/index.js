import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { HOST, PORT, resolveMbjsPath } from "./config/env.js";
import { getEngineStatus } from "./services/mochiberryService.js";

const app = createApp();

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, async (info) => {
  const engine = await getEngineStatus();
  console.log(`[HVM Server] Listening on http://${HOST}:${info.port}`);
  console.log(
    `[MochiBerry] Binary: ${resolveMbjsPath()} (${
      engine.available ? `ready — ${engine.version}` : engine.error
    })`
  );
});
