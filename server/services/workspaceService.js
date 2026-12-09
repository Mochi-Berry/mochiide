import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DEFAULT_SETUP = {
  execMode: "JIT Fast",
  targetOs: "UBerryNix",
  packages: ["berry:ui", "mochi:fs"]
};

export const PROJECTS_ROOT = normalizePath(
  process.env.MBBIDE_PROJECTS_ROOT || "E:/mochiide/projects"
);

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "build_manual",
  ".ide",
  ".rspack",
  "repos",
  "__pycache__",
  "target",
  ".cache"
]);

const MEDIA_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "aac",
  "m4a",
  "mp4",
  "webm",
  "mov",
  "mkv"
]);

const MAX_FILES = 400;
const MAX_DEPTH = 8;
const MAX_TEXT_BYTES = 512 * 1024;

const STARTER_KITS = {
  "Zero Template (Empty)": () => [],
  "Vue + Crystallium UI": (projectName, setup) => [
    {
      path: "src/main.js",
      content: `// MochiBerry BundleIDE — Vue + Crystallium UI
import { createApp } from "berry:ui";
import App from "./App.vue";

createApp(App, {
  engine: "MochiBerry (mbjs)",
  renderer: "Crystallium BCF",
  project: "${projectName}"
}).mount("#root");
`
    },
    {
      path: "src/App.vue",
      content: `<template>
  <div class="pastel-card">
    <h1>Hello from Mochi Berry &amp; Mochi Chan!</h1>
    <p>Vue.js UI running directly on Crystallium BCF.</p>
  </div>
</template>

<script setup>
const project = "${projectName}";
</script>
`
    },
    {
      path: "native/bcf.c",
      content: `/* Modular native bridge for Crystallium + MochiBerry */
#include <stdint.h>

int bcf_present_frame(uint32_t width, uint32_t height) {
    return (width > 0 && height > 0) ? 0 : -1;
}
`
    },
    {
      path: "berry.json",
      content: JSON.stringify(
        {
          name: projectName,
          entry: "src/main.js",
          mode: setup.execMode,
          target: setup.targetOs,
          renderer: "crystallium-bcf",
          packages: setup.packages
        },
        null,
        2
      )
    }
  ],
  "Pure MBJS Script": (projectName, setup) => [
    {
      path: "src/main.js",
      content: `// Runnable directly on MochiBerry (mbjs.exe --std)
const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));

console.log("Hello from MochiBerry (mbjs)!");
console.log("Project:", "${projectName}");
console.log("Fibonacci(0..10):", Array.from({ length: 11 }, (_, i) => fib(i)).join(", "));
`
    },
    {
      path: "berry.json",
      content: JSON.stringify(
        {
          name: projectName,
          entry: "src/main.js",
          mode: setup.execMode,
          target: setup.targetOs,
          renderer: "headless-mbjs",
          packages: setup.packages
        },
        null,
        2
      )
    }
  ],
  "C99 + MBJS Hybrid": (projectName, setup) => [
    {
      path: "src/main.js",
      content: `// Hybrid MochiBerry + C99 native bridge entry
const hostInfo = {
  project: "${projectName}",
  abi: "MBJS_C99_BRIDGE",
  target: "${setup.targetOs}"
};

console.log("Initializing C99 hybrid host:", JSON.stringify(hostInfo));
`
    },
    {
      path: "native/bcf.c",
      content: `/* C99 host adapter for MochiBerry */
#include <stdint.h>

int mbjs_host_init(uint32_t flags) {
    return flags == 0 ? 0 : 1;
}
`
    },
    {
      path: "berry.json",
      content: JSON.stringify(
        {
          name: projectName,
          entry: "src/main.js",
          mode: setup.execMode,
          target: setup.targetOs,
          renderer: "crystallium-native",
          packages: setup.packages
        },
        null,
        2
      )
    }
  ]
};

function normalizePath(value) {
  return String(value || "")
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
}

function safeProjectName(value) {
  return String(value || "berry-app")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^-+|-+$/g, "") || "berry-app";
}

function inferMeta(relPath) {
  const base = String(relPath || "").split("/").pop() || "";
  const ext = base.includes(".") ? base.split(".").pop().toLowerCase() : "";
  const isMedia = MEDIA_EXT.has(ext);
  return {
    ext,
    isMedia,
    mediaKind: isMedia ? (["svg"].includes(ext) ? "vector" : ext === "mp3" || ext === "wav" || ext === "ogg" || ext === "flac" || ext === "aac" || ext === "m4a" ? "audio" : ext === "mp4" || ext === "webm" || ext === "mov" || ext === "mkv" ? "video" : "image") : null,
    lang: ext ? ext.toUpperCase() : "TEXT",
    badge: ext ? ext.slice(0, 4).toUpperCase() : "FILE"
  };
}

