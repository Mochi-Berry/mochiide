/*
 * mbjsReplService.js — mochicode shell sessions on the native ConPTY bridge.
 *
 * The native mochiproc.dll is loaded once (shared). Sessions are owned by a
 * service instance, so the owner context and every Hotspot guest context keep
 * disjoint session maps: a guest cannot poll, resize or stop the owner's shell.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";
import { resolveMbjsPath } from "./mochiberryService.js";

const NATIVE_DIR = "E:/mochiide/ide/src/native";
const SRC_PATH = `${NATIVE_DIR}/mochiproc.c`;
const DLL_PATH = `${NATIVE_DIR}/mochiproc.dll`;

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
  const srcStat = statInfo(SRC_PATH);
  if (!srcStat) throw new Error(`Missing native source file: ${SRC_PATH}`);
  const dllStat = statInfo(DLL_PATH);
  const srcMtime = Number(srcStat.mtime || 0);
  const dllMtime = dllStat ? Number(dllStat.mtime || 0) : 0;

  if (!dllStat || (srcMtime > 0 && dllMtime < srcMtime)) {
    const gcc = findGcc();
    const gccDir = gcc.includes("/") ? gcc.slice(0, gcc.lastIndexOf("/")).replace(/\//g, "\\") : "";
    const pathPrefix = gccDir ? `set "PATH=${gccDir};%PATH%" && ` : "";
    const cmd = `${pathPrefix}cd /d "E:/mochiide/ide" && "${gcc}" -shared -O2 -o "${DLL_PATH}" "${SRC_PATH}" -I"E:/bcf/mochiberry" -I"E:/bcf/sevm/native"`;
    const res = exec(cmd, { mergeStderr: true });
    if (!res.ok) {
      throw new Error(`Failed to compile mochiproc.dll (${gcc}): ${res.stdout || `exit ${res.code}`}`);
    }
  }
}

export async function initMbjsReplService() {
  if (nativeProc) return { ok: true };
  try {
    compileNativeProcIfNeeded();
    nativeProc = await import(DLL_PATH);
    initError = "";
    console.log(`[mbbide] mochiproc.dll loaded (ConPTY PTY ready)`);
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

export const DEFAULT_REPL_CWD = "E:/mochiide/ide";

function isDirStat(p) {
  const st = statInfo(p);
  return Boolean(st) && (Number(st.mode || 0) & 0xf000) === 0x4000;
}

function whereExe(name) {
  try {
    const res = exec(`where ${name}`, { mergeStderr: true });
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

function resolveValidCwd(requestedCwd, fallbackCwd) {
  const candidates = [requestedCwd, fallbackCwd, DEFAULT_REPL_CWD, "E:/mochiide"];
  for (const c of candidates) {
    if (!c) continue;
    const clean = String(c).replace(/\\/g, "/");
    if (isDirStat(clean)) return clean;
  }
  return DEFAULT_REPL_CWD;
}

export function createReplService({ defaultCwd = DEFAULT_REPL_CWD, idPrefix = "mbjs" } = {}) {
  const sessions = new Map();
  let nextSessionSeq = 1;

  function status() {
    /* `available`/`mode` are what /api/remote/info reports (it always read those
     * names); ready/activeSessions are kept for the terminal panel. */
    return {
      ready: Boolean(nativeProc),
      available: Boolean(nativeProc),
      mode: nativeProc ? "pty" : "pipe",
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
    const id = `${idPrefix}_${nextSessionSeq++}`;

    let procId;
    try {
      procId = nativeProc.spawn(`"${binaryPath}"${cliArgs}`, useCwd, Number(cols || 100), Number(rows || 28));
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
    sessions.set(id, { id, shell: shellId, label: profile?.label || shellId, procId, isPty, cwd: useCwd, options: options || null });

    let initialData = "";
    try {
      initialData = nativeProc.waitOutput(procId, 500);
      if (startupDirectives.length > 0 && nativeProc.alive(procId)) {
        nativeProc.write(procId, `${startupDirectives.join("\r")}\r`);
        initialData += nativeProc.waitOutput(procId, 160);
      }
    } catch {
      /* non-fatal initial wait */
    }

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

    const chunk = nativeProc.waitOutput(session.procId, 80);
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
    const chunk = nativeProc.waitOutput(session.procId, Number(waitMs || 0));
    return {
      ok: true,
      sessionId: session.id,
      isPty: session.isPty,
      data: chunk,
      alive: Boolean(nativeProc.alive(session.procId)),
      exitCode: nativeProc.exitCode(session.procId)
    };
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

  return { kind: "repl-service", defaultCwd, status, profiles, start, send, poll, resize, stop, stopAll };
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
