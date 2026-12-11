/*
 * mbjsReplService.js — mochicode shell sessions on the native ConPTY bridge.
 *
 * The native mochiproc.dll is loaded once (shared). Sessions are owned by a
 * service instance, so the owner context and every Hotspot guest context keep
 * disjoint session maps: a guest cannot poll, resize or stop the owner's shell.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { resolveMbjsPath } from "./mochiberryService.js";
import { IDE_ROOT, WORKSPACE_ROOT, IS_WINDOWS, NATIVE_EXT, envVar as pathEnv } from "./paths.js";

const NATIVE_DIR = `${IDE_ROOT}/src/native`;
const SRC_PATH = `${NATIVE_DIR}/mochiproc.c`;
/* Windows compiles mochiproc.c on first use; POSIX hosts ship a prebuilt mochiproc.so/.dylib
 * (from native/posix/mochiproc_posix.c), or point MOCHIPROC_PATH at one. */
const DLL_PATH = pathEnv("MOCHIPROC_PATH", `${NATIVE_DIR}/mochiproc${NATIVE_EXT}`);

const GCC_CANDIDATES = [
  "C:/Users/Administrator/AppData/Local/Microsoft/WinGet/Packages/BrechtSanders.WinLibs.MCF.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe/mingw64/bin/gcc.exe",
  "C:/msys64/mingw64/bin/gcc.exe",
  "C:/msys64/ucrt64/bin/gcc.exe",
  "C:/mingw64/bin/gcc.exe"
];

let nativeProc = null;
let initError = "";

function statInfo(path) {
  try {
    const st = os.stat(String(path));
    if (Array.isArray(st) && st[0] && Number(st[1] || 0) === 0) return st[0];
    return null;
  } catch {
    return null;
  }
}

function findGcc() {
  try {
    const cc = typeof std.getenv === "function" ? std.getenv("CC") : "";
    if (cc && statInfo(cc)) return String(cc).replace(/\\/g, "/");
  } catch {
    /* ignore */
  }
  for (const candidate of GCC_CANDIDATES) {
    if (statInfo(candidate)) return candidate;
  }
  return "gcc";
}

