/*
 * hotspot/server.js — one HTTP listener per device.
 *
 * Each guest gets its own Hono app bound to its allocated port, with its own
 * session context. The app registers the *guest* route set (workspace +
 * terminal + its own hotspot identity); owner-only routes (remote providers,
 * extensions, themes, SCM, media, hotspot administration) are not registered
 * here at all, so they answer 404 instead of being reachable-but-forbidden.
 */
import { registerApiRoutes } from "../routes.js";
import { createGuestContext } from "../sessionContext.js";
import { getFaviconSvg } from "../logoAssets.js";
import { DEVICE_COOKIE, cookieHeader, hostOnly, makeDeviceCookieToken, parseCookies, verifyDeviceCookieToken } from "./identity.js";
import { isPortBusy } from "./registry.js";

const GUEST_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function guestMimeFor(filePath) {
  const idx = String(filePath || "").lastIndexOf(".");
  const ext = idx >= 0 ? filePath.slice(idx).toLowerCase() : "";
  return GUEST_MIME_TYPES[ext] || "text/plain; charset=utf-8";
}

export function createDevicePool({ registry, createHttpApp, frontend, engineStatus }) {
  const contexts = new Map(); /* deviceId -> { ctx, app, port, startedAt } */
  const portsInUse = new Set();

  /* Allocation and bind must not interleave between two devices claiming at
   * the same time, or both would pick the same free port. */
  let queue = Promise.resolve();
  function exclusive(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  function rememberPort(port) {
    portsInUse.add(Number(port));
  }

  function isRunning(deviceId) {
    return contexts.has(deviceId);
  }

  function buildApp(ctx) {
    const app = createHttpApp();
    app.use(createHttpApp.json());

    /* One device per port. Cookies are shared by host (not port), so the signed device
     * cookie is the only thing that tells devices apart: a request whose device is not this
     * port's owner is sent back to the lobby (which routes it to its OWN port) instead of
     * being served — and re-cookied as — this device's isolated workspace and terminals. */
    app.use((req, res, next) => {
      const p = String(req.path || "/");
      if (p === "/favicon.svg" || p === "/favicon.ico" || p === "/favicon.png") return next();
      const cookies = parseCookies(req.headers.cookie);
      const deviceId = verifyDeviceCookieToken(registry.secret, cookies[DEVICE_COOKIE]);
      if (deviceId === ctx.id) return next();
      if (p.startsWith("/api/")) {
        res.status(403).json({ ok: false, error: "This port belongs to another device. Open the hotspot lobby to get your own." });
        return;
      }
      const lobby = `http://${hostOnly(req.headers.host) || "127.0.0.1"}:${registry.basePort}/`;
      res.set("Cache-Control", "no-store");
      res.set("Content-Length", "0");
      res.redirect(302, lobby);
    });

    app.get("/api/version", (_req, res) => {
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, name: "Mochi IDE", ...frontend.buildInfo(), canFlush: false });
    });
    registerApiRoutes(app, ctx);


    app.get("/", (req, res) => {
      res.set("Cache-Control", "no-store");
      res.set("Set-Cookie", cookieHeader(DEVICE_COOKIE, makeDeviceCookieToken(registry.secret, ctx.id)));
      res.end(
        frontend.renderHtml({
          workspace: ctx.workspace.getWorkspace(),
          engineStatus,
          hotspot: {
            role: "guest",
            deviceId: ctx.id,
            port: ctx.port,
            stateDir: ctx.stateRoot,
            address: String(req.headers.host || "")
          }
        }),
        "text/html; charset=utf-8"
      );
    });

    app.get("/favicon.svg", (_req, res) => {
      res.set("Cache-Control", "public, max-age=86400");
      res.end(getFaviconSvg(), "image/svg+xml");
    });

    app.get("/favicon.ico", (_req, res) => {
      res.set("Cache-Control", "public, max-age=86400");
      res.set("Content-Length", "0");
      res.status(204).end("");
    });

    app.get("/vendor/vue.global.prod.js", (_req, res) => {
      const vueJs = frontend.readPublic("vendor/vue.global.prod.js");
      if (vueJs === null) {
        res.status(404).end("vue.global.prod.js not found");
        return;
      }
      res.set("Cache-Control", _req.query && _req.query.v ? "public, max-age=31536000, immutable" : "no-cache");
      res.end(vueJs, "application/javascript; charset=utf-8");
    });

    app.get("/*", (req, res) => {
      const reqPath = (req.path || "/").replace(/^\/+/, "") || "index.html";
      const data = frontend.readPublic(reqPath);
      if (data === null) {
        res.status(404).json({ error: "Not Found", path: req.path });
        return;
      }
      res.set("Cache-Control", req.query && req.query.v ? "public, max-age=31536000, immutable" : "no-cache");
      res.end(data, guestMimeFor(reqPath));
    });

    app.use((err, _req, res, _next) => {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    });

    return app;
  }

  /* The bind is the occupancy test: on failure the port is recorded as blocked
   * and the next candidate is tried (9003 taken -> 9004). */
  function tryListen(app, port) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        const pending = app.listen(Number(port), () => finish({ ok: true }));
        if (pending && typeof pending.catch === "function") {
          pending.catch((err) => finish({ ok: false, error: String(err && err.message ? err.message : err) }));
        }
      } catch (err) {
        finish({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
  }

  async function startDevice(device) {
    if (contexts.has(device.deviceId)) return { ok: true, reused: true, port: contexts.get(device.deviceId).port };
    /* If caller passed a callback via tryListen/allocatePort, bind inside pool.exclusive */
    if (!device || !device.deviceId) return { ok: false, error: "deviceId is required" };
    if (contexts.has(device.deviceId)) return { ok: true, reused: true, port: contexts.get(device.deviceId).port };

    const blocked = new Set();
    let candidate = { ...device, port: registry.allocatePort(device.deviceId, { reserved: portsInUse }) };

    while (candidate.port) {
      if (await isPortBusy(candidate.port)) {
        console.warn(`[mbbide] hotspot port ${candidate.port} already answers — trying next`);
        blocked.add(Number(candidate.port));
        candidate = {
          ...candidate,
          port: registry.allocatePort(device.deviceId, { reserved: portsInUse, blocked })
        };
        continue;
      }

      const ctx = createGuestContext({
        deviceId: device.deviceId,
        hotspotRoot: registry.root,
        port: Number(candidate.port)
      });
      const app = buildApp(ctx);
      const bound = await tryListen(app, candidate.port);

      if (bound.ok) {
        contexts.set(device.deviceId, { ctx, app, port: Number(candidate.port), startedAt: new Date().toISOString() });
        rememberPort(candidate.port);
        registry.assignPort(device.deviceId, candidate.port);
        registry.touch(device.deviceId, {});
        console.log(`[mbbide] hotspot device ${device.deviceId} -> :${candidate.port} (isolated at ${ctx.stateRoot})`);
        return { ok: true, port: Number(candidate.port), deviceId: device.deviceId, stateDir: ctx.stateRoot };
      }

      console.warn(`[mbbide] hotspot port ${candidate.port} unavailable (${bound.error}) — trying next`);
      blocked.add(Number(candidate.port));
      candidate = {
        ...candidate,
        port: registry.allocatePort(device.deviceId, { reserved: portsInUse, blocked })
      };
    }

    return { ok: false, error: `no free port in ${registry.basePort + 1}..${registry.basePort + 99}` };
  }

  function list() {
    return [...contexts.values()].map((entry) => ({
      deviceId: entry.ctx.id,
      port: entry.port,
      stateDir: entry.ctx.stateRoot,
      startedAt: entry.startedAt,
      sessions: entry.ctx.repl.status().activeSessions
    }));
  }

  function stopDevice(deviceId) {
    const entry = contexts.get(deviceId);
    if (!entry) return { ok: true };
    try {
      entry.ctx.repl.stopAll();
    } catch {
      /* ignore */
    }
    /* the net shim has no server.close(); the accept loop is detached with the
       process. Mark it stopped so a later claim re-creates the context. */
    contexts.delete(deviceId);
    return { ok: true };
  }

  return { startDevice, list, stopDevice, isRunning, portsInUse, exclusive };
}
