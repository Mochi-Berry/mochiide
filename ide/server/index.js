import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { HOST, PORT, resolveMbjsPath } from "./config/env.js";
import { getEngineStatus } from "./services/mochiberryService.js";
import { loadToken } from "./routes/mcpRoutes.js";
import { bootNodeServer, lanAddresses } from "./debug/boot.js";
import { logBoot } from "./debug/debugLog.js";
import { MOCHI_IDE_VERSION } from "../src/version.js";

const app = createApp();
bootNodeServer({ version: MOCHI_IDE_VERSION, host: HOST });

const token = loadToken();
serve({ fetch: app.fetch, hostname: HOST, port: PORT }, async (info) => {
  const engine = await getEngineStatus();
  logBoot("listen", { port: info.port, host: HOST, runtime: engine.version });
  console.log(`[HVM Server] Listening on http://${HOST}:${info.port}`);
  console.log(
    `[MochiBerry] Binary: ${resolveMbjsPath()} (${
      engine.available ? `ready — ${engine.version}` : engine.error
    })`
  );
  if (HOST === "0.0.0.0" || HOST === "::") {
    for (const ip of lanAddresses()) console.log(`  LAN: http://${ip}:${info.port}/`);
  }
  console.log(`[MCP] POST http://127.0.0.1:${info.port}/mcp  (Authorization: Bearer ${token})`);
  console.log(`[MCP] token: ${token}  (.ide/mcp.token, or set MBBIDE_MCP_TOKEN)`);
  console.log("[MCP] MBBIDE_ALLOW_REMOTE=1 opens the endpoint for non-localhost browsers (remote workbench).");
});