function statInfo(target) {
  try {
    const st = fs.statSync(target);
    return { exists: true, isDir: st.isDirectory(), size: st.size };
  } catch {
    return { exists: false, isDir: false, size: 0 };
  }
}

function recordSnapshot(description) {
  const nextId = (state.history[0]?.id || 0) + 1;
  state.history.unshift({
    id: nextId,
    title: `Snapshot #${nextId} — Just now`,
    description,
    createdAt: new Date().toISOString()
  });
  state.history = state.history.slice(0, 20);
}

function scanDiskTree(rootDir) {
  const cleanRoot = normalizePath(rootDir);
  const folders = [];
  const files = {};
  let fileCount = 0;

  function walk(absDir, relPrefix, depth) {
    if (depth > MAX_DEPTH || fileCount >= MAX_FILES) return;
    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (fileCount >= MAX_FILES) break;
      if (!entry.name || entry.name === "." || entry.name === "..") continue;
      const full = path.join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        folders.push(rel);
        walk(full, rel, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;

      const info = statInfo(full);
      const meta = inferMeta(rel);
      const key = normalizePath(rel);
      if (meta.isMedia) {
        files[key] = {
          path: rel,
          lang: meta.lang,
          badge: meta.badge,
          mediaKind: meta.mediaKind,
          sizeBytes: info.size,
          diskPath: normalizePath(full),
          diskMedia: true,
          content: ""
        };
      } else if (info.size > MAX_TEXT_BYTES) {
        files[key] = {
          path: rel,
          lang: meta.lang,
          badge: meta.badge,
          sizeBytes: info.size,
          diskPath: normalizePath(full),
          content: `// Large file (${info.size} bytes): ${rel}\n`
        };
      } else {
        let content = "";
        try {
          content = fs.readFileSync(full, "utf8");
        } catch {
          content = `// Binary or unreadable file (${info.size} bytes): ${rel}\n`;
        }
        files[key] = {
          path: rel,
          lang: meta.lang,
          badge: meta.badge,
          diskPath: normalizePath(full),
          content
        };
      }
      fileCount += 1;
    }
  }

  walk(cleanRoot, "", 0);
  return { folders, files, fileCount };
}

function projectRootFor(relOrName) {
  return path.join(PROJECTS_ROOT, safeProjectName(relOrName));
}

function uniqueProjectDir(projectName) {
  const base = safeProjectName(projectName);
  let candidate = base;
  let counter = 2;
  while (statInfo(path.join(PROJECTS_ROOT, candidate)).exists) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function writeStarterFiles(rootDir, projectName, kitName, setup) {
  if (kitName === "Zero Template (Empty)") return;
  const factory = STARTER_KITS[kitName] || STARTER_KITS["Vue + Crystallium UI"];
  for (const file of factory(projectName, setup)) {
    const full = path.join(rootDir, file.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, file.content, "utf8");
  }
}

function addSavedProject(folderPath, name, starterKit) {
  const normalized = normalizePath(folderPath);
  const existing = state.savedProjects.findIndex(
    (item) => item.diskPath === normalized || item.name === name
  );
  const entry = {
    name,
    starterKit,
    source: normalized,
    diskPath: normalized,
    lastOpenedAt: new Date().toISOString()
  };
  if (existing >= 0) state.savedProjects[existing] = entry;
  else state.savedProjects.unshift(entry);
  state.savedProjects = state.savedProjects.slice(0, 20);
}

function openFolderInternal(folderPath, { starterKit = "Local Folder", silent = false } = {}) {
  const clean = normalizePath(folderPath);
  const info = statInfo(clean);
  if (!clean || clean.includes("..") || !info.exists || !info.isDir) {
    throw new Error(`Folder not found on disk: ${clean || "(empty path)"}`);
  }

  const { folders, files, fileCount } = scanDiskTree(clean);
  const dirName = clean.split("/").filter(Boolean).pop() || "workspace";
  state.projectName = dirName;
  state.projectSource = clean;
  state.diskWorkspaceRoot = clean;
  state.projectOpen = true;
  state.folders = folders;
  state.files = files;
  addSavedProject(clean, dirName, starterKit);
  if (!silent) {
    recordSnapshot(`Opened folder "${clean}" (${fileCount} file(s)).`);
  }
  return state;
}

let state = {
  projectName: "mochiberry-app",
  projectSource: "memory://starter",
  setup: { ...DEFAULT_SETUP, packages: [...DEFAULT_SETUP.packages] },
  files: {},
  folders: [],
  history: [],
  diskWorkspaceRoot: "",
  projectOpen: true,
  savedProjects: []
};

function seedMemoryWorkspace() {
  const factory = STARTER_KITS["Vue + Crystallium UI"];
  const files = {};
  for (const file of factory("mochiberry-app", state.setup)) {
    files[file.path] = {
      path: file.path,
      ...inferMeta(file.path),
      content: file.content
    };
  }
  state.files = files;
  state.folders = ["src", "native"];
}

function findBootstrapProject() {
  const preferred = ["berry-pastel-app", "mochiberry-app"];
  for (const name of preferred) {
    const full = path.join(PROJECTS_ROOT, name);
    if (statInfo(full).isDir) return full;
  }
  try {
    const entries = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name.toLowerCase())) continue;
      const full = path.join(PROJECTS_ROOT, entry.name);
      if (statInfo(path.join(full, "berry.json")).exists) return full;
    }
  } catch {
    return "";
  }
  return "";
}

