import { execFile } from "node:child_process";

const GIT = "git";
const DEFAULT_TIMEOUT = 60_000;

function run(args, { cwd, timeout = DEFAULT_TIMEOUT, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      GIT,
      args,
      {
        cwd,
        timeout,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_ASKPASS: "echo",
          ...env
        }
      },
      (error, stdout, stderr) => {
        const code = error && typeof error.code === "number" ? error.code : error ? 1 : 0;
        resolve({
          ok: code === 0,
          code,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
          error: error ? String(error.message || error) : ""
        });
      }
    );
    child.stdin && child.stdin.end();
  });
}

function trim(text) {
  return String(text || "").replace(/\r?\n$/, "").replace(/\r?\n/g, "\n");
}

function normalizeSlashes(value) {
  return String(value || "").replace(/\\+/g, "/").replace(/\/+$/, "");
}

export async function gitAvailable() {
  const result = await run(["--version"], {});
  return { ok: result.ok, version: trim(result.stdout).trim() };
}

export async function getRepoRoot(cwd) {
  if (!cwd) return { ok: false, root: "" };
  const result = await run(["rev-parse", "--show-toplevel"], { cwd });
  if (!result.ok) return { ok: false, root: "", error: trim(result.stderr) };
  return { ok: true, root: normalizeSlashes(trim(result.stdout).trim()) };
}

function parsePorcelainV1(output, branchLine) {
  const changes = [];
  const lines = String(output || "")
    .split(/\r?\n/)
    .filter(Boolean);

  for (const line of lines) {
    if (line.startsWith("##")) {
      continue;
    }
    const code = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const x = code[0] || " ";
    const y = code[1] || " ";

    if (x === "!" && y === "!") continue;

    const staged = x !== " " && x !== "?";
    const untracked = x === "?" && y === "?";

    let path = rawPath;
    let originalPath = "";
    let isRenamed = false;
    const renameMatch = /^(.*?)\s*->\s*(.*)$/.exec(rawPath);
    if ((x === "R" || x === "C") && renameMatch) {
      originalPath = renameMatch[1].trim();
      path = renameMatch[2].trim();
      isRenamed = true;
    }

    const normalized = normalizeSlashes(path);
    let status = "modified";
    const letter = untracked ? "?" : staged ? x : y || "M";
    if (untracked) status = "untracked";
    else if (isRenamed) status = "renamed";
    else if (x === "A" || (x === " " && y === "A")) status = "added";
    else if (x === "D" || (x === " " && y === "D")) status = "deleted";
    else if (x === "M" || y === "M") status = "modified";
    else if (letter === "U" || x === "U" || y === "U") status = "conflicted";

    changes.push({
      path: normalized,
      originalPath: normalizeSlashes(originalPath),
      index: x,
      worktree: y,
      staged,
      untracked,
      renamed: isRenamed,
      status
    });
  }

  const stagedCount = changes.filter((c) => c.staged && !c.untracked).length;
  const unstagedCount = changes.filter((c) => !c.staged && !c.untracked).length;
  const untrackedCount = changes.filter((c) => c.untracked).length;
  return {
    changes,
    stagedCount,
    unstagedCount,
    untrackedCount,
    total: changes.length,
    clean: changes.length === 0
  };
}

