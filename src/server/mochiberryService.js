import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";

const MBJS_CANDIDATES = [
  "E:/bcf/mochiberry/build_manual/mbjs.exe",
  "E:/bcf/mochiberry/build/mbjs.exe",
  "E:/bcf/mochiberry/build/mbjs",
  "E:/bcf/mochiberry/dist/mbjs.exe"
];

function fileExists(path) {
  try {
    const st = os.stat(String(path));
    if (Array.isArray(st)) {
      return st[0] !== null && st[0] !== undefined && Number(st[1] || 0) === 0;
    }
    return Boolean(st);
  } catch {
    return false;
  }
}

export function resolveMbjsPath() {
  try {
    const fromEnv = typeof std.getenv === "function" ? std.getenv("MBJS_PATH") : "";
    if (fromEnv && fileExists(fromEnv)) {
      return String(fromEnv).replace(/\\/g, "/");
    }
  } catch {
    /* ignore env errors */
  }

  for (const candidate of MBJS_CANDIDATES) {
    if (fileExists(candidate)) {
      return candidate;
    }
  }
  return MBJS_CANDIDATES[0];
}

function tempDir() {
  try {
    const t =
      (typeof std.getenv === "function" && (std.getenv("TEMP") || std.getenv("TMP"))) ||
      "E:/mochiide/ide";
    return String(t).replace(/\\/g, "/").replace(/\/+$/, "");
  } catch {
    return "E:/mochiide/ide";
  }
}

let cachedStatus = null;

export function getEngineStatus(force = false) {
  if (cachedStatus && !force) {
    return cachedStatus;
  }

  const binaryPath = resolveMbjsPath();
  if (!fileExists(binaryPath)) {
    cachedStatus = {
      available: false,
      binaryPath,
      version: "MochiBerry binary not found",
      error: `Executable not found at ${binaryPath}`
    };
    return cachedStatus;
  }

  try {
    const res = exec(`"${binaryPath}" --version`, { mergeStderr: true });
    const firstLine = String(res.stdout || "").trim().split(/\r?\n/)[0];
    cachedStatus = {
      available: res.ok,
      binaryPath,
      version: firstLine || "MochiBerry (mbjs)",
      error: res.ok ? "" : firstLine
    };
    return cachedStatus;
  } catch (err) {
    cachedStatus = {
      available: false,
      binaryPath,
      version: "MochiBerry (unavailable)",
      error: String(err && err.message ? err.message : err)
    };
    return cachedStatus;
  }
}

export function runMochiCode(code, { mode = "JIT Fast", target = "UBerryNix" } = {}) {
  const source = typeof code === "string" ? code.slice(0, 64 * 1024) : "";
  const binaryPath = resolveMbjsPath();

  if (!source.trim()) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "No source code provided to execute.",
      durationMs: 0,
      binaryPath,
      mode,
      target
    };
  }

  if (!fileExists(binaryPath)) {
    return {
      ok: false,
      exitCode: 127,
      stdout: "",
      stderr: `MochiBerry binary not found at: ${binaryPath}`,
      durationMs: 0,
      binaryPath,
      mode,
      target
    };
  }

  const tmpPath = `${tempDir()}/mbbide_run_${Date.now()}.js`;
  const startedAt = Date.now();

  try {
    const f = std.open(tmpPath, "w");
    if (!f) {
      throw new Error(`Unable to open temporary script file: ${tmpPath}`);
    }
    f.puts(source);
    f.close();

    const result = exec(`"${binaryPath}" --std "${tmpPath}"`, {
      mergeStderr: true
    });
    const durationMs = Date.now() - startedAt;

    return {
      ok: result.ok,
      exitCode: result.code,
      stdout: result.ok ? result.stdout : "",
      stderr: result.ok ? "" : result.stdout || `Exited with code ${result.code}`,
      durationMs,
      binaryPath,
      mode,
      target
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: String(err && err.message ? err.message : err),
      durationMs: Date.now() - startedAt,
      binaryPath,
      mode,
      target
    };
  } finally {
    try {
      os.remove(tmpPath);
    } catch {
      /* ignore cleanup failure */
    }
  }
}

export function runTerminalCommand({ command, shellMode = "mbjs", cwd = "E:/mochiide/ide" } = {}) {
  const raw = String(command || "").trim();
  const binaryPath = resolveMbjsPath();

  if (!raw) {
    return {
      ok: true,
      exitCode: 0,
      output: "",
      durationMs: 0
    };
  }

  // If user selected mbjs mode and did not explicitly prefix with `mbjs` or shell commands,
  // evaluate as MochiBerry JS when it looks like JS, or run `mbjs` CLI flags directly.
  if (shellMode === "mbjs") {
    if (/^(mbjs|mbjs\.exe)\b/i.test(raw)) {
      const rest = raw.replace(/^(mbjs|mbjs\.exe)\s*/i, "");
      const startedAt = Date.now();
      try {
        const res = exec(`"${binaryPath}" ${rest}`, { mergeStderr: true });
        return {
          ok: res.ok,
          exitCode: res.code,
          output: res.stdout || "",
          durationMs: Date.now() - startedAt
        };
      } catch (err) {
        return {
          ok: false,
          exitCode: 1,
          output: String(err && err.message ? err.message : err),
          durationMs: Date.now() - startedAt
        };
      }
    }

    const res = runMochiCode(raw, { mode: "REPL", target: "Terminal" });
    return {
      ok: res.ok,
      exitCode: res.exitCode,
      output: res.stdout || res.stderr || "",
      durationMs: res.durationMs
    };
  }

  const startedAt = Date.now();
  const safeCwd = String(cwd || "E:/mochiide/ide").replace(/"/g, "");
  try {
    const res = exec(`cd /d "${safeCwd}" && ${raw}`, { mergeStderr: true });
    return {
      ok: res.ok,
      exitCode: res.code,
      output: res.stdout || "",
      durationMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      output: String(err && err.message ? err.message : err),
      durationMs: Date.now() - startedAt
    };
  }
}
