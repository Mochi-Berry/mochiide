/*
 * src/server.js — MochiBerry BundleIDE (HVM Stack: Hono + VueJS + MochiBerry)
 *
 * Run directly with MochiBerry (no Node.js required):
 *   E:/bcf/mochiberry/build_manual/mbjs.exe -m src/server.js
 *
 * Listeners:
 *   :8080 (or ADMIN_PORT)     owner workspace — one device at a time
 *   :9000 (or HOTSPOT_BASE)   hotspot lobby — hands each phone its own port
 *   :9001, :9002, …           one isolated workspace per device
 * Enable the hotspot workspace with MBBIDE_HOTSPOT=1 (or POST /api/hotspot/enable).
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec, require } from "../vendor/sevm/node_modules/mochinode/index.js";
import { registerApiRoutes } from "./server/routes.js";
import { registerMcpRoutes } from "./server/mcpServer.js";
import { apiLogMiddleware, bootEnvironment, bootFinish, bootStep, captureConsole, loadGapJournal, logBoot, registerFeatureRequirements, setToolAvailability } from "./server/debugLog.js";
import { listAllExtensions, listAllThemes } from "./server/extensionService.js";
import { getEngineStatus } from "./server/mochiberryService.js";
import { initMbjsReplService } from "./server/mbjsReplService.js";
import { getWorkspace } from "./server/workspaceService.js";
import { createFrontendCache } from "./server/frontendCache.js";
import { MOCHI_IDE_VERSION } from "./version.js";
import { getFaviconSvg, syncBrandLogos } from "./server/logoAssets.js";
import { OWNER_CONTEXT } from "./server/sessionContext.js";
import { basePortFromEnv, createRegistry, hotspotRootFromEnv } from "./server/hotspot/registry.js";
import { createDevicePool } from "./server/hotspot/server.js";
import { createLobby } from "./server/hotspot/lobby.js";
import { firewallHint, listAddresses, urlsForPort } from "./server/hotspot/netinfo.js";
import {
  OWNER_COOKIE,
  cookieHeader,
  isLoopbackHost,
  newDeviceId,
  parseCookies,
  randomHex
} from "./server/hotspot/identity.js";

import { SEVM_ROOT, IS_WINDOWS, PLATFORM, fileUrlToPath } from "./server/paths.js";
import { decideOwnerAccess, ownerLockedBody, publicOwnerSession } from "./server/hotspot/ownerAccess.js";
/* Dynamic imports are cwd-relative on mbjs, so resolve the bridge by file URL
 * (the import runs while cwd is temporarily SEVM_ROOT). file:///E:/x -> E:/x, file:///opt/x -> /opt/x */
const SELF_DIR = fileUrlToPath(import.meta.url).split("/").slice(0, -1).join("/");
const HONO_SERVER_PATH = `${SELF_DIR}/server/honoServer.js`;
/* The recovery token lives beside the hotspot registry, not inside the owner's
 * .ide tree, so the owner deploy state stays exactly as it was. */
const OWNER_TOKEN_FILE = `${hotspotRootFromEnv()}/owner.token`;

function cwdString() {
  const c = os.getcwd();
  return (Array.isArray(c) ? String(c[0]) : String(c)).replace(/\\/g, "/");
}

function dirExists(path) {
  try {
    const st = os.stat(String(path));
    if (Array.isArray(st)) {
      return st[0] !== null && st[0] !== undefined && Number(st[1] || 0) === 0;
    }
    return Boolean(st);
  } catch {
    return false;
  }
}

