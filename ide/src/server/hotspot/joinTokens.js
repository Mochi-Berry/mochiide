/*
 * hotspot/joinTokens.js — one-time, short-lived lobby join tokens (pure).
 *
 * The join QR used to encode the bare lobby URL: anyone on the LAN who saw
 * (or guessed) the address could join forever, and the only other token in
 * the system was the owner recovery token, which must never ride in a QR.
 * Now the QR carries ?join=<token>: issued by the owner session, valid for
 * JOIN_TOKEN_TTL_MS, and consumed by the first device that redeems it.
 * Only a hash of the token is stored (registry.json), never the token.
 *
 * Pure helpers with injected hash/random so node tests can cover them
 * (tests/owner-access.test.mjs).
 */

export const JOIN_TOKEN_TTL_MS = 10 * 60 * 1000;
export const MAX_JOIN_TOKENS = 32;

export function pruneJoinTokens(store, nowMs) {
  const out = {};
  for (const [hash, entry] of Object.entries(store || {})) {
    if (entry && !entry.usedAt && Number(entry.expiresAt) > nowMs) out[hash] = entry;
  }
  return out;
}

/* Issue a token into `store` (mutated). Returns { token, expiresAt, store }. */
export function issueJoinToken(store, { hash, random, nowMs = Date.now(), ttlMs = JOIN_TOKEN_TTL_MS } = {}) {
  const token = random(12);
  const expiresAt = nowMs + ttlMs;
  let next = pruneJoinTokens(store, nowMs);
  const hashes = Object.keys(next);
  if (hashes.length >= MAX_JOIN_TOKENS) {
    hashes.sort((a, b) => Number(next[a].expiresAt) - Number(next[b].expiresAt));
    for (const h of hashes.slice(0, hashes.length - MAX_JOIN_TOKENS + 1)) delete next[h];
  }
  next[hash(token)] = { issuedAt: nowMs, expiresAt, usedAt: 0 };
  return { token, expiresAt, store: next };
}

/*
 * Redeem a token: ok only when it exists, is unused, and has not expired.
 * The entry is marked used in the returned store either way it was found,
 * so a photographed QR cannot be replayed.
 */
export function consumeJoinToken(store, token, { hash, nowMs = Date.now() } = {}) {
  const next = pruneJoinTokens(store, nowMs);
  const raw = String(token || "");
  if (!raw) return { ok: false, error: "join token required — scan the newest join QR", store: next };
  const key = hash(raw);
  const entry = next[key];
  if (!entry) {
    return { ok: false, error: "join token is invalid, expired, or already used — scan the newest join QR", store: next };
  }
  entry.usedAt = nowMs;
  return { ok: true, store: pruneJoinTokens(next, nowMs) };
}
