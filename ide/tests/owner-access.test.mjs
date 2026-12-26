/* Owner lease + hotspot join tokens (pure modules, plain Node). */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { decideOwnerAccess, ownerLockedBody, OWNER_LEASE_TTL_MS } from "../src/server/hotspot/ownerAccess.js";
import { issueJoinToken, consumeJoinToken, JOIN_TOKEN_TTL_MS } from "../src/server/hotspot/joinTokens.js";

const now = 1_800_000_000_000;
const active = { key: "k1", host: "device-a", via: "first-claim", claimedAt: new Date(now - 1000).toISOString(), lastSeenAt: new Date(now - 1000).toISOString() };
const base = { active, recoveryToken: "secret-token", nowMs: now };

// loopback always owner
assert.equal(decideOwnerAccess({ ...base, loopback: true, method: "POST", path: "/api/terminal/exec" }).action, "allow");
// holder cookie: full access
assert.equal(decideOwnerAccess({ ...base, presentedKey: "k1", method: "POST", path: "/api/terminal/exec" }).mode, "owner");
// second session, holder alive: GET readonly, mutation denied, secrets denied
assert.equal(decideOwnerAccess({ ...base, method: "GET", path: "/" }).action, "readonly");
assert.equal(decideOwnerAccess({ ...base, method: "POST", path: "/api/terminal/exec" }).action, "deny");
assert.equal(decideOwnerAccess({ ...base, method: "GET", path: "/api/agent/mcp-info" }).action, "deny");
assert.equal(decideOwnerAccess({ ...base, method: "POST", path: "/api/hotspot/owner/takeover" }).action, "allow");
// valid recovery token takes over; wrong token does not
assert.equal(decideOwnerAccess({ ...base, queryToken: "secret-token", method: "GET", path: "/" }).action, "takeover");
assert.equal(decideOwnerAccess({ ...base, queryToken: "nope-nope-no", method: "GET", path: "/" }).action, "readonly");
// stale lease: next session claims automatically
const stale = { ...active, lastSeenAt: new Date(now - OWNER_LEASE_TTL_MS - 1).toISOString() };
assert.equal(decideOwnerAccess({ ...base, active: stale, method: "POST", path: "/api/terminal/exec" }).action, "claim");
// no holder: first claim
assert.equal(decideOwnerAccess({ ...base, active: null, method: "GET", path: "/" }).action, "claim");
// locked body never leaks the session key
const body = ownerLockedBody(active, "/state/owner.token");
assert.equal(body.code, "owner_locked");
assert.equal(JSON.stringify(body).includes("k1"), false);

// join tokens: one-time, expiring, hash-only storage
const hash = (t) => createHash("sha256").update(t).digest("hex");
let n = 0;
const random = () => `tok${(n += 1)}`;
const issued = issueJoinToken({}, { hash, random, nowMs: now });
assert.equal(JSON.stringify(issued.store).includes(issued.token), false);
assert.equal(consumeJoinToken(issued.store, issued.token, { hash, nowMs: now + 1000 }).ok, true);
const replay = consumeJoinToken(issued.store, issued.token, { hash, nowMs: now + 1000 });
assert.equal(consumeJoinToken(replay.store, issued.token, { hash, nowMs: now + 2000 }).ok, false);
assert.equal(consumeJoinToken(issued.store, issued.token, { hash, nowMs: now + JOIN_TOKEN_TTL_MS + 1 }).ok, false);
assert.equal(consumeJoinToken(issued.store, "", { hash, nowMs: now }).ok, false);
assert.equal(consumeJoinToken(issued.store, "guessed", { hash, nowMs: now }).ok, false);

console.log("owner-access.test.mjs: all assertions passed");