function parseBranchLine(branchLine) {
  let line = String(branchLine || "").replace(/^##\s*/, "").trim();
  const aheadBehind = [];
  let ahead = 0;
  let behind = 0;
  const m = /^(.*?)\s*(?:\.\.\.(\S+))?\s*\[(.+)\]$/.exec(line);
  let branch = line;
  let upstream = "";
  if (m) {
    branch = m[1].trim();
    upstream = (m[2] || "").trim();
    const rest = m[3] || "";
    const am = /ahead (\d+)/.exec(rest);
    const bm = /behind (\d+)/.exec(rest);
    ahead = am ? Number(am[1]) : 0;
    behind = bm ? Number(bm[1]) : 0;
  }
  return { branch: branch || "main", upstream, ahead, behind };
}

export async function status(cwd) {
  if (!cwd) {
    return { ok: false, isRepo: false, error: "No workspace root." };
  }
  const rootInfo = await getRepoRoot(cwd);
  if (!rootInfo.ok) {
    return { ok: true, isRepo: false, root: "", branch: "", changes: [], clean: true, error: rootInfo.error };
  }
  const root = rootInfo.root;

  const st = await run(["status", "--porcelain=v1", "-b", "-unormal"], { cwd: root });
  const output = trim(st.stdout);
  const lines = output.split("\n").filter(Boolean);
  const branchLine = lines.find((l) => l.startsWith("##")) || "";
  const parsed = parsePorcelainV1(output, branchLine);
  const branchInfo = parseBranchLine(branchLine);

  return {
    ok: true,
    isRepo: true,
    root,
    branch: branchInfo.branch,
    upstream: branchInfo.upstream,
    ahead: branchInfo.ahead,
    behind: branchInfo.behind,
    ...parsed
  };
}

export async function init(cwd) {
  const result = await run(["init"], { cwd });
  return { ok: result.ok, error: trim(result.stderr) || (result.ok ? "" : trim(result.stdout)) };
}

export async function stage(cwd, paths) {
  const list = Array.isArray(paths) && paths.length ? paths : ["-A"];
  const result = await run(["add", "--", ...list], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function unstage(cwd, paths) {
  const list = Array.isArray(paths) && paths.length ? paths : [];
  const args = list.length ? ["restore", "--staged", "--", ...list] : ["reset"];
  const result = await run(args, { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function discard(cwd, paths) {
  const list = Array.isArray(paths) && paths.length ? paths : [];
  const result = await run(["checkout", "--", ...list], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function commit(cwd, message, { all = false } = {}) {
  const msg = String(message || "").trim();
  if (!msg) return { ok: false, error: "Commit message is required." };
  const args = ["commit", "-m", msg];
  if (all) args.push("-a");
  const result = await run(args, { cwd });
  return {
    ok: result.ok,
    error: trim(result.stderr),
    output: trim(result.stdout) || trim(result.stderr)
  };
}

export async function diff(cwd, { staged = false, path = "" } = {}) {
  const args = ["diff", "--no-color", "--ignore-submodules"];
  if (staged) args.push("--cached");
  if (path) args.push("--", path);
  const result = await run(args, { cwd });
  return { ok: true, diff: trim(result.stdout), error: trim(result.stderr) };
}

export async function listBranches(cwd, { remote = false } = {}) {
  const args = ["branch", "--list", "--format=%(refname:short)"];
  if (remote) args.push("-r");
  const result = await run(args, { cwd });
  if (!result.ok) return { ok: false, branches: [], error: trim(result.stderr) };
  const branches = String(result.stdout)
    .split(/\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => b.replace(/^\*\s*/, "").trim());
  return { ok: true, branches };
}

export async function createBranch(cwd, name, { checkout = true } = {}) {
  const clean = String(name || "").trim();
  if (!clean) return { ok: false, error: "Branch name is required." };
  const args = checkout ? ["checkout", "-b", clean] : ["branch", clean];
  const result = await run(args, { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function checkoutBranch(cwd, name) {
  const clean = String(name || "").trim();
  if (!clean) return { ok: false, error: "Branch name is required." };
  const result = await run(["checkout", clean], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function deleteBranch(cwd, name, { force = false } = {}) {
  const clean = String(name || "").trim();
  if (!clean) return { ok: false, error: "Branch name is required." };
  const args = ["branch", force ? "-D" : "-d", clean];
  const result = await run(args, { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function listRemotes(cwd) {
  const result = await run(["remote", "-v"], { cwd });
  if (!result.ok) return { ok: false, remotes: [], error: trim(result.stderr) };
  const map = new Map();
  for (const line of String(result.stdout).split(/\r?\n/)) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)/.exec(line.trim());
    if (!m) continue;
    const existing = map.get(m[1]) || { name: m[1], url: "", fetchUrl: "", pushUrl: "" };
    if (m[3] === "fetch") existing.fetchUrl = m[2];
    else existing.pushUrl = m[2];
    existing.url = existing.url || m[2];
    map.set(m[1], existing);
  }
  return { ok: true, remotes: Array.from(map.values()) };
}

export async function addRemote(cwd, name, url) {
  const n = String(name || "").trim();
  const u = String(url || "").trim();
  if (!n || !u) return { ok: false, error: "Remote name and URL are required." };
  const result = await run(["remote", "add", n, u], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function removeRemote(cwd, name) {
  const n = String(name || "").trim();
  if (!n) return { ok: false, error: "Remote name is required." };
  const result = await run(["remote", "remove", n], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function setRemoteUrl(cwd, name, url) {
  const n = String(name || "").trim();
  const u = String(url || "").trim();
  if (!n || !u) return { ok: false, error: "Remote name and URL are required." };
  const result = await run(["remote", "set-url", n, u], { cwd });
  return { ok: result.ok, error: trim(result.stderr) };
}

export async function fetchRemote(cwd, remote = "origin") {
  const result = await run(["fetch", "--prune", remote], { cwd });
  return { ok: result.ok, error: trim(result.stderr), output: trim(result.stdout) };
}

export async function pull(cwd, { remote = "", branch = "" } = {}) {
  const args = ["pull"];
  if (remote) args.push(remote);
  if (branch) args.push(branch);
  const result = await run(args, { cwd });
  return { ok: result.ok, error: trim(result.stderr), output: trim(result.stdout) };
}

export async function push(cwd, { remote = "", branch = "", setUpstream = false } = {}) {
  const args = ["push"];
  if (setUpstream) args.push("-u");
  if (remote) args.push(remote);
  if (branch) args.push(branch);
  const result = await run(args, { cwd });
  return { ok: result.ok, error: trim(result.stderr), output: trim(result.stdout) };
}

export async function log(cwd, limit = 20) {
  const args = ["log", `-n${Number(limit) || 20}`, "--pretty=format:%h\u0001%an\u0001%ar\u0001%s"];
  const result = await run(args, { cwd });
  if (!result.ok) return { ok: false, commits: [], error: trim(result.stderr) };
  const commits = String(result.stdout)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, author, date, subject] = line.split("\u0001");
      return { hash, author, date, subject };
    });
  return { ok: true, commits };
}

export async function clone(url, targetDir) {
  const cleanUrl = String(url || "").trim();
  const cleanDir = normalizeSlashes(targetDir);
  if (!cleanUrl || !cleanDir) return { ok: false, error: "URL and target directory are required." };
  const result = await run(["clone", "--depth=1", cleanUrl, cleanDir], {});
  return { ok: result.ok, error: trim(result.stderr), output: trim(result.stdout) };
}
