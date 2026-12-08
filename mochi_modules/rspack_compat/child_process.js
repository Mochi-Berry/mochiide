/*
 * rspack_compat/child_process.js — minimal child_process.
 *
 * execSync/exec run through mochinode's host exec (real Windows process).
 * spawn/execFile/fork need a live pipe to a child's stdio, which mbjs has no
 * handle for; they fail by name so the caller can switch to the Node-hosted
 * path instead of hanging.
 */
import { exec as hostExec } from "E:/bcf/sevm/node_modules/mochinode/index.js";
import { missingCapability } from "./errors.js";
import { utf8Encode } from "./util.js";
import processMod from "./process.js";

function run(command, options = {}) {
  const cwd = options.cwd || processMod.cwd();
  const prefix = cwd ? `cd /d "${String(cwd).replace(/"/g, "")}" && ` : "";
  const res = hostExec(`${prefix}${command}`, { mergeStderr: true });
  return {
    stdout: String(res.stdout || ""),
    stderr: "",
    status: res.ok ? 0 : Number(res.code || 1),
    ok: Boolean(res.ok)
  };
}

const childProcessMod = {
  execSync(command, options = {}) {
    const out = run(String(command), options);
    if (out.status !== 0 && !(options && options.ignoreErrors)) {
      const err = new Error(`Command failed: ${command}\n${out.stdout}`);
      err.status = out.status;
      err.stdout = out.stdout;
      throw err;
    }
    return options && options.encoding === "buffer" ? utf8Encode(out.stdout) : out.stdout;
  },

  execFileSync(file, args = [], options = {}) {
    return childProcessMod.execSync([file, ...args].join(" "), options);
  },

  exec(command, options, callback) {
    const cb = typeof options === "function" ? options : callback;
    const out = run(String(command), typeof options === "object" && options ? options : {});
    if (typeof cb === "function") cb(null, out.stdout);
    return { stdout: out.stdout, status: out.status };
  },

  spawn() {
    throw missingCapability("child_process.spawn", "@rspack/cli dev server", "mbjs cannot attach stdio pipes to a child process");
  },

  execFile() {
    throw missingCapability("child_process.execFile", "@rspack/cli", "mbjs cannot attach stdio pipes to a child process");
  },

  fork() {
    throw missingCapability("child_process.fork", "@rspack/core parallel loader pool", "mbjs has no IPC channel to a child");
  }
};

export default childProcessMod;
export const { execSync, execFileSync, exec } = childProcessMod;