function compileNativeProcIfNeeded() {
  if (!IS_WINDOWS) {
    if (!statInfo(DLL_PATH)) throw new Error(`Missing ${DLL_PATH} (build native/posix/mochiproc_posix.c)`);
    return;
  }
  const srcStat = statInfo(SRC_PATH);
  if (!srcStat) throw new Error(`Missing native source file: ${SRC_PATH}`);
  const dllStat = statInfo(DLL_PATH);
  const srcMtime = Number(srcStat.mtime || 0);
  const dllMtime = dllStat ? Number(dllStat.mtime || 0) : 0;

  if (!dllStat || (srcMtime > 0 && dllMtime < srcMtime)) {
    const gcc = findGcc();
    const gccDir = gcc.includes("/") ? gcc.slice(0, gcc.lastIndexOf("/")).replace(/\//g, "\\") : "";
    const pathPrefix = gccDir ? `set "PATH=${gccDir};%PATH%" && ` : "";
    const cmd = `${pathPrefix}cd /d "${IDE_ROOT}" && "${gcc}" -shared -O2 -o "${DLL_PATH}" "${SRC_PATH}" -I"E:/bcf/mochiberry" -I"E:/bcf/sevm/native"`;
    const res = exec(cmd, { mergeStderr: true });
    if (!res.ok) {
      throw new Error(`Failed to compile mochiproc.dll (${gcc}): ${res.stdout || `exit ${res.code}`}`);
    }
  }
}

/* Which pseudo-console implementation mochiproc picked (see mochiproc.c). */
/*
 * One-shot shell command with a hard time limit, for /api/terminal/exec (Host Exec and the
 * Hermes `terminal` tool). The old path (mochinode exec = synchronous popen through
 * `cmd /v:on`) had three failure modes that froze the whole single-threaded server:
 *   - stdin was never closed, so `findstr`, `more`, `set /p`, a bare `python`... waited forever;
 *   - no timeout, so a long-running command (dev server, `ping -t`) never returned;
 *   - `/v:on` delayed expansion ate `^` and `!` (findstr "^" lost its argument -> read stdin).
 * Here the command runs in a pipe-mode child (no ConPTY), stdin is closed right away, output is
 * polled without blocking the event loop, and the whole process tree is killed on timeout.
 */
const sleepMs = (ms) => new Promise((resolve) => os.setTimeout(resolve, ms));

export async function execBounded(command, { cwd = "", timeoutMs = 60000, maxBytes = 1024 * 1024 } = {}) {
  if (!nativeProc || typeof nativeProc.closeStdin !== "function") {
    return null; // caller falls back to the legacy path
  }
  const comspec = IS_WINDOWS ? toNativePath(envVar("COMSPEC") || "C:/Windows/System32/cmd.exe") : "";
  const useCwd = toNativePath(resolveValidCwd(cwd, DEFAULT_REPL_CWD));
  const startedAt = Date.now();
  let id;
  try {
    // /d: skip AutoRun; /s + outer quotes: the command line is passed through verbatim.
    // POSIX mochiproc runs the line through /bin/sh -c itself.
    id = nativeProc.spawn(IS_WINDOWS ? `"${comspec}" /d /s /c "${command}"` : String(command), useCwd, 200, 50, 1);
  } catch (err) {
    return { ok: false, exitCode: 1, output: String(err && err.message ? err.message : err), durationMs: 0 };
  }
  nativeProc.closeStdin(id);

  let output = "";
  let timedOut = false;
  let truncated = false;
  // Phase 1 (fast path): most commands finish in well under a second, so wait for them
  // synchronously in short native waits — instant responses, bounded to ~1.5 s of blocking.
  // Phase 2 (long commands): yield to the event loop between polls so other requests are
  // served. Timers inside the HTTP loop only fire when the loop wakes (can be ~2 s), which is
  // fine for long-running commands but would add needless latency to quick ones.
  const FAST_PHASE_MS = 1500;
  for (;;) {
    const fast = Date.now() - startedAt < FAST_PHASE_MS;
    const chunk = nativeProc.waitOutput(id, fast ? 50 : 20);
    if (chunk) output += chunk;
    if (output.length > maxBytes) {
      output = output.slice(0, maxBytes);
      truncated = true;
    }
    if (!nativeProc.alive(id)) {
      output += nativeProc.read(id) || "";
      break;
    }
    if (Date.now() - startedAt > timeoutMs) {
      timedOut = true;
      break;
    }
    if (!fast) await sleepMs(100); // yield to the event loop so other requests keep being served
  }

  let exitCode = timedOut ? 124 : nativeProc.exitCode(id);
  if (timedOut) {
    const pid = nativeProc.pid(id);
    try {
      if (pid) exec(IS_WINDOWS ? `taskkill /F /T /PID ${pid}` : `pkill -9 -P ${Number(pid)}; kill -9 ${Number(pid)}`, { mergeStderr: true });
    } catch {
      /* best effort */
    }
  }
  try {
    nativeProc.kill(id);
  } catch {
    /* already gone */
  }
  if (truncated) output += "\n[output truncated]";
  if (timedOut) output += `\n[stopped: command exceeded ${Math.round(timeoutMs / 1000)}s — it may be waiting for input or running forever]`;
  const result = { ok: exitCode === 0, exitCode, output: output.replace(/\r\n/g, "\n"), durationMs: Date.now() - startedAt, timedOut };
  if (typeof globalThis.__mbbExecHook === "function") {
    try { globalThis.__mbbExecHook(command, result, result.durationMs, "execBounded"); } catch { /* ignore */ }
  }
  return result;
}

export function conptyBackendName() {
  const code = nativeProc && typeof nativeProc.conptyBackend === "function" ? nativeProc.conptyBackend() : -1;
  return code === 2 ? "bundled conpty.dll (OpenConsole)" : code === 1 ? "inbox Windows ConPTY" : code === 0 ? "pipes (no ConPTY)" : "unknown";
}

export async function initMbjsReplService() {
  if (nativeProc) return { ok: true };
  try {
    compileNativeProcIfNeeded();
    nativeProc = await import(DLL_PATH);
    initError = "";
    console.log(IS_WINDOWS ? `[mbbide] mochiproc.dll loaded (ConPTY backend: ${conptyBackendName()})` : `[mbbide] ${DLL_PATH} loaded (forkpty)`);
    return { ok: true };
  } catch (err) {
    initError = err instanceof Error ? err.message : String(err);
    console.error(`[mbbide] native mochiproc unavailable: ${initError}`);
    return { ok: false, error: initError };
  }
}

function sanitizeSizeLimit(raw) {
  const s = String(raw || "").trim();
  return /^\d+(\.\d+)?[bkmgBKMG]?$/.test(s) ? s : "";
}

function sanitizePathArg(raw) {
  const s = String(raw || "").trim();
  if (!s || /["\r\n&|><;`$`]/.test(s)) return "";
  return s;
}

function buildCliArgs(options) {
  if (!options || options.defaultMode) return "";
  const flags = [];
  if (options.interactive) flags.push("-i");
  if (options.autoline) flags.push("--autoline");
  if (options.autoclean) flags.push("--autoclean");
  if (options.std) flags.push("--std");
  if (options.moduleMode === "module") flags.push("-m");
  else if (options.moduleMode === "script") flags.push("-C");
  if (options.traceMemory) flags.push("-T");
  if (options.dumpMemory) flags.push("-d");

  const lvl = Number(options.typestricty);
  if (Number.isInteger(lvl) && lvl >= 1 && lvl <= 3) flags.push(`--typestricty=${lvl}`);
  if (options.superset === "typescript") flags.push("--superset=typescript");
  const mem = sanitizeSizeLimit(options.memoryLimit);
  if (mem) flags.push(`--memory-limit ${mem}`);
  const stk = sanitizeSizeLimit(options.stackSize);
  if (stk) flags.push(`--stack-size ${stk}`);
  const inc = sanitizePathArg(options.includeFile);
  if (inc) flags.push(`-I "${inc}"`);

  return flags.length ? ` ${flags.join(" ")}` : "";
}

function buildStartupDirectives(options) {
  if (!options || options.defaultMode) return [];
  const cmds = [];
  if (options.replTime) cmds.push(".time");
  if (options.replHex) cmds.push(".x");
  if (options.replHidden) cmds.push(".hidden");
  if (options.replStrict) cmds.push(".strict");
  if (options.replColor) cmds.push(".color");
  if (options.replTheme === "light") cmds.push(".light");
  const depth = Number(options.replDepth);
  if (Number.isInteger(depth) && depth >= 0 && depth <= 16 && depth !== 3) cmds.push(`.depth ${depth}`);
  const loadFile = sanitizePathArg(options.loadFile);
  if (loadFile) cmds.push(`.load ${loadFile}`);
  return cmds;
}

export const DEFAULT_REPL_CWD = `${IDE_ROOT}`;

function isDirStat(p) {
  const st = statInfo(p);
  return Boolean(st) && (Number(st.mode || 0) & 0xf000) === 0x4000;
}

function whereExe(name) {
  try {
    const res = exec(IS_WINDOWS ? `where ${name}` : `command -v ${name}`, { mergeStderr: true });
    if (!res.ok) return "";
    const first = String(res.stdout || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    return first && statInfo(first) ? first.replace(/\\/g, "/") : "";
  } catch {
    return "";
  }
}

function findFirstBinary(candidates = [], whereName = "") {
  for (const c of candidates) {
    if (!c) continue;
    const clean = String(c).replace(/\\/g, "/");
    if (statInfo(clean)) return clean;
  }
  if (whereName) {
    const found = whereExe(whereName);
    if (found) return found;
  }
  return "";
}

function envVar(name) {
  try {
    return typeof std.getenv === "function" ? String(std.getenv(name) || "") : "";
  } catch {
    return "";
  }
}

let cachedShellProfiles = null;

export function detectShellProfiles(force = false) {
  if (cachedShellProfiles && !force) return cachedShellProfiles;

  const isWin = os.platform === "win32";
  const localApp = envVar("LOCALAPPDATA").replace(/\\/g, "/");
  const winDir = (envVar("SystemRoot") || "C:/Windows").replace(/\\/g, "/");
  const mbjsPath = resolveMbjsPath();

  const pwshPath = findFirstBinary(
    isWin
      ? [
          "C:/Program Files/PowerShell/7/pwsh.exe",
          `${winDir}/System32/WindowsPowerShell/v1.0/powershell.exe`
        ]
      : ["/usr/bin/pwsh", "/usr/local/bin/pwsh"],
    isWin ? "powershell.exe" : "pwsh"
  );

  const cmdPath = isWin
    ? findFirstBinary([envVar("COMSPEC"), `${winDir}/System32/cmd.exe`], "cmd.exe")
    : "";

  const gitBashPath = isWin
    ? findFirstBinary(
        [
          "C:/Program Files/Git/bin/bash.exe",
          "C:/Program Files/Git/usr/bin/bash.exe",
          "C:/Program Files (x86)/Git/bin/bash.exe",
          localApp ? `${localApp}/Programs/Git/bin/bash.exe` : ""
        ],
        ""
      )
    : "";

  const bashPath = findFirstBinary(
    isWin
      ? [gitBashPath, `${winDir}/System32/bash.exe`]
      : ["/bin/bash", "/usr/bin/bash"],
    "bash"
  );

  const shPath = findFirstBinary(
    isWin
      ? [
          "C:/Program Files/Git/usr/bin/sh.exe",
          "C:/Program Files/Git/bin/sh.exe",
          "C:/Program Files (x86)/Git/bin/sh.exe"
        ]
      : ["/bin/sh", "/usr/bin/sh"],
    "sh"
  );

  const wslPath = isWin ? findFirstBinary([`${winDir}/System32/wsl.exe`], "wsl.exe") : "";

  const profiles = [
    {
      id: "mbjs",
      label: mbjsPath.toLowerCase().endsWith(".exe") ? "mbjs.exe" : "mbjs",
      title: "MochiBerry Engine REPL",
      icon: "⚡",
      kind: "pty",
      executable: mbjsPath,
      args: "",
      supported: Boolean(nativeProc && statInfo(mbjsPath)),
      reason: !nativeProc ? (initError || "ConPTY bridge unavailable") : !statInfo(mbjsPath) ? "mbjs binary not found" : ""
    },
    {
      id: "mochicode",
      label: "mochicode",
      title: "MochiCode IDE Inspector Shell",
      icon: "🍓",
      kind: "ide",
      executable: "mochicode (built-in)",
      args: "",
      supported: true,
      reason: ""
    },
    {
      id: "powershell",
      label: pwshPath && pwshPath.toLowerCase().includes("pwsh") ? "pwsh.exe" : "powershell.exe",
      title: "Windows PowerShell",
      icon: "💠",
      kind: "pty",
      executable: pwshPath,
      args: "-NoLogo -NoExit",
      supported: Boolean(nativeProc && pwshPath),
      reason: !nativeProc ? "ConPTY unavailable" : !pwshPath ? "powershell.exe not installed" : ""
    },
    {
      id: "cmd",
      label: "cmd.exe",
      title: "Command Prompt",
      icon: "🪟",
      kind: "pty",
      executable: cmdPath,
      args: "/Q",
      supported: Boolean(nativeProc && cmdPath),
      reason: !nativeProc ? "ConPTY unavailable" : !cmdPath ? "cmd.exe not found" : ""
    },
    {
      id: "gitbash",
      label: "git-bash",
      title: "Git Bash",
      icon: "🌿",
      kind: "pty",
      executable: gitBashPath,
      args: "--login -i",
      supported: Boolean(nativeProc && gitBashPath),
      reason: !nativeProc ? "ConPTY unavailable" : !gitBashPath ? "Git for Windows bash.exe not found" : ""
    },
    {
      id: "bash",
      label: "bash",
      title: "GNU Bash",
      icon: "🐚",
      kind: "pty",
      executable: bashPath,
      args: "-i",
      supported: Boolean(nativeProc && bashPath),
      reason: !nativeProc ? "ConPTY unavailable" : !bashPath ? "bash executable not found" : ""
    },
    {
      id: "sh",
      label: "sh",
      title: "POSIX Shell",
      icon: "$_",
      kind: "pty",
      executable: shPath,
      args: "-i",
      supported: Boolean(nativeProc && shPath),
      reason: !nativeProc ? "ConPTY unavailable" : !shPath ? "sh executable not found" : ""
    },
    {
      id: "wsl",
      label: "wsl.exe",
      title: "Windows Subsystem for Linux",
      icon: "🐧",
      kind: "pty",
      executable: wslPath,
      args: "",
      supported: Boolean(nativeProc && wslPath),
      reason: !nativeProc ? "ConPTY unavailable" : !wslPath ? "wsl.exe not found" : ""
    }
  ];

  cachedShellProfiles = profiles;
  return profiles;
}

/* Like VSCode/node-pty: hand CreateProcess native Windows paths. cmd.exe
 * parses its own command line, so "C:/Windows/system32/cmd.exe" is read as
 * switches ("/Windows", ...) and fails at startup. */
function toNativePath(p) {
  const clean = String(p || "");
  if (os.platform !== "win32") return clean;
  let win = clean.replace(/\//g, "\\");
  if (/^[A-Za-z]:$/.test(win)) win += "\\";
  return win;
}

function resolveValidCwd(requestedCwd, fallbackCwd) {
  const candidates = [requestedCwd, fallbackCwd, DEFAULT_REPL_CWD, WORKSPACE_ROOT];
  for (const c of candidates) {
    if (!c) continue;
    const clean = String(c).replace(/\\/g, "/");
    if (isDirStat(clean)) return clean;
  }
  return DEFAULT_REPL_CWD;
}

/* Persistent terminal sessions (like VSCode): a page reload re-attaches to the running
 * shell and replays its recent output instead of spawning a new one. Sessions nobody polls
 * for IDLE_REAP_MS are reaped so reloads/closed tabs never leak processes or PTY slots. */
const REPLAY_CAP = 200 * 1024;
const IDLE_REAP_MS = 10 * 60 * 1000;
const SLOT_SOFT_LIMIT = 24; // mochiproc has 32 slots; keep headroom for one-shot commands
const BOOT_ID = Date.now().toString(36); // ids from a previous server boot never collide

export function createReplService({ defaultCwd = DEFAULT_REPL_CWD, idPrefix = "mbjs" } = {}) {
  const sessions = new Map();
  let nextSessionSeq = 1;

  function record(session, data) {
    session.lastSeen = Date.now();
    if (!data) return;
    session.replay = (session.replay || "") + data;
    if (session.replay.length > REPLAY_CAP) session.replay = session.replay.slice(-REPLAY_CAP);
  }

  function reap() {
    const now = Date.now();
    for (const sess of [...sessions.values()]) {
      if (now - (sess.lastSeen || 0) > IDLE_REAP_MS) stop(sess.id);
    }
    if (sessions.size >= SLOT_SOFT_LIMIT) {
      const idle = [...sessions.values()]
        .filter((x) => now - (x.lastSeen || 0) > 30000)
        .sort((a, b) => (a.lastSeen || 0) - (b.lastSeen || 0));
      for (const sess of idle.slice(0, sessions.size - SLOT_SOFT_LIMIT + 1)) stop(sess.id);
    }
  }

  function status() {
    /* `available`/`mode` are what /api/remote/info reports (it always read those
     * names); ready/activeSessions are kept for the terminal panel. */
    return {
      ready: Boolean(nativeProc),
      available: Boolean(nativeProc),
      mode: nativeProc ? "pty" : "pipe",
      conpty: conptyBackendName(),
      error: initError,
      activeSessions: sessions.size
    };
  }

  function start({ shell = "mbjs", cwd, cols = 100, rows = 28, options = null } = {}) {
    const shellId = String(shell || "mbjs").toLowerCase();
    const useCwd = resolveValidCwd(cwd, defaultCwd);
    if (!nativeProc) {
      return {
        ok: false,
        sessionId: null,
        isPty: false,
        data: "",
        alive: false,
        exitCode: -1,
        error: initError || "mochiproc.dll failed to load. Check server console for gcc details."
      };
    }

    const profiles = detectShellProfiles();
    const profile = profiles.find((p) => p.id === shellId) || profiles[0];
    const binaryPath = profile?.executable || resolveMbjsPath();

    if (!binaryPath || !statInfo(binaryPath)) {
      return {
        ok: false,
        sessionId: null,
        isPty: false,
        data: "",
        alive: false,
        exitCode: 127,
        error: profile?.reason || `Shell executable not found: ${binaryPath || shellId}`
      };
    }

    const cliArgs = shellId === "mbjs" ? buildCliArgs(options) : (profile?.args ? ` ${profile.args}` : "");
    const startupDirectives = shellId === "mbjs" ? buildStartupDirectives(options) : [];
    reap();
    const id = `${idPrefix}_${BOOT_ID}_${nextSessionSeq++}`;

    let procId;
    try {
      procId = nativeProc.spawn(`"${toNativePath(binaryPath)}"${cliArgs}`, toNativePath(useCwd), Number(cols || 100), Number(rows || 28));
    } catch (err) {
      return {
        ok: false,
        sessionId: null,
        isPty: false,
        data: "",
        alive: false,
        exitCode: -1,
        error: String(err && err.message ? err.message : err)
      };
    }

    const isPty = typeof nativeProc.isPty === "function" ? Boolean(nativeProc.isPty(procId)) : false;
    sessions.set(id, { id, shell: shellId, label: profile?.label || shellId, procId, isPty, cwd: useCwd, options: options || null, replay: "", lastSeen: Date.now() });

    // Non-blocking start: never park the single-threaded server waiting for a banner — the
    // client polls right away. (This used to block every page load for ~0.5-0.7 s.)
    let initialData = "";
    try {
      initialData = nativeProc.waitOutput(procId, 0);
      if (startupDirectives.length > 0 && nativeProc.alive(procId)) {
        nativeProc.write(procId, `${startupDirectives.join("\r")}\r`);
      }
    } catch {
      /* non-fatal initial wait */
    }
    record(sessions.get(id), initialData);

    const alive = Boolean(nativeProc.alive(procId));
    const exitCode = nativeProc.exitCode(procId);
    return {
      ok: alive || Boolean(initialData),
      sessionId: id,
      shell: shellId,
      label: profile?.label || shellId,
      isPty,
      data: initialData,
      alive,
      exitCode,
      binaryPath,
      error: !alive && !initialData ? `${profile?.label || shellId} exited immediately (code ${exitCode}).` : ""
    };
  }

  function send({ sessionId, shell = "mbjs", data, input, cwd, cols = 100, rows = 28 } = {}) {
    if (!nativeProc) {
      return {
        ok: false,
        sessionId: null,
        data: "",
        alive: false,
        exitCode: -1,
        error: initError || "mochiproc.dll is not loaded."
      };
    }

    let session = sessionId ? sessions.get(sessionId) : null;
    let bootData = "";
    if (!session || !nativeProc.alive(session.procId)) {
      const targetShell = session?.shell || shell || "mbjs";
      if (session) {
        try {
          nativeProc.kill(session.procId);
        } catch {
          /* ignore */
        }
        sessions.delete(session.id);
      }
      const started = start({ shell: targetShell, cwd: cwd || defaultCwd, cols, rows });
      if (!started.ok) return started;
      session = sessions.get(started.sessionId);
      bootData = started.data || "";
    }

    const payload =
      typeof data === "string" ? data : `${String(input ?? "").replace(/\r?\n$/, "")}\r`;
    if (payload.length > 0) nativeProc.write(session.procId, payload);

    const chunk = nativeProc.waitOutput(session.procId, 30);
    record(session, chunk);
    return {
      ok: true,
      sessionId: session.id,
      shell: session.shell,
      isPty: session.isPty,
      data: bootData + chunk,
      alive: Boolean(nativeProc.alive(session.procId)),
      exitCode: nativeProc.exitCode(session.procId)
    };
  }

  function poll({ sessionId, waitMs = 120 } = {}) {
    if (!nativeProc || !sessionId) return { ok: false, data: "", alive: false, exitCode: -1 };
    const session = sessions.get(sessionId);
    if (!session) return { ok: false, data: "", alive: false, exitCode: -1 };
    const chunk = nativeProc.waitOutput(session.procId, Math.min(Number(waitMs || 0), 50));
    record(session, chunk);
    return {
      ok: true,
      sessionId: session.id,
      isPty: session.isPty,
      data: chunk,
      alive: Boolean(nativeProc.alive(session.procId)),
      exitCode: nativeProc.exitCode(session.procId)
    };
  }

  /** Re-attach after a page reload: replay recent output; drop dead sessions. */
  function attach({ sessionId } = {}) {
    reap();
    const session = sessionId ? sessions.get(sessionId) : null;
    if (!nativeProc || !session) return { ok: false, alive: false, data: "", error: "session not found" };
    const pending = nativeProc.waitOutput(session.procId, 0);
    record(session, pending);
    const alive = Boolean(nativeProc.alive(session.procId));
    const out = { ok: true, sessionId: session.id, shell: session.shell, label: session.label, isPty: session.isPty, alive, exitCode: nativeProc.exitCode(session.procId), data: session.replay || "" };
    if (!alive) stop(session.id);
    return out;
  }

  function resize({ sessionId, cols = 100, rows = 28 } = {}) {
    if (!nativeProc || !sessionId || typeof nativeProc.resize !== "function") return { ok: false };
    const session = sessions.get(sessionId);
    if (!session || !nativeProc.alive(session.procId)) return { ok: false };
    return { ok: Boolean(nativeProc.resize(session.procId, Number(cols), Number(rows))) };
  }

  function stop(sessionId) {
    if (!nativeProc || !sessionId) return { ok: true };
    const session = sessions.get(sessionId);
    if (session) {
      try {
        nativeProc.kill(session.procId);
      } catch {
        /* ignore */
      }
      sessions.delete(sessionId);
    }
    return { ok: true };
  }

  function stopAll() {
    for (const id of [...sessions.keys()]) stop(id);
    return { ok: true, stopped: true };
  }

  function profiles(force = false) {
    return detectShellProfiles(force);
  }

  return { kind: "repl-service", defaultCwd, status, profiles, start, send, poll, attach, resize, stop, stopAll };
}

/* Owner context — the module-level exports routes.js has always used. */
export const ownerRepl = createReplService({ defaultCwd: DEFAULT_REPL_CWD, idPrefix: "mbjs" });

export function getPtyStatus() {
  return ownerRepl.status();
}
export function getShellProfiles(force = false) {
  return ownerRepl.profiles(force);
}
export function startMbjsSession(payload = {}) {
  return ownerRepl.start(payload);
}
export function attachMbjsSession(payload = {}) {
  return ownerRepl.attach(payload);
}
export function sendMbjsInput(payload = {}) {
  return ownerRepl.send(payload);
}
export function pollMbjsSession(payload = {}) {
  return ownerRepl.poll(payload);
}
export function resizeMbjsSession(payload = {}) {
  return ownerRepl.resize(payload);
}
export function stopMbjsSession(sessionId) {
  return ownerRepl.stop(sessionId);
}

export function triggerChromeZoom(action = "reset") {
  if (!nativeProc || typeof nativeProc.chromeZoom !== "function") {
    return { ok: false, triggered: false, reason: initError || "native chromeZoom unavailable" };
  }
  const normalized = action === "in" || action === "out" ? action : "reset";
  return { ok: true, triggered: Boolean(nativeProc.chromeZoom(normalized)), action: normalized };
}
