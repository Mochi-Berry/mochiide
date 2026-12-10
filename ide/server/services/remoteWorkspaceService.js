import fs from "node:fs";
import path from "node:path";
import { PROJECTS_ROOT } from "./workspaceService.js";
import { clone as gitClone, getRepoRoot, status } from "./gitService.js";

const STATE_DIR = path.join(PROJECTS_ROOT, ".mbbide");
const STATE_FILE = path.join(STATE_DIR, "remotes.json");

function normalizePath(value) {
  return String(value || "")
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function safeName(value) {
  const url = String(value || "").trim();
  const last = url.split("/").filter(Boolean).pop() || "";
  const name = last.replace(/\.git$/i, "").replace(/[^A-Za-z0-9._-]/g, "-");
  return name || "remote-workspace";
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const data = JSON.parse(raw);
    return {
      remotes: Array.isArray(data.remotes) ? data.remotes : [],
      clones: Array.isArray(data.clones) ? data.clones : []
    };
  } catch {
    return { remotes: [], clones: [] };
  }
}

function saveState(state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf8");
  } catch {
    /* non-fatal */
  }
}

export function listRemoteWorkspaces() {
  const state = loadState();
  return {
    ok: true,
    clones: state.clones,
    projectsRoot: normalizePath(PROJECTS_ROOT)
  };
}

export function rememberRemote(url, name, diskPath) {
  const state = loadState();
  const entry = { url, name, diskPath, lastOpenedAt: new Date().toISOString() };
  state.remotes = state.remotes.filter((r) => r.url !== url);
  state.remotes.unshift(entry);
  state.remotes = state.remotes.slice(0, 20);
  state.clones = state.clones.filter((c) => c.diskPath !== diskPath);
  state.clones.unshift({
    url,
    name,
    diskPath,
    lastOpenedAt: entry.lastOpenedAt
  });
  state.clones = state.clones.slice(0, 20);
  saveState(state);
  return entry;
}

export async function cloneAndOpen({ url, targetDir, open = true }) {
  const cleanUrl = String(url || "").trim();
  if (!cleanUrl) return { ok: false, error: "Repository URL is required." };

  const cleanDir = normalizePath(targetDir);
  const dirName = cleanDir ? path.basename(cleanDir) : safeName(cleanUrl);
  let target = cleanDir || path.join(PROJECTS_ROOT, dirName);

  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    const repo = await getRepoRoot(target);
    if (repo.ok) {
      const remotes = await status(target);
      if (remotes.isRepo) {
        return { ok: true, alreadyCloned: true, diskPath: normalizePath(target) };
      }
    }
    return { ok: false, error: `Target directory already exists and is not a git repo: ${target}` };
  }

  const result = await gitClone(cleanUrl, target);
  if (!result.ok) {
    return { ok: false, error: result.error || "Clone failed." };
  }

  rememberRemote(cleanUrl, dirName, normalizePath(target));
  return { ok: true, alreadyCloned: false, diskPath: normalizePath(target), url: cleanUrl, name: dirName };
}

export function recentRemotes() {
  const state = loadState();
  return { ok: true, remotes: state.remotes };
}
