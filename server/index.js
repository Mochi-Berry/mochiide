import { createApp } from "./app.js";
import { HOST, PORT, resolveMbjsPath } from "./config/env.js";
import { getEngineStatus } from "./services/mochiberryService.js";

const app = createApp();

app.listen(PORT, HOST, async () => {
  const engine = await getEngineStatus();
  console.log(`[EVM Server] Listening on http://${HOST}:${PORT}`);
  console.log(
    `[MochiBerry] Binary: ${resolveMbjsPath()} (${
      engine.available ? `ready — ${engine.version}` : engine.error
    })`
  );
});
