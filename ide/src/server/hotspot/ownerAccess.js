/*
 * hotspot/ownerAccess.js — owner-workspace access decision (pure, no runtime imports).
 *
 * The owner workspace is held by one remote session at a time, but the hold is a
 * lease, not a life sentence:
 *   - the holder proves liveness with any request (heartbeat); when the lease
 *     goes stale (holder tab closed / device gone) the next remote session
 *     claims it automatically;
 *   - a second session carrying the owner recovery token takes over at once;
 *   - while the holder is alive, a second session gets honest read-only access
 *     (GETs) from the start instead of a workspace that looks usable and then
 *     fails every save/run/terminal/MCP call with a lock error. Mutations and
 *     token-bearing reads are refused with code "owner_locked" plus the exact
 *     takeover endpoint, so the UI can offer "ambil alih" instead of a dead end.
 *
 * Kept free of mbjs: imports so node tests can exercise it directly
 * (tests/owner-access.test.mjs).
 */

export const OWNER_LEASE_TTL_MS = 90 * 1000;

/* Reads that carry secrets or owner administration: never served read-only. */
const READONLY_DENY_PREFIXES = [
  "/api/agent/mcp-info",
  "/api/hotspot/status",
  "/api/hotspot/devices",
  "/api/debug",
  "/api/preferences",
  "/api/remote"
];

/* Endpoints a locked-out session may still POST to (they carry their own auth). */
const LOCKED_POST_ALLOW = [
  "/api/hotspot/owner/takeover",
  "/api/hotspot/owner/heartbeat",
  "/api/hotspot/owner/release"
];

export function ownerSessionAlive(active, nowMs, ttlMs = OWNER_LEASE_TTL_MS) {
  if (!active || !active.key) return false;
  const seen = Date.parse(active.lastSeenAt || active.claimedAt || "");
  if (!Number.isFinite(seen)) return false;
  return nowMs - seen <= ttlMs;
}

export function publicOwnerSession(active) {
  if (!active) return null;
  return {
    host: active.host || "",
    via: active.via || "",
    claimedAt: active.claimedAt || "",
    lastSeenAt: active.lastSeenAt || active.claimedAt || ""
  };
}

function tokenEquals(a, b) {
  const x = String(a || "");
  const y = String(b || "");
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/*
 * Decide one owner-app request.
 * Returns { action, mode } where action is one of:
 *   allow     — holder (or loopback): full access, refresh the lease
 *   claim     — nobody holds it (or the lease went stale): caller claims
 *   takeover  — valid recovery token presented: caller takes over
 *   readonly  — holder alive elsewhere: serve this GET, mode "readonly"
 *   deny      — holder alive elsewhere: refuse with owner_locked
 */
export function decideOwnerAccess({
  loopback = false,
  presentedKey = "",
  active = null,
  queryToken = "",
  recoveryToken = "",
  method = "GET",
  path = "/",
  nowMs = Date.now(),
  ttlMs = OWNER_LEASE_TTL_MS
} = {}) {
  if (loopback) return { action: "allow", mode: "owner", via: "loopback" };

  if (tokenEquals(queryToken, recoveryToken)) {
    return { action: "takeover", mode: "owner", via: "token" };
  }

  const alive = ownerSessionAlive(active, nowMs, ttlMs);
  if (!alive) {
    return { action: "claim", mode: "owner", via: active ? "stale-lease" : "first-claim" };
  }
  if (active.key && presentedKey && active.key === presentedKey) {
    return { action: "allow", mode: "owner", via: active.via || "cookie" };
  }

  const verb = String(method || "GET").toUpperCase();
  const cleanPath = String(path || "/");
  if (verb === "POST" && LOCKED_POST_ALLOW.includes(cleanPath)) {
    return { action: "allow", mode: "readonly", via: "owner-endpoint" };
  }
  if (verb === "GET" || verb === "HEAD") {
    if (READONLY_DENY_PREFIXES.some((p) => cleanPath === p || cleanPath.startsWith(`${p}/`))) {
      return { action: "deny", mode: "readonly", code: "owner_locked" };
    }
    return { action: "readonly", mode: "readonly", via: "locked-readonly" };
  }
  return { action: "deny", mode: "readonly", code: "owner_locked" };
}

export function ownerLockedBody(active, tokenFile) {
  return {
    ok: false,
    code: "owner_locked",
    readOnly: true,
    error:
      "Owner workspace is open on another device " +
      `(${(active && active.host) || "unknown host"} since ${(active && active.claimedAt) || "unknown"}). ` +
      "This session is read-only. Take over with the owner token " +
      `(POST /api/hotspot/owner/takeover, token in ${tokenFile}), ` +
      "or wait for the other session's lease to expire.",
    ownerSession: publicOwnerSession(active),
    takeover: { endpoint: "/api/hotspot/owner/takeover", tokenFile }
  };
}
