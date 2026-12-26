/*
 * hotspot/lobby.js — the one address a phone has to know.
 *
 * The QR encodes http://<lan-ip>:<base>/ (and the hotspot address when it
 * differs). The lobby reads the device cookie, allocates/reuses that device's
 * port, boots its listener and redirects the browser there. Ports are recorded,
 * so a reconnecting device lands back on the same one.
 */
import {
  DEVICE_COOKIE,
  cookieHeader,
  hostOnly,
  makeDeviceCookieToken,
  newDeviceId,
  parseCookies,
  verifyDeviceCookieToken
} from "./identity.js";
import { firewallHint, urlsForPort } from "./netinfo.js";

export function createLobby({ registry, createHttpApp, pool, engineStatus, isEnabled = null }) {
  function deviceIdFromRequest(req) {
    const cookies = parseCookies(req.headers.cookie);
    return verifyDeviceCookieToken(registry.secret, cookies[DEVICE_COOKIE]);
  }

  async function ensureDevice(req, { label = "" } = {}) {
    return pool.exclusive(async () => {
      let deviceId = deviceIdFromRequest(req);
      if (!deviceId) {
        /* New device: the QR's one-time join token is the ticket. A bare
         * lobby URL (guessed, photographed, or stale) no longer joins. */
        const join = registry.consumeJoinToken(String(req.query?.join || ""));
        if (!join.ok) return { ok: false, status: 401, error: join.error };
        deviceId = newDeviceId();
      }

      let registered = registry.get(deviceId);
      if (!registered) {
        const created = registry.registerDevice({
          deviceId,
          label,
          reserved: pool.portsInUse,
          host: hostOnly(req.headers.host)
        });
        if (!created.ok) return { ok: false, error: created.error };
        registered = created.device;
      }

      const started = await pool.startDevice(registered);
      if (!started.ok) return { ok: false, error: started.error };

      const device = registry.get(deviceId);
      registry.touch(deviceId, { lastSeenAt: new Date().toISOString() });
      return { ok: true, device, port: device.port, isNew: !deviceIdFromRequest(req) };
    });
  }

  function resolveRedirectHost(req, targetPort) {
    if (req.headers?.host) return hostOnly(req.headers.host);
    try {
      const info = urlsForPort(targetPort);
      if (info?.urls?.[0]?.address) return info.urls[0].address;
    } catch {
      /* fallback */
    }
    return "127.0.0.1";
  }

  const app = createHttpApp();

  /* The listener cannot be unbound on this runtime, so "off" is a gate:
   * a stopped lobby refuses joins instead of silently staying joinable. */
  app.use((req, res, next) => {
    if (isEnabled && !isEnabled() && req.path !== "/healthz") {
      res.status(503).json({ ok: false, error: "hotspot lobby is off — enable it from the owner workspace", lobby: registry.basePort });
      return;
    }
    next();
  });

  /* Scan-and-go: allocate, then hand the browser to the device's own port. */
  app.get("/", async (req, res) => {
    try {
      const out = await ensureDevice(req);
      if (!out.ok) {
        res.status(out.status || 503).json({ ok: false, error: out.error, lobby: registry.basePort });
        return;
      }
      const targetHost = resolveRedirectHost(req, out.port);
      const url = `http://${targetHost}:${out.port}/`;
      res.set("Set-Cookie", cookieHeader(DEVICE_COOKIE, makeDeviceCookieToken(registry.secret, out.device.deviceId)));
      res.set("Cache-Control", "no-store");
      res.set("Content-Length", "0");
      res.set("Connection", "close");
      res.redirect(302, url);
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Same thing as JSON — used by the isolation test and by the QR sheet. */
  app.get("/join", async (req, res) => {
    try {
      const out = await ensureDevice(req);
      if (!out.ok) {
        res.status(out.status || 503).json({ ok: false, error: out.error, lobby: registry.basePort });
        return;
      }
      const targetHost = resolveRedirectHost(req, out.port);
      res.set("Set-Cookie", cookieHeader(DEVICE_COOKIE, makeDeviceCookieToken(registry.secret, out.device.deviceId)));
      res.set("Cache-Control", "no-store");
      res.json({
        ok: true,
        lobby: registry.basePort,
        deviceId: out.device.deviceId,
        port: out.port,
        stateDir: out.device.stateDir,
        url: `http://${targetHost}:${out.port}/`
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/favicon.ico", (_req, res) => {
    res.set("Content-Length", "0");
    res.status(204).end("");
  });

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, role: "hotspot-lobby", base: registry.basePort, devices: pool.list().length, engine: engineStatus });
  });

  app.get("/api/hotspot/lobby", (_req, res) => {
    try {
      const info = urlsForPort(registry.basePort);
      res.json({
        ok: true,
        role: "hotspot-lobby",
        basePort: registry.basePort,
        urls: info.urls,
        addresses: info.info,
        firewallHint: firewallHint(registry.basePort)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.use("/api", (req, res) => {
    res.status(404).json({ error: `Hotspot lobby: no route ${req.method} ${req.path}` });
  });

  app.use((err, _req, res, _next) => {
    res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
  });

  return app;
}
