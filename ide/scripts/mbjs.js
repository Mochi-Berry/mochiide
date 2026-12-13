#!/usr/bin/env node
/*
 * scripts/mbjs.js — npm-side bootstrap for the MochiBerry runtime.
 *
 * npm always starts a script with whatever JavaScript engine is on PATH. This
 * tiny launcher is the only piece that runs on the host Node.js: it locates the
 * MochiBerry `mbjs` binary for this checkout/platform and replaces itself with
 * it, so the IDE server and every runtime script run on MochiBerry.
 *
 * Resolution order:
 *   1. MBBIDE_MBJS, MBJS_BIN, MBJS_PATH, MOCHIBERRY_BIN
 *   2. <repo>/<platform>/usr/bin/mbjs[.exe]      (windows-x86_64, linux-aarch64, …)
 *   3. <ide>/<platform>/usr/bin/mbjs[.exe]
 *   4. E:/bcf/mochiberry/{build_manual,build,dist}/mbjs[.exe]
 *   5. mbjs / mbjs.exe on PATH
 *
 * Usage:
 *   node scripts/mbjs.js mbjs -m src/server.js
 *   node scripts/mbjs.js mbjs -m scripts/flush-cache.js --all
 *   node scripts/mbjs.js node server/index.js        (MochiBerry's Node layer)
 *   node scripts/mbjs.js dev                          (scripts/dev.js on mbjs)
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IDE_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(IDE_ROOT, "..");
const IS_WINDOWS = process.platform === "win32";
const EXE = IS_WINDOWS ? "mbjs.exe" : "mbjs";

const PLATFORM_DIRS = {
  "win32-x64": "windows-x86_64",
  "win32-arm64": "windows-aarch64",
  "linux-x64": "linux-x86_64",
  "linux-arm64": "linux-aarch64",
  "darwin-x64": "macos-x86_64",
  "darwin-arm64": "macos-aarch64"
};

function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!IS_WINDOWS) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name) {
  const dirs = String(process.env.PATH || "").split(IS_WINDOWS ? ";" : ":").filter(Boolean);
  const names = IS_WINDOWS && !/\.\w+$/.test(name) ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (isExecutable(full)) return full;
    }
  }
  return "";
}

export function resolveMbjs() {
  const explicit = [
    process.env.MBBIDE_MBJS,
    process.env.MBJS_BIN,
    process.env.MBJS_PATH,
    process.env.MOCHIBERRY_BIN
  ].filter(Boolean);
  for (const candidate of explicit) {
    if (isExecutable(candidate)) return candidate;
  }

  const platformDir = PLATFORM_DIRS[`${process.platform}-${process.arch}`];
  const roots = [REPO_ROOT, IDE_ROOT];
  if (platformDir) {
    for (const root of roots) {
      const candidate = path.join(root, platformDir, "usr", "bin", EXE);
      if (isExecutable(candidate)) return candidate;
    }
  }

  for (const dir of ["build_manual", "build", "dist"]) {
    const candidate = path.join("E:/bcf/mochiberry", dir, EXE);
    if (isExecutable(candidate)) return candidate;
  }

  return findOnPath(EXE.replace(/\.exe$/i, ""));
}

/** MochiBerry's Node layer (usr/bin/node, or node.cmd on Windows), if installed. */
export function resolveMbjsNode(mbjsPath = resolveMbjs()) {
  const explicit = process.env.MBBIDE_NODE;
  if (explicit && isExecutable(explicit)) return explicit;
  if (!mbjsPath) return "";
  const dir = path.dirname(mbjsPath);
  for (const name of IS_WINDOWS ? ["node.cmd", "node.exe"] : ["node"]) {
    const candidate = path.join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return "";
}

function describeMiss() {
  return [
    "MochiBerry (mbjs) was not found.",
    "Set MBBIDE_MBJS to the binary, or place a runtime prefix at",
    `  ${path.join(REPO_ROOT, PLATFORM_DIRS[`${process.platform}-${process.arch}`] || "<platform>", "usr", "bin", EXE)}`,
    "or put mbjs on PATH."
  ].join("\n");
}

function run(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: IDE_ROOT,
    stdio: "inherit",
    // the IDE server keeps running when an extension leaves a promise rejection unhandled
    // (the Windows launcher and the Android/desktop hosts set the same variable)
    env: { MBJS_NO_EXIT_ON_REJECTION: "1", ...process.env, ...extraEnv }
  });
  let stopping = false;
  const forward = (signal) => {
    if (stopping) return;
    stopping = true;
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  };
  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));
  child.on("error", (err) => {
    console.error(`[mbjs] failed to start ${command}: ${err.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
  return child;
}

function quoteCmd(value) {
  return /[\s"]/u.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

function main(argv) {
  const [mode, ...rest] = argv;
  const mbjs = resolveMbjs();

  if (!mode || mode === "-h" || mode === "--help") {
    console.log("Usage: node scripts/mbjs.js <mbjs|node|dev> [args...]");
    console.log(`  runtime: ${mbjs || "(not found)"}`);
    process.exit(mode ? 0 : 1);
  }

  if (mode === "mbjs") {
    if (!mbjs) {
      console.error(describeMiss());
      process.exit(1);
    }
    run(mbjs, rest);
    return;
  }

  if (mode === "node") {
    if (!mbjs) {
      console.error(describeMiss());
      process.exit(1);
    }
    const node = resolveMbjsNode(mbjs);
    if (!node) {
      console.error(`The MochiBerry Node layer is not installed next to ${mbjs}.`);
      console.error("Run ide/mochiberry/install-node-layer.sh for this prefix, or set MBBIDE_NODE.");
      process.exit(1);
    }
    if (IS_WINDOWS && /\.cmd$/i.test(node)) {
      const line = [node, ...rest].map(quoteCmd).join(" ");
      run(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line]);
    } else {
      run(node, rest);
    }
    return;
  }

  if (mode === "dev") {
    if (!mbjs) {
      console.error(describeMiss());
      process.exit(1);
    }
    run(mbjs, ["-m", path.join(__dirname, "dev.js")], { MBBIDE_MBJS: mbjs });
    return;
  }

  console.error(`[mbjs] unknown mode: ${mode}`);
  process.exit(2);
}

const invokedDirectly = (() => {
  try {
    return path.resolve(process.argv[1] || "") === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return true;
  }
})();

if (invokedDirectly) main(process.argv.slice(2));
