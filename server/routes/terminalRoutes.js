/*
 * Portable terminal API for the Node backend (Linux, macOS, Android/Alpine via proot,
 * Windows fallback). Same contract as the mbjs server's /api/terminal/* routes, so the web UI
 * works unchanged:
 *
 *   POST /api/terminal/mbjs/start  {shell, cwd, cols, rows}   -> {ok, sessionId, data, alive}
 *   POST /api/terminal/mbjs/send   {sessionId, data}          -> {ok, sessionId, data, alive}
 *   POST /api/terminal/mbjs/poll   {sessionId, waitMs}        -> {ok, sessionId, data, alive, exitCode}
 *   POST /api/terminal/mbjs/attach {sessionId}                -> {ok, sessionId, data (replay), alive}
 *   POST /api/terminal/mbjs/resize {sessionId, cols, rows}    -> {ok}
 *   POST /api/terminal/mbjs/stop   {sessionId}                -> {ok}
 *   POST /api/terminal/exec        {command, cwd}             -> {ok, exitCode, output, durationMs}
 *   GET  /api/terminal/profiles                               -> {ok, profiles}
 *
 * A real PTY is used when util-linux / busybox `script` is available (Alpine has it), so TUI
 * apps, colours and line editing work; otherwise the shell runs on pipes.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

const REPLAY_CAP = 200 * 1024;
const IDLE_REAP_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 24;
const sessions = new Map();
let seq = 0;

const isWin = process.platform === "win32";

function which(bin) {
  if (isWin) return null;
  const r = spawnSync("sh", ["-c", `command -v ${bin}`], { encoding: "utf8" });
  const out = String(r.stdout || "").trim();
  return r.status === 0 && out ? out : null;
}

function defaultShell() {
  if (isWin) return process.env.COMSPEC || "cmd.exe";
  for (const candidate of [process.env.SHELL, "/bin/bash", "/bin/ash", "/bin/sh"]) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return "/bin/sh";
}

export function terminalProfiles() {
  const profiles = [];
  if (isWin) {
    profiles.push({ id: "cmd", label: "Command Prompt", shell: "cmd" });
    profiles.push({ id: "powershell", label: "PowerShell", shell: "powershell" });
  } else {
    for (const [id, path] of [["bash", "/bin/bash"], ["ash", "/bin/ash"], ["zsh", "/bin/zsh"], ["sh", "/bin/sh"]]) {
      if (fs.existsSync(path)) profiles.push({ id, label: id, shell: path });
    }
  }
  if (which("node") || isWin) profiles.push({ id: "node", label: "Node.js REPL", shell: "node" });
  return profiles;
}

function resolveShell(name) {
  const n = String(name || "").trim();
  if (!n || n === "mbjs" || n === "default") return defaultShell();
  if (isWin) {
    if (/^powershell/i.test(n)) return "powershell.exe";
    if (/^cmd/i.test(n)) return process.env.COMSPEC || "cmd.exe";
    return n;
  }
  if (n.startsWith("/")) return n;
  return which(n) || defaultShell();
}

function resolveCwd(cwd) {
  try {
    if (cwd && fs.statSync(cwd).isDirectory()) return cwd;
  } catch {
    /* fall through */
  }
  return process.env.MBBIDE_PROJECTS_ROOT && fs.existsSync(process.env.MBBIDE_PROJECTS_ROOT)
    ? process.env.MBBIDE_PROJECTS_ROOT
    : os.homedir();
}

const scriptBin = isWin ? null : which("script");

function spawnShell(shellPath, cwd, cols, rows) {
  const env = {
    ...process.env,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    COLUMNS: String(cols),
    LINES: String(rows)
  };
  if (scriptBin) {
    // `script` allocates a pseudo-terminal: interactive shells, TUIs and job control work.
    const cmd = `stty cols ${cols} rows ${rows} 2>/dev/null; exec ${shellPath} -i`;
    return { child: spawn(scriptBin, ["-q", "-c", cmd, "/dev/null"], { cwd, env }), pty: true };
  }
  const args = isWin ? [] : ["-i"];
  return { child: spawn(shellPath, args, { cwd, env }), pty: false };
}

function reap() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (!s.alive && now - s.lastSeen > 60000) sessions.delete(id);
    else if (now - s.lastSeen > IDLE_REAP_MS) {
      try { s.child.kill("SIGKILL"); } catch { /* gone */ }
      sessions.delete(id);
    }
  }
}