function env(name, fallback = "") {
  try {
    const value = typeof std.getenv === "function" ? std.getenv(name) : "";
    return value === undefined || value === null || value === "" ? fallback : String(value);
  } catch {
    return fallback;
  }
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

function isMbjsPid(pid) {
  if (!IS_WINDOWS) {
    try {
      const out = exec(`cat /proc/${Number(pid)}/comm 2>/dev/null || ps -p ${Number(pid)} -o comm=`, { mergeStderr: true });
      return /\bmbjs\b/.test(String(out.stdout || ""));
    } catch {
      return false;
    }
  }
  try {
    const out = exec(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { mergeStderr: true });
    return /mbjs\.exe/i.test(String(out.stdout || ""));
  } catch {
    return false;
  }
}

/* POSIX: PIDs listening on a TCP port, from lsof or fuser when the host has one. */
function posixPortPids(port) {
  const res = exec(`lsof -t -iTCP:${Number(port)} -sTCP:LISTEN 2>/dev/null || fuser ${Number(port)}/tcp 2>/dev/null`, { mergeStderr: true });
  return new Set(String(res.stdout || "").split(/[^0-9]+/).filter((p) => Number(p) > 0));
}

function reclaimStalePortListener(port, { mbjsOnly = false } = {}) {
  if (!IS_WINDOWS) {
    try {
      let killedAny = false;
      for (const pid of posixPortPids(port)) {
        if (Number(pid) === Number(os.getpid ? os.getpid() : 0)) continue;
        if (mbjsOnly && !isMbjsPid(pid)) continue;
        console.warn(`[mbbide] Port ${port} held by stale PID ${pid} — terminating it...`);
        exec(`kill ${Number(pid)}`, { mergeStderr: true });
        killedAny = true;
      }
      if (killedAny && typeof os.sleep === "function") os.sleep(250);
      return killedAny;
    } catch {
      return false;
    }
  }
  try {
    const probe = exec(`netstat -ano -p TCP | findstr :${port} | findstr LISTENING`, { mergeStderr: true });
    const pids = new Set();
    for (const line of String(probe.stdout || "").split(/\r?\n/)) {
      const m = /\bLISTENING\s+(\d+)\s*$/i.exec(line.trim());
      if (m && Number(m[1]) > 0) pids.add(m[1]);
    }
    if (pids.size === 0) return false;
    let killedAny = false;
    for (const pid of pids) {
      if (mbjsOnly && !isMbjsPid(pid)) {
        console.warn(`[mbbide] Port ${port} held by PID ${pid} (not mbjs.exe) — skipping kill`);
        continue;
      }
      console.warn(`[mbbide] Port ${port} held by stale PID ${pid} — terminating it...`);
      exec(`taskkill /F /PID ${pid}`, { mergeStderr: true });
      killedAny = true;
    }
    if (killedAny && typeof os.sleep === "function") os.sleep(250);
    return killedAny;
  } catch {
    return false;
  }
}

function tryListen(targetApp, port) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const pending = targetApp.listen(Number(port), () => finish({ ok: true, port: Number(port) }));
      if (pending && typeof pending.catch === "function") {
        pending.catch((err) => finish({ ok: false, error: String(err && err.message ? err.message : err) }));
      }
    } catch (err) {
      finish({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}

function urlsForPortSafe(port) {
  try {
    return urlsForPort(port);
  } catch {
    return { port, urls: [], info: { available: false, addresses: [], reachable: [], hotspot: [], lan: [], error: "" } };
  }
}

function mimeFor(filePath) {
  const idx = filePath.lastIndexOf(".");
  const ext = idx >= 0 ? filePath.slice(idx).toLowerCase() : "";
  return MIME_TYPES[ext] || "text/plain; charset=utf-8";
}

function writeText(path, text) {
  try {
    const f = std.open(path, "w");
    if (f) {
      f.puts(text);
      f.close();
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

/* boot.log: which tools the IDE features rely on are on PATH (git for Source Control / clone,
 * curl|wget for Open VSX, unzip|bsdtar for .vsix, ssh for git over ssh ...).
 * The result also feeds debugLog's feature registry: a feature whose tools are
 * missing is reported blocked in /api/debug/features and gaps.log. */
function logToolInventory() {
  const tools = ["git", "curl", "wget", "unzip", "bsdtar", "tar", "zip", "ssh", "sh", "bash", "node", "npm", "python3", "gcc", "clang", "make", "cmake", "busybox"];
  try {
    // one '##name' marker per tool, then its path when found (where / command -v)
    const cmd = IS_WINDOWS
      ? tools.map((t) => `echo ##${t} & where ${t} 2>nul`).join(" & ")
      : tools.map((t) => `echo "##${t}"; command -v ${t} 2>/dev/null`).join("; ");
    const out = String(exec(cmd, { mergeStderr: true }).stdout || "");
    const foundTools = [];
    const missingTools = [];
    const foundLines = [];
    let current = "";
    let hit = "";
    const flush = () => { if (current) (hit ? (foundTools.push(current), foundLines.push(`${current}:${hit}`)) : missingTools.push(current)); };
    for (const raw of out.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("##")) { flush(); current = line.slice(2); hit = ""; continue; }
      if (current && line && !hit && !/could not find/i.test(line)) hit = line;
    }
    flush();
    logBoot("tools", { found: foundLines.join(" "), missing: missingTools.join(" ") || undefined });
    const ver = String(exec(IS_WINDOWS ? "git --version & curl --version" : "git --version 2>&1; curl --version 2>&1 | head -1", { mergeStderr: true }).stdout || "");
    logBoot("tools.versions", { out: ver.trim().split(/\r?\n/).filter((l) => /git version|^curl /.test(l)).join(" ; ") });
    // features that cannot work on this host (needs the tools above)
    registerFeatureRequirements({
      "scm.clone": { tools: ["git"], why: "Git clone / Source Control butuh git di PATH" },
      "scm.git": { tools: ["git"], why: "status, diff, commit, branch, push/target remote perlu git" },
      "ssh.remote": { tools: ["ssh"], why: "git over SSH / host list lewat ssh" },
      "openvsx.marketplace": { tools: ["curl|wget"], why: "pasang ekstensi / tema perlu unduh (.vsix / .zip)" },
      "vsix.unpack": { tools: ["unzip|bsdtar|tar"], why: "ekstensi .vsix harus di-unpack saat install" },
      "build.rspack": { tools: ["node"], why: "Rspack dev / build dijalankan oleh node" },
      "package.npm": { tools: ["npm", "node"], why: "npm install di project HVM Rspack" },
      "terminal.posix-shell": { tools: ["sh|bash|busybox"], why: "shell POSIX untuk /api/terminal/exec" },
      "native.cc-compile": { tools: ["gcc|clang", "make"], why: "project C99 + MBJS Hybrid compile native" },
      "cmake.build": { tools: ["cmake", "make"], why: "project CMake" },
      "python.run": { tools: ["python3"], why: "project Python" },
      "archive.zip": { tools: ["zip", "unzip"], why: "ekspor tema .zip" },
      "archive.tar": { tools: ["tar"], why: "pack/unpack tar.gz" }
    });
    setToolAvailability(foundTools, missingTools);
    return { ok: true, foundTools, missingTools };
  } catch (err) {
    logBoot("tools.FAIL", { error: err });
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

async function main() {
  captureConsole();
  // gaps.log journal replay: counts, first/last time and feature states continue
  // across restarts, so "which features are still missing" survives reboots
  const journal = bootStep("gaps.journal-replay", () => loadGapJournal());
  logBoot("gaps.restore", { journalLines: journal.restored });
  bootEnvironment({ version: MOCHI_IDE_VERSION, sevmRoot: SEVM_ROOT, windows: IS_WINDOWS });
  const initialCwd = cwdString();
  /* The net shim resolves `mochinode_net.dll` from the working directory when
   * honoServer.js is first imported (it wraps SEVM's createServer). Import it
   * with cwd=SEVM_ROOT, then return to the IDE root. */
  const needsSevmCwd = dirExists(`${SEVM_ROOT}/mochi_modules`);

  if (needsSevmCwd && typeof os.chdir === "function") {
    os.chdir(SEVM_ROOT);
  }

  const fs = await bootStep("sevm.fs", () => require("fs", SEVM_ROOT));
  const { default: createHttpApp } = await bootStep("http.hono-import", () => import(HONO_SERVER_PATH));

  if (needsSevmCwd && typeof os.chdir === "function") {
    os.chdir(initialCwd);
  }

  const initialEngineStatus = bootStep("engine.status", () => getEngineStatus(true));
  await bootStep("native.mochiproc", () => initMbjsReplService());
  const brandAssets = bootStep("brand.logos", () => syncBrandLogos());
  const frontend = bootStep("frontend.cache", () => createFrontendCache(fs, { faviconUrl: brandAssets.faviconUrl, version: MOCHI_IDE_VERSION }));
  bootStep("workspace.restore", () => {
    const ws = getWorkspace() || {};
    return { ok: true, count: (ws.savedProjects || []).length, projectOpen: Boolean(ws.projectOpen) };
  });
  const serverStartedAt = Date.now();

  /* ---------------- hotspot service ---------------- */
  const registry = bootStep("hotspot.registry", () => createRegistry({ stateRoot: hotspotRootFromEnv(), basePort: basePortFromEnv() }));
  const pool = createDevicePool({ registry, createHttpApp, frontend, engineStatus: initialEngineStatus });

  const ownerRecoveryToken = registry.secret.slice(0, 24);
  writeText(OWNER_TOKEN_FILE, ownerRecoveryToken);
  if (!registry.ownerSession) registry.setOwnerSession(null);

  let lobbyPort = null;
  const lobbyApp = createLobby({ registry, createHttpApp, pool, engineStatus: initialEngineStatus, isEnabled: () => hotspotService.enabled });

  const hotspotService = {
    enabled: false,
    state: "off",
    lastError: "",
    /* Fresh one-time join URLs for the QR: LAN address + ?join=<token>.
     * The owner recovery token never rides in a QR. */
    joinUrls(port) {
      const info = urlsForPortSafe(port);
      if (!info.urls.length) return { joinUrls: [], joinExpiresAt: "", addresses: info.info };
      const issued = registry.issueJoinToken();
      return {
        joinUrls: info.urls.map((u) => ({ ...u, url: `${u.url}?join=${issued.token}` })),
        joinExpiresAt: issued.expiresAt,
        addresses: info.info
      };
    },
    get basePort() {
      return lobbyPort || registry.basePort;
    },
    async start({ basePort } = {}) {
      if (hotspotService.enabled && lobbyPort) {
        const join = hotspotService.joinUrls(lobbyPort);
        return {
          ok: true,
          alreadyRunning: true,
          state: "on",
          basePort: lobbyPort,
          urls: urlsForPortSafe(lobbyPort).urls,
          ...join,
          firewallHint: firewallHint(lobbyPort)
        };
      }
      hotspotService.state = "starting";
      hotspotService.lastError = "";
      const requestedPort = Number(basePort) || registry.basePort;
      if (basePort && Number(basePort) !== registry.basePort) {
        registry.basePort = Number(basePort);
        registry.save();
      }

      const tryCandidates = [requestedPort];
      for (let p = requestedPort + 1; p <= requestedPort + 98; p += 1) {
        if (!pool.portsInUse.has(p)) tryCandidates.push(p);
      }

      let boundPort = null;
      let lastError = "";

      for (let i = 0; i < tryCandidates.length; i += 1) {
        const candidate = tryCandidates[i];
        let res = await tryListen(lobbyApp, candidate);
        if (!res.ok && i === 0) {
          const reclaimed = reclaimStalePortListener(candidate, { mbjsOnly: true });
          if (reclaimed) {
            res = await tryListen(lobbyApp, candidate);
          }
        }
        if (res.ok) {
          boundPort = candidate;
          console.log(`[mbbide] hotspot lobby listening on http://0.0.0.0:${boundPort}`);
          break;
        }
        lastError = res.error || `port ${candidate} unavailable`;
        console.warn(`[mbbide] hotspot lobby bind ${candidate} failed (${lastError}) — trying next free port`);
      }

      if (!boundPort) {
        hotspotService.state = "off";
        hotspotService.lastError = lastError || "No free lobby port available";
        return { ok: false, state: "off", error: hotspotService.lastError, basePort: requestedPort };
      }

      lobbyPort = boundPort;
      if (registry.basePort !== boundPort) {
        registry.basePort = boundPort;
        registry.save();
      }
      hotspotService.enabled = true;
      hotspotService.state = "on";
      const join = hotspotService.joinUrls(boundPort);
      if (!join.joinUrls.length) {
        hotspotService.lastError =
          (join.addresses && join.addresses.error) || "no LAN/hotspot IPv4 address found";
      }
      return {
        ok: true,
        state: "on",
        basePort: boundPort,
        urls: urlsForPortSafe(boundPort).urls,
        ...join,
        error: hotspotService.lastError || undefined,
        firewallHint: firewallHint(boundPort)
      };
    },
    /* Stop = gate the lobby (listener stays bound on this runtime, joins are
     * refused) and say so honestly instead of pretending the port closed. */
    stop() {
      hotspotService.enabled = false;
      hotspotService.state = "off";
      return { ok: true, state: "off", enabled: false, basePort: lobbyPort || registry.basePort };
    },
    status() {
      const effectivePort = lobbyPort || registry.basePort;
      const info = urlsForPortSafe(effectivePort);
      const join = hotspotService.enabled
        ? hotspotService.joinUrls(effectivePort)
        : { joinUrls: [], joinExpiresAt: "" };
      return {
        ok: true,
        enabled: hotspotService.enabled,
        state: hotspotService.state,
        error: hotspotService.lastError || undefined,
        basePort: effectivePort,
        lobbyPort,
        urls: info.urls,
        ...join,
        addresses: info.info,
        firewallHint: firewallHint(effectivePort),
        ownerSession: publicOwnerSession(registry.ownerSession),
        ownerRecoveryTokenFile: OWNER_TOKEN_FILE,
        devices: hotspotService.devices().devices
      };
    },
    devices() {
      const running = new Map(pool.list().map((d) => [d.deviceId, d]));
      const devices = registry.list().map((d) => {
        const live = running.get(d.deviceId);
        const urls = urlsForPortSafe(d.port).urls;
        return {
          deviceId: d.deviceId,
          label: d.label,
          port: Number(d.port),
          host: d.host || "",
          address: urls[0] ? urls[0].address : "",
          url: urls[0] ? urls[0].url : `http://127.0.0.1:${d.port}/`,
          urls: urls.map((u) => u.url),
          stateDir: d.stateDir,
          createdAt: d.createdAt,
          lastSeenAt: d.lastSeenAt,
          running: Boolean(live),
          terminalSessions: live ? live.sessions : 0
        };
      });
      return { ok: true, basePort: lobbyPort || registry.basePort, devices };
    },
    async prepareDevice({ label = "" } = {}) {
      return pool.exclusive(async () => {
        const deviceId = newDeviceId();
        const created = registry.registerDevice({ deviceId, label, reserved: pool.portsInUse });
        if (!created.ok) return { ok: false, error: created.error };
        const started = await pool.startDevice(created.device);
        if (!started.ok) return { ok: false, error: started.error };
        const urls = urlsForPortSafe(started.port || created.device.port).urls;
        const actualPort = started.port || created.device.port;
        return {
          ok: true,
          deviceId,
          port: actualPort,
          stateDir: created.device.stateDir,
          url: urls[0] ? urls[0].url : `http://127.0.0.1:${actualPort}/`,
          urls: urls.map((u) => u.url)
        };
      });
    }
  };

  OWNER_CONTEXT.hotspot = hotspotService;

  /* ---------------- owner app ---------------- */
  const app = createHttpApp();
  app.use(createHttpApp.json());
  app.use(apiLogMiddleware); // .ide/logs/parameter.log: every /api call, terminal stdin/stdout

  /*
   * Owner exclusivity as a lease (see hotspot/ownerAccess.js): loopback is
   * always allowed; the first remote browser claims the session and keeps it
   * alive with any request (heartbeat). A second session with the owner
   * recovery token takes over at once; a second session without it gets
   * honest read-only access while the holder is alive, and claims the
   * workspace automatically once the holder's lease goes stale. Mutations
   * from a read-only session are refused with code "owner_locked" and the
   * takeover endpoint, instead of every save/run/terminal/MCP call failing
   * behind a UI that looked fully usable.
   */
  let lastOwnerTouchMs = 0;
  const touchOwnerLease = () => {
    const now = Date.now();
    if (now - lastOwnerTouchMs < 5000) return;
    lastOwnerTouchMs = now;
    registry.touchOwnerSession();
  };
  const claimOwnerSession = (req, res, via) => {
    const cookies = parseCookies(req.headers.cookie);
    const key = cookies[OWNER_COOKIE] || randomHex(12);
    registry.setOwnerSession({ key, host: String(req.headers.host || ""), via });
    lastOwnerTouchMs = Date.now();
    res.set("Set-Cookie", cookieHeader(OWNER_COOKIE, key));
    req.ownerAccess = { mode: "owner", via };
  };

  app.use((req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const decision = decideOwnerAccess({
      loopback: isLoopbackHost(req.headers.host),
      presentedKey: cookies[OWNER_COOKIE] || "",
      active: registry.ownerSession,
      queryToken: String(req.query?.owner || ""),
      recoveryToken: ownerRecoveryToken,
      method: req.method,
      path: req.path || "/"
    });
    if (decision.action === "allow") {
      req.ownerAccess = { mode: decision.mode, via: decision.via };
      if (decision.mode === "owner" && decision.via !== "loopback") touchOwnerLease();
      return next();
    }
    if (decision.action === "claim" || decision.action === "takeover") {
      claimOwnerSession(req, res, decision.via);
      return next();
    }
    if (decision.action === "readonly") {
      req.ownerAccess = { mode: "readonly", ownerSession: publicOwnerSession(registry.ownerSession) };
      return next();
    }
    res.status(409).json(ownerLockedBody(registry.ownerSession, OWNER_TOKEN_FILE));
  });

  /* Owner session endpoints. Registered before registerApiRoutes: its
   * /api/* fallback used to swallow /api/hotspot/owner/release entirely. */
  app.get("/api/hotspot/owner/status", (req, res) => {
    res.json({
      ok: true,
      mode: (req.ownerAccess && req.ownerAccess.mode) || "owner",
      ownerSession: publicOwnerSession(registry.ownerSession),
      tokenFile: OWNER_TOKEN_FILE
    });
  });
  app.post("/api/hotspot/owner/heartbeat", (req, res) => {
    if (req.ownerAccess && req.ownerAccess.mode === "owner") touchOwnerLease();
    res.json({
      ok: true,
      mode: (req.ownerAccess && req.ownerAccess.mode) || "owner",
      ownerSession: publicOwnerSession(registry.ownerSession)
    });
  });
  app.post("/api/hotspot/owner/takeover", (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const token = String(body.token || req.query?.owner || "");
    if (!token || token !== ownerRecoveryToken) {
      res.status(401).json({ ok: false, error: `Owner token required (see ${OWNER_TOKEN_FILE} on the host).` });
      return;
    }
    claimOwnerSession(req, res, "token");
    res.json({ ok: true, mode: "owner", ownerSession: publicOwnerSession(registry.ownerSession) });
  });
  app.post("/api/hotspot/owner/release", (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const active = registry.ownerSession;
    if (active && active.key !== cookies[OWNER_COOKIE] && !isLoopbackHost(req.headers.host)) {
      res.status(409).json(ownerLockedBody(active, OWNER_TOKEN_FILE));
      return;
    }
    registry.setOwnerSession(null);
    res.json({ ok: true, released: true });
  });

  /* Version / build info: the web UI polls this to notice it is running a stale build
   * (e.g. a tab left open on 8080 / 8090 / 9000 across an update) and offers a flush. */
  app.get("/api/version", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, name: "Mochi IDE", ...frontend.buildInfo(), serverStartedAt });
  });

  /* Delete cache: drop the in-memory frontend cache and rebuild the bundle from disk.
   * Shared by the owner server and every hotspot device port (same frontend object). */
  app.post("/api/cache/flush", (_req, res) => {
    const result = frontend.flush();
    console.log("[mbbide] cache flushed: build " + result.previousBuildId + " -> " + result.buildId + " in " + result.buildMs + "ms");
    res.set("Cache-Control", "no-store");
    res.json(result);
  });

  // MCP endpoint for agents (POST /mcp) + live-UI bridge for the MochiCode Inspector.
  // Before registerApiRoutes: it ends with the /api/* "endpoint not found" fallback.
  registerMcpRoutes(app, { version: MOCHI_IDE_VERSION });
  registerApiRoutes(app, OWNER_CONTEXT);

  app.get("/", (req, res) => {
    const html = frontend.renderHtml({
      workspace: getWorkspace(),
      engineStatus: initialEngineStatus,
      host: { platform: PLATFORM, binaryName: IS_WINDOWS ? "mbjs.exe" : "mbjs" },
      ownerAccess: req.ownerAccess || { mode: "owner" },
      hotspot: {
        role: "owner",
        enabled: hotspotService.enabled,
        basePort: registry.basePort
      }
    });
    res.set("Cache-Control", "no-store");
    res.end(html, "text/html; charset=utf-8");
  });

  app.get("/favicon.png", (_req, res) => {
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
    // Versioned URLs (?v=<buildId>) never change; everything else revalidates so a
    // flushed / updated build is picked up on the next load instead of up to an hour later.
    res.set("Cache-Control", req.query && req.query.v ? "public, max-age=31536000, immutable" : "no-cache");
    res.end(data, mimeFor(reqPath));
  });

  app.use((err, _req, res, _next) => {
    console.error("[mbbide] Request error:", err);
    res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
  });

  /* ADMIN_PORT / MBBIDE_PORT only: a generic PORT from the surrounding shell
   * (CI runners set one) must not move the IDE off its documented :8080. */
  const PORT = Number(env("ADMIN_PORT", env("MBBIDE_PORT", "8080"))) || 8080;

  /* net's listen() only returns when serving stops; resolve on the callback
   * instead, so boot can continue to the hotspot listeners. */
  const startServer = () =>
    new Promise((resolve, reject) => {
      try {
        const pending = app.listen(PORT, () => {
          console.log(`MBBIDE (HVM) listening on http://127.0.0.1:${PORT}`);
          console.log(`  runtime : ${initialEngineStatus.version}`);
          console.log(`  binary  : ${initialEngineStatus.binaryPath}`);
          console.log(`  hotspot : ${env("MBBIDE_HOTSPOT", "") === "1" ? `starting base :${registry.basePort}` : "disabled (MBBIDE_HOTSPOT=1 to enable)"}`);
          logBoot("listen", { port: PORT, runtime: initialEngineStatus.version, binary: initialEngineStatus.binaryPath });
          resolve(true);
        });
        if (pending && typeof pending.catch === "function") pending.catch(reject);
      } catch (err) {
        reject(err);
      }
    });

  let serverListening = false;
  try {
    await startServer();
    serverListening = true;
  } catch (err) {
    const reclaimed = reclaimStalePortListener(PORT);
    if (reclaimed) {
      try {
        await startServer();
        serverListening = true;
      } catch (retryErr) {
        console.error(`[mbbide] Retry listen on port ${PORT} failed:`, retryErr);
        bootFinish({ fatal: "listen retry failed" });
        return;
      }
    }
    if (!serverListening) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[mbbide] FAILED to bind port ${PORT}: ${msg}`);
      console.error(IS_WINDOWS ? `[mbbide] Run in cmd: taskkill /F /IM mbjs.exe` : `[mbbide] Run: pkill -x mbjs`);
      bootFinish({ fatal: `port ${PORT} busy` });
      return;
    }
  }

  // after the port is up (the page can already load): inventory that boot.log keeps for tracing
  bootStep("tools.inventory", () => logToolInventory());
  bootStep("extensions.scan", () => {
    const { extensions = [] } = listAllExtensions() || {};
    const broken = extensions.filter((e) => e.native && !e.native.compatible).map((e) => e.id);
    logBoot("extensions", {
      count: extensions.length,
      enabled: extensions.filter((e) => e.enabled).length,
      incompatible: broken.join(", ") || undefined,
      ids: extensions.map((e) => `${e.id}@${e.version}`).join(", ") || undefined
    });
    return { ok: true, count: extensions.length };
  });
  bootStep("themes.scan", () => {
    const t = listAllThemes() || {};
    const list = t.themes || t.list || (Array.isArray(t) ? t : []);
    return { ok: true, count: Array.isArray(list) ? list.length : 0 };
  });

  /* Hotspot workspace: on by default only when asked. */
  if (env("MBBIDE_HOTSPOT", "") === "1") {
    const started = await hotspotService.start({});
    if (!started.ok) console.error(`[mbbide] hotspot start failed: ${started.error}`);
    else {
      for (const u of started.urls || []) console.log(`  hotspot ${u.kind}: ${u.url}`);
      console.log(`  ${firewallHint(registry.basePort).split("\n")[0]}`);
    }
    const addrs = listAddresses();
    if (!addrs.available) console.warn(`[mbbide] hotspot: ${addrs.error}`);
  }
  bootFinish({ port: PORT });
}

main().catch((err) => {
  logBoot("boot.FATAL", { error: err });
  bootFinish({ fatal: true });
  console.error("[mbbide] boot failed:", err);
});
