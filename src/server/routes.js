import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";
import { getEngineStatus, resolveMbjsPath, runMochiCode, runTerminalCommand } from "./mochiberryService.js";
import {
  getPtyStatus,
  pollMbjsSession,
  resizeMbjsSession,
  sendMbjsInput,
  startMbjsSession,
  stopMbjsSession,
  triggerChromeZoom
} from "./mbjsReplService.js";
import {
  applySetup,
  cloneGitRepo,
  closeProject,
  createFile,
  createFolder,
  createProject,
  deleteFile,
  dropFilesToStorage,
  getWorkspace,
  listDirectoriesAt,
  loadProject,
  recordRecent,
  renameFile,
  updateFile
} from "./workspaceService.js";
import {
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
  restartInstalledExtension,
  searchOpenVsxMarketplace,
  toggleExtensionState,
  uninstallExtension,
  uploadExtensionArchive,
  uploadThemeZipPackage
} from "./extensionService.js";
import { DEFAULT_TEMPLATE_DIR, HVM_DEV_PORT, getRspackStatus, runRspackBuild, runRspackServe } from "./rspackService.js";
import { OWNER_CONTEXT } from "./sessionContext.js";
import { firewallHint, urlsForPort } from "./hotspot/netinfo.js";
import { LOGO_FILES } from "./logoAssets.js";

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
    const buf = new Uint8Array(size);
    if (size > 0) {
      f.read(buf, 0, size);
    }
    return buf;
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
  rootDir = "E:/mochiide",
  maxFiles = 260,
  maxDepth = 5,
  mediaOnly = false,
  query = ""
} = {}) {
  const results = [];
  const seen = new Set();
  const cleanRoot = String(rootDir || "E:/mochiide").replace(/\\/g, "/").replace(/\/+$/, "");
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

function resolveWorkspaceMediaPath(relOrName, customRoot = "") {
  const clean = String(relOrName || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return null;
  const candidates = customRoot
    ? [`${String(customRoot).replace(/\/+$/, "")}/${clean}`]
    : [`E:/mochiide/${clean}`, `E:/mochiide/ide/${clean}`];
  for (const c of candidates) {
    const info = isDirEntryStat(c);
    if (info.exists && !info.isDir) {
      return { fullPath: c, relPath: clean, sizeBytes: info.size };
    }
  }
  return null;
}

function scanDiskMediaFiles() {
  return walkWorkspaceFiles({
    rootDir: "E:/mochiide",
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
    openFolderOnDisk,
    closeProject,
    cloneGitRepo,
    recordRecent
  } = ctx.workspace;
  const {
    status: replStatus,
    profiles: replProfiles,
    start: replStart,
    send: replSend,
    poll: replPoll,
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
  const resizeMbjsSession = (payload) => replResize(payload);
  const stopMbjsSession = (sessionId) => replStop(sessionId);

  const defaultCwd = () =>
    isOwner
      ? (typeof getDiskWorkspaceRoot === "function" ? getDiskWorkspaceRoot() : "E:/mochiide/ide")
      : String(ctx.workspaceRoot || ctx.workspace.projectsRoot || "E:/mochiide/ide");

  const getActiveGitRoot = () => {
    const raw = typeof getDiskWorkspaceRoot === "function" ? getDiskWorkspaceRoot() : "E:/mochiide";
    const clean = String(raw || "E:/mochiide").replace(/\\/g, "/");
    return clean || "E:/mochiide";
  };

  function readGitMetadata(repoRoot) {
    try {
      const check = exec(`git -C "${repoRoot}" rev-parse --is-inside-work-tree`, { mergeStderr: true });
      if (!check.ok || !String(check.stdout || "").trim().startsWith("true")) {
        return { initialized: false, repoRoot, branch: "", branches: [], remotes: [], changes: [], clean: true };
      }
      const st = exec(`git -C "${repoRoot}" status --porcelain=v1 -b`, { mergeStderr: true });
      const lines = String(st.stdout || "").split(/\r?\n/).filter(Boolean);
      const branchLine = lines[0] && lines[0].startsWith("##") ? lines[0].replace(/^##\s*/, "") : "main";
      const changes = lines
        .filter((line) => !line.startsWith("##"))
        .map((line) => ({
          code: line.slice(0, 2).trim() || "M",
          path: line.slice(3).trim()
        }));

      const remRes = exec(`git -C "${repoRoot}" remote -v`, { mergeStderr: true });
      const remotesMap = new Map();
      if (remRes.ok) {
        for (const rLine of String(remRes.stdout || "").split(/\r?\n/)) {
          const m = /^(\S+)\s+(\S+)\s+\((\w+)\)/.exec(rLine.trim());
          if (m && !remotesMap.has(m[1])) {
            remotesMap.set(m[1], { name: m[1], url: m[2] });
          }
        }
      }

      const brRes = exec(`git -C "${repoRoot}" branch --list`, { mergeStderr: true });
      const branches = brRes.ok
        ? String(brRes.stdout || "")
            .split(/\r?\n/)
            .map((b) => b.replace(/^\*?\s*/, "").trim())
            .filter(Boolean)
        : [];

      return {
        initialized: true,
        repoRoot,
        branch: branchLine,
        branches,
        remotes: Array.from(remotesMap.values()),
        changes,
        clean: changes.length === 0
      };
    } catch (err) {
      return {
        initialized: false,
        repoRoot,
        branch: "",
        branches: [],
        remotes: [],
        changes: [],
        clean: true,
        error: String(err && err.message ? err.message : err)
      };
    }
  }

  /* Owner-only surfaces: remote providers, extensions, themes, SCM, media and
   * hotspot administration. A guest app answers 404 for all of them, so a guest
   * cannot read the owner's SSH config, ssh into docker, or manage the workspace. */
  if (!isOwner) {
    const OWNER_ONLY = ["/api/remote", "/api/scm", "/api/extensions", "/api/themes", "/api/media", "/api/browser", "/api/hotspot/status", "/api/hotspot/devices", "/api/hotspot/enable"];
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
      stack: "EVM (ExpressJS + VueJS + MochiBerry)",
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

  app.post("/api/terminal/exec", (req, res) => {
    const body = readJsonBody(req);
    if (typeof body.command !== "string") {
      res.status(400).json({ ok: false, output: "Command must be a string." });
      return;
    }
    const result = runTerminalCommand({
      command: body.command,
      shellMode: body.shellMode || "mbjs",
      cwd: body.cwd || defaultCwd()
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
        cwd: body.cwd || defaultCwd(),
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
        cwd: body.cwd || defaultCwd(),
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

  app.post("/api/browser/zoom", (req, res) => {
    const body = readJsonBody(req);
    res.json(triggerChromeZoom(body.action || "reset"));
  });

  app.get("/api/workspace", (_req, res) => {
    res.json(getWorkspace());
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

  app.delete("/api/workspace/files/:key", (req, res) => {
    const removed = deleteFile(req.params.key);
    if (!removed) {
      res.status(400).json({ error: "Cannot delete missing file." });
      return;
    }
    res.json({ ok: true });
  });

  app.post("/api/workspace/setup", (req, res) => {
    const body = readJsonBody(req);
    res.json(applySetup(body));
  });

  app.post("/api/workspace/project", (req, res) => {
    const body = readJsonBody(req);
    res.json(createProject(body));
  });

  app.post("/api/workspace/project/load", (req, res) => {
    const body = readJsonBody(req);
    const loaded = loadProject(body);
    if (!loaded) {
      res.status(404).json({ error: "Project not found." });
      return;
    }
    res.json(loaded);
  });

  app.post("/api/workspace/project/close", (_req, res) => {
    res.json(closeProject());
  });

  app.get("/api/workspace/browse-folders", (req, res) => {
    const rawPath = String(req.query?.path || (isOwner ? "E:/mochiide" : String(ctx.workspaceRoot || "")));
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
    try {
      const state = openFolderOnDisk({ folderPath });
      res.json({ ok: true, workspace: state });
    } catch (err) {
      res.status(400).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/workspace/clone", (req, res) => {
    const body = readJsonBody(req);
    const result = cloneGitRepo(body);
    if (!result) {
      res.status(400).json({ error: "A valid repository URL is required." });
      return;
    }
    res.json(result);
  });

  app.post("/api/workspace/recent", (req, res) => {
    const body = readJsonBody(req);
    res.json({ recentHistory: recordRecent(body.kind, body.name, body.projectName) });
  });

  app.get("/api/scm/status", (_req, res) => {
    res.json(readGitMetadata(getActiveGitRoot()));
  });

  app.post("/api/scm/init", (_req, res) => {
    try {
      const repoRoot = getActiveGitRoot();
      const out = exec(`git -C "${repoRoot}" init`, { mergeStderr: true });
      res.json({ ok: out.ok, repoRoot, output: String(out.stdout || "").trim() });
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
    const repoRoot = getActiveGitRoot();
    try {
      const addOut = exec(`git -C "${repoRoot}" add -A`, { mergeStderr: true });
      if (!addOut.ok) {
        res.status(500).json({ ok: false, error: String(addOut.stdout || "git add failed") });
        return;
      }
      const commitOut = exec(`git -C "${repoRoot}" commit -m "${safeMsg}"`, { mergeStderr: true });
      res.json({
        ok: commitOut.ok,
        repoRoot,
        output: String(commitOut.stdout || "").trim()
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/remote", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "add").toLowerCase();
    const remoteName = String(body.name || "origin").trim().replace(/[^A-Za-z0-9._-]/g, "");
    const remoteUrl = String(body.url || "").trim().replace(/["`$\\]/g, "");
    const repoRoot = getActiveGitRoot();
    if (!remoteName) {
      res.status(400).json({ ok: false, error: "Remote name is required." });
      return;
    }
    try {
      let cmd = "";
      if (action === "remove") {
        cmd = `git -C "${repoRoot}" remote remove "${remoteName}"`;
      } else if (action === "set-url") {
        if (!remoteUrl) {
          res.status(400).json({ ok: false, error: "Remote URL is required." });
          return;
        }
        cmd = `git -C "${repoRoot}" remote set-url "${remoteName}" "${remoteUrl}"`;
      } else {
        if (!remoteUrl) {
          res.status(400).json({ ok: false, error: "Remote URL is required." });
          return;
        }
        const check = exec(`git -C "${repoRoot}" remote get-url "${remoteName}"`, { mergeStderr: true });
        cmd = check.ok
          ? `git -C "${repoRoot}" remote set-url "${remoteName}" "${remoteUrl}"`
          : `git -C "${repoRoot}" remote add "${remoteName}" "${remoteUrl}"`;
      }
      const out = exec(cmd, { mergeStderr: true });
      res.json({
        ok: out.ok,
        output: String(out.stdout || "").trim() || `${action} ${remoteName}`,
        scm: readGitMetadata(repoRoot)
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  });

  app.post("/api/scm/sync", (req, res) => {
    const body = readJsonBody(req);
    const action = String(body.action || "fetch").toLowerCase();
    const remote = String(body.remote || "origin").trim().replace(/[^A-Za-z0-9._-]/g, "");
    const branch = String(body.branch || "").trim().replace(/[^A-Za-z0-9._/-]/g, "");
    const repoRoot = getActiveGitRoot();
    try {
      let cmd = `git -C "${repoRoot}" fetch --all --prune`;
      if (action === "pull") {
        cmd = branch ? `git -C "${repoRoot}" pull "${remote}" "${branch}"` : `git -C "${repoRoot}" pull`;
      } else if (action === "push") {
        cmd = branch ? `git -C "${repoRoot}" push -u "${remote}" "${branch}"` : `git -C "${repoRoot}" push`;
      }
      const out = exec(cmd, { mergeStderr: true });
      res.json({
        ok: out.ok,
        action,
        output: String(out.stdout || "").trim() || `${action} completed`,
        scm: readGitMetadata(repoRoot)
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
    const listed = listDirectoriesAt("E:/mochiide/ide/repos");
    const rootGit = readGitMetadata(getActiveGitRoot());
    res.json({
      ok: true,
      reposRoot: "E:/mochiide/ide/repos",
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
    const repos = listDirectoriesAt("E:/mochiide/ide/repos");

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

  app.get("/api/themes", (_req, res) => {
    try {
      res.json(listAllThemes());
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
      const searchRoot = isOwner ? "E:/mochiide" : String(ctx.workspaceRoot || "");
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
    const guestRoot = isOwner ? "" : String(ctx.workspaceRoot || "");
    const located = resolveWorkspaceMediaPath(rawPath, guestRoot);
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

  app.get("/api/media/list", (_req, res) => {
    try {
      res.json({ files: scanDiskMediaFiles() });
    } catch (err) {
      res.status(500).json({ files: [], error: String(err && err.message ? err.message : err) });
    }
  });

  app.get("/api/media/read", (req, res) => {
    const rawPath = String(req.query?.path || "");
    const located = resolveWorkspaceMediaPath(rawPath);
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

  app.use("/api", (req, res) => {
    console.warn(`[mbbide] Unmatched API route: ${req.method} ${req.path}`);
    res.status(404).json({
      error: `API endpoint not found (${req.method} ${req.path}) — restart server if newly updated.`
    });
  });

  console.log("[mbbide] API routes ready (/api/terminal/mbjs/*, /api/browser/zoom)");
}