function startSession({ shell, cwd, cols = 100, rows = 28 }) {
  reap();
  if (sessions.size >= MAX_SESSIONS) throw new Error(`Too many terminals (${MAX_SESSIONS}). Close some first.`);
  const shellPath = resolveShell(shell);
  const workdir = resolveCwd(cwd);
  const { child, pty } = spawnShell(shellPath, workdir, cols, rows);
  seq += 1;
  const id = `node-${process.pid}-${Date.now().toString(36)}-${seq}`;
  const s = { id, child, pty, shellPath, pending: "", replay: "", alive: true, exitCode: null, lastSeen: Date.now(), waiters: [] };
  const onData = (buf) => {
    const text = buf.toString("utf8");
    s.pending += text;
    s.replay = (s.replay + text).slice(-REPLAY_CAP);
    for (const w of s.waiters.splice(0)) w();
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("exit", (code) => {
    s.alive = false;
    s.exitCode = code == null ? 0 : code;
    for (const w of s.waiters.splice(0)) w();
  });
  child.on("error", (err) => onData(Buffer.from(`\r\n[terminal] ${err.message}\r\n`)));
  sessions.set(id, s);
  return s;
}

function take(s) {
  const data = s.pending;
  s.pending = "";
  s.lastSeen = Date.now();
  return { ok: true, sessionId: s.id, data, alive: s.alive, exitCode: s.exitCode, pty: s.pty, shell: s.shellPath };
}

function waitData(s, ms) {
  if (s.pending || !s.alive || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.min(ms, 2000));
    s.waiters.push(() => { clearTimeout(t); resolve(); });
  });
}

function getSession(c, body) {
  const s = sessions.get(String(body.sessionId || ""));
  if (!s) return null;
  s.lastSeen = Date.now();
  return s;
}

async function body(c) {
  try {
    return await c.req.json();
  } catch {
    return {};
  }
}

function execBounded(command, cwd, timeoutMs = 60000, maxBytes = 512 * 1024) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = isWin
      ? spawn(process.env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", command], { cwd: resolveCwd(cwd), windowsVerbatimArguments: true })
      : spawn("/bin/sh", ["-c", command], { cwd: resolveCwd(cwd) });
    child.stdin.end();
    let output = "";
    let truncated = false;
    const add = (b) => {
      if (output.length < maxBytes) output += b.toString("utf8");
      else truncated = true;
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* gone */ }
      resolve({ ok: false, exitCode: 124, output: output + "\n[timed out]", durationMs: Date.now() - started, timedOut: true });
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, exitCode: code == null ? 1 : code, output: truncated ? output + "\n[output truncated]" : output, durationMs: Date.now() - started });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: 127, output: String(err.message), durationMs: Date.now() - started });
    });
  });
}

export function registerTerminalRoutes(app) {
  app.get("/api/terminal/profiles", (c) => c.json({ ok: true, profiles: terminalProfiles(), pty: Boolean(scriptBin) }));

  app.post("/api/terminal/exec", async (c) => {
    const b = await body(c);
    const command = String(b.command || "").trim();
    if (!command) return c.json({ ok: false, error: "command is required" }, 400);
    return c.json(await execBounded(command, b.cwd, Number(b.timeoutMs || 60000)));
  });

  app.post("/api/terminal/mbjs/start", async (c) => {
    const b = await body(c);
    try {
      const s = startSession({ shell: b.shell, cwd: b.cwd, cols: Number(b.cols || 100), rows: Number(b.rows || 28) });
      await waitData(s, 150);
      return c.json(take(s));
    } catch (err) {
      return c.json({ ok: false, error: String(err && err.message ? err.message : err) }, 500);
    }
  });

  app.post("/api/terminal/mbjs/send", async (c) => {
    const b = await body(c);
    const s = getSession(c, b);
    if (!s) return c.json({ ok: false, error: "Unknown terminal session", alive: false }, 404);
    const data = typeof b.data === "string" ? b.data : typeof b.input === "string" ? b.input + "\n" : "";
    if (data && s.alive) s.child.stdin.write(s.pty ? data : data.replace(/\r(?!\n)/g, "\n"));
    await waitData(s, 30);
    return c.json(take(s));
  });

  app.post("/api/terminal/mbjs/poll", async (c) => {
    const b = await body(c);
    const s = getSession(c, b);
    if (!s) return c.json({ ok: false, error: "Unknown terminal session", alive: false }, 404);
    await waitData(s, Math.min(Number(b.waitMs || 0), 2000));
    return c.json(take(s));
  });

  app.post("/api/terminal/mbjs/attach", async (c) => {
    const b = await body(c);
    const s = getSession(c, b);
    if (!s) return c.json({ ok: false, error: "Unknown terminal session", alive: false }, 404);
    s.pending = "";
    return c.json({ ok: true, sessionId: s.id, data: s.replay, alive: s.alive, exitCode: s.exitCode });
  });

  app.post("/api/terminal/mbjs/resize", async (c) => {
    const b = await body(c);
    const s = getSession(c, b);
    if (!s) return c.json({ ok: false, error: "Unknown terminal session" }, 404);
    // `script` has no resize channel; keep the shell's view in sync on the next prompt.
    if (s.pty && s.alive && Number(b.cols) > 0 && Number(b.rows) > 0) {
      s.cols = Number(b.cols);
      s.rows = Number(b.rows);
    }
    return c.json({ ok: true });
  });

  app.post("/api/terminal/mbjs/stop", async (c) => {
    const b = await body(c);
    const s = getSession(c, b);
    if (s) {
      try { s.child.kill("SIGKILL"); } catch { /* gone */ }
      sessions.delete(s.id);
    }
    return c.json({ ok: true });
  });
}
