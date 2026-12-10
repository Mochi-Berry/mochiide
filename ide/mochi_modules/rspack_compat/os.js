/*
 * rspack_compat/os.js — node:os over mbjs:os / environment.
 *
 * What mbjs knows is real (platform, arch, tmp/homedir, EOL). Process-level
 * introspection (cpus, freemem) is absent and says so by name.
 */
import * as std from "mbjs:os";
import * as os from "mbjs:os";
import { missingCapability } from "./errors.js";

function env(name, fallback = "") {
  try {
    const v = typeof std.getenv === "function" ? std.getenv(name) : "";
    return v === undefined || v === null ? fallback : String(v);
  } catch {
    return fallback;
  }
}

const platform = String(os.platform || "win32").toLowerCase();

const osMod = {
  EOL: platform === "win32" ? "\r\n" : "\n",
  platform,
  type: platform === "win32" ? "Windows_NT" : platform === "darwin" ? "Darwin" : "Linux",

  arch() {
    const raw = env("PROCESSOR_ARCHITEW6432") || env("PROCESSOR_ARCHITECTURE") || env("HOSTTYPE") || "x86_64";
    const a = raw.toLowerCase();
    if (a === "amd64" || a === "x64" || a === "x86_64") return "x64";
    if (a === "arm64" || a === "aarch64") return "arm64";
    return a || "x64";
  },

  release() {
    return env("OS", platform);
  },

  version() {
    return env("OS_VERSION", platform);
  },

  hostname() {
    return env("COMPUTERNAME", env("HOSTNAME", "mochiberry"));
  },

  homedir() {
    return (env("USERPROFILE") || env("HOME") || "E:/mochiide").replace(/\\/g, "/");
  },

  tmpdir() {
    return (env("TEMP") || env("TMP") || "E:/mochiide/.ide/tmp").replace(/\\/g, "/");
  },

  endianness() {
    return "LE";
  },

  loadavg() {
    return [0, 0, 0];
  },

  uptime() {
    return 0;
  },

  cpus() {
    throw missingCapability("os.cpus", "rspack_compat", "mbjs exposes no CPU enumeration");
  },

  totalmem() {
    throw missingCapability("os.totalmem", "rspack_compat", "mbjs exposes no memory totals");
  },

  freemem() {
    throw missingCapability("os.freemem", "rspack_compat", "mbjs exposes no memory totals");
  },

  networkInterfaces() {
    throw missingCapability("os.networkInterfaces", "rspack_compat", "the IDE enumerates addresses via `ipconfig` instead");
  },

  userInfo() {
    return { username: env("USERNAME", env("USER", "mochi")), homedir: osMod.homedir() };
  }
};

export default osMod;
export const { platform: osPlatform, arch, homedir, tmpdir, EOL } = osMod;
