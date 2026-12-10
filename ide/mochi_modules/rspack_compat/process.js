/*
 * rspack_compat/process.js — process shim for mbjs.
 *
 * Env is a live overlay over std.getenv (writes stay in the overlay, mbjs has
 * no setenv), cwd/chdir are real. nextTick is a timer hop.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { missingCapability } from "./errors.js";

const overlay = Object.create(null);

function getenv(name) {
  try {
    const v = typeof std.getenv === "function" ? std.getenv(name) : undefined;
    return v === undefined || v === null ? undefined : String(v);
  } catch {
    return undefined;
  }
}

const env = new Proxy(overlay, {
  get(_t, key) {
    if (typeof key !== "string") return undefined;
    if (key in overlay) return overlay[key];
    return getenv(key);
  },
  set(_t, key, value) {
    overlay[String(key)] = value === undefined || value === null ? "" : String(value);
    return true;
  },
  has(_t, key) {
    return String(key) in overlay || getenv(String(key)) !== undefined;
  },
  ownKeys() {
    return Reflect.ownKeys(overlay);
  },
  getOwnPropertyDescriptor(_t, key) {
    if (String(key) in overlay) {
      return { value: overlay[String(key)], enumerable: true, configurable: true, writable: true };
    }
    return undefined;
  }
});

function cwd() {
  try {
    const c = os.getcwd();
    return String(Array.isArray(c) ? c[0] : c).replace(/\\/g, "/");
  } catch {
    return ".";
  }
}

const processMod = {
  env,
  platform: String(os.platform || "win32").toLowerCase(),
  arch: (getenv("PROCESSOR_ARCHITECTURE") || "x64").toLowerCase(),
  version: "mbjs",
  versions: { mbjs: "5.4", node: "", quickjs: "" },
  argv: [],
  pid: 0,
  execPath: "mbjs.exe",
  title: "mbjs",

  cwd,

  chdir(dir) {
    if (typeof os.chdir === "function") {
      os.chdir(String(dir));
      return;
    }
    throw missingCapability("process.chdir", "rspack_compat", "mbjs:os has no chdir()");
  },

  nextTick(fn, ...args) {
    if (typeof os.setTimeout !== "function") {
      fn(...args);
      return;
    }
    os.setTimeout(() => fn(...args), 0);
  },

  hrtime: Object.assign(
    () => {
      const ms = Date.now();
      return [Math.floor(ms / 1000), (ms % 1000) * 1e6];
    },
    { bigint: () => BigInt(Date.now()) * 1000000n }
  ),

  memoryUsage() {
    return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  },

  exit(code = 0) {
    if (typeof std.exit === "function") {
      std.exit(Number(code));
      return;
    }
    throw new Error(`process.exit(${code}) — mbjs:std has no exit()`);
  },

  on() {
    return processMod;
  },

  once() {
    return processMod;
  },

  off() {
    return processMod;
  },

  emit() {
    return false;
  },

  listeners() {
    return [];
  },

  emitWarning(message) {
    console.warn(`[rspack_compat] ${message}`);
  }
};

export default processMod;
export { env, cwd };
