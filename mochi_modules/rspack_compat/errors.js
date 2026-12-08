/*
 * rspack_compat/errors.js — named-capability failures.
 *
 * A capability mbjs genuinely does not have must surface as one readable line
 * naming the capability and the consumer, never as a crash inside a loader.
 */
export class MissingCapabilityError extends Error {
  constructor(capability, neededBy, detail) {
    super(
      `MISSING_CAPABILITY: ${capability}` +
        (neededBy ? ` — needed by ${neededBy}` : "") +
        (detail ? ` — ${detail}` : "")
    );
    this.name = "MissingCapabilityError";
    this.capability = capability;
    this.neededBy = neededBy || "";
    this.detail = detail || "";
    this.code = "MISSING_CAPABILITY";
  }
}

export function missingCapability(capability, neededBy = "", detail = "") {
  return new MissingCapabilityError(capability, neededBy, detail);
}

export function throwMissing(capability, neededBy = "", detail = "") {
  throw missingCapability(capability, neededBy, detail);
}

/* Wrap a call so any host-level throw becomes a named capability failure. */
export function guard(capability, neededBy, fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MissingCapabilityError) throw err;
    throw missingCapability(capability, neededBy, err instanceof Error ? err.message : String(err));
  }
}
