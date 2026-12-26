/*
 * hotspot/registry.js — device registry + port allocator.
 *
 * Rules (from the approved plan):
 *   - the admin listener keeps :8080;
 *   - with the hotspot workspace enabled the listener base is :9000 (lobby),
 *     and each device gets its own port from 9001 upward;
 *   - a recorded port is reused for the same device;
 *   - a port that is already taken is skipped and the next free one is used
 *     (9003 taken -> 9004), and the allocation is persisted immediately.
 *
 * Occupancy is probed by really binding the port (mochinode_net.httpServer) and
 * closing it again — never by killing a process (server.js's stale-port
 * reclaim is owner-only and must not touch somebody else's app).
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { loadNative } from "../../../vendor/sevm/node_modules/mochinode/index.js";
import { hmacSha256Hex, randomHex } from "./identity.js";
import { consumeJoinToken, issueJoinToken } from "./joinTokens.js";
import { WORKSPACE_ROOT, SEVM_ROOT } from "../paths.js";

export const DEFAULT_HOTSPOT_ROOT = `${WORKSPACE_ROOT}/.mbbide/hotspot`;
export const DEFAULT_BASE_PORT = 9000;
export const MAX_DEVICES = 98;

let net = null;
let netError = "";

async function nativeNet() {
  if (net) return net;
  try {
    net = await loadNative("mochinode_net", SEVM_ROOT);
  } catch (err) {
    netError = err instanceof Error ? err.message : String(err);
  }
  return net;
}

/* mochinode_net exports httpClose (not close); a leak here keeps the port bound
 * for the life of the process, which is why allocation no longer probes. */
function closeFd(mod, fd) {
  try {
    if (typeof mod.httpClose === "function") mod.httpClose(fd);
    else if (typeof mod.close === "function") mod.close(fd);
  } catch {
    /* best effort */
  }
}

/*
 * Is something already serving on this port?
 *
 * Measured on this machine: binding is NOT a valid occupancy test — mbjs bound
 * :9122 successfully while a Node listener held it (Windows lets the second
 * bind through), and a probe that binds can only be released with httpClose.
 * A TCP connect to loopback is unambiguous: if anything answers, it is taken.
 */
export async function isPortBusy(port) {
  const mod = await nativeNet();
  if (!mod || typeof mod.tcpConnect !== "function") return false;
  let fd;
  try {
    fd = mod.tcpConnect("127.0.0.1", Number(port));
  } catch {
    return false;
  }
  if (fd === undefined || fd === null || Number(fd) < 0) return false;
  closeFd(mod, fd);
  return true;
}

/* Kept for callers that want the positive form. */
export async function isPortFree(port) {
  return !(await isPortBusy(port));
}

function mkdirp(dir) {
  const clean = String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean) return;
  let st = null;
  try {
    st = os.stat(clean);
  } catch {
    st = null;
  }
  if (Array.isArray(st) && st[0] && Number(st[1] || 0) === 0) return;
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) mkdirp(clean.slice(0, idx));
  try {
    os.mkdir(clean, 0o755);
  } catch {
    /* exists */
  }
}

