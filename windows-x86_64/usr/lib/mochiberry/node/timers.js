import * as loop from "./_internal/loop.js";
export const { setTimeout, setInterval, clearTimeout, clearInterval, setImmediate, clearImmediate, Timeout, Immediate } = loop;
import * as promises from "./timers/promises.js";
export { promises };
export function active(t) { if (t && t.refresh) t.refresh(); }
export const unenroll = clearTimeout;
export function enroll() {}
export default { setTimeout, setInterval, clearTimeout, clearInterval, setImmediate, clearImmediate, active, unenroll, enroll, promises };
