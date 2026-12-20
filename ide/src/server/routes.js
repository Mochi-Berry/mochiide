import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { ensureGitSafeDirectory } from "./gitSafe.js";
import * as sandbox from "./projectSandbox.js";
import { logIde, logBootClient, debugSummary, readLogTail, markLogs, LOG_FILES, gapJournal, featureReport, searchLogs, debugReport, noteClientUsage, noteFeature, RUN_ID } from "./debugLog.js";
import { getEngineStatus, resolveMbjsPath, runMochiCode, runTerminalCommand } from "./mochiberryService.js";
import { devtoolsStatus, devtoolsTargets, devtoolsCommand, devtoolsNetwork, devtoolsProfileStart, devtoolsProfileStop, devtoolsHeapSnapshot, devtoolsDisconnect } from "./devtoolsService.js";
import {
  getPtyStatus,
  pollMbjsSession,
  resizeMbjsSession,
  sendMbjsInput,
  startMbjsSession,
  stopMbjsSession,
  triggerChromeZoom,
  execBounded
} from "./mbjsReplService.js";
import {
  applySetup,
  cloneGitRepo,
  closeProject,
  createFile,
  createFolder,
  createProject,
  deleteFile,
  deletePathOnDisk,
  dropFilesToStorage,
  getWorkspace,
  listDirectoriesAt,
  loadProject,
  recordRecent,
  renameFile,
  movePath,
  copyPath,
  renamePath,
  updateFile,
  workspaceFingerprint
} from "./workspaceService.js";
import {
  activateExtensionsForEvent,
  activateInstalledExtension,
  deleteCustomTheme,
  exportThemeZipPackage,
  getExtensionDetails,
  getOpenVsxVersions,
  installFromArchivePath,
  installFromOpenVsx,
  invokeInstalledExtensionCommand,
  listAllExtensions,
  listAllThemes,
  getThemeById,
  restartInstalledExtension,
  searchOpenVsxMarketplace,
  toggleExtensionState,
  uninstallExtension,
  uploadExtensionArchive,
  uploadThemeZipPackage
} from "./extensionService.js";
import { DEFAULT_TEMPLATE_DIR, HVM_DEV_PORT, getRspackStatus, runRspackBuild, runRspackServe } from "./rspackService.js";
import { OWNER_CONTEXT } from "./sessionContext.js";
import {
  applyImportBundle,
  buildExportBundle,
  BUNDLE_FILENAME,
  deleteSnapshot,
  fetchBundleFromUrl,
  listSnapshots,
  preferenceMeta,
  readSnapshot,
  saveSnapshot
} from "./preferencesService.js";
import { firewallHint, urlsForPort } from "./hotspot/netinfo.js";
import { LOGO_FILES } from "./logoAssets.js";
import { IDE_ROOT, WORKSPACE_ROOT, IS_WINDOWS as IS_WINDOWS_HOST, SEVM_ROOT } from "./paths.js";
import { registerMochiBrowser } from "../../extensions/default/mochibrowser-extide/server/fetch.js";

function resolveUserHomeDir() {
  try {
    const home =
      (typeof std.getenv === "function" && (std.getenv("USERPROFILE") || std.getenv("HOME"))) ||
      "";
    return String(home).replace(/\\/g, "/").replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function readRealSshHosts() {
  const home = resolveUserHomeDir();
  const configPath = home ? `${home}/.ssh/config` : "";
  if (!configPath) return { configPath: "", hosts: [] };

  let text = "";
  try {
    text = std.loadFile(configPath) || "";
  } catch {
    text = "";
  }
  if (!text) return { configPath, hosts: [] };

  const hosts = [];
  let current = null;

  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim();

    if (key === "host") {
      if (current && current.alias && !current.alias.includes("*")) {
        hosts.push(current);
      }
      const aliases = val.split(/\s+/).filter(Boolean);
      const primary = aliases[0] || "";
      current = primary && !primary.includes("*")
        ? { alias: primary, hostName: primary, user: "", port: "22" }
        : null;
    } else if (current) {
      if (key === "hostname") current.hostName = val;
      else if (key === "user") current.user = val;
      else if (key === "port") current.port = val;
    }
  }
  if (current && current.alias && !current.alias.includes("*")) {
    hosts.push(current);
  }
  return { configPath, hosts };
}

function appendRealSshHost({ alias, hostName, user = "", port = "22" }) {
  const home = resolveUserHomeDir();
  if (!home) throw new Error("Home directory not found.");
  const sshDir = `${home}/.ssh`;
  try {
    os.mkdir(sshDir, 0o700);
  } catch {
    /* already exists */
  }
  const configPath = `${sshDir}/config`;
  let existing = "";
  try {
    existing = std.loadFile(configPath) || "";
  } catch {
    existing = "";
  }

  const lines = [
    "",
    `Host ${alias}`,
    `  HostName ${hostName}`
  ];
  if (user) lines.push(`  User ${user}`);
  if (port && String(port) !== "22") lines.push(`  Port ${port}`);
  lines.push("");

  const f = std.open(configPath, "w");
  if (!f) throw new Error(`Unable to write ${configPath}`);
  f.puts(existing.replace(/\s*$/, "") + "\n" + lines.join("\n"));
  f.close();
  return configPath;
}

function probeRealWslDistros() {
  try {
    const res = exec("wsl.exe -l -q", { mergeStderr: true });
    const cleaned = String(res.stdout || "").replace(/\0/g, "").trim();
    if (!res.ok) {
      return {
        available: false,
        distros: [],
        error: cleaned || `wsl.exe exited with code ${res.code}`
      };
    }
    const distros = cleaned
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !/^Windows Subsystem for Linux/i.test(s));
    return { available: true, distros, error: "" };
  } catch (err) {
    return { available: false, distros: [], error: String(err && err.message ? err.message : err) };
  }
}

function probeRealDockerContainers() {
  try {
    const res = exec('docker ps --format "{{.Names}} :: {{.Image}} :: {{.Status}}"', { mergeStderr: true });
    const text = String(res.stdout || "").trim();
    if (!res.ok) {
      return {
        available: false,
        containers: [],
        error: text || `docker exited with code ${res.code}`
      };
    }
    const containers = text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [name = "", image = "", status = ""] = line.split(" :: ");
        return { name, image, status };
      });
    return { available: true, containers, error: "" };
  } catch (err) {
    return { available: false, containers: [], error: String(err && err.message ? err.message : err) };
  }
}

const MEDIA_EXT_META = {
  png: { kind: "image", mime: "image/png" },
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  gif: { kind: "image", mime: "image/gif" },
  webp: { kind: "image", mime: "image/webp" },
  bmp: { kind: "image", mime: "image/bmp" },
  ico: { kind: "image", mime: "image/x-icon" },
  avif: { kind: "image", mime: "image/avif" },
  tif: { kind: "image", mime: "image/tiff" },
  tiff: { kind: "image", mime: "image/tiff" },
  svg: { kind: "vector", mime: "image/svg+xml" },
  svgz: { kind: "vector", mime: "image/svg+xml" },
  mp3: { kind: "audio", mime: "audio/mpeg" },
  wav: { kind: "audio", mime: "audio/wav" },
  ogg: { kind: "audio", mime: "audio/ogg" },
  flac: { kind: "audio", mime: "audio/flac" },
  aac: { kind: "audio", mime: "audio/aac" },
  m4a: { kind: "audio", mime: "audio/mp4" },
  opus: { kind: "audio", mime: "audio/opus" },
  weba: { kind: "audio", mime: "audio/webm" },
  mp4: { kind: "video", mime: "video/mp4" },
  webm: { kind: "video", mime: "video/webm" },
  mov: { kind: "video", mime: "video/quicktime" },
  mkv: { kind: "video", mime: "video/x-matroska" },
  ogv: { kind: "video", mime: "video/ogg" },
  m4v: { kind: "video", mime: "video/mp4" },
  avi: { kind: "video", mime: "video/x-msvideo" }
};

function encodeUtf8Bytes(str) {
  const utf8 = unescape(encodeURIComponent(String(str || "")));
  const out = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i += 1) {
    out[i] = utf8.charCodeAt(i);
  }
  return out;
}

const BASE64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes) {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHA[(n >>> 18) & 63];
    out += BASE64_ALPHA[(n >>> 12) & 63];
    out += has1 ? BASE64_ALPHA[(n >>> 6) & 63] : "=";
    out += has2 ? BASE64_ALPHA[n & 63] : "=";
  }
  return out;
}