export function createRegistry({ stateRoot = DEFAULT_HOTSPOT_ROOT, basePort = DEFAULT_BASE_PORT } = {}) {
  const root = String(stateRoot).replace(/\\/g, "/").replace(/\/+$/, "");
  mkdirp(root);
  mkdirp(`${root}/devices`);

  const file = `${root}/registry.json`;
  let data = { version: 1, basePort, secret: "", devices: {}, ownerSession: null, joinTokens: {} };
  try {
    const text = std.loadFile(file);
    if (text) {
      const parsed = JSON.parse(String(text));
      data = { ...data, ...parsed };
      data.devices = parsed.devices && typeof parsed.devices === "object" ? parsed.devices : {};
    }
  } catch {
    /* first run */
  }
  data.basePort = Number(basePort) || data.basePort || DEFAULT_BASE_PORT;
  if (!data.secret) data.secret = randomHex(24);

  function save() {
    try {
      const f = std.open(file, "w");
      if (f) {
        f.puts(JSON.stringify(data, null, 2));
        f.close();
      }
    } catch {
      /* non-fatal: the in-memory registry stays authoritative for this run */
    }
  }
  save();

  function stateDirFor(deviceId) {
    return `${root}/devices/${deviceId}`;
  }

  function get(deviceId) {
    return data.devices[deviceId] || null;
  }

  function list() {
    return Object.values(data.devices).map((d) => ({ ...d }));
  }

  function touch(deviceId, patch = {}) {
    const entry = data.devices[deviceId];
    if (!entry) return null;
    Object.assign(entry, patch, { lastSeenAt: new Date().toISOString() });
    save();
    return entry;
  }

  /*
   * Pick the next candidate port for a device — pure bookkeeping.
   *
   * The bind itself is the authoritative occupancy test (see pool.startDevice):
   * probing with a temporary listener cost us the port, because mochinode_net
   * exposes no server close and the probe socket stayed bound. `reserved` holds
   * ports this process is already serving; `blocked` holds ports whose bind just
   * failed.
   */
  function allocatePort(deviceId, { reserved = new Set(), blocked = new Set(), preferred = null } = {}) {
    const base = Number(data.basePort) || DEFAULT_BASE_PORT;
    const takenByOther = (port) =>
      Object.entries(data.devices).some(([id, d]) => id !== deviceId && Number(d.port) === port);
    const usable = (port) => !reserved.has(port) && !blocked.has(port) && !takenByOther(port);

    const existing = data.devices[deviceId];
    if (preferred && Number(preferred) > 0 && usable(Number(preferred))) return Number(preferred);
    if (existing && existing.port && usable(Number(existing.port))) return Number(existing.port);

    for (let port = base + 1; port <= base + MAX_DEVICES; port += 1) {
      if (usable(port)) return port;
    }
    return null;
  }

  function assignPort(deviceId, port) {
    const entry = data.devices[deviceId];
    if (!entry) return null;
    entry.port = Number(port);
    entry.lastSeenAt = new Date().toISOString();
    save();
    return Number(port);
  }

  function registerDevice({ deviceId, label = "", reserved = new Set(), blocked = new Set(), host = "" } = {}) {
    const id = String(deviceId || "").trim();
    if (!id) return { ok: false, error: "deviceId is required" };

    const port = allocatePort(id, { reserved, blocked });
    if (!port) return { ok: false, error: `no free port in ${data.basePort + 1}..${data.basePort + MAX_DEVICES}` };

    const now = new Date().toISOString();
    const prev = data.devices[id];
    data.devices[id] = {
      deviceId: id,
      port: Number(port),
      label: label || (prev && prev.label) || `device ${id.slice(4, 10)}`,
      host: host || (prev && prev.host) || "",
      stateDir: stateDirFor(id),
      createdAt: (prev && prev.createdAt) || now,
      lastSeenAt: now
    };
    mkdirp(data.devices[id].stateDir);
    mkdirp(`${data.devices[id].stateDir}/workspace`);
    mkdirp(`${data.devices[id].stateDir}/.ide`);
    save();
    return { ok: true, device: { ...data.devices[id] } };
  }

  /* Re-number a device whose recorded port could not be bound (e.g. taken while offline). */
  function reassignPort(deviceId, reserved = new Set(), blocked = new Set()) {
    const port = allocatePort(deviceId, { reserved, blocked });
    return port ? assignPort(deviceId, port) : null;
  }

  function removeDevice(deviceId) {
    if (!data.devices[deviceId]) return false;
    delete data.devices[deviceId];
    save();
    return true;
  }

  return {
    kind: "hotspot-registry",
    root,
    file,
    get basePort() {
      return Number(data.basePort);
    },
    set basePort(value) {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) data.basePort = n;
    },
    get secret() {
      return data.secret;
    },
    get ownerSession() {
      return data.ownerSession || null;
    },
    setOwnerSession(session) {
      const now = new Date().toISOString();
      data.ownerSession = session ? { ...session, claimedAt: now, lastSeenAt: now } : null;
      save();
      return data.ownerSession;
    },
    /* Heartbeat: the holder's lease stays alive while it keeps asking.
     * Caller throttles; this only stamps + persists. */
    touchOwnerSession() {
      if (!data.ownerSession) return null;
      data.ownerSession.lastSeenAt = new Date().toISOString();
      save();
      return data.ownerSession;
    },
    /* One-time lobby join tokens for the QR (hashes only, see joinTokens.js). */
    issueJoinToken() {
      const hash = (token) => hmacSha256Hex(data.secret, `join:${token}`);
      const issued = issueJoinToken(data.joinTokens || {}, { hash, random: randomHex });
      data.joinTokens = issued.store;
      save();
      return { token: issued.token, expiresAt: new Date(issued.expiresAt).toISOString() };
    },
    consumeJoinToken(token) {
      const hash = (t) => hmacSha256Hex(data.secret, `join:${t}`);
      const result = consumeJoinToken(data.joinTokens || {}, token, { hash });
      data.joinTokens = result.store;
      save();
      return result.ok ? { ok: true } : { ok: false, error: result.error };
    },
    save,
    stateDirFor,
    get,
    list,
    touch,
    registerDevice,
    reassignPort,
    removeDevice,
    allocatePort,
    assignPort
  };
}

export function hotspotRootFromEnv() {
  try {
    const root = typeof std.getenv === "function" ? std.getenv("MBBIDE_STATE_ROOT") : "";
    return root ? String(root).replace(/\\/g, "/") : DEFAULT_HOTSPOT_ROOT;
  } catch {
    return DEFAULT_HOTSPOT_ROOT;
  }
}

export function basePortFromEnv() {
  try {
    const raw = typeof std.getenv === "function" ? std.getenv("HOTSPOT_BASE") : "";
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_BASE_PORT;
  } catch {
    return DEFAULT_BASE_PORT;
  }
}