function bootstrap() {
  seedMemoryWorkspace();
  recordSnapshot("Initialized workspace service.");
  try {
    const target = findBootstrapProject();
    if (target) openFolderInternal(target, { silent: true });
  } catch {
    /* keep the in-memory starter */
  }
}

bootstrap();

export function getWorkspace() {
  return state;
}

export function updateFile(key, content) {
  const file = state.files[key];
  if (!file) return null;
  file.content = String(content ?? "");
  if (file.diskPath) {
    try {
      fs.writeFileSync(file.diskPath, file.content, "utf8");
    } catch {
      return null;
    }
  }
  return file;
}

export function createFile(rawPath) {
  const rel = normalizePath(rawPath).replace(/^\/+/, "");
  if (!rel || rel.includes("..")) return null;
  const key = rel;
  const meta = inferMeta(rel);

  if (state.diskWorkspaceRoot) {
    const full = path.join(state.diskWorkspaceRoot, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (!fs.existsSync(full)) {
      fs.writeFileSync(full, `// New file: ${rel}\n`, "utf8");
    }
    const refreshed = openFolderInternal(state.diskWorkspaceRoot, { silent: true });
    recordSnapshot(`Created file ${rel}.`);
    return { key, file: refreshed.files[key] || null };
  }

  const file = {
    path: rel,
    lang: meta.lang,
    badge: meta.badge,
    content: `// New file: ${rel}\n`
  };
  state.files[key] = file;
  recordSnapshot(`Created file ${rel}.`);
  return { key, file };
}

export function createFolder(rawPath) {
  const rel = normalizePath(rawPath).replace(/^\/+/, "");
  if (!rel || rel.includes("..")) return null;
  if (state.diskWorkspaceRoot) {
    fs.mkdirSync(path.join(state.diskWorkspaceRoot, rel), { recursive: true });
    openFolderInternal(state.diskWorkspaceRoot, { silent: true });
  } else if (!state.folders.includes(rel)) {
    state.folders.push(rel);
    state.folders.sort();
  }
  recordSnapshot(`Created folder ${rel}.`);
  return { ok: true, path: rel };
}

export function renamePath({ key, newPath } = {}) {
  const rel = normalizePath(newPath).replace(/^\/+/, "");
  if (!rel || rel.includes("..")) return null;
  if (!state.diskWorkspaceRoot) return null;

  const file = state.files[key];
  const oldAbs = file?.diskPath || path.join(state.diskWorkspaceRoot, key);
  const newAbs = path.join(state.diskWorkspaceRoot, rel);
  if (!statInfo(oldAbs).exists) return null;
  fs.mkdirSync(path.dirname(newAbs), { recursive: true });
  fs.renameSync(oldAbs, newAbs);
  openFolderInternal(state.diskWorkspaceRoot, { silent: true });
  recordSnapshot(`Renamed ${key} → ${rel}.`);
  return { ok: true, key: rel };
}

export function deleteFile(key) {
  const file = state.files[key];
  const folder = state.folders.includes(key);
  if (!file && !folder) return false;
  if (state.diskWorkspaceRoot) {
    const target = file?.diskPath || path.join(state.diskWorkspaceRoot, key);
    const info = statInfo(target);
    if (!info.exists) return false;
    if (info.isDir) fs.rmSync(target, { recursive: true, force: true });
    else fs.unlinkSync(target);
    openFolderInternal(state.diskWorkspaceRoot, { silent: true });
  } else if (file) {
    delete state.files[key];
  } else {
    state.folders = state.folders.filter((item) => item !== key && !item.startsWith(`${key}/`));
  }
  recordSnapshot(`Removed ${key}.`);
  return true;
}

export function applySetup(setupInput) {
  state.setup = {
    execMode: setupInput.execMode || "JIT Fast",
    targetOs: setupInput.targetOs || "UBerryNix",
    packages: Array.isArray(setupInput.packages) ? [...setupInput.packages] : []
  };

  const berry = state.files["berry.json"];
  if (berry) {
    const next = JSON.stringify(
      {
        name: state.projectName,
        entry: "src/main.js",
        mode: state.setup.execMode,
        target: state.setup.targetOs,
        renderer: "crystallium-bcf",
        packages: state.setup.packages
      },
      null,
      2
    );
    updateFile("berry.json", next);
  }
  recordSnapshot(`Updated Mochi Setup (${state.setup.execMode} · ${state.setup.targetOs}).`);
  return state;
}

export function createProject({ projectName, starterKit, initGit = true } = {}) {
  const requested = String(projectName || "berry-pastel-app").trim() || "berry-pastel-app";
  const folderName = uniqueProjectDir(requested);
  const root = path.join(PROJECTS_ROOT, folderName);
  fs.mkdirSync(root, { recursive: true });
  writeStarterFiles(root, folderName, starterKit, state.setup);
  if (initGit) {
    try {
      execFileSync("git", ["-C", root, "init", "-b", "main"], { stdio: "ignore" });
    } catch {
      try {
        execFileSync("git", ["-C", root, "init"], { stdio: "ignore" });
      } catch {
        /* git optional */
      }
    }
  }
  openFolderInternal(root, { starterKit: starterKit || "Zero Template (Empty)", silent: true });
  recordSnapshot(`Created project "${folderName}" (${starterKit || "Zero Template (Empty)"}).`);
  return state;
}

export function loadProject({ projectName } = {}) {
  const saved =
    state.savedProjects.find((item) => item.name === projectName) || state.savedProjects[0];
  if (saved?.diskPath && statInfo(saved.diskPath).isDir) {
    return openFolderInternal(saved.diskPath, { starterKit: saved.starterKit, silent: true });
  }
  const candidate = path.join(PROJECTS_ROOT, safeProjectName(projectName));
  if (statInfo(candidate).isDir) {
    return openFolderInternal(candidate, { silent: true });
  }
  return null;
}

export function openFolder(folderPath) {
  return openFolderInternal(folderPath);
}

export function closeProject() {
  state.projectOpen = false;
  recordSnapshot(`Returned to launcher from "${state.projectName}".`);
  return state;
}

export function listDirectories(rawDir = "") {
  const fallback = statInfo(PROJECTS_ROOT).isDir ? PROJECTS_ROOT : "";
  const clean = normalizePath(rawDir || fallback);
  const info = statInfo(clean);
  if (!clean || !info.exists || !info.isDir) {
    return { ok: false, path: clean, parent: "", dirs: [], hasGit: false };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(clean, { withFileTypes: true });
  } catch {
    entries = [];
  }

  const dirs = [];
  let hasGit = false;
  for (const entry of entries) {
    if (!entry.name || entry.name === "." || entry.name === "..") continue;
    if (entry.name === ".git") {
      hasGit = true;
      continue;
    }
    if (!entry.isDirectory()) continue;
    const full = path.join(clean, entry.name);
    dirs.push({
      name: entry.name,
      path: normalizePath(full),
      hasGit: statInfo(path.join(full, ".git")).exists,
      hasProject: statInfo(path.join(full, "berry.json")).exists
    });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));

  const slash = clean.lastIndexOf("/");
  const parent = slash > 0 && !/^[A-Za-z]:$/.test(clean) ? clean.slice(0, slash) : "";
  return { ok: true, path: clean, parent, dirs, hasGit };
}

export function readDiskFile(rawPath) {
  const clean = normalizePath(rawPath);
  if (!clean || !statInfo(clean).exists) return null;
  const root = state.diskWorkspaceRoot;
  if (root && !clean.startsWith(root)) return null;
  const info = statInfo(clean);
  if (info.size > MAX_TEXT_BYTES) return null;
  const meta = inferMeta(clean);
  return {
    ok: true,
    path: clean,
    lang: meta.lang,
    badge: meta.badge,
    mediaKind: meta.mediaKind,
    sizeBytes: info.size,
    content: meta.isMedia ? "" : fs.readFileSync(clean, "utf8")
  };
}

export { DEFAULT_SETUP };
