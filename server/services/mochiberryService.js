import fs from "node:fs";
import { execFile } from "node:child_process";
import { resolveMbjsPath } from "../config/env.js";

const EXEC_TIMEOUT_MS = 5000;
const MAX_BUFFER_BYTES = 1024 * 1024;
const MAX_CODE_LENGTH = 64 * 1024;

/**
 * Probes the configured MochiBerry (`mbjs`) binary and returns version metadata.
 */
export function getEngineStatus() {
  const binaryPath = resolveMbjsPath();
  const exists = fs.existsSync(binaryPath);

  if (!exists) {
    return Promise.resolve({
      available: false,
      binaryPath,
      version: "MochiBerry binary not found",
      error: `Executable not found at ${binaryPath}`
    });
  }

  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ["--version"],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            available: false,
            binaryPath,
            version: "MochiBerry (unavailable)",
            error: String(stderr || err.message).trim()
          });
          return;
        }

        const firstLine = String(stdout || "").trim().split(/\r?\n/)[0];
        resolve({
          available: true,
          binaryPath,
          version: firstLine || "MochiBerry (mbjs)"
        });
      }
    );
  });
}

/**
 * Executes JavaScript source code directly on the MochiBerry (`mbjs`) engine.
 */
export function runCode(code, { mode = "JIT Fast", target = "UBerryNix" } = {}) {
  const source = typeof code === "string" ? code.slice(0, MAX_CODE_LENGTH) : "";
  const binaryPath = resolveMbjsPath();

  if (!source.trim()) {
    return Promise.resolve({
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "No source code provided to execute.",
      durationMs: 0,
      binaryPath,
      mode,
      target
    });
  }

  if (!fs.existsSync(binaryPath)) {
    return Promise.resolve({
      ok: false,
      exitCode: 127,
      stdout: "",
      stderr: `MochiBerry binary not found at: ${binaryPath}`,
      durationMs: 0,
      binaryPath,
      mode,
      target
    });
  }

  const startedAt = Date.now();

  return new Promise((resolve) => {
    execFile(
      binaryPath,
      ["--std", "-e", source],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - startedAt;
        const timedOut = Boolean(err?.killed);
        const exitCode = timedOut ? 124 : typeof err?.code === "number" ? err.code : err ? 1 : 0;

        resolve({
          ok: !err,
          exitCode,
          stdout: String(stdout || "").slice(0, 100_000),
          stderr: timedOut
            ? "Execution timed out after 5 seconds (possible infinite loop)."
            : String(stderr || (err && !stdout ? err.message : "")).slice(0, 100_000),
          durationMs,
          binaryPath,
          mode,
          target
        });
      }
    );
  });
}