function readBinaryBytesSafe(filePath, maxBytes = 32 * 1024 * 1024) {
  const f = std.open(filePath, "rb");
  if (!f) throw new Error(`Unable to open media file: ${filePath}`);
  try {
    f.seek(0, std.SEEK_END);
    const size = Number(f.tell());
    f.seek(0, std.SEEK_SET);
    if (!Number.isFinite(size) || size < 0) throw new Error("Invalid file size");
    if (size > maxBytes) {
      throw new Error(`Media file exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
    }
    const ab = new ArrayBuffer(size);
    if (size > 0) {
      f.read(ab, 0, size);
    }
    return new Uint8Array(ab);
  } finally {
    f.close();
  }
}

const WORKSPACE_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".ide",
  "repos",
  "vendor",
  "dist",
  "build",
  "build_manual",
  "__pycache__",
  "target"
]);

function isDirEntryStat(fullPath) {
  try {
    const st = os.stat(fullPath);
    const info = Array.isArray(st) ? st[0] : st;
    if (!info) return { exists: false, isDir: false, size: 0 };
    const mode = Number(info.mode || 0);
    const isDir = (mode & os.S_IFMT) === os.S_IFDIR;
    return { exists: true, isDir, size: Number(info.size || 0) };
  } catch {
    return { exists: false, isDir: false, size: 0 };
  }
}

function matchesSearchAliases(relPath, ext, mediaKind, queryLower) {
  if (!queryLower) return true;
  if (relPath.toLowerCase().includes(queryLower)) return true;
  if (ext && ext.toLowerCase().includes(queryLower)) return true;
  if (mediaKind && mediaKind.toLowerCase().includes(queryLower)) return true;
  if (mediaKind && ["media", "asset", "assets"].includes(queryLower)) return true;
  if ((mediaKind === "image" || mediaKind === "vector") && ["img", "foto", "photo", "gambar", "pic"].includes(queryLower)) return true;
  if (mediaKind === "audio" && ["musik", "music", "lagu", "sound", "suara"].includes(queryLower)) return true;
  if (mediaKind === "video" && ["vid", "vidio", "clip", "movie"].includes(queryLower)) return true;
  return false;
}

function walkWorkspaceFiles({
  rootDir = WORKSPACE_ROOT,
  maxFiles = 260,
  maxDepth = 5,
  mediaOnly = false,
  query = ""
} = {}) {
  const results = [];
  const seen = new Set();
  const cleanRoot = String(rootDir || WORKSPACE_ROOT).replace(/\\/g, "/").replace(/\/+$/, "");
  const queryLower = String(query || "").trim().toLowerCase();

  function visit(absDir, relPrefix, depth) {
    if (results.length >= maxFiles || depth > maxDepth) return;
    let entries = [];
    try {
      const res = os.readdir(absDir);
      entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
    } catch {
      entries = [];
    }
    for (const name of entries) {
      if (results.length >= maxFiles) break;
      if (!name || name === "." || name === "..") continue;
      const fullPath = `${absDir}/${name}`;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const statInfo = isDirEntryStat(fullPath);
      if (!statInfo.exists) continue;

      if (statInfo.isDir) {
        if (!WORKSPACE_SKIP_DIRS.has(name.toLowerCase())) {
          visit(fullPath, relPath, depth + 1);
        }
        continue;
      }

      if (seen.has(relPath)) continue;
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
      const meta = MEDIA_EXT_META[ext] || null;
      if (mediaOnly && !meta) continue;
      if (!matchesSearchAliases(relPath, ext, meta?.kind || "", queryLower)) continue;

      seen.add(relPath);
      results.push({
        name,
        path: relPath,
        ext: (ext || "FILE").toUpperCase(),
        kind: meta ? meta.kind : "file",
        mediaKind: meta ? meta.kind : null,
        mime: meta ? meta.mime : "",
        sizeBytes: statInfo.size
      });
    }
  }

  visit(cleanRoot, "", 0);
  return results;
}

function resolveWorkspaceMediaPath(relOrName, customRoot = "", { fallbackLegacy = false } = {}) {
  const clean = String(relOrName || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return null;
  const candidates = [];
  if (customRoot) candidates.push(`${String(customRoot).replace(/\/+$/, "")}/${clean}`);
  if (!customRoot || fallbackLegacy) candidates.push(`${WORKSPACE_ROOT}/${clean}`, `${IDE_ROOT}/${clean}`);
  for (const c of candidates) {
    const info = isDirEntryStat(c);
    if (info.exists && !info.isDir) {
      return { fullPath: c, relPath: clean, sizeBytes: info.size };
    }
  }
  return null;
}

/* Media listing is scoped to the open workspace folder only; scanning all of
 * E:/mochiide leaked the IDE's own assets into every project's explorer. */
function scanDiskMediaFiles(rootDir) {
  if (!rootDir) return [];
  return walkWorkspaceFiles({
    rootDir,
    maxFiles: 240,
    maxDepth: 4,
    mediaOnly: true
  });
}

function readJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }
  if (typeof req.body === "string" && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return {};
}

export function registerApiRoutes(app, ctx = OWNER_CONTEXT) {
  /* Every handler below works on the request's own context. These local
   * bindings shadow the module-level owner exports, so the same route code
   * serves the owner and each isolated guest without a second copy. */
  const {
    getWorkspace,
    getDiskWorkspaceRoot,
    updateFile,
    createFile,
    createFolder,
    dropFilesToStorage,
    renameFile,
    deleteFile,
    applySetup,
    createProject,
    loadProject,
    removeProject,
    openFolderOnDisk,
    closeProject,
    cloneGitRepo,
    recordRecent,
    getSetupInfo
  } = ctx.workspace;
  const {
    status: replStatus,
    profiles: replProfiles,
    start: replStart,
    send: replSend,
    poll: replPoll,
    attach: replAttach,
    resize: replResize,
    stop: replStop
  } = ctx.repl;

  const isOwner = ctx.kind === "owner";
  const getPtyStatus = () => replStatus();
  const getTermProfiles = (force = false) =>
    typeof replProfiles === "function" ? replProfiles(force) : [];
  const startMbjsSession = (payload) => replStart(payload);
  const sendMbjsInput = (payload) => replSend(payload);
  const pollMbjsSession = (payload) => replPoll(payload);
  const attachMbjsSession = (payload) =>
    typeof replAttach === "function" ? replAttach(payload) : { ok: false, alive: false, data: "" };
  const resizeMbjsSession = (payload) => replResize(payload);
  const stopMbjsSession = (sessionId) => replStop(sessionId);

  const defaultCwd = () =>
    isOwner
      ? (typeof getDiskWorkspaceRoot === "function" ? getDiskWorkspaceRoot() : `${WORKSPACE_ROOT}/ide`)
      : String(ctx.workspaceRoot || ctx.workspace.projectsRoot || IDE_ROOT);

  /* Project sandbox (projectSandbox.js): owner workspace only; hotspot guests have their own roots */
  if (isOwner) sandbox.initSandbox();
  const termCwd = (cwd) => (isOwner ? sandbox.toGuest(cwd || defaultCwd()) : (cwd || defaultCwd()));
  /** locked project: 423 until the right password comes with the request */
  function lockGate(diskPath, password, res) {
    if (!isOwner || !diskPath || sandbox.isUnlocked(diskPath)) return true;
    if (password && sandbox.unlock(diskPath, password)) return true;
    res.status(423).json({ ok: false, code: password ? "WRONG_PASSWORD" : "LOCKED", locked: true, error: password ? "Wrong password." : "This project is locked." });
    return false;
  }
  function savedPathOf(name) {
    const ws = getWorkspace();
    const saved = (ws.savedProjects || []).find((p) => p.name === name);
    if (!saved) return "";
    return saved.diskPath || `${String(ctx.projectsRoot || "").replace(/\/+$/, "")}/${name}`;
  }
  const afterOpen = (state) => { if (isOwner && state && state.projectOpen && state.diskWorkspaceRoot) sandbox.activate(state.diskWorkspaceRoot, state.projectName); return state; };

  const getActiveGitRoot = () => {
    const raw = typeof getDiskWorkspaceRoot === "function" ? getDiskWorkspaceRoot() : WORKSPACE_ROOT;
    const clean = String(raw || WORKSPACE_ROOT).replace(/\\/g, "/");
    return clean || WORKSPACE_ROOT;
  };

  function gitQuote(value) {
    return '"' + String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  function sanitizeGitPaths(paths) {
    const list = Array.isArray(paths) ? paths : [];
    return list
      .map((p) => String(p || "").trim().replace(/\\/g, "/").replace(/^\/+/, ""))
      .filter((p) => p && !p.includes(".."));
  }

  function parseStatusLine(line) {
    const code = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const x = code[0] || " ";
    const y = code[1] || " ";
    const untracked = x === "?" && y === "?";
    const staged = x !== " " && x !== "?";
    let path = rawPath;
    let originalPath = "";
    let renamed = false;
    const rm = /^(.*?)\s*->\s*(.*)$/.exec(rawPath);
    if ((x === "R" || x === "C") && rm) {
      originalPath = rm[1].trim().replace(/\\/g, "/");
      path = rm[2].trim().replace(/\\/g, "/");
      renamed = true;
    }
    let status = "modified";
    if (untracked) status = "untracked";
    else if (renamed) status = "renamed";
    else if (x === "A" || (x === " " && y === "A")) status = "added";
    else if (x === "D" || (x === " " && y === "D")) status = "deleted";
    else if (x === "U" || y === "U") status = "conflicted";
    else if (x === "M" || y === "M") status = "modified";
    return {
      code: code.trim() || (untracked ? "??" : "M"),
      path: path.replace(/\\/g, "/"),
      originalPath,
      staged,
      untracked,
      renamed,
      status
    };
  }

  function readRemotes(repoRoot) {
    const res = exec(`git -C ${gitQuote(repoRoot)} remote -v`, { mergeStderr: true });
    const map = new Map();
    if (res.ok) {
      for (const line of String(res.stdout || "").split(/\r?\n/)) {
        const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)/.exec(line.trim());
        if (!m) continue;
        const existing = map.get(m[1]) || { name: m[1], url: m[2], fetchUrl: "", pushUrl: "" };
        if (m[3] === "fetch") existing.fetchUrl = m[2];
        else existing.pushUrl = m[2];
        existing.url = existing.url || m[2];
        map.set(m[1], existing);
      }
    }
    return Array.from(map.values());
  }

  function readBranches(repoRoot) {
    const res = exec(`git -C ${gitQuote(repoRoot)} branch --list --format=%(refname:short)`, { mergeStderr: true });
    if (!res.ok) return [];
    return String(res.stdout || "")
      .split(/\r?\n/)
      .map((b) => b.trim())
      .filter(Boolean);
  }

  function normalizeGitRemoteUrl(rawUrl) {
    const clean = String(rawUrl || "").trim().replace(/["`$\\]/g, "");
    if (!clean) return "";
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(clean) && !clean.startsWith("./") && !clean.startsWith("../")) {
      return clean.endsWith(".git") ? `https://github.com/${clean}` : `https://github.com/${clean}.git`;
    }
    return clean;
  }

  function gitNetEnvPrefix() {
    const isWin = String((typeof std.getenv === "function" && std.getenv("OS")) || "").toLowerCase().includes("windows") || os.platform === "win32";
    if (!isWin) {
      return 'GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15" ';
    }
    return [
      'set "GIT_TERMINAL_PROMPT=0"',
      'set "GIT_SSH_COMMAND=ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15"',
      'set "GIT_HTTP_LOW_SPEED_LIMIT=1000"',
      'set "GIT_HTTP_LOW_SPEED_TIME=15"'
    ].join(" && ") + " && ";
  }

  function gitStdinNul() {
    const isWin = String((typeof std.getenv === "function" && std.getenv("OS")) || "").toLowerCase().includes("windows") || os.platform === "win32";
    return isWin ? "<nul" : "</dev/null";
  }

  function readGitMetadata(repoRoot) {
    const empty = {
      initialized: false,
      unborn: false,
      repoRoot,
      branch: "",
      branches: [],
      remotes: [],
      changes: [],
      staged: [],
      unstaged: [],
      untracked: [],
      clean: true,
      ahead: 0,
      behind: 0,
      upstream: ""
    };
    try {
      ensureGitSafeDirectory();
      const check = exec(`git -C ${gitQuote(repoRoot)} rev-parse --show-toplevel`, { mergeStderr: true });
      if (!check.ok) {
        const msg = String(check.stdout || "").trim();
        // "not a git repository" is the normal empty state; anything else (no git binary,
        // dubious ownership, broken install) is shown to the user instead of a silent "no repo"
        if (!msg || /not a git repository/i.test(msg)) return { ...empty };
        const gitMissing = check.code === 127 || /git: not found|not recognized/i.test(msg);
        return { ...empty, gitMissing, error: gitMissing ? "Git belum terpasang (apk add git)." : msg.split(/\r?\n/).slice(0, 4).join("\n") };
      }
      const cleanRoot = String(repoRoot || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      const topLevel = String(check.stdout || "").trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (!topLevel) return { ...empty };
      const ownGit = isDirEntryStat(`${cleanRoot}/.git`);
      // Never inherit parent monorepo .git inside isolated project folders when the folder has no .git of its own
      if (!ownGit.exists && topLevel !== cleanRoot && (cleanRoot.includes("/projects/") || (topLevel === "e:/mochiide" && cleanRoot !== "e:/mochiide" && cleanRoot !== "e:/mochiide/ide"))) {
        return { ...empty };
      }

      const st = exec(`git -C ${gitQuote(repoRoot)} status --porcelain=v1 -b -unormal`, { mergeStderr: true });
      const lines = String(st.stdout || "").split(/\r?\n/).filter(Boolean);
      const branchLine = lines.find((l) => l.startsWith("##")) || "";
      let branch = "main";
      let upstream = "";
      let ahead = 0;
      let behind = 0;
      let unborn = false;
      const rawBranch = branchLine.replace(/^##\s*/, "").trim();
      if (/^(No commits yet on|Initial commit on)\s+/i.test(rawBranch)) {
        unborn = true;
      }
      const normalizedBranchLine = rawBranch.replace(/^(No commits yet on|Initial commit on)\s+/i, "");
      const bm = /^(.*?)(?:\s*\.\.\.(\S+))?(?:\s*\[(.+)\])?$/.exec(normalizedBranchLine);
      if (bm) {
        branch = (bm[1] || "main").trim();
        upstream = (bm[2] || "").trim();
        const rest = bm[3] || "";
        const am = /ahead (\d+)/.exec(rest);
        const b2 = /behind (\d+)/.exec(rest);
        ahead = am ? Number(am[1]) : 0;
        behind = b2 ? Number(b2[1]) : 0;
      }
      const changes = lines.filter((l) => !l.startsWith("##")).map(parseStatusLine);
      const staged = changes.filter((c) => c.staged && !c.untracked);
      const unstaged = changes.filter((c) => !c.staged && !c.untracked);
      const untracked = changes.filter((c) => c.untracked);
      return {
        initialized: true,
        unborn,
        repoRoot,
        branch,
        branches: readBranches(repoRoot),
        remotes: readRemotes(repoRoot),
        changes,
        staged,
        unstaged,
        untracked,
        clean: changes.length === 0,
        ahead,
        behind,
        upstream
      };
    } catch (err) {
      return {
        ...empty,
        error: String(err && err.message ? err.message : err)
      };
    }
  }

  /* Owner-only surfaces: remote providers, extensions, themes, SCM, media and
   * hotspot administration. A guest app answers 404 for all of them, so a guest
   * cannot read the owner's SSH config, ssh into docker, or manage the workspace. */
  if (!isOwner) {
    const OWNER_ONLY = ["/api/remote", "/api/scm", "/api/extensions", "/api/themes", "/api/media", "/api/browser", "/api/mochi", "/api/mochisetup/run", "/api/hotspot/status", "/api/hotspot/devices", "/api/hotspot/enable"];
    app.use((req, res, next) => {
      const path = String(req.path || "");
      if (OWNER_ONLY.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
        res.status(404).json({ error: "Owner-only endpoint is not available from a guest workspace.", path });
        return;
      }
      next();
    });
  }

  app.get("/healthz", (_req, res) => {
    res.json({
      ok: true,
      stack: "HRVM (HonoJS + Rspack + VueJS + MochiBerry)",
      runtime: "mbjs"
    });
  });

  app.get("/api/engine/status", (_req, res) => {
    res.json(getEngineStatus());
  });

  app.post("/api/engine/run", (req, res) => {
    const body = readJsonBody(req);
    if (typeof body.code !== "string") {
      res.status(400).json({
        ok: false,
        stderr: "Request body must contain a string `code` field."
      });
      return;
    }

    const result = runMochiCode(body.code, {
      mode: body.mode,
      target: body.target
    });
    res.json(result);
  });

  app.post("/api/terminal/exec", async (req, res) => {
    const body = readJsonBody(req);
    if (typeof body.command !== "string") {
      res.status(400).json({ ok: false, output: "Command must be a string." });
      return;
    }
    const shellMode = body.shellMode || "mbjs";
    // Shell commands: bounded, non-blocking execution (stdin closed, timeout, tree kill).
    if (shellMode !== "mbjs" && body.command.trim()) {
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 60000, 1000), 10 * 60 * 1000);
      const bounded = await execBounded(body.command, { cwd: termCwd(body.cwd), timeoutMs });
      if (bounded) {
        res.json(bounded);
        return;
      }
    }
    const result = runTerminalCommand({
      command: body.command,
      shellMode,
      cwd: termCwd(body.cwd)
    });
    res.json(result);
  });

  app.get("/api/terminal/profiles", (req, res) => {
    const force = req.query?.force === "1" || req.query?.force === "true";
    res.json({ ok: true, profiles: getTermProfiles(force) });
  });

  app.get("/api/terminal/mbjs/status", (_req, res) => {
    res.json(getPtyStatus());
  });

  app.post("/api/terminal/mbjs/start", (req, res) => {
    try {
      const body = readJsonBody(req);
      const result = startMbjsSession({
        shell: body.shell || "mbjs",
        cwd: termCwd(body.cwd),
        cols: Number(body.cols || 100),
        rows: Number(body.rows || 28),
        options: body.options || null
      });
      res.json(result);
    } catch (err) {
      res.json({
        ok: false,
        sessionId: null,
        data: "",
        alive: false,
        error: String(err && err.message ? err.message : err)
      });
    }
  });

  app.post("/api/terminal/mbjs/send", (req, res) => {
    try {
      const body = readJsonBody(req);
      const hasData = typeof body.data === "string" || typeof body.input === "string";
      if (!hasData) {
        res.status(400).json({ ok: false, data: "", error: "Input data must be a string." });
        return;
      }
      const result = sendMbjsInput({
        sessionId: body.sessionId || null,
        shell: body.shell || "mbjs",
        data: body.data,
        input: body.input,
        cwd: termCwd(body.cwd),
        cols: Number(body.cols || 100),
        rows: Number(body.rows || 28)
      });
      res.json(result);
    } catch (err) {
      res.json({
        ok: false,
        sessionId: null,
        data: "",
        alive: false,
        error: String(err && err.message ? err.message : err)
      });
    }
  });

  /* Re-attach a terminal tab to its running session after a page reload. */
  app.post("/api/terminal/mbjs/attach", (req, res) => {
    const body = readJsonBody(req);
    res.json(attachMbjsSession({ sessionId: body.sessionId || null }));
  });

  app.post("/api/terminal/mbjs/poll", (req, res) => {
    const body = readJsonBody(req);
    res.json(
      pollMbjsSession({
        sessionId: body.sessionId || null,
        waitMs: Number(body.waitMs ?? 120)
      })
    );
  });

  app.post("/api/terminal/mbjs/resize", (req, res) => {
    const body = readJsonBody(req);
    res.json(
      resizeMbjsSession({
        sessionId: body.sessionId || null,
        cols: Number(body.cols || 100),
        rows: Number(body.rows || 28)
      })
    );
  });

  app.post("/api/terminal/mbjs/stop", (req, res) => {
    const body = readJsonBody(req);
    res.json(stopMbjsSession(body.sessionId || null));
  });

  /* MochiBrowser (built-in extension, extensions/default/mochibrowser-extide): its server half
   * registers GET /api/browser/fetch. It gets the host helpers it needs instead of importing ours. */
  registerMochiBrowser(app, {
    ideRoot: IDE_ROOT,
    isWindows: IS_WINDOWS_HOST,
    mkdir: (dir) => os.mkdir(dir),
    writeText: (file, text) => { const f = std.open(file, "w"); f.puts(text); f.close(); },
    execBounded,
    exec
  });

  /* Mochi provider gateway. The workbench is a browser page, so POSTing a provider with an
   * Authorization header triggers a CORS preflight that many OpenAI-compatible servers refuse.
   * This runtime has no TLS in Node either, so curl performs the call exactly like MochiBrowser
   * does for pages. Same-origin for the page, owner-only, and the API key never leaves the machine. */
  function providerTarget(raw) {
    const url = String(raw || "").trim();
    const m = /^(https?):\/\/([^/?#\s]+)(\/[^\s]*)?$/i.exec(url);
    if (!m || /["\\\r\n]/.test(url)) return null;
    const host = m[2].replace(/^[^@]*@/, "");
    if (!host) return null;
    return `${m[1].toLowerCase()}://${host}${(m[3] || "").replace(/\/+$/, "")}`;
  }
  function curlValue(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, " ");
  }
  function parseCurlReply(text) {
    const parts = String(text || "").split("\u0001MBB\u0001");
    if (parts.length < 3) return { status: 0, contentType: "", body: String(text || "") };
    const status = Number(parts.pop()) || 0;
    const contentType = parts.pop() || "";
    return { status, contentType, body: parts.join("\u0001MBB\u0001") };
  }
  async function callProvider({ url, apiKey = "", method = "GET", payload = "", timeoutMs = 60000, maxBytes = 8 * 1024 * 1024 }) {
    const dir = IDE_ROOT + "/.ide/mochi";
    try { os.mkdir(dir); } catch { /* exists */ }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const cfg = `${dir}/${id}.curl`;
    const data = payload ? `${dir}/${id}.body` : "";
    const lines = [
      `url = "${curlValue(url)}"`,
      "silent", "show-error", "location", "compressed", "max-redirs = 5",
      `max-time = ${Math.max(5, Math.round(timeoutMs / 1000))}`,
      `max-filesize = ${maxBytes}`,
      'header = "Accept: application/json, text/event-stream;q=0.9, */*;q=0.8"'
    ];
    if (method !== "GET") lines.push(`request = "${curlValue(method)}"`);
    if (payload) {
      const f = std.open(data, "w");
      f.puts(payload);
      f.close();
      lines.push('header = "Content-Type: application/json"');
      lines.push(`data-binary = "@${curlValue(data)}"`);
    }
    if (apiKey) lines.push(`header = "Authorization: Bearer ${curlValue(apiKey)}"`);
    lines.push('write-out = "\u0001MBB\u0001%{content_type}\u0001MBB\u0001%{http_code}"');
    const f = std.open(cfg, "w");
    f.puts(lines.join("\n") + "\n");
    f.close();
    const cmd = (IS_WINDOWS_HOST ? "curl.exe" : "curl") + ` -K "${cfg}"`;
    let out = null;
    try { out = await execBounded(cmd, { timeoutMs: timeoutMs + 5000, maxBytes }); } catch { out = null; }
    if (!out) {
      try { out = exec(cmd, { mergeStderr: true }); } catch { out = null; }
    }
    try { os.remove(cfg); } catch { /* ignore */ }
    if (data) { try { os.remove(data); } catch { /* ignore */ } }
    return parseCurlReply(String((out && (out.output != null ? out.output : out.stdout)) || ""));
  }
  function sendProviderReply(res, reply) {
    if (!reply.status) {
      res.status(502).json({ error: { message: String(reply.body || "The provider could not be reached.").slice(0, 400) } });
      return;
    }
    res.status(reply.status);
    if (reply.contentType) res.set("Content-Type", reply.contentType);
    res.set("Cache-Control", "no-store");
    res.send(reply.body);
  }
  app.post("/api/mochi/models", async (req, res) => {
    const body = readJsonBody(req);
    const target = providerTarget(body.url);
    if (!target) { res.status(400).json({ error: { message: "Only plain http(s) provider URLs are allowed." } }); return; }
    /* Accept both a base (…/v1) and the full list URL the page resolves (…/v1/models). */
    const listUrl = /\/models$/i.test(target) ? target : target + "/models";
    sendProviderReply(res, await callProvider({
      url: listUrl,
      apiKey: body.apiKey,
      timeoutMs: 45000
    }));
  });
  app.post("/api/mochi/chat", async (req, res) => {
    const body = readJsonBody(req);
    const url = providerTarget(body.url);
    if (!url) { res.status(400).json({ error: { message: "Only plain http(s) provider URLs are allowed." } }); return; }
    sendProviderReply(res, await callProvider({
      url,
      apiKey: body.apiKey,
      method: "POST",
      payload: typeof body.body === "string" ? body.body : "",
      timeoutMs: 300000,
      maxBytes: 24 * 1024 * 1024
    }));
  });

  app.post("/api/browser/zoom", (req, res) => {
    const body = readJsonBody(req);
    res.json(triggerChromeZoom(body.action || "reset"));
  });

  app.get("/api/workspace", (_req, res) => {
    res.json(getWorkspace());
  });

  /* Cheap tree fingerprint for live-reload polling (see workspaceFingerprint in the service).
   * The client polls this every ~2.5s; a changed hash means files were added/removed/resized
   * on disk (another hotspot device, git checkout, an external editor) and the Explorer reloads. */
  app.get("/api/workspace/fingerprint", (_req, res) => {
    res.json(workspaceFingerprint(ctx.workspace));
  });

  app.put("/api/workspace/files", (req, res) => {
    const body = readJsonBody(req);
    if (!body.key || typeof body.content !== "string") {
      res.status(400).json({ error: "Both `key` and string `content` are required." });
      return;
    }
    const updated = updateFile(body.key, body.content);
    if (!updated) {
      res.status(404).json({ error: `File '${body.key}' not found.` });
      return;
    }
    res.json({ key: body.key, file: updated });
  });

  app.post("/api/workspace/files", (req, res) => {
    const body = readJsonBody(req);
    const created = createFile(body.path);
    if (!created) {
      res.status(400).json({ error: "A valid file path is required." });
      return;
    }
    res.status(201).json(created);
  });

  app.post("/api/workspace/folders", (req, res) => {
    const body = readJsonBody(req);
    const created = createFolder(body.path);
    if (!created) {
      res.status(400).json({ error: "A valid folder path is required." });
      return;
    }
    res.status(201).json(created);
  });

  app.post("/api/workspace/drop-files", (req, res) => {
    const body = readJsonBody(req);
    try {
      res.status(201).json(dropFilesToStorage(body));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.put("/api/workspace/files/rename", (req, res) => {
    const body = readJsonBody(req);
    const renamed = renameFile(body.key, body.newPath);
    if (!renamed) {
      res.status(400).json({ error: "Valid file key and newPath are required." });
      return;
    }
    res.json(renamed);
  });

  app.put("/api/workspace/paths/move", (req, res) => {
    const body = readJsonBody(req);
    const result = movePath(body.from, body.toFolder);
    res.status(result.ok ? 200 : 400).json(result);
  });

  /* Explorer copy/paste (binary-safe, folders recursive) and inline rename (F2) */
  app.put("/api/workspace/paths/copy", (req, res) => {
    const body = readJsonBody(req);
    const result = copyPath(body.from, body.toFolder);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.put("/api/workspace/paths/rename", (req, res) => {
    const body = readJsonBody(req);
    const result = renamePath(body.from, body.newName);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.delete("/api/workspace/files/:key", (req, res) => {
    const removed = deleteFile(req.params.key);
    if (!removed) {
      res.status(404).json({ ok: false, error: "File not found." });
      return;
    }
    res.json({ ok: true });
  });

  app.post("/api/workspace/delete-path", (req, res) => {
    const body = readJsonBody(req);
    const rel = String(body.path || "").trim();
    if (!rel) {
      res.status(400).json({ ok: false, error: "A path is required." });
      return;
    }
    const result = deletePathOnDisk(rel);
    if (!result) {
      res.status(404).json({ ok: false, error: `Cannot delete missing path: ${rel}` });
      return;
    }
    res.json(result);
  });

  app.post("/api/workspace/setup", (req, res) => {
    const body = readJsonBody(req);
    res.json(applySetup(body));
  });

  /* ---- Mochi Setup: what is really installed, and running the project the way berry.json says ---- */
  function listDirNames(dir) {
    try {
      const [names] = os.readdir(dir);
      return (names || []).filter((n) => n !== "." && n !== "..");
    } catch {
      return [];
    }
  }
  function setupTools() {
    const mbjs = resolveMbjsPath();
    const dir = mbjs.includes("/") ? mbjs.slice(0, mbjs.lastIndexOf("/")) : "";
    const exe = IS_WINDOWS_HOST ? ".exe" : "";
    const mbjsc = dir ? `${dir}/mbjsc${exe}` : "";
    let version = "";
    try {
      const v = exec(`"${mbjs}" -v`, { mergeStderr: true });
      version = String(v.stdout || "").split(/\r?\n/)[0].trim();
    } catch { version = ""; }
    // modules: <prefix>/lib/mochiberry/* next to the binary, and the sevm runtime's mochi_modules
    const libDir = dir ? dir.replace(/\/bin$/, "") + "/lib/mochiberry" : "";
    const modules = [];
    const modId = (n) => {
      if (/\.(json|md|txt|a|lib|pdb)$/i.test(n) || /^(lib|alias_)/i.test(n) || /_test$|^test/i.test(n.replace(/\.(dll|so)$/i, ""))) return "";
      const base = n.replace(/\.(dll|so)$/i, "");
      return "mochi:" + (base.startsWith("mochi") && base.length > 5 ? base.slice(5) : base);
    };
    const addMods = (dir, label) => {
      for (const n of listDirNames(dir)) {
        const id = modId(n);
        if (id && !modules.some((m) => m.id === id)) modules.push({ id, source: label + n });
      }
    };
    addMods(libDir, "lib/mochiberry/");
    addMods(SEVM_ROOT + "/mochi_modules", "sevm/mochi_modules/");
    const hostTarget = IS_WINDOWS_HOST ? "Windows" : (std.getenv("ANDROID_ROOT") || std.getenv("ANDROID_DATA") ? "Android" : "Linux");
    return { mbjs, mbjsOk: statOk(mbjs), mbjsc, mbjscOk: statOk(mbjsc), version, modules, hostTarget, exe };
  }
  function statOk(path) {
    if (!path) return false;
    try { const [st, err] = os.stat(path); return !err && Boolean(st); } catch { return false; }
  }
  app.get("/api/mochisetup/info", (_req, res) => {
    const info = typeof getSetupInfo === "function" ? getSetupInfo() : {};
    res.json({ ok: true, ...info, tools: setupTools() });
  });
  app.post("/api/mochisetup/run", async (req, res) => {
    const body = readJsonBody(req);
    const info = typeof getSetupInfo === "function" ? getSetupInfo() : {};
    if (!info.projectOpen || !info.root) {
      res.status(400).json({ ok: false, error: "Open a project first." });
      return;
    }
    const t = setupTools();
    if (!t.mbjsOk) {
      res.status(500).json({ ok: false, error: "mbjs was not found: " + t.mbjs });
      return;
    }
    const berry = info.berry || {};
    const mode = String(body.mode || berry.mode || "JIT Fast");
    const target = String(body.target || berry.target || t.hostTarget);
    const entry = String(body.entry || info.entry || "").replace(/\\/g, "/");
    if (!entry || entry.includes("..") || /["\r\n]/.test(entry)) {
      res.status(400).json({ ok: false, error: "No entry file (set \"entry\" in berry.json)." });
      return;
    }
    const root = info.root;
    if (!statOk(root + "/" + entry)) {
      res.status(400).json({ ok: false, error: `The entry file does not exist: ${entry}` });
      return;
    }
    const name = String(berry.name || info.projectName || "app").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 60) || "app";
    const ts = /\.(m|c)?tsx?$/.test(entry) ? " --superset=typescript" : "";
    const q = (x) => '"' + x + '"';
    const steps = [];
    if (mode === "Native AOT") {
      const host = t.hostTarget;
      const wanted = target === "UBerryNix" ? host : target;
      if (wanted !== host) {
        res.json({ ok: false, mode, error: `Native AOT builds for this machine (${host}). Build for ${target} on that system (scripts/build.sh).` });
        return;
      }
      try { os.mkdir(root + "/build"); } catch { /* exists */ }
      const out = `build/${name}${t.exe}`;
      steps.push({ label: "AOT compile", cmd: `${q(t.mbjs)}${ts} -c ${q(entry)} -o ${q(out)}` });
      steps.push({ label: "Run", cmd: IS_WINDOWS_HOST ? q(root + "/" + out) : q("./" + out), artifact: out });
    } else if (mode === "Bytecode .mbc") {
      if (!t.mbjscOk) {
        res.json({ ok: false, mode, error: "mbjsc was not found next to mbjs: " + t.mbjsc });
        return;
      }
      try { os.mkdir(root + "/build"); } catch { /* exists */ }
      const out = `build/${name}.mbc`;
      steps.push({ label: "Bytecode compile", cmd: `${q(t.mbjsc)} -b -o ${q(out)} ${q(entry)}`, artifact: out });
      steps.push({ label: "Run", cmd: `${q(t.mbjs)} --std${ts} ${q(entry)}` });
    } else {
      const flags = mode === "Interpreter" ? "--std --script" : "--std";
      steps.push({ label: "Run", cmd: `${q(t.mbjs)} ${flags}${ts} ${q(entry)}` });
    }
    const results = [];
    let ok = true;
    for (const step of steps) {
      const started = Date.now();
      let r = null;
      try { r = await execBounded(step.cmd, { cwd: root, timeoutMs: 60000, maxBytes: 512 * 1024 }); } catch { r = null; }
      if (!r) {
        const prefix = IS_WINDOWS_HOST ? `cd /d ${q(root)} && ` : `cd ${q(root)} && `;
        const e = exec(prefix + step.cmd, { mergeStderr: true });
        r = { ok: e.ok, exitCode: e.code, output: e.stdout };
      }
      let size = 0;
      if (step.artifact) {
        try { const [st] = os.stat(root + "/" + step.artifact); size = st ? st.size : 0; } catch { size = 0; }
      }
      results.push({ label: step.label, command: step.cmd, ok: Boolean(r.ok), exitCode: r.exitCode, output: String(r.output || "").slice(-64 * 1024), ms: Date.now() - started, artifact: step.artifact || "", size });
      if (!r.ok) { ok = false; break; }
    }
    res.json({ ok, mode, target, entry, steps: results });
  });

  app.post("/api/workspace/project", (req, res) => {
    const body = readJsonBody(req);
    const workspace = createProject({ projectName: body.projectName, starterKit: body.starterKit, initGit: body.initGit, storage: body.storage });
    if (isOwner && body.password && workspace.diskWorkspaceRoot) sandbox.setPassword(workspace.diskWorkspaceRoot, String(body.password));
    afterOpen(workspace);
    res.json({
      ...workspace,
      scm: readGitMetadata(getActiveGitRoot())
    });
  });

  app.post("/api/workspace/project/load", (req, res) => {
    const body = readJsonBody(req);
    if (!lockGate(savedPathOf(body.projectName), body.password, res)) return;
    let loaded;
    try {
      loaded = loadProject(body);
      afterOpen(loaded);
    } catch (err) {
      res.status(409).json({ ok: false, error: String(err && err.message ? err.message : err), code: err && err.code });
      return;
    }
    if (!loaded) {
      res.status(404).json({ ok: false, error: `Project not found: ${body.projectName || "(no name)"}` });
      return;
    }
    res.json(loaded);
  });

  app.post("/api/workspace/project/close", (_req, res) => {
    if (isOwner) sandbox.deactivate();
    res.json(closeProject());
  });

  /* ---- Workspace Manager: the only place a project is deleted (never from a terminal) ---- */
  app.get("/api/workspace/projects/manage", (_req, res) => {
    const ws = getWorkspace();
    const projects = (ws.savedProjects || []).map((p) => {
      const dir = p.diskPath || `${String(ctx.projectsRoot || "").replace(/\/+$/, "")}/${p.name}`;
      return {
        name: p.name, starterKit: p.starterKit, lastOpenedAt: p.lastOpenedAt,
        storage: p.storage || (isOwner ? sandbox.storageOf(dir) : ""),
        locked: isOwner && sandbox.isLocked(dir),
        unlocked: !isOwner || sandbox.isUnlocked(dir),
        open: Boolean(ws.projectOpen && (ws.diskWorkspaceRoot === dir || ws.projectName === p.name)),
        home: isOwner && sandbox.SANDBOX ? `/home/${p.name}` : ""
      };
    });
    res.json({ ok: true, ...sandbox.sandboxInfo(), projects });
  });
  app.post("/api/workspace/projects/password", (req, res) => {
    const body = readJsonBody(req);
    const dir = savedPathOf(body.name);
    if (!isOwner || !dir) { res.status(404).json({ ok: false, error: "Project not found." }); return; }
    if (sandbox.isLocked(dir) && !sandbox.unlock(dir, body.oldPassword || "")) {
      res.status(423).json({ ok: false, code: "WRONG_PASSWORD", error: "Wrong password." });
      return;
    }
    sandbox.setPassword(dir, String(body.password || ""));
    res.json({ ok: true, locked: Boolean(body.password) });
  });
  app.post("/api/workspace/projects/delete", (req, res) => {
    const body = readJsonBody(req);
    const dir = savedPathOf(body.name);
    if (!dir) { res.status(404).json({ ok: false, error: "Project not found." }); return; }
    if (!lockGate(dir, body.password, res)) return;
    const r = removeProject({ name: body.name, deleteFiles: Boolean(body.deleteFiles) });
    if (!r.ok) { res.status(400).json(r); return; }
    if (isOwner) {
      if (r.closed) sandbox.deactivate();
      if (body.deleteFiles) sandbox.forget(dir);
    }
    res.json({ ...r, workspace: getWorkspace() });
  });

  app.get("/api/workspace/browse-folders", (req, res) => {
    const rawPath = String(req.query?.path || (isOwner ? WORKSPACE_ROOT : String(ctx.workspaceRoot || "")));
    if (!isOwner) {
      const root = String(ctx.workspaceRoot || "").replace(/\\/g, "/").replace(/\/+$/, "");
      const clean = rawPath.replace(/\\/g, "/");
      if (!root || !clean.startsWith(root)) {
        res.json(listDirectoriesAt(root));
        return;
      }
    }
    res.json(listDirectoriesAt(rawPath));
  });

  app.post("/api/workspace/open-folder", (req, res) => {
    const body = readJsonBody(req);
    const folderPath = String(body.folderPath || "").trim();
    if (!folderPath) {
      res.status(400).json({ ok: false, error: "folderPath is required." });
      return;
    }
    if (!isOwner) {
      const root = String(ctx.workspaceRoot || "").replace(/\\/g, "/").replace(/\/+$/, "");
      if (!folderPath.replace(/\\/g, "/").startsWith(root)) {
        res.status(403).json({ ok: false, error: "Guest cannot open folders outside guest workspace." });
        return;
      }
    }
    const target = isOwner ? sandbox.migratePath(folderPath) : folderPath;
    if (!lockGate(target.replace(/\\/g, "/").replace(/\/+$/, ""), body.password, res)) return;
    try {
      const state = afterOpen(openFolderOnDisk({ folderPath: target }));
      res.json({ ok: true, workspace: state });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/workspace/clone", async (req, res) => {
    const body = readJsonBody(req);
    const result = await cloneGitRepo({ ...body, execAsync: execBounded });
    if (!result || result.ok === false) {
      res.status(400).json({ ok: false, error: (result && result.error) || "A valid repository URL is required." });
      return;
    }
    res.json(result);
  });

  app.post("/api/workspace/recent", (req, res) => {
    const body = readJsonBody(req);
    res.json({ recentHistory: recordRecent(body.kind, body.name, body.projectName) });
  });

  /*
   * Source Control works on the open folder only, like VS Code. With no folder open the git root
   * would fall back to the workspace root (/opt in the Android app = the IDE's own install
   * folder; the IDE repo itself on a desktop checkout): "Add remote" there ran git init + checkout
   * inside the IDE directory. Changing requests are refused until a folder is open.
   */
  const scmFolderOpen = () => {
    if (!isOwner) return true; // guests always work inside their own workspace root
    const ws = getWorkspace();
    return Boolean(ws && ws.projectOpen && ws.diskWorkspaceRoot);
  };
  app.use("/api/scm", (req, res, next) => {
    if (req.method === "GET" || scmFolderOpen()) return next();
    res.status(409).json({
      ok: false,
      noFolder: true,
      error: "Open a folder first (Load Project / Open Folder) or clone a repository — Source Control works on the open folder."
    });
  });

  app.get("/api/scm/status", (_req, res) => {
    if (!scmFolderOpen()) {
      res.json({
        initialized: false, unborn: false, noFolder: true, repoRoot: "", branch: "", branches: [], remotes: [],
        changes: [], staged: [], unstaged: [], untracked: [], clean: true, ahead: 0, behind: 0, upstream: "",
        error: "No folder open."
      });
      return;
    }
    res.json(readGitMetadata(getActiveGitRoot()));
  });

  app.post("/api/scm/init", (_req, res) => {
    try {
      const repoRoot = getActiveGitRoot();
      let out = exec(`git -C ${gitQuote(repoRoot)} init -b main`, { mergeStderr: true });
      if (!out.ok) {
        out = exec(`git -C ${gitQuote(repoRoot)} init`, { mergeStderr: true });
      }
      res.json({
        ok: out.ok,
        repoRoot,
        output: String(out.stdout || "").trim() || `Initialized git in ${repoRoot}`,
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/commit", (req, res) => {
    const body = readJsonBody(req);
    const rawMsg = String(body.message || "").trim();
    if (!rawMsg) {
      res.status(400).json({ ok: false, error: "Commit message is required." });
      return;
    }
    const safeMsg = rawMsg.replace(/["`$\\]/g, "'");
    const commitAll = Boolean(body.all);
    const amend = Boolean(body.amend);
    const repoRoot = getActiveGitRoot();
    try {
      const meta = readGitMetadata(repoRoot);
      if (!meta.initialized) {
        res.status(400).json({ ok: false, error: "No git repository in the active workspace." });
        return;
      }
      if (commitAll) {
        const addOut = exec(`git -C ${gitQuote(repoRoot)} add -A`, { mergeStderr: true });
        if (!addOut.ok) {
          res.status(500).json({ ok: false, error: String(addOut.stderr || addOut.stdout || "git add failed") });
          return;
        }
      } else if (!meta.staged.length && !amend) {
        res.status(400).json({
          ok: false,
          error: "Nothing staged. Stage changes first or use Commit All."
        });
        return;
      }
      const commitOut = exec(`git -C ${gitQuote(repoRoot)} commit${amend ? " --amend" : ""} -m ${gitQuote(safeMsg)}`, { mergeStderr: true });
      res.json({
        ok: commitOut.ok,
        repoRoot,
        output: String(commitOut.stdout || commitOut.stderr || "").trim(),
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/stage", (req, res) => {
    const body = readJsonBody(req);
    const paths = sanitizeGitPaths(body.paths);
    const repoRoot = getActiveGitRoot();
    try {
      const args = paths.length ? paths.map(gitQuote).join(" ") : "-A";
      const out = exec(`git -C ${gitQuote(repoRoot)} add -- ${args}`, { mergeStderr: true });
      res.json({ ok: out.ok, output: String(out.stdout || "").trim(), scm: readGitMetadata(repoRoot) });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/unstage", (req, res) => {
    const body = readJsonBody(req);
    const paths = sanitizeGitPaths(body.paths);
    const repoRoot = getActiveGitRoot();
    try {
      const cmd = paths.length
        ? `git -C ${gitQuote(repoRoot)} restore --staged -- ${paths.map(gitQuote).join(" ")}`
        : `git -C ${gitQuote(repoRoot)} reset`;
      const out = exec(cmd, { mergeStderr: true });
      res.json({ ok: out.ok, output: String(out.stdout || "").trim(), scm: readGitMetadata(repoRoot) });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/discard", (req, res) => {
    const body = readJsonBody(req);
    const paths = sanitizeGitPaths(body.paths);
    const repoRoot = getActiveGitRoot();
    if (!paths.length) {
      res.status(400).json({ ok: false, error: "At least one path is required." });
      return;
    }
    try {
      const out = exec(`git -C ${gitQuote(repoRoot)} checkout -- ${paths.map(gitQuote).join(" ")}`, { mergeStderr: true });
      res.json({ ok: out.ok, output: String(out.stdout || "").trim(), scm: readGitMetadata(repoRoot) });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/scm/diff", (req, res) => {
    const staged = req.query?.staged === "1" || req.query?.staged === "true";
    const filePath = String(req.query?.path || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
    const repoRoot = getActiveGitRoot();
    try {
      let cmd = `git -C ${gitQuote(repoRoot)} diff --no-color --ignore-submodules`;
      if (staged) cmd += " --cached";
      if (filePath && !filePath.includes("..")) cmd += ` -- ${gitQuote(filePath)}`;
      const out = exec(cmd, { mergeStderr: true });
      let diff = String(out.stdout || "").replace(/\r\n/g, "\n");
      /* Untracked files have no index entry, so plain `git diff` is empty.
       * Diff them against the null device to show the whole file as added. */
      if (!staged && filePath && !filePath.includes("..") && !/^@@|\n@@/.test(diff)) {
        const st = exec(`git -C ${gitQuote(repoRoot)} status --porcelain -- ${gitQuote(filePath)}`, { mergeStderr: true });
        if (/^\?\?/m.test(String(st.stdout || ""))) {
          const osName = String((typeof std.getenv === "function" && std.getenv("OS")) || "").toLowerCase();
          const nul = osName.includes("windows") ? "NUL" : "/dev/null";
          const untracked = exec(
            `git -C ${gitQuote(repoRoot)} diff --no-color --no-index -- ${nul} ${gitQuote(filePath)}`,
            { mergeStderr: true }
          );
          diff = String(untracked.stdout || "").replace(/\r\n/g, "\n");
        }
      }
      res.json({ ok: true, diff });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Timeline (VS Code Explorer › TIMELINE): the Git history of one file, following renames */
  app.get("/api/scm/file-log", (req, res) => {
    const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const filePath = String(req.query?.path || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!filePath || filePath.includes("..")) {
      res.status(400).json({ ok: false, commits: [], error: "path required" });
      return;
    }
    const repoRoot = getActiveGitRoot();
    try {
      const out = exec(
        `git -C ${gitQuote(repoRoot)} log --follow -n${limit} --pretty=format:%H%x01%h%x01%an%x01%at%x01%s -- ${gitQuote(filePath)}`,
        { mergeStderr: true }
      );
      if (!out.ok) {
        res.json({ ok: false, commits: [], error: String(out.stderr || out.stdout || "").trim() });
        return;
      }
      const commits = String(out.stdout || "")
        .split(/\r?\n/)
        .filter((l) => l.includes("\u0001"))
        .map((line) => {
          const [hash, short, author, at, subject] = line.split("\u0001");
          return { hash, short, author, at: Number(at) * 1000, subject };
        });
      res.json({ ok: true, commits });
    } catch (err) {
      res.status(500).json({ ok: false, commits: [], error: String(err && err.message ? err.message : err) });
    }
  });

  /* Timeline › a commit: what that commit changed in the file */
  app.get("/api/scm/commit-diff", (req, res) => {
    const filePath = String(req.query?.path || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
    const hash = String(req.query?.hash || "").trim();
    if (!/^[0-9a-f]{4,64}$/i.test(hash) || !filePath || filePath.includes("..")) {
      res.status(400).json({ ok: false, error: "hash and path required" });
      return;
    }
    const repoRoot = getActiveGitRoot();
    try {
      const out = exec(
        `git -C ${gitQuote(repoRoot)} show --no-color --follow --format=commit%x20%H%nAuthor:%x20%an%nDate:%x20%ad%n%n%x20%x20%x20%x20%s%n ${hash} -- ${gitQuote(filePath)}`,
        { mergeStderr: true }
      );
      res.json({ ok: Boolean(out.ok), diff: String(out.stdout || "").replace(/\r\n/g, "\n") });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/scm/graph", (req, res) => {
    if (!scmFolderOpen()) {
      res.json({ ok: true, noFolder: true, upstream: "", incoming: [], commits: [] });
      return;
    }
    const limit = Math.min(Math.max(Number(req.query?.limit) || 30, 1), 200);
    const repoRoot = getActiveGitRoot();
    const fmt = "--pretty=format:%h%x01%an%x01%ar%x01%s%x01%D%x01%p";
    const parse = (out, flag) => String(out.stdout || "").split(/\r?\n/).filter(Boolean).map((line) => {
      const [hash, author, date, subject, refs, parents] = line.split("\u0001");
      return { hash, author, date, subject, refs: String(refs || "").split(",").map((r) => r.trim()).filter(Boolean), merge: String(parents || "").trim().split(/\s+/).length > 1, [flag]: true };
    });
    try {
      const hasUp = exec(`git -C ${gitQuote(repoRoot)} rev-parse --abbrev-ref --symbolic-full-name @{u}`, { mergeStderr: true });
      const upstream = hasUp.ok ? String(hasUp.stdout || "").trim() : "";
      const incoming = upstream ? parse(exec(`git -C ${gitQuote(repoRoot)} log -n50 ${fmt} HEAD..@{u}`, { mergeStderr: true }), "incoming") : [];
      const outgoingSet = new Set(upstream ? parse(exec(`git -C ${gitQuote(repoRoot)} log -n200 ${fmt} @{u}..HEAD`, { mergeStderr: true }), "outgoing").map((c) => c.hash) : []);
      const out = exec(`git -C ${gitQuote(repoRoot)} log -n${limit} ${fmt} HEAD`, { mergeStderr: true });
      if (!out.ok) {
        res.json({ ok: false, commits: [], incoming: [], upstream, error: String(out.stderr || "").trim() });
        return;
      }
      const commits = parse(out, "local").map((c) => ({ ...c, outgoing: outgoingSet.has(c.hash) }));
      res.json({ ok: true, upstream, incoming, commits });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/stash", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "push").toLowerCase();
    const index = Math.max(0, Math.floor(Number(body.index) || 0));
    const message = String(body.message || "").replace(/["`$\\]/g, "'").trim();
    const repoRoot = getActiveGitRoot();
    const ref = `stash@{${index}}`;
    const cmds = {
      push: `git -C ${gitQuote(repoRoot)} stash push --include-untracked${message ? " -m " + gitQuote(message) : ""}`,
      pop: `git -C ${gitQuote(repoRoot)} stash pop ${gitQuote(ref)}`,
      apply: `git -C ${gitQuote(repoRoot)} stash apply ${gitQuote(ref)}`,
      drop: `git -C ${gitQuote(repoRoot)} stash drop ${gitQuote(ref)}`,
      list: `git -C ${gitQuote(repoRoot)} stash list --pretty=format:%gd%x01%s%x01%cr`
    };
    if (!cmds[action]) {
      res.status(400).json({ ok: false, error: "unknown stash action" });
      return;
    }
    try {
      const out = exec(cmds[action], { mergeStderr: true });
      const stashes = action === "list" && out.ok
        ? String(out.stdout || "").split(/\r?\n/).filter(Boolean).map((l) => { const [name, subject, date] = l.split("\u0001"); return { name, subject, date }; })
        : undefined;
      res.status(out.ok ? 200 : 400).json({ ok: out.ok, action, stashes, output: String(out.stdout || out.stderr || "").trim(), error: out.ok ? undefined : String(out.stderr || out.stdout || "git stash failed").trim(), scm: readGitMetadata(repoRoot) });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/scm/log", (req, res) => {
    const limit = Math.min(Math.max(Number(req.query?.limit) || 20, 1), 100);
    const repoRoot = getActiveGitRoot();
    try {
      const out = exec(
        `git -C ${gitQuote(repoRoot)} log -n${limit} --pretty=format:%h%x01%an%x01%ar%x01%s`,
        { mergeStderr: true }
      );
      if (!out.ok) {
        res.json({ ok: false, commits: [], error: String(out.stderr || "").trim() });
        return;
      }
      const commits = String(out.stdout || "")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, author, date, subject] = line.split("\u0001");
          return { hash, author, date, subject };
        });
      res.json({ ok: true, commits });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/branch", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "create").toLowerCase();
    const name = String(body.name || "").trim().replace(/[^A-Za-z0-9._/-]/g, "");
    const force = Boolean(body.force);
    const checkout = body.checkout !== false;
    const repoRoot = getActiveGitRoot();
    if (!name || name.includes("..")) {
      res.status(400).json({ ok: false, error: "Branch name is required." });
      return;
    }
    try {
      let cmd = "";
      if (action === "delete") cmd = `git -C ${gitQuote(repoRoot)} branch ${force ? "-D" : "-d"} ${gitQuote(name)}`;
      else if (action === "checkout") cmd = `git -C ${gitQuote(repoRoot)} checkout ${gitQuote(name)}`;
      else cmd = `git -C ${gitQuote(repoRoot)} checkout ${checkout ? "-b" : ""} ${gitQuote(name)}`.replace("checkout  ", "checkout ");
      const out = exec(cmd, { mergeStderr: true });
      res.json({
        ok: out.ok,
        action,
        output: String(out.stdout || out.stderr || "").trim() || `${action} ${name}`,
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/remote", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "add").toLowerCase();
    const remoteName = String(body.name || "origin").trim().replace(/[^A-Za-z0-9._-]/g, "");
    const remoteUrl = normalizeGitRemoteUrl(body.url || "");
    const repoRoot = getActiveGitRoot();
    if (!remoteName) {
      res.status(400).json({ ok: false, error: "Remote name is required." });
      return;
    }
    try {
      const curMeta = readGitMetadata(repoRoot);
      if (!curMeta.initialized && action !== "remove") {
        let initOut = exec(`git -C ${gitQuote(repoRoot)} init -b main`, { mergeStderr: true });
        if (!initOut.ok) exec(`git -C ${gitQuote(repoRoot)} init`, { mergeStderr: true });
      }
      let cmd = "";
      if (action === "remove") {
        cmd = `git -C ${gitQuote(repoRoot)} remote remove ${gitQuote(remoteName)}`;
      } else if (action === "set-url") {
        if (!remoteUrl) {
          res.status(400).json({ ok: false, error: "Remote URL is required." });
          return;
        }
        cmd = `git -C ${gitQuote(repoRoot)} remote set-url ${gitQuote(remoteName)} ${gitQuote(remoteUrl)}`;
      } else {
        if (!remoteUrl) {
          res.status(400).json({ ok: false, error: "Remote URL is required." });
          return;
        }
        const check = exec(`git -C ${gitQuote(repoRoot)} remote get-url ${gitQuote(remoteName)}`, { mergeStderr: true });
        cmd = check.ok
          ? `git -C ${gitQuote(repoRoot)} remote set-url ${gitQuote(remoteName)} ${gitQuote(remoteUrl)}`
          : `git -C ${gitQuote(repoRoot)} remote add ${gitQuote(remoteName)} ${gitQuote(remoteUrl)}`;
      }
      const out = exec(cmd, { mergeStderr: true });
      if (!out.ok) {
        res.status(400).json({
          ok: false,
          error: String(out.stderr || out.stdout || `${action} remote failed`).trim(),
          scm: readGitMetadata(repoRoot)
        });
        return;
      }
      res.json({
        ok: true,
        output: String(out.stdout || "").trim() || `${action} ${remoteName} (${remoteUrl})`,
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/sync", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "fetch").toLowerCase();
    const remote = String(body.remote || "origin").trim().replace(/[^A-Za-z0-9._-]/g, "") || "origin";
    const branch = String(body.branch || "").trim().replace(/[^A-Za-z0-9._/-]/g, "");
    const rawUrl = normalizeGitRemoteUrl(body.url || "");
    const repoRoot = getActiveGitRoot();
    const envPrefix = gitNetEnvPrefix();
    const stdinNul = gitStdinNul();

    function detectRemoteDefaultBranch() {
      const sym = exec(`${envPrefix}git -C ${gitQuote(repoRoot)} ls-remote --symref ${gitQuote(remote)} HEAD ${stdinNul}`, { mergeStderr: true });
      if (sym.ok) {
        const m = /ref:\s*refs\/heads\/(\S+)\s+HEAD/.exec(String(sym.stdout || ""));
        if (m && m[1]) return m[1];
      }
      const refsRes = exec(`git -C ${gitQuote(repoRoot)} for-each-ref --format=%(refname:short) refs/remotes/${remote}`, { mergeStderr: true });
      if (refsRes.ok) {
        const candidates = String(refsRes.stdout || "")
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s && !s.endsWith("/HEAD"))
          .map((s) => s.replace(new RegExp(`^${remote}/`), ""));
        if (candidates.includes("main")) return "main";
        if (candidates.includes("master")) return "master";
        if (candidates.length) return candidates[0];
      }
      return "";
    }

    try {
      let meta = readGitMetadata(repoRoot);
      if (rawUrl) {
        if (!meta.initialized) {
          let initOut = exec(`git -C ${gitQuote(repoRoot)} init -b ${gitQuote(branch || "main")}`, { mergeStderr: true });
          if (!initOut.ok) exec(`git -C ${gitQuote(repoRoot)} init`, { mergeStderr: true });
        }
        const checkRemote = exec(`git -C ${gitQuote(repoRoot)} remote get-url ${gitQuote(remote)}`, { mergeStderr: true });
        const remoteCmd = checkRemote.ok
          ? `git -C ${gitQuote(repoRoot)} remote set-url ${gitQuote(remote)} ${gitQuote(rawUrl)}`
          : `git -C ${gitQuote(repoRoot)} remote add ${gitQuote(remote)} ${gitQuote(rawUrl)}`;
        const setRemoteOut = exec(remoteCmd, { mergeStderr: true });
        if (!setRemoteOut.ok) {
          res.status(400).json({ ok: false, error: String(setRemoteOut.stderr || setRemoteOut.stdout || "Failed to configure remote").trim() });
          return;
        }
        meta = readGitMetadata(repoRoot);
      }

      if (!meta.initialized) {
        res.status(400).json({ ok: false, error: "Workspace has no Git repository yet. Initialize Git or enter a remote URL first." });
        return;
      }

      if (action === "fetch") {
        const out = exec(`${envPrefix}git -C ${gitQuote(repoRoot)} fetch --all --prune ${stdinNul}`, { mergeStderr: true });
        if (!out.ok) {
          res.status(400).json({ ok: false, error: String(out.stderr || out.stdout || "Git fetch failed").trim(), scm: readGitMetadata(repoRoot) });
          return;
        }
        res.json({
          ok: true,
          action,
          output: String(out.stdout || "").trim() || "Fetch completed.",
          scm: readGitMetadata(repoRoot)
        });
        return;
      }

      if (action === "push") {
        const targetBranch = branch || meta.branch || "main";
        const cmd = meta.upstream && !branch
          ? `${envPrefix}git -C ${gitQuote(repoRoot)} push ${stdinNul}`
          : `${envPrefix}git -C ${gitQuote(repoRoot)} push -u ${gitQuote(remote)} ${gitQuote(targetBranch)} ${stdinNul}`;
        const out = exec(cmd, { mergeStderr: true });
        if (!out.ok) {
          res.status(400).json({ ok: false, error: String(out.stderr || out.stdout || "Git push failed").trim(), scm: readGitMetadata(repoRoot) });
          return;
        }
        res.json({
          ok: true,
          action,
          output: String(out.stdout || "").trim() || `Pushed to ${remote}/${targetBranch}`,
          scm: readGitMetadata(repoRoot)
        });
        return;
      }

      // action === "pull"
      const hasRemote = exec(`git -C ${gitQuote(repoRoot)} remote get-url ${gitQuote(remote)}`, { mergeStderr: true });
      if (!hasRemote.ok) {
        res.status(400).json({ ok: false, error: `No '${remote}' remote configured. Enter a GitHub / Git remote URL first.` });
        return;
      }

      const fetchOut = exec(`${envPrefix}git -C ${gitQuote(repoRoot)} fetch ${gitQuote(remote)} --prune ${stdinNul}`, { mergeStderr: true });
      if (!fetchOut.ok) {
        res.status(400).json({
          ok: false,
          error: String(fetchOut.stderr || fetchOut.stdout || "Git fetch failed").trim(),
          scm: readGitMetadata(repoRoot)
        });
        return;
      }

      const headCheck = exec(`git -C ${gitQuote(repoRoot)} rev-parse --verify HEAD`, { mergeStderr: true });
      const hasHead = Boolean(headCheck.ok);
      const targetBranch = branch || (!hasHead || !meta.upstream ? detectRemoteDefaultBranch() || meta.branch : meta.branch);

      let pullOut;
      if (!hasHead) {
        if (!targetBranch) {
          res.json({
            ok: true,
            action,
            output: "Connected remote, but the remote repository has no commits/branches yet.",
            scm: readGitMetadata(repoRoot)
          });
          return;
        }
        pullOut = exec(
          `${envPrefix}git -C ${gitQuote(repoRoot)} checkout -B ${gitQuote(targetBranch)} --track ${gitQuote(`${remote}/${targetBranch}`)} ${stdinNul}`,
          { mergeStderr: true }
        );
        if (!pullOut.ok) {
          pullOut = exec(
            `${envPrefix}git -C ${gitQuote(repoRoot)} pull ${gitQuote(remote)} ${gitQuote(targetBranch)} ${stdinNul}`,
            { mergeStderr: true }
          );
        }
      } else if (meta.upstream && !branch && !rawUrl) {
        pullOut = exec(`${envPrefix}git -C ${gitQuote(repoRoot)} pull ${stdinNul}`, { mergeStderr: true });
      } else {
        const pullBranch = targetBranch || "main";
        pullOut = exec(
          `${envPrefix}git -C ${gitQuote(repoRoot)} pull ${gitQuote(remote)} ${gitQuote(pullBranch)} ${stdinNul}`,
          { mergeStderr: true }
        );
        if (pullOut.ok && !meta.upstream) {
          exec(`git -C ${gitQuote(repoRoot)} branch -u ${gitQuote(`${remote}/${pullBranch}`)}`, { mergeStderr: true });
        }
      }

      if (!pullOut.ok) {
        let pullErr = String(pullOut.stderr || pullOut.stdout || "Git pull failed").trim();
        if (/untracked working tree files would be overwritten/i.test(pullErr)) {
          pullErr += "\n\nThis folder already has files that also exist in the remote. Move or delete them, " +
            "or use Git Clone to get the repository into a new folder.";
        }
        res.status(400).json({
          ok: false,
          error: pullErr,
          scm: readGitMetadata(repoRoot)
        });
        return;
      }

      let refreshedWorkspace = null;
      const curWs = getWorkspace();
      if (curWs && curWs.diskWorkspaceRoot) {
        try {
          refreshedWorkspace = openFolderOnDisk({ folderPath: repoRoot });
        } catch {
          refreshedWorkspace = null;
        }
      }

      res.json({
        ok: true,
        action,
        output: String(pullOut.stdout || "").trim() || `Pulled ${remote}/${targetBranch || "HEAD"} successfully.`,
        scm: readGitMetadata(repoRoot),
        ...(refreshedWorkspace ? { workspace: refreshedWorkspace } : {})
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/checkout", (req, res) => {
    const body = readJsonBody(req);
    const branch = String(body.branch || "").trim().replace(/[^A-Za-z0-9._/-]/g, "");
    const create = Boolean(body.create);
    const repoRoot = getActiveGitRoot();
    if (!branch) {
      res.status(400).json({ ok: false, error: "Branch name is required." });
      return;
    }
    try {
      const cmd = create
        ? `git -C "${repoRoot}" checkout -b "${branch}"`
        : `git -C "${repoRoot}" checkout "${branch}"`;
      const out = exec(cmd, { mergeStderr: true });
      res.json({
        ok: out.ok,
        output: String(out.stdout || "").trim() || `Switched to ${branch}`,
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/remote/repos", (_req, res) => {
    const listed = listDirectoriesAt(`${IDE_ROOT}/repos`);
    const rootGit = readGitMetadata(getActiveGitRoot());
    res.json({
      ok: true,
      reposRoot: `${WORKSPACE_ROOT}/ide/repos`,
      repos: listed.ok ? listed.dirs : [],
      activeGit: rootGit
    });
  });

  app.get("/api/remote/info", (_req, res) => {
    const engine = getEngineStatus();
    const pty = getPtyStatus();
    const ssh = readRealSshHosts();
    const wsl = probeRealWslDistros();
    const docker = probeRealDockerContainers();
    const git = readGitMetadata(getActiveGitRoot());
    const repos = listDirectoriesAt(`${IDE_ROOT}/repos`);

    res.json({
      host: "127.0.0.1:8080",
      workspaceRoot: getActiveGitRoot(),
      binaryPath: resolveMbjsPath(),
      engineAvailable: Boolean(engine.available),
      engineVersion: engine.version || "QuickJS-NG Runtime",
      ptyAvailable: Boolean(pty.available),
      ptyMode: pty.mode || "pipe",
      platform: os.platform || "win32",
      sshConfigPath: ssh.configPath,
      sshHosts: ssh.hosts,
      wsl,
      docker,
      git,
      remoteRepos: repos.ok ? repos.dirs : []
    });
  });

  app.post("/api/remote/ssh", (req, res) => {
    const body = readJsonBody(req);
    const alias = String(body.alias || "").trim().replace(/[^A-Za-z0-9._-]/g, "");
    const hostName = String(body.hostName || "").trim().replace(/[^A-Za-z0-9.:_-]/g, "");
    const user = String(body.user || "").trim().replace(/[^A-Za-z0-9._-]/g, "");
    const port = String(body.port || "22").trim().replace(/[^0-9]/g, "") || "22";

    if (!alias || !hostName) {
      res.status(400).json({ error: "Host alias and HostName are required." });
      return;
    }

    try {
      const configPath = appendRealSshHost({ alias, hostName, user, port });
      const ssh = readRealSshHosts();
      res.status(201).json({ ok: true, configPath, sshHosts: ssh.hosts });
    } catch (err) {
      res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/extensions", (_req, res) => {
    try {
      res.json(listAllExtensions());
    } catch (err) {
      res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/extensions/marketplace", (req, res) => {
    const query = String(req.query?.q || "");
    const limit = Number(req.query?.limit || 12);
    res.json(searchOpenVsxMarketplace(query, limit));
  });

  app.get("/api/extensions/versions", (req, res) => {
    try {
      const ns = String(req.query?.namespace || "");
      const name = String(req.query?.name || "");
      res.json(getOpenVsxVersions(ns, name));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/extensions/details", (req, res) => {
    try {
      res.json(
        getExtensionDetails({
          id: String(req.query?.id || ""),
          namespace: String(req.query?.namespace || ""),
          name: String(req.query?.name || "")
        })
      );
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/upload", (req, res) => {
    const body = readJsonBody(req);
    try {
      const installed = uploadExtensionArchive(body);
      res.status(201).json({ ok: true, extension: installed, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/install-vsix", (req, res) => {
    const body = readJsonBody(req);
    try {
      const installed = body.namespace && body.name
        ? installFromOpenVsx({ namespace: body.namespace, name: body.name, version: body.version || "" })
        : installFromArchivePath({ archivePath: body.archivePath, trust: Boolean(body.trust) });
      res.status(201).json({ ok: true, extension: installed, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/toggle", (req, res) => {
    const body = readJsonBody(req);
    if (!body.id) {
      res.status(400).json({ error: "Extension id is required." });
      return;
    }
    res.json(toggleExtensionState(body));
  });

  app.post("/api/extensions/activate", async (req, res) => {
    const body = readJsonBody(req);
    if (!body.id) {
      res.status(400).json({ error: "Extension id is required." });
      return;
    }
    try {
      const hostState = await activateInstalledExtension(body.id);
      res.json({ ok: true, hostState, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/event", async (req, res) => {
    const body = readJsonBody(req);
    const event = String(body.event || "");
    if (!event) {
      res.status(400).json({ error: "event is required." });
      return;
    }
    try {
      const activated = await activateExtensionsForEvent(event);
      res.json({ ok: true, activated, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/restart", async (req, res) => {
    const body = readJsonBody(req);
    if (!body.id) {
      res.status(400).json({ error: "Extension id is required." });
      return;
    }
    try {
      const hostState = await restartInstalledExtension(body.id);
      res.json({ ok: true, hostState, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/extensions/command", async (req, res) => {
    const body = readJsonBody(req);
    if (!body.id || !body.commandId) {
      res.status(400).json({ error: "Extension id and commandId are required." });
      return;
    }
    try {
      const out = await invokeInstalledExtensionCommand(body.id, body.commandId);
      res.json({ ok: true, ...out, ...listAllExtensions() });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.delete("/api/extensions/:id", (req, res) => {
    res.json(uninstallExtension(decodeURIComponent(req.params.id)));
  });

  app.get("/api/themes/full", (req, res) => {
    try {
      res.json(getThemeById(String(req.query?.id || "")));
    } catch (err) {
      res.status(404).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/themes", (req, res) => {
    try {
      res.json(listAllThemes({ full: req.query?.full === "1" }));
    } catch (err) {
      res.status(500).json({ ok: false, themes: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/themes/upload", (req, res) => {
    const body = readJsonBody(req);
    try {
      res.status(201).json(uploadThemeZipPackage(body));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.delete("/api/themes/:dirName", (req, res) => {
    try {
      res.json(deleteCustomTheme(decodeURIComponent(req.params.dirName)));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/themes/export", (req, res) => {
    try {
      res.json(exportThemeZipPackage(String(req.query?.id || "")));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/brand/logos", (_req, res) => {
    res.json({
      ok: true,
      logos: LOGO_FILES.map((item, idx) => ({
        index: idx + 1,
        ...item,
        repoPath: `assets/logos/${item.destName}`,
        publicPath: `/assets/logos/${item.destName}`
      }))
    });
  });

  app.get("/api/workspace/search-files", (req, res) => {
    try {
      const q = String(req.query?.q || "");
      const scope = String(req.query?.scope || "all").toLowerCase();
      const limit = Math.max(10, Math.min(300, Number(req.query?.limit || 140)));
      const searchRoot = isOwner ? WORKSPACE_ROOT : String(ctx.workspaceRoot || "");
      if (!searchRoot) {
        res.json({ ok: true, files: [] });
        return;
      }
      const files = walkWorkspaceFiles({
        rootDir: searchRoot,
        maxFiles: limit,
        maxDepth: 5,
        mediaOnly: scope === "media",
        query: q
      });
      res.json({ ok: true, files });
    } catch (err) {
      res.status(500).json({ ok: false, files: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/workspace/read-disk-file", (req, res) => {
    const rawPath = String(req.query?.path || "");
    const wsNow = getWorkspace();
    const readRoot = isOwner
      ? String((wsNow && wsNow.diskWorkspaceRoot) || "")
      : String(ctx.workspaceRoot || "");
    const located = resolveWorkspaceMediaPath(rawPath, readRoot, { fallbackLegacy: isOwner });
    if (!located) {
      res.status(404).json({ ok: false, error: `Disk file not found: ${rawPath}` });
      return;
    }
    const ext = located.relPath.includes(".")
      ? located.relPath.split(".").pop().toLowerCase()
      : "";
    const meta = MEDIA_EXT_META[ext] || null;

    try {
      if (ext === "svg") {
        const svgText = String(std.loadFile(located.fullPath) || "");
        const b64 = bytesToBase64(encodeUtf8Bytes(svgText));
        res.json({
          ok: true,
          path: located.relPath,
          ext: "SVG",
          mediaKind: "vector",
          mime: "image/svg+xml",
          sizeBytes: svgText.length,
          content: svgText,
          dataUrl: `data:image/svg+xml;base64,${b64}`
        });
        return;
      }

      if (meta) {
        const bytes = readBinaryBytesSafe(located.fullPath);
        const b64 = bytesToBase64(bytes);
        res.json({
          ok: true,
          path: located.relPath,
          ext: ext.toUpperCase(),
          mediaKind: meta.kind,
          mime: meta.mime,
          sizeBytes: bytes.length,
          content: "",
          dataUrl: `data:${meta.mime};base64,${b64}`
        });
        return;
      }

      const bytes = readBinaryBytesSafe(located.fullPath, 2 * 1024 * 1024);
      let isBinary = false;
      const sampleLen = Math.min(bytes.length, 4096);
      let suspicious = 0;
      for (let i = 0; i < sampleLen; i += 1) {
        const b = bytes[i];
        if (b === 0) {
          isBinary = true;
          break;
        }
        if (b < 7 || (b > 14 && b < 32)) suspicious += 1;
      }
      if (!isBinary && sampleLen > 0 && suspicious / sampleLen > 0.2) {
        isBinary = true;
      }

      if (isBinary) {
        const previewLen = Math.min(bytes.length, 1024);
        const hexLines = [
          `// Binary file: ${located.relPath}`,
          `// Size: ${bytes.length} bytes`,
          `// Showing first ${previewLen} bytes`,
          ""
        ];
        for (let offset = 0; offset < previewLen; offset += 16) {
          const slice = bytes.slice(offset, offset + 16);
          const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
          const ascii = Array.from(slice, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
          hexLines.push(`${offset.toString(16).padStart(6, "0")}  ${hex}  |${ascii}|`);
        }
        res.json({
          ok: true,
          path: located.relPath,
          ext: (ext || "BIN").toUpperCase(),
          mediaKind: null,
          mime: "application/octet-stream",
          sizeBytes: bytes.length,
          content: hexLines.join("\n"),
          dataUrl: ""
        });
        return;
      }

      const textContent = String(std.loadFile(located.fullPath) || "");
      res.json({
        ok: true,
        path: located.relPath,
        ext: (ext || "TEXT").toUpperCase(),
        mediaKind: null,
        mime: "text/plain",
        sizeBytes: bytes.length,
        content: textContent,
        dataUrl: ""
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Agent Diary: one markdown file the Mochi agent is told to read (guide + shared memory).
   * Owner: ${WORKSPACE_ROOT}/.mbbide/diary.md; guests keep theirs inside their own workspace. */
  const diaryPath = () => {
    const base = isOwner ? WORKSPACE_ROOT : String(ctx.workspaceRoot || "").replace(/\\/g, "/").replace(/\/+$/, "");
    return `${base}/.mbbide/diary.md`;
  };

  app.get("/api/agent/diary", (_req, res) => {
    const p = diaryPath();
    let content = "";
    try {
      content = isDirEntryStat(p).exists ? String(std.loadFile(p) || "") : "";
    } catch {
      content = "";
    }
    res.json({ ok: true, path: p, exists: Boolean(content), content });
  });

  app.put("/api/agent/diary", (req, res) => {
    const body = readJsonBody(req);
    if (typeof body.content !== "string") {
      res.status(400).json({ ok: false, error: "content must be a string" });
      return;
    }
    if (body.content.length > 2 * 1024 * 1024) {
      res.status(413).json({ ok: false, error: "diary.md is limited to 2 MB" });
      return;
    }
    const p = diaryPath();
    try {
      const dir = p.slice(0, p.lastIndexOf("/"));
      if (!isDirEntryStat(dir).exists) os.mkdir(dir);
      const f = std.open(p, "wb"); // binary mode: keep LF line endings exactly
      if (!f) throw new Error(`Unable to write ${p}`);
      f.puts(body.content);
      f.close();
      res.json({ ok: true, path: p, bytes: body.content.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/media/list", (_req, res) => {
    try {
      const ws = getWorkspace();
      const root = ws && ws.projectOpen
        ? String(isOwner ? ws.diskWorkspaceRoot || "" : ctx.workspaceRoot || "")
        : "";
      res.json({ files: scanDiskMediaFiles(root) });
    } catch (err) {
      res.status(500).json({ files: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/media/read", (req, res) => {
    const rawPath = String(req.query?.path || "");
    const ws = getWorkspace();
    const wsRoot = isOwner
      ? String((ws && ws.diskWorkspaceRoot) || "")
      : String(ctx.workspaceRoot || "");
    const located = resolveWorkspaceMediaPath(rawPath, wsRoot, { fallbackLegacy: isOwner });
    if (!located) {
      res.status(404).json({ ok: false, error: `Media file not found: ${rawPath}` });
      return;
    }
    const ext = located.relPath.split(".").pop().toLowerCase();
    const meta = MEDIA_EXT_META[ext] || { kind: "image", mime: "application/octet-stream" };

    try {
      if (ext === "svg") {
        const svgText = String(std.loadFile(located.fullPath) || "");
        const b64 = bytesToBase64(encodeUtf8Bytes(svgText));
        res.json({
          ok: true,
          path: located.relPath,
          ext: ext.toUpperCase(),
          kind: "vector",
          mime: "image/svg+xml",
          sizeBytes: svgText.length,
          textContent: svgText,
          dataUrl: `data:image/svg+xml;base64,${b64}`
        });
        return;
      }

      const bytes = readBinaryBytesSafe(located.fullPath);
      const b64 = bytesToBase64(bytes);
      res.json({
        ok: true,
        path: located.relPath,
        ext: ext.toUpperCase(),
        kind: meta.kind,
        mime: meta.mime,
        sizeBytes: bytes.length,
        dataUrl: `data:${meta.mime};base64,${b64}`
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* ---------------- HVM / Rspack build (Node-hosted) ---------------- */
  function resolveBuildDir(requested) {
    const raw = String(requested || "").trim();
    if (isOwner) return raw || DEFAULT_TEMPLATE_DIR;
    const root = String(ctx.projectsRoot || "").replace(/\/+$/, "");
    if (!raw) {
      const name = String(getWorkspace().projectName || "workspace").replace(/[^A-Za-z0-9._-]/g, "_");
      return `${root}/${name}`;
    }
    const clean = raw.replace(/\\/g, "/");
    if (clean.includes("..") || !clean.startsWith(root)) return null;
    return clean;
  }

  app.get("/api/build/rspack/status", (req, res) => {
    const dir = resolveBuildDir(req.query?.projectDir);
    if (!dir) {
      res.status(400).json({ ok: false, error: "projectDir must stay inside the guest workspace." });
      return;
    }
    res.json(getRspackStatus(dir));
  });

  app.post("/api/build/rspack/run", (req, res) => {
    const body = readJsonBody(req);
    const dir = resolveBuildDir(body.projectDir);
    if (!dir) {
      res.status(400).json({ ok: false, error: "projectDir must stay inside the guest workspace." });
      return;
    }
    res.json(runRspackBuild({ projectDir: dir, mode: body.mode }));
  });

  app.post("/api/build/rspack/serve", async (req, res) => {
    const body = readJsonBody(req);
    const dir = resolveBuildDir(body.projectDir);
    if (!dir) {
      res.status(400).json({ ok: false, error: "projectDir must stay inside the guest workspace." });
      return;
    }
    res.json(await runRspackServe({ projectDir: dir, port: Number(body.port || HVM_DEV_PORT) }));
  });

  /* ---------------- Hotspot Remote Workspace ---------------- */
  app.get("/api/hotspot/status", (_req, res) => {
    if (!ctx.hotspot) {
      res.status(503).json({ ok: false, error: "hotspot service not initialised" });
      return;
    }
    res.json(ctx.hotspot.status());
  });

  app.get("/api/hotspot/devices", (_req, res) => {
    if (!ctx.hotspot) {
      res.status(503).json({ ok: false, error: "hotspot service not initialised" });
      return;
    }
    res.json(ctx.hotspot.devices());
  });

  app.post("/api/hotspot/enable", async (req, res) => {
    if (!ctx.hotspot) {
      res.status(503).json({ ok: false, error: "hotspot service not initialised" });
      return;
    }
    const body = readJsonBody(req);
    res.json(await ctx.hotspot.start({ basePort: Number(body.basePort || 0) || undefined }));
  });

  app.post("/api/hotspot/devices", async (req, res) => {
    if (!ctx.hotspot) {
      res.status(503).json({ ok: false, error: "hotspot service not initialised" });
      return;
    }
    const body = readJsonBody(req);
    res.json(await ctx.hotspot.prepareDevice({ label: String(body.label || "") }));
  });

  /* Both roles can ask who they are. */
  app.get("/api/hotspot/me", (req, res) => {
    if (isOwner) {
      res.json({ ok: true, role: "owner", stateDir: ctx.stateRoot, projectsRoot: ctx.projectsRoot });
      return;
    }
    const info = urlsForPort(ctx.port || 0);
    res.json({
      ok: true,
      role: "guest",
      deviceId: ctx.id,
      port: ctx.port,
      address: String(req.headers.host || ""),
      stateDir: ctx.stateRoot,
      projectsRoot: ctx.projectsRoot,
      urls: info.urls,
      firewallHint: firewallHint(ctx.hotspot ? ctx.hotspot.basePort : 9000)
    });
  });

  /* .ide/logs/ide.log: DOM interaction trace batches from services/ideTrace.js */
  /* Diagnostics (.ide/logs): ide.log + the workbench part of boot.log come from
   * services/ideTrace.js; summary / tail / mark are for tracing missing features. */
  app.post("/api/debug/ide-log", (req, res) => {
    const body = readJsonBody(req);
    const meta = { session: String(body.session || "").slice(0, 16), ua: String(body.ua || "").slice(0, 40) };
    logIde(Array.isArray(body.lines) ? body.lines.slice(0, 500) : [], meta);
    if (Array.isArray(body.boot) && body.boot.length) logBootClient(body.boot.slice(0, 200), meta);
    /* client usage counters (ui:label, api:path) + feature failures reported by
     * the workbench ("feature.name, fail, { error }") -> gaps.log */
    if (body.usage && typeof body.usage === "object") {
      try { noteClientUsage(body.usage); } catch { /* never break logging */ }
    }
    if (Array.isArray(body.features) && body.features.length) {
      for (const f of body.features.slice(0, 100)) {
        if (!f || !f.name) continue;
        try {
          noteFeature(String(f.name).slice(0, 80), f.state === "fail" ? "fail" : "used", { error: f.error, source: "workbench" });
        } catch { /* never break logging */ }
      }
    }
    res.json({ ok: true, files: LOG_FILES });
  });

  app.get("/api/debug/summary", (_req, res) => {
    res.json(debugSummary());
  });

  app.get("/api/debug/logs", (req, res) => {
    res.json(readLogTail(String(req.query?.file || "ide"), { tail: req.query?.tail, grep: String(req.query?.grep || "") }));
  });

  /* the persistent gap journal (gaps.log): every GAP event as one JSONL record,
   * cumulative across restarts — the "which features are still missing" ledger */
  app.get("/api/debug/gaps", (req, res) => {
    res.json(gapJournal({ tail: req.query?.tail }));
  });

  /* per-feature status: blocked (tools missing), failing, ready, used most */
  app.get("/api/debug/features", (_req, res) => {
    res.json({ ok: true, runId: RUN_ID, features: featureReport() });
  });

  /* grep across ide.log / parameter.log / boot.log / gaps.log */
  app.get("/api/debug/search", (req, res) => {
    res.json(searchLogs({ query: String(req.query?.q || ""), file: String(req.query?.file || "all"), kind: String(req.query?.kind || ""), limit: req.query?.limit }));
  });

  /* one human-readable digest: boot stages, missing tools, blocked / failing
   * features, gap tally, recent failures — paste into a bug report */
  app.get("/api/debug/report", (req, res) => {
    const fmt = String(req.query?.format || "text");
    const report = debugReport();
    if (fmt === "json") res.json({ ok: true, report, summary: debugSummary() });
    else {
      res.set("Content-Type", "text/plain; charset=utf-8");
      res.end(report, "text/plain; charset=utf-8");
    }
  });

  app.post("/api/debug/mark", (req, res) => {
    const body = readJsonBody(req);
    res.json({ ok: true, line: markLogs(body.label || "") });
  });

  /* ---- Chrome DevTools bridge (mochichromium) ----
   * Exposes the engine-level inspections a pure in-page script cannot reach:
   * Network waterfall (Network.* events), CPU profile (Profiler.*), and Heap
   * snapshot (HeapProfiler.*). Attaches to a running Chromium/Edge/WebView2
   * over the Chrome DevTools Protocol through the native C99 connector. Every
   * route degrades to { ok:false, reason } when no browser is reachable, so the
   * IDE keeps working. See mochi_modules/mochichromium + devtoolsService.js. */
  app.get("/api/devtools/status", async (_req, res) => {
    try { res.json(await devtoolsStatus()); }
    catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.get("/api/devtools/targets", async (_req, res) => {
    try { res.json(await devtoolsTargets()); }
    catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.get("/api/devtools/network", async (req, res) => {
    try {
      const limit = Number(req.query?.limit || 120) || 120;
      res.json(await devtoolsNetwork({ limit }));
    } catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.post("/api/devtools/command", async (req, res) => {
    try {
      const body = readJsonBody(req);
      const method = String(body.method || "");
      if (!method) return res.status(400).json({ ok: false, error: "method is required" });
      res.json(await devtoolsCommand(method, body.params));
    } catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.post("/api/devtools/profile/start", async (_req, res) => {
    try { res.json(await devtoolsProfileStart()); }
    catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.post("/api/devtools/profile/stop", async (req, res) => {
    try {
      const body = readJsonBody(req);
      res.json(await devtoolsProfileStop(body.token || ""));
    } catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.post("/api/devtools/heap-snapshot", async (_req, res) => {
    try { res.json(await devtoolsHeapSnapshot()); }
    catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  app.post("/api/devtools/disconnect", async (_req, res) => {
    try { res.json(devtoolsDisconnect()); }
    catch (err) { res.json({ ok: false, error: String(err && err.message ? err.message : err) }); }
  });

  /* ---- Preferences backup / restore (hybrid: file + URL, version-gated with fallback) ----
   * VS Code-style: one versioned bundle you can save to a file or share by URL, plus local
   * timestamped snapshots. The browser collects/restores its own localStorage keys
   * (services/preferencesBackup.js); the server owns workspace state + custom themes. */
  app.get("/api/preferences/meta", (_req, res) => {
    res.json({ ok: true, ...preferenceMeta, snapshots: listSnapshots().snapshots });
  });

  /* Build a bundle from the client's collected preferences (+ server workspace/themes). */
  app.post("/api/preferences/export", (req, res) => {
    const body = readJsonBody(req);
    try {
      const bundle = buildExportBundle({
        client: body.preferences && typeof body.preferences === "object" ? body.preferences : {},
        activeThemeId: String(body.activeThemeId || ""),
        includeWorkspace: body.includeWorkspace !== false && isOwner,
        includeTheme: body.includeTheme !== false && isOwner
      });
      let snapshot = null;
      if (body.snapshot && isOwner) snapshot = saveSnapshot(bundle, String(body.snapshotLabel || "export"));
      res.json({ ok: true, bundle, filename: BUNDLE_FILENAME, snapshot });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Download the bundle as a file (the "file" half of the hybrid). */
  app.post("/api/preferences/download", (req, res) => {
    const body = readJsonBody(req);
    try {
      const bundle = buildExportBundle({
        client: body.preferences && typeof body.preferences === "object" ? body.preferences : {},
        activeThemeId: String(body.activeThemeId || ""),
        includeWorkspace: body.includeWorkspace !== false && isOwner,
        includeTheme: body.includeTheme !== false && isOwner
      });
      const text = JSON.stringify(bundle, null, 2);
      res.set("Content-Type", "application/json; charset=utf-8");
      res.set("Content-Disposition", `attachment; filename="${BUNDLE_FILENAME}"`);
      res.end(text, "utf-8");
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Restore from an uploaded bundle (paste or file read by the client). */
  app.post("/api/preferences/import", (req, res) => {
    const body = readJsonBody(req);
    try {
      const raw = body.bundle !== undefined ? body.bundle : body;
      const result = applyImportBundle(raw, {
        restoreWorkspace: body.restoreWorkspace !== false && isOwner,
        restoreTheme: body.restoreTheme !== false && isOwner
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Restore from a URL (the "internet" half of the hybrid). */
  app.post("/api/preferences/import-url", (req, res) => {
    const body = readJsonBody(req);
    try {
      const text = fetchBundleFromUrl(String(body.url || ""));
      const result = applyImportBundle(text, {
        restoreWorkspace: body.restoreWorkspace !== false && isOwner,
        restoreTheme: body.restoreTheme !== false && isOwner
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  /* Local timestamped snapshots (kept last 20), restorable like VS Code local backups.
   * Owner-only: snapshots live under the shared IDE_ROOT, guests must not touch them. */
  app.get("/api/preferences/snapshots", (req, res) => {
    if (!isOwner) return res.status(403).json({ ok: false, error: "Snapshots are available to the owner only." });
    res.json(listSnapshots());
  });

  app.post("/api/preferences/snapshots", (req, res) => {
    if (!isOwner) return res.status(403).json({ ok: false, error: "Snapshots are available to the owner only." });
    const body = readJsonBody(req);
    try {
      const bundle = body.bundle !== undefined ? body.bundle : buildExportBundle({
        client: body.preferences && typeof body.preferences === "object" ? body.preferences : {},
        activeThemeId: String(body.activeThemeId || "")
      });
      res.json(saveSnapshot(bundle, String(body.label || "manual")));
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/preferences/snapshots/:name", (req, res) => {
    if (!isOwner) return res.status(403).json({ ok: false, error: "Snapshots are available to the owner only." });
    try {
      const bundle = readSnapshot(decodeURIComponent(req.params.name));
      res.json({ ok: true, bundle });
    } catch (err) {
      res.status(404).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.delete("/api/preferences/snapshots/:name", (req, res) => {
    if (!isOwner) return res.status(403).json({ ok: false, error: "Snapshots are available to the owner only." });
    try {
      res.json(deleteSnapshot(decodeURIComponent(req.params.name)));
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.use("/api", (req, res) => {
    console.warn(`[mbbide] Unmatched API route: ${req.method} ${req.path}`);
    res.status(404).json({
      error: `API endpoint not found (${req.method} ${req.path}) — restart server if newly updated.`
    });
  });

  console.log("[mbbide] API routes ready (/api/terminal/mbjs/*, /api/browser/zoom)");
}
