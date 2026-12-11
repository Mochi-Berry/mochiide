/**
 * Boot steps shared by the Node UI server: journal replay, environment + tool
 * inventory (which decides which IDE features can work at all), boot.log lines.
 * Mirrors src/server.js (mbjs server).
 */
import { spawnSync } from "node:child_process";
import os from "node:os";
import {
  loadGapJournal,
  logBoot,
  bootEnvironment,
  bootStep,
  bootFinish,
  registerFeatureRequirements,
  setToolAvailability
} from "./debugLog.js";

const TOOLS = ["git", "curl", "wget", "unzip", "bsdtar", "tar", "zip", "ssh", "sh", "bash", "node", "npm", "python3", "gcc", "clang", "make", "cmake", "busybox"];

function hasTool(name) {
  const cmd = process.platform === "win32" ? `where ${name}` : `command -v ${name}`;
  try {
    const r = spawnSync(cmd, { encoding: "utf8", shell: true, windowsHide: true });
    return Boolean(r.status === 0 && String(r.stdout || "").trim());
  } catch {
    return false;
  }
}

export function logToolInventory() {
  const foundTools = [];
  const missingTools = [];
  for (const t of TOOLS) (hasTool(t) ? foundTools : missingTools).push(t);
  logBoot("tools", { found: foundTools.join(" "), missing: missingTools.join(" ") || undefined });

  registerFeatureRequirements({
    "scm.clone": { tools: ["git"], why: "Git clone / Source Control butuh git di PATH" },
    "scm.git": { tools: ["git"], why: "status, diff, commit, branch, push/target remote perlu git" },
    "ssh.remote": { tools: ["ssh"], why: "git over SSH / host list lewat ssh" },
    "openvsx.marketplace": { tools: ["curl|wget"], why: "pasang ekstensi / tema perlu unduh (.vsix / .zip)" },
    "vsix.unpack": { tools: ["unzip|bsdtar|tar"], why: "ekstensi .vsix harus di-unpack saat install" },
    "build.rspack": { tools: ["node"], why: "Rspack dev / build dijalankan oleh node" },
    "package.npm": { tools: ["npm", "node"], why: "npm install di project HVM Rspack" },
    "terminal.posix-shell": { tools: ["sh|bash|busybox"], why: "shell POSIX untuk /api/terminal/exec" },
    "native.cc-compile": { tools: ["gcc|clang", "make"], why: "project C99 + MBJS Hybrid compile native" },
    "cmake.build": { tools: ["cmake", "make"], why: "project CMake" },
    "python.run": { tools: ["python3"], why: "project Python" },
    "archive.zip": { tools: ["zip", "unzip"], why: "ekspor tema .zip" },
    "archive.tar": { tools: ["tar"], why: "pack/unpack tar.gz" }
  });
  setToolAvailability(foundTools, missingTools);
  return { ok: true, foundTools, missingTools };
}

export function bootNodeServer(extra = {}) {
  const journal = bootStep("gaps.journal-replay", () => loadGapJournal());
  logBoot("gaps.restore", { journalLines: journal.restored });
  bootEnvironment({ stack: "node", node: process.version, ...extra });
  bootStep("tools.inventory", () => logToolInventory());
  bootFinish({ stack: "node" });
  return { journal };
}

export function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i && i.family === "IPv4" && !i.internal) out.push(i.address);
  }
  return out;
}
