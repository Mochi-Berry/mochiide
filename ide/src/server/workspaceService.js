/*
 * workspaceService.js — per-context workspace store.
 *
 * createWorkspaceStore({ projectsRoot, ... }) returns an isolated store: its own
 * in-memory state, its own disk root, its own history. The owner context is the
 * module-level `workspaceStore` (projectsRoot ${WORKSPACE_ROOT}/projects); every
 * Hotspot guest gets its own store rooted inside its device directory, so no
 * two contexts can write into the same tree.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { IDE_ROOT, WORKSPACE_ROOT, IS_WINDOWS, envVar as pathsEnv } from "./paths.js";
import { ensureGitSafeDirectory } from "./gitSafe.js";
import * as sandbox from "./projectSandbox.js";

const FOLDER_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".ide",
  "dist",
  "build",
  "build_manual",
  "__pycache__",
  "target"
]);

const MEDIA_EXT_KIND = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  ico: "image",
  avif: "image",
  svg: "vector",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  m4a: "audio",
  mp4: "video",
  webm: "video",
  mov: "video",
  mkv: "video"
};

function statEntry(targetPath) {
  try {
    const st = os.stat(String(targetPath));
    const info = Array.isArray(st) && st[0] && Number(st[1] || 0) === 0 ? st[0] : (!Array.isArray(st) ? st : null);
    if (!info) return { exists: false, isDir: false, size: 0 };
    const isDir = (Number(info.mode || 0) & os.S_IFMT) === os.S_IFDIR;
    return { exists: true, isDir, size: Number(info.size || 0) };
  } catch {
    return { exists: false, isDir: false, size: 0 };
  }
}

export function listDirectoriesAt(rawDir = "") {
  const clean = normalizeAbsPath(rawDir) || WORKSPACE_ROOT;
  const st = statEntry(clean);
  if (!st.exists || !st.isDir) return { ok: false, path: clean, parent: "", dirs: [], hasGit: false };
  let entries = [];
  try {
    const res = os.readdir(clean);
    entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
  } catch {
    entries = [];
  }
  const dirs = [];
  let hasGit = false;
  for (const name of entries) {
    if (!name || name === "." || name === "..") continue;
    if (name === ".git") {
      hasGit = true;
      continue;
    }
    const full = `${clean}/${name}`;
    const childStat = statEntry(full);
    if (childStat.exists && childStat.isDir) {
      const childGit = statEntry(`${full}/.git`).exists;
      dirs.push({ name, path: full, hasGit: childGit });
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  const slashIdx = clean.lastIndexOf("/");
  const parent = slashIdx > 0 && !/^[A-Za-z]:$/.test(clean) ? clean.slice(0, slashIdx) : "";
  return { ok: true, path: clean, parent, hasGit, dirs };
}

/* MBBIDE_PROJECTS_ROOT: where projects live (the Android app points it at shared storage). */
export const OWNER_PROJECTS_ROOT = pathsEnv("MBBIDE_PROJECTS_ROOT", `${WORKSPACE_ROOT}/projects`).replace(/\\/g, "/");
const BASE64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function normalizeCleanPath(p) {
  return String(p || "")
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/* Absolute paths: like normalizeCleanPath but a leading "/" is kept. On Linux / Android
 * "/opt/mochi-ide/repos/x" must not become "opt/mochi-ide/repos/x" (relative to the server's
 * cwd): that left a cloned or opened folder's Explorer empty and made mkdirp create stray
 * folders under the IDE directory. Windows drive paths (E:/...) are unchanged. */
function normalizeAbsPath(p) {
  const raw = String(p || "").replace(/\\+/g, "/").replace(/\/+/g, "/");
  const clean = raw.replace(/^\/+|\/+$/g, "");
  return raw.startsWith("/") ? `/${clean}` : clean;
}

function mkdirp(dirPath) {
  const clean = normalizeAbsPath(dirPath);
  if (!clean || clean === "/") return;
  try {
    const st = os.stat(clean);
    if (Array.isArray(st) && st[0] !== null && Number(st[1] || 0) === 0) return;
  } catch {
    /* create */
  }
  const idx = clean.lastIndexOf("/");
  if (idx > 0 && !/^[A-Za-z]:$/.test(clean.slice(0, idx))) {
    mkdirp(clean.slice(0, idx));
  }
  try {
    os.mkdir(clean, 0o755);
  } catch {
    /* already exists */
  }
}

function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = BASE64_ALPHA.indexOf(clean[i]);
    const c2 = BASE64_ALPHA.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === "=" ? -1 : BASE64_ALPHA.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === "=" ? -1 : BASE64_ALPHA.indexOf(clean[i + 3]);
    if (c1 < 0 || c2 < 0) continue;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
  }
  return new Uint8Array(out);
}

/* mbjs std file write requires a plain ArrayBuffer, not a Uint8Array. */
function arrayBufferOf(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) return view.buffer;
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

function ensureFolderAncestors(folderList, rawFolderPath) {
  const clean = normalizeCleanPath(rawFolderPath);
  if (!clean) return;
  const parts = clean.split("/").filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    if (!folderList.includes(acc)) folderList.push(acc);
  }
}

function safeProjectDirName(name) {
  return String(name || "workspace").replace(/[^A-Za-z0-9._-]/g, "_") || "workspace";
}

const DEFAULT_SETUP = {
  execMode: "JIT Fast",
  targetOs: "UBerryNix",
  packages: ["berry:ui", "mochi:fs"]
};

/* ---------- HVM / SHVM template sources (shared with ide/templates) ---------- */

function hvmRspackConfig(projectName) {
  return `/*
 * rspack.config.js — HRVM (Rspack + Vue 3) · ${projectName}
 *
 * Emits plain ESM that mbjs-host loads without a bundler runtime:
 *   dist/main.js  +  dist/style.css
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rspack } from "@rspack/core";
import vueLoader from "rspack-vue-loader";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VueLoaderPlugin = vueLoader.VueLoaderPlugin || vueLoader.default?.VueLoaderPlugin;

/** @type {import('@rspack/core').Configuration} */
export default {
  entry: { main: "./src/main.js" },
  context: __dirname,
  output: {
    path: path.resolve(__dirname, "dist"),
    filename: "main.js",
    chunkFilename: "[name].js",
    module: true,
    clean: true
  },
  experiments: { css: true, outputModule: true },
  module: {
    rules: [
      { test: /\\.vue$/, loader: "rspack-vue-loader", options: { experimentalInlineMatchResource: true } },
      { test: /\\.css$/, type: "css" }
    ]
  },
  plugins: [new VueLoaderPlugin()],
  resolve: { extensions: [".js", ".vue", ".json"] },
  devServer: { host: "127.0.0.1", port: Number(process.env.HVM_DEV_PORT || 5174), hot: true },
  stats: "errors-warnings"
};
`;
}

function hvmPackageJson(projectName) {
  return JSON.stringify(
    {
      name: safeProjectDirName(projectName).toLowerCase(),
      version: "1.0.0",
      private: true,
      type: "module",
      description:
        "HRVM template — Vue 3 compiled with Rspack. Output is plain ESM (dist/main.js + dist/style.css) that mbjs-host can load.",
      scripts: {
        dev: "rspack serve --mode development",
        build: "rspack build --mode production"
      },
      dependencies: { vue: "^3.5.13" },
      devDependencies: {
        "@rspack/cli": "^2.3.6",
        "@rspack/core": "^2.3.6",
        "@rspack/dev-server": "^2.2.3",
        "@vue/compiler-sfc": "^3.5.13",
        "rspack-vue-loader": "^17.7.2"
      }
    },
    null,
    2
  );
}

const HVM_APP_VUE = `<template>
  <main class="hvm-card">
    <h1>MochiBerry HRVM</h1>
    <p>Vue 3 compiled by <strong>Rspack</strong> and served as plain ESM.</p>
    <button type="button" @click="count++">clicked {{ count }}×</button>
  </main>
</template>

<script setup>
import { ref } from "vue";

const count = ref(0);
</script>

<style>
.hvm-card {
  font-family: system-ui, sans-serif;
  padding: 2rem;
  border-radius: 14px;
  background: #ffeef6;
  color: #3a2b33;
}
.hvm-card button {
  border: 0;
  border-radius: 999px;
  padding: 0.5rem 1rem;
  background: #ff8fc0;
  color: #fff;
  cursor: pointer;
}
</style>
`;

const SHVM_MAIN_JS = `// SHVM — static bundle consumed by mbjs-host. No bundler runs in this project.
import { createApp } from "vue";
import App from "./App.vue";

createApp(App).mount("#app");
`;

function fileEntry(path, lang, badge, content) {
  return { path, lang, badge, content };
}

function normalizeGitRemoteUrl(rawUrl) {
  const clean = String(rawUrl || "").trim().replace(/["`$\\]/g, "");
  if (!clean) return "";
  // Support GitHub shorthand like "owner/repo"
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(clean) && !clean.startsWith("./") && !clean.startsWith("../")) {
    return clean.endsWith(".git") ? `https://github.com/${clean}` : `https://github.com/${clean}.git`;
  }
  return clean;
}

export const STARTER_KITS = {
  "Zero Template (Empty)": () => ({
    folders: [],
    files: {}
  }),

  "Vue + Crystallium UI": (projectName, setup) => ({
    folders: ["src", "native"],
    files: {
      "main.js": fileEntry(
        "src/main.js",
        "MBJS",
        "JS",
        `// MochiBerry BundleIDE — Zero-Terminal Workspace
import { createApp } from "berry:ui";
import App from "./App.vue";

const runtimeInfo = {
  engine: "MochiBerry (mbjs)",
  renderer: "Crystallium BCF",
  platforms: ["Android", "Linux", "Windows", "Apple", "UBerryNix"]
};

createApp(App, runtimeInfo).mount("#root");`
      ),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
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
      ),
      "ui.vue": fileEntry(
        "src/App.vue",
        "Vue",
        "VUE",
        `<template>
  <div class="pastel-card">
    <h1>Hello from Mochi Berry &amp; Mochi Chan!</h1>
    <p>Vue.js UI running directly on Crystallium BCF.</p>
  </div>
</template>`
      ),
      "bridge.c": fileEntry(
        "native/bcf.c",
        "C99",
        "C99",
        `/* Modular Native Bridge for Crystallium & MochiBerry */
#include <stdint.h>

int bcf_present_frame(uint32_t width, uint32_t height) {
    return (width > 0 && height > 0) ? 0 : -1;
}`
      )
    }
  }),

  "Pure MBJS Script": (projectName, setup) => ({
    folders: ["src"],
    files: {
      "main.js": fileEntry(
        "src/main.js",
        "MBJS",
        "JS",
        `// Runnable directly on MochiBerry (mbjs.exe --std)
const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));

console.log("Hello from MochiBerry (mbjs)!");
console.log("Project:", "${projectName}");
console.log("Fibonacci(0..10):", Array.from({ length: 11 }, (_, i) => fib(i)).join(", "));`
      ),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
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
      )
    }
  }),

  "C99 + MBJS Hybrid": (projectName, setup) => ({
    folders: ["src", "native"],
    files: {
      "main.js": fileEntry(
        "src/main.js",
        "MBJS",
        "JS",
        `// Hybrid MochiBerry + C99 Native Bridge Entry
const hostInfo = {
  project: "${projectName}",
  abi: "MBJS_C99_BRIDGE",
  target: "${setup.targetOs}"
};

console.log("Initializing C99 hybrid host:", JSON.stringify(hostInfo));`
      ),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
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
      ),
      "bridge.c": fileEntry(
        "native/bcf.c",
        "C99",
        "C99",
        `/* C99 Host Adapter for MochiBerry */
#include <stdint.h>

int mbjs_host_init(uint32_t flags) {
    return flags == 0 ? 0 : 1;
}`
      )
    }
  }),

  /* HVM — Vue 3 built by Rspack; output is plain ESM mbjs-host can load. */
  "HRVM (Rspack + Vue 3)": (projectName, setup) => ({
    folders: ["src", "dist"],
    files: {
      "main.js": fileEntry("src/main.js", "MBJS", "JS", `import { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n`),
      "ui.vue": fileEntry("src/App.vue", "Vue", "VUE", HVM_APP_VUE),
      "rspack.config.js": fileEntry("rspack.config.js", "JS", "BUILD", hvmRspackConfig(projectName)),
      "package.json": fileEntry("package.json", "JSON", "NPM", hvmPackageJson(projectName)),
      "index.html": fileEntry(
        "index.html",
        "HTML",
        "HTML",
        `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>${projectName} — HRVM</title>
    <link rel="stylesheet" href="./dist/main.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./dist/main.js"></script>
  </body>
</html>`
      ),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
          {
            name: projectName,
            entry: "dist/main.js",
            source: "src/main.js",
            mode: setup.execMode,
            target: setup.targetOs,
            renderer: "rspack-static",
            packages: setup.packages,
            hvm: {
              bundler: "rspack",
              config: "rspack.config.js",
              output: { format: "esm", js: "dist/main.js", css: "dist/main.css" },
              host: {
                mode: "mochiberry",
                note:
                  "Rspack runs on MochiBerry's Node layer (`node` = mbjs + mochi_modules/node; its Node-API core loads through mochinapi). Node.js is only a fallback where mochinapi is missing (Windows). mbjs-host consumes dist/."
              }
            }
          },
          null,
          2
        )
      ),
      "readme.md": fileEntry(
        "README.md",
        "MD",
        "MD",
        `# ${projectName} — HRVM (Rspack + Vue 3)\n\n\`\`\`sh\nnpm install\nnpm run build     # -> dist/main.js + dist/main.css\nnpm run dev       # rspack serve on 127.0.0.1:5174\n\`\`\`\n\nRspack runs on **Node** (its core is a Node-API native addon).\nmbjs-host loads the built \`dist/main.js\` — plain ESM, no bundler runtime.\n`
      )
    }
  }),

  /* SHVM — static subset: same Vue source, prebuilt bundle, no bundler. */
  "SHVM (static bundle)": (projectName, setup) => ({
    folders: ["src", "dist"],
    files: {
      "main.js": fileEntry("src/main.js", "MBJS", "JS", SHVM_MAIN_JS),
      "ui.vue": fileEntry("src/App.vue", "Vue", "VUE", HVM_APP_VUE),
      "bundle.js": fileEntry(
        "dist/main.js",
        "JS",
        "JS",
        `// SHVM placeholder bundle — replace with the Rspack output.\n// mbjs-host loads this file directly; nothing here needs a bundler at runtime.\nconsole.log("SHVM bundle for ${projectName} loaded");\n`
      ),
      "index.html": fileEntry(
        "index.html",
        "HTML",
        "HTML",
        `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>${projectName} — SHVM</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./dist/main.js"></script>
  </body>
</html>`
      ),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
          {
            name: projectName,
            entry: "dist/main.js",
            source: "src/main.js",
            mode: setup.execMode,
            target: setup.targetOs,
            renderer: "static-bundle",
            packages: setup.packages,
            hvm: { bundler: "none", note: "prebuilt bundle; no bundler runs in this project" }
          },
          null,
          2
        )
      )
    }
  })
};

/* ----------------------------- the store ----------------------------- */

export function createWorkspaceStore({
  projectsRoot = OWNER_PROJECTS_ROOT,
  projectName = "mochiberry-app",
  seedProjects = true,
  persist = true
} = {}) {
  const setup = {
    execMode: DEFAULT_SETUP.execMode,
    targetOs: DEFAULT_SETUP.targetOs,
    packages: [...DEFAULT_SETUP.packages]
  };

  const bundle = STARTER_KITS["Vue + Crystallium UI"](projectName, setup);

  const state = {
    projectOpen: true,
    projectName,
    projectSource: `local://${projectName}`,
    diskWorkspaceRoot: "",
    restoreWarning: "",
    setup,
    folders: [...bundle.folders],
    files: bundle.files,
    savedProjects: seedProjects
      ? [
          { name: projectName, starterKit: "Vue + Crystallium UI", source: `local://${projectName}`, lastOpenedAt: new Date().toISOString() },
          { name: "mbjs-bench-suite", starterKit: "Pure MBJS Script", source: "local://mbjs-bench-suite", lastOpenedAt: new Date(Date.now() - 3600_000).toISOString() },
          { name: "crystallium-native-bridge", starterKit: "C99 + MBJS Hybrid", source: "local://crystallium-native-bridge", lastOpenedAt: new Date(Date.now() - 86400_000).toISOString() }
        ]
      : [{ name: projectName, starterKit: "Vue + Crystallium UI", source: `local://${projectName}`, lastOpenedAt: new Date().toISOString() }],
    recentHistory: [],
    history: [
      { id: 3, title: "Snapshot #3 — Just now", description: "MochiBerry JIT + Crystallium BCF setup active." },
      { id: 2, title: "Snapshot #2 — 5 minutes ago", description: "Added Vue UI component in src/App.vue." },
      { id: 1, title: "Snapshot #1 — Project init", description: "Initialized berry.json workspace." }
    ]
  };

  const STATE_FILE =
    projectsRoot === OWNER_PROJECTS_ROOT
      ? `${IDE_ROOT}/.mbbide-workspace.json`
      : `${projectsRoot}/.mbbide-workspace.json`;

  function saveWorkspaceState() {
    try {
      const payload = {
        lastDiskWorkspaceRoot: state.diskWorkspaceRoot || "",
        lastProjectName: state.projectName,
        lastProjectOpen: state.projectOpen,
        savedProjects: state.savedProjects,
        recentHistory: state.recentHistory
      };
      mkdirp(STATE_FILE.slice(0, STATE_FILE.lastIndexOf("/")));
      const f = std.open(STATE_FILE, "w");
      if (f) {
        f.puts(JSON.stringify(payload));
        f.close();
      }
    } catch {
      /* persistence is best-effort */
    }
  }

  function readWorkspaceState() {
    try {
      const raw = std.loadFile(STATE_FILE);
      if (!raw) return null;
      const data = JSON.parse(String(raw));
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  }

  function recordSnapshot(description) {
    const nextId = (state.history[0]?.id || 0) + 1;
    state.history.unshift({ id: nextId, title: `Snapshot #${nextId} — Just now`, description });
    state.history = state.history.slice(0, 20);
  }

  function recordRecent(kind, name, targetProject = state.projectName) {
    if (!name) return state.recentHistory;
    const filtered = state.recentHistory.filter(
      (entry) => !(entry.kind === kind && entry.name === name && entry.projectName === targetProject)
    );
    const nextId = (state.recentHistory[0]?.id || 0) + 1;
    filtered.unshift({ id: nextId, kind, name, projectName: targetProject || "workspace", lastOpenedAt: new Date().toISOString() });
    state.recentHistory = filtered.slice(0, 15);
    return state.recentHistory;
  }

  function registerSavedProject(name, starterKit, source, diskPath = "", storage = "") {
    const entry = {
      name,
      starterKit: starterKit || "Vue + Crystallium UI",
      source: source || `local://${name}`,
      ...(diskPath ? { diskPath } : {}),
      ...(storage ? { storage } : {}),
      lastOpenedAt: new Date().toISOString()
    };
    const idx = state.savedProjects.findIndex((p) => p.name === name);
    if (idx >= 0) state.savedProjects[idx] = entry;
    else state.savedProjects.unshift(entry);
  }

  function makeUniqueKey(rawPath) {
    const base = rawPath.split("/").pop();
    if (!state.files[base]) return base;
    return rawPath.replace(/[\\/]/g, "__");
  }

  function inferMeta(filePath) {
    const base = filePath.split("/").pop();
    const ext = base.includes(".") ? base.split(".").pop().toUpperCase() : "TEXT";
    return { lang: ext || "TEXT", badge: ext.slice(0, 4) || "FILE" };
  }

  function projectRootFor(name) {
    if (state.diskWorkspaceRoot) return state.diskWorkspaceRoot;
    return `${projectsRoot}/${safeProjectDirName(name)}`;
  }

  function activeDiskRoot() {
    return state.diskWorkspaceRoot || `${projectsRoot}/${safeProjectDirName(state.projectName)}`;
  }

  function removeRecursive(absPath) {
    const clean = normalizeAbsPath(absPath);
    if (!clean || clean === "/") return;
    const st = statEntry(clean);
    if (!st.exists) return;
    if (st.isDir) {
      let entries = [];
      try {
        const res = os.readdir(clean);
        entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
      } catch {
        entries = [];
      }
      for (const name of entries) {
        if (!name || name === "." || name === "..") continue;
        removeRecursive(`${clean}/${name}`);
      }
    }
    try {
      const rc = os.remove(clean);
      // mbjs on Windows: remove() does not delete folders; rmdir does (the folder is empty by now)
      if (st.isDir && IS_WINDOWS && (rc < 0 || statEntry(clean).exists)) {
        exec(`cmd /c rmdir "${clean.replace(/\//g, "\\")}"`, { mergeStderr: true });
      }
    } catch {
      /* best effort */
    }
  }

  function inferFullMeta(filePath) {
    const clean = normalizeCleanPath(filePath);
    const base = clean.split("/").pop();
    const dot = base.lastIndexOf(".");
    const extLower = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    const extUpper = extLower ? extLower.toUpperCase() : "TEXT";
    return {
      lang: extUpper,
      badge: extUpper.slice(0, 5) || "FILE",
      mediaKind: MEDIA_EXT_KIND[extLower] || null
    };
  }

  /*
   * Explorer tree of a disk folder. No practical limit (VS Code shows the whole tree): only the
   * first `eagerFiles` small text files carry their content; every other file is listed with
   * lazyContent and its text is fetched when opened (/api/workspace/read-disk-file), so a big
   * repository opens quickly. node_modules / .git etc. stay skipped (FOLDER_SKIP_DIRS).
   */
  function loadDiskTreeIntoState(dirPath, { maxFiles = 50000, maxDepth = 64, eagerFiles = 250, eagerBytes = 256 * 1024 } = {}) {
    const cleanRoot = normalizeAbsPath(dirPath);
    const loadedFolders = [];
    const loadedFiles = {};
    let fileCount = 0;

    function walk(absDir, relPrefix, depth) {
      if (depth > maxDepth || fileCount >= maxFiles) return;
      let entries = [];
      try {
        const res = os.readdir(absDir);
        entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
      } catch {
        entries = [];
      }
      entries.sort((a, b) => String(a).localeCompare(String(b)));
      for (const name of entries) {
        if (fileCount >= maxFiles) break;
        if (!name || name === "." || name === "..") continue;
        const full = `${absDir}/${name}`;
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        const st = statEntry(full);
        if (!st.exists) continue;
        if (st.isDir) {
          if (FOLDER_SKIP_DIRS.has(name.toLowerCase())) continue;
          if (!loadedFolders.includes(rel)) loadedFolders.push(rel);
          walk(full, rel, depth + 1);
          continue;
        }
        const meta = inferFullMeta(rel);
        const key = loadedFiles[name] ? rel.replace(/[\\/]/g, "__") : name;
        if (meta.mediaKind) {
          loadedFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            mediaKind: meta.mediaKind,
            sizeBytes: st.size,
            diskPath: full,
            diskMedia: true,
            mediaUrl: "",
            content: ""
          };
        } else if (fileCount >= eagerFiles || st.size > eagerBytes) {
          loadedFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            diskPath: full,
            sizeBytes: st.size,
            lazyContent: true,
            content: ""
          };
        } else {
          let text = "";
          try {
            text = String(std.loadFile(full) ?? "");
          } catch {
            text = `// Binary or unreadable file (${st.size} bytes): ${rel}\n`;
          }
          loadedFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            diskPath: full,
            content: text
          };
        }
        fileCount += 1;
      }
    }

    walk(cleanRoot, "", 0);
    return { folders: loadedFolders, files: loadedFiles, fileCount };
  }

  function persistFile(targetProject, relPath, { base64 = "", textContent = "", isBinary = false } = {}) {
    if (!persist) return "";
    const cleanRel = normalizeCleanPath(relPath);
    if (!cleanRel || cleanRel.includes("..")) return "";
    const fullPath = `${projectRootFor(targetProject)}/${cleanRel}`;
    mkdirp(fullPath.slice(0, fullPath.lastIndexOf("/")));
    if (isBinary && base64) {
      const bytes = base64ToBytes(base64);
      const f = std.open(fullPath, "wb");
      if (f) {
        f.write(arrayBufferOf(bytes), 0, bytes.length);
        f.close();
      }
    } else {
      const f = std.open(fullPath, "w");
      if (f) {
        f.puts(String(textContent ?? ""));
        f.close();
      }
    }
    return fullPath;
  }

  function persistBundle(name, kit) {
    for (const folder of kit.folders || []) {
      mkdirp(`${projectRootFor(name)}/${folder}`);
    }
    for (const file of Object.values(kit.files || {})) {
      persistFile(name, file.path, { textContent: file.content || "" });
    }
  }

  function getWorkspace() {
    return state;
  }

  function updateFile(key, content) {
    if (!state.files[key]) return null;
    state.files[key].content = content;
    persistFile(state.projectName, state.files[key].path, { textContent: content });
    return state.files[key];
  }

  function createFile(rawPath) {
    const cleanPath = normalizeCleanPath(rawPath);
    if (!cleanPath) return null;
    const key = makeUniqueKey(cleanPath);
    const { lang, badge } = inferMeta(cleanPath);
    if (cleanPath.includes("/")) {
      const folder = cleanPath.slice(0, cleanPath.lastIndexOf("/"));
      ensureFolderAncestors(state.folders, folder);
      recordRecent("folder", folder);
    }
    const content = `// New file: ${cleanPath}\n`;
    const diskPath = persistFile(state.projectName, cleanPath, { textContent: content, isBinary: false });
    const fileRecord = { path: cleanPath, lang, badge, diskPath, content };
    state.projectOpen = true;
    state.files[key] = fileRecord;
    recordSnapshot(`Created file ${cleanPath}.`);
    recordRecent("file", cleanPath);
    return { key, file: fileRecord, folders: state.folders };
  }

  function createFolder(rawFolder) {
    const cleanFolder = normalizeCleanPath(rawFolder);
    if (!cleanFolder) return null;
    ensureFolderAncestors(state.folders, cleanFolder);
    mkdirp(`${projectRootFor(state.projectName)}/${cleanFolder}`);
    state.projectOpen = true;
    recordSnapshot(`Created folder ${cleanFolder}/.`);
    recordRecent("folder", cleanFolder);
    return { folder: cleanFolder, folders: state.folders };
  }

  function dropFilesToStorage({ projectName: targetProject, targetFolder = "", files = [] } = {}) {
    const cleanTargetFolder = normalizeCleanPath(targetFolder);
    const activeProj = targetProject || state.projectName || projectName;
    const addedKeys = [];
    if (cleanTargetFolder) ensureFolderAncestors(state.folders, cleanTargetFolder);
    for (const item of Array.isArray(files) ? files : []) {
      const cleanRelItem = normalizeCleanPath(item.relativePath || item.name);
      if (!cleanRelItem || cleanRelItem.includes("..")) continue;
      const relPath = cleanTargetFolder ? `${cleanTargetFolder}/${cleanRelItem}` : cleanRelItem;
      if (relPath.includes("/")) ensureFolderAncestors(state.folders, relPath.slice(0, relPath.lastIndexOf("/")));
      const existingEntry = Object.entries(state.files).find(
        ([_k, f]) => String(f.path || "").toLowerCase() === relPath.toLowerCase()
      );
      const key = existingEntry ? existingEntry[0] : makeUniqueKey(relPath);
      const { lang, badge } = inferMeta(relPath);
      const diskPath = persistFile(activeProj, relPath, {
        base64: item.base64 || "",
        textContent: item.textContent || "",
        isBinary: Boolean(item.isBinary)
      });
      state.files[key] = {
        path: relPath,
        lang,
        badge,
        diskPath,
        ...(item.mediaKind ? { mediaKind: item.mediaKind } : {}),
        ...(item.mime ? { mime: item.mime } : {}),
        ...(item.sizeBytes ? { sizeBytes: item.sizeBytes } : {}),
        ...(item.dataUrl ? { mediaUrl: item.dataUrl } : {}),
        content: String(item.textContent || "")
      };
      addedKeys.push(key);
    }
    state.projectOpen = true;
    if (addedKeys.length) recordSnapshot(`Added ${addedKeys.length} dropped file(s) to ${cleanTargetFolder || "project root"}.`);
    return {
      ok: true,
      addedKeys,
      projectDiskRoot: projectRootFor(activeProj),
      folders: state.folders,
      files: state.files
    };
  }

  function renameFile(key, newPath) {
    const existing = state.files[key];
    const cleanPath = String(newPath || "").trim().replace(/^\/+/, "");
    if (!existing || !cleanPath || cleanPath.includes("..")) return null;
    const oldPath = existing.path;
    const { lang, badge } = inferMeta(cleanPath);

    const root = activeDiskRoot();
    const oldFull = existing.diskPath || `${root}/${normalizeCleanPath(oldPath)}`;
    const newFull = `${root}/${cleanPath}`;
    const st = statEntry(oldFull);
    if (st.exists) {
      try {
        mkdirp(newFull.slice(0, newFull.lastIndexOf("/")));
        if (os.rename(oldFull, newFull) === 0) {
          /* moved on disk as-is (binary-safe) */
          if (st.isDir) loadDiskTreeIntoState(root);
        } else if (st.isDir) {
          /* directory disk-move is best-effort: rescan after in-memory rename */
          loadDiskTreeIntoState(root);
        } else {
          const text = String(std.loadFile(oldFull) ?? "");
          os.remove(oldFull);
          const f = std.open(newFull, "w");
          if (f) {
            f.puts(text);
            f.close();
          }
        }
      } catch {
        /* disk rename is best-effort; in-memory rename still proceeds */
      }
    }

    existing.path = cleanPath;
    existing.lang = lang;
    existing.badge = badge;
    existing.diskPath = newFull;
    if (cleanPath.includes("/")) {
      const folder = cleanPath.slice(0, cleanPath.lastIndexOf("/"));
      if (folder && !state.folders.includes(folder)) state.folders.push(folder);
    }
    recordSnapshot(`Renamed ${oldPath} to ${cleanPath}.`);
    recordRecent("file", cleanPath);
    return { key, file: existing };
  }

  /* Explorer drag & drop (VS Code "move"): move a file or folder on disk, then rescan the tree */
  function movePath(fromPath, toFolder) {
    const from = normalizeCleanPath(fromPath);
    const folder = normalizeCleanPath(toFolder || "");
    if (!from || from.includes("..") || folder.includes("..")) return { ok: false, error: "invalid path" };
    const name = from.split("/").pop();
    const to = folder ? folder + "/" + name : name;
    if (to === from) return { ok: true, path: to, unchanged: true };
    if ((folder + "/").startsWith(from + "/")) return { ok: false, error: "cannot move a folder into itself" };
    const root = activeDiskRoot();
    const oldFull = root + "/" + from;
    const newFull = root + "/" + to;
    if (!statEntry(oldFull).exists) return { ok: false, error: "source not found" };
    if (statEntry(newFull).exists) return { ok: false, error: "a file or folder named " + name + " already exists there" };
    if (folder) mkdirp(root + "/" + folder);
    if (os.rename(oldFull, newFull) !== 0) return { ok: false, error: "move failed" };
    loadDiskTreeIntoState(root);
    recordSnapshot("Moved " + from + " to " + to + ".");
    return { ok: true, path: to };
  }

  /* Explorer copy / paste (VS Code): byte-for-byte (binary-safe), folders recursively; a name
   * that is taken becomes "name copy.ext", "name copy 2.ext", … like VS Code */
  function copyFileBytes(src, dst) {
    const f = std.open(src, "rb");
    if (!f) return false;
    try {
      f.seek(0, std.SEEK_END);
      const size = Number(f.tell());
      f.seek(0, std.SEEK_SET);
      const ab = new ArrayBuffer(size);
      if (size > 0) f.read(ab, 0, size);
      const o = std.open(dst, "wb");
      if (!o) return false;
      try {
        if (size > 0) o.write(ab, 0, size);
      } finally {
        o.close();
      }
      return true;
    } finally {
      f.close();
    }
  }
  function copyRecursive(src, dst) {
    const st = statEntry(src);
    if (!st.exists) return false;
    if (!st.isDir) return copyFileBytes(src, dst);
    mkdirp(dst);
    let entries = [];
    try {
      const res = os.readdir(src);
      entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
    } catch {
      entries = [];
    }
    let ok = true;
    for (const name of entries) {
      if (!name || name === "." || name === "..") continue;
      if (!copyRecursive(`${src}/${name}`, `${dst}/${name}`)) ok = false;
    }
    return ok;
  }
  function freeCopyName(folderFull, name) {
    if (!statEntry(`${folderFull}/${name}`).exists) return name;
    const dot = name.lastIndexOf(".");
    const hasExt = dot > 0;
    const base = hasExt ? name.slice(0, dot) : name;
    const ext = hasExt ? name.slice(dot) : "";
    for (let n = 1; n < 1000; n += 1) {
      const candidate = `${base} copy${n > 1 ? " " + n : ""}${ext}`;
      if (!statEntry(`${folderFull}/${candidate}`).exists) return candidate;
    }
    return `${base} copy ${Date.now()}${ext}`;
  }
  function copyPath(fromPath, toFolder) {
    const from = normalizeCleanPath(fromPath);
    const folder = normalizeCleanPath(toFolder || "");
    if (!from || from.includes("..") || folder.includes("..")) return { ok: false, error: "invalid path" };
    if ((folder + "/").startsWith(from + "/")) return { ok: false, error: "cannot copy a folder into itself" };
    const root = activeDiskRoot();
    const srcFull = root + "/" + from;
    if (!statEntry(srcFull).exists) return { ok: false, error: "source not found" };
    const folderFull = folder ? root + "/" + folder : root;
    mkdirp(folderFull);
    const name = freeCopyName(folderFull, from.split("/").pop());
    const to = folder ? folder + "/" + name : name;
    if (!copyRecursive(srcFull, root + "/" + to)) return { ok: false, error: "copy failed", path: to };
    loadDiskTreeIntoState(root);
    recordSnapshot("Copied " + from + " to " + to + ".");
    return { ok: true, path: to };
  }

  /* Explorer inline rename (F2) of a file or a folder, in place */
  function renamePath(fromPath, newName) {
    const from = normalizeCleanPath(fromPath);
    const name = String(newName || "").trim();
    if (!from || from.includes("..") || !name || /[\\/<>:"|?*]/.test(name) || name === "." || name === "..") {
      return { ok: false, error: "invalid name" };
    }
    const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const to = parent ? parent + "/" + name : name;
    if (to === from) return { ok: true, path: to, unchanged: true };
    const root = activeDiskRoot();
    const oldFull = root + "/" + from;
    const newFull = root + "/" + to;
    if (!statEntry(oldFull).exists) return { ok: false, error: "source not found" };
    // a case-only rename (readme.md -> README.md) is the same entry on Windows: allowed
    if (statEntry(newFull).exists && to.toLowerCase() !== from.toLowerCase()) {
      return { ok: false, error: "a file or folder named " + name + " already exists there" };
    }
    if (os.rename(oldFull, newFull) !== 0) return { ok: false, error: "rename failed" };
    loadDiskTreeIntoState(root);
    recordSnapshot("Renamed " + from + " to " + to + ".");
    return { ok: true, path: to };
  }

  function deleteFile(key) {
    if (!state.files[key]) return false;
    const removed = state.files[key];
    const root = activeDiskRoot();
    const full = removed.diskPath || `${root}/${normalizeCleanPath(removed.path)}`;
    if (statEntry(full).exists) {
      try {
        removeRecursive(full);
      } catch {
        /* best effort */
      }
    }
    delete state.files[key];
    recordSnapshot(`Removed file ${removed.path}.`);
    return true;
  }

  function deletePathOnDisk(rawPath) {
    const rel = normalizeCleanPath(rawPath);
    if (!rel || rel.includes("..")) return null;
    const root = activeDiskRoot();
    const full = `${root}/${rel}`;
    const st = statEntry(full);
    if (!st.exists) return null;

    removeRecursive(full);

    const prefix = `${rel}/`;
    for (const [key, f] of Object.entries({ ...state.files })) {
      const fPath = normalizeCleanPath(f.path);
      if (fPath === rel || fPath.startsWith(prefix)) {
        delete state.files[key];
      }
    }
    state.folders = state.folders.filter(
      (folder) => normalizeCleanPath(folder) !== rel && !normalizeCleanPath(folder).startsWith(prefix)
    );
    recordSnapshot(`Deleted ${st.isDir ? "folder" : "file"} ${rel}.`);
    return { ok: true, deletedPath: rel, workspace: state };
  }

  /* Mochi Setup: the choices are written to the project's berry.json on disk (other fields kept),
   * and, when asked, scripts/build.sh + scripts/build.cmd that run the same real commands. */
  const SETUP_MODES = {
    "JIT Fast": { flags: "--std", desc: "mbjs --std (module autodetect)" },
    "Interpreter": { flags: "--std --script", desc: "mbjs --std --script (classic script)" },
    "Bytecode .mbc": { flags: "--std", desc: "mbjsc -b -> build/<name>.mbc, then run" },
    "Native AOT": { flags: "", desc: "mbjs -c -> build/<name> standalone executable" }
  };
  function findEntry(existing) {
    const keys = Object.values(state.files || {}).map((f) => normalizeCleanPath(f.path));
    if (existing && keys.includes(normalizeCleanPath(existing))) return normalizeCleanPath(existing);
    for (const c of ["src/main.ts", "src/main.js", "src/index.ts", "src/index.js", "main.ts", "main.js", "index.ts", "index.js"]) {
      if (keys.includes(c)) return c;
    }
    return existing || "src/main.js";
  }
  function readBerryJson() {
    const entry = Object.entries(state.files || {}).find(([, f]) => normalizeCleanPath(f.path) === "berry.json");
    let text = entry ? String(entry[1].content || "") : "";
    if (!text && state.projectOpen) {
      try { text = std.loadFile(`${activeDiskRoot()}/berry.json`) || ""; } catch { text = ""; }
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { key: entry ? entry[0] : "", json, raw: text };
  }
  function buildScripts(berry) {
    const name = safeProjectDirName(berry.name || state.projectName || "app");
    const entry = berry.entry;
    const ts = /\.(m|c)?tsx?$/.test(entry) ? " --superset=typescript" : "";
    const mode = berry.mode;
    const sh = ["#!/bin/sh", "# Generated by Mochi Setup (berry.json: mode=" + mode + ", target=" + berry.target + ")", 'cd "$(dirname "$0")/.." || exit 1', 'MBJS="${MBJS:-mbjs}"', 'MBJSC="${MBJSC:-mbjsc}"', "mkdir -p build"];
    const cmd = ["@echo off", "rem Generated by Mochi Setup (berry.json: mode=" + mode + ", target=" + berry.target + ")", 'cd /d "%~dp0.."', 'if "%MBJS%"=="" set MBJS=mbjs.exe', 'if "%MBJSC%"=="" set MBJSC=mbjsc.exe', "if not exist build mkdir build"];
    if (mode === "Native AOT") {
      sh.push(`"$MBJS"${ts} -c "${entry}" -o "build/${name}" && "./build/${name}" "$@"`);
      cmd.push(`"%MBJS%"${ts} -c "${entry}" -o "build\\${name}.exe" && "build\\${name}.exe" %*`);
    } else if (mode === "Bytecode .mbc") {
      sh.push(`"$MBJSC" -b -o "build/${name}.mbc" "${entry}" && "$MBJS" --std${ts} "${entry}" "$@"`);
      cmd.push(`"%MBJSC%" -b -o "build\\${name}.mbc" "${entry}" && "%MBJS%" --std${ts} "${entry}" %*`);
    } else {
      const flags = (SETUP_MODES[mode] || SETUP_MODES["JIT Fast"]).flags;
      sh.push(`exec "$MBJS" ${flags}${ts} "${entry}" "$@"`);
      cmd.push(`"%MBJS%" ${flags}${ts} "${entry}" %*`);
    }
    return { sh: sh.join("\n") + "\n", cmd: cmd.join("\r\n") + "\r\n" };
  }
  function upsertFile(relPath, content) {
    const clean = normalizeCleanPath(relPath);
    let key = Object.keys(state.files).find((k) => normalizeCleanPath(state.files[k].path) === clean);
    if (!key) {
      key = makeUniqueKey(clean);
      const { lang, badge } = inferMeta(clean);
      if (clean.includes("/")) ensureFolderAncestors(state.folders, clean.slice(0, clean.lastIndexOf("/")));
      state.files[key] = { path: clean, lang, badge, content };
    } else state.files[key].content = content;
    persistFile(state.projectName, clean, { textContent: content });
    return key;
  }
  function applySetup(setupInput) {
    state.setup = {
      execMode: SETUP_MODES[setupInput.execMode] ? setupInput.execMode : "JIT Fast",
      targetOs: setupInput.targetOs || "UBerryNix",
      packages: Array.isArray(setupInput.packages) ? setupInput.packages.map(String).slice(0, 64) : []
    };
    const written = [];
    if (state.projectOpen && setupInput.writeBerry !== false) {
      const current = readBerryJson();
      const berry = {
        ...(current.json && typeof current.json === "object" ? current.json : {}),
        name: (current.json && current.json.name) || state.projectName,
        entry: findEntry(current.json && current.json.entry),
        mode: state.setup.execMode,
        target: state.setup.targetOs,
        packages: state.setup.packages
      };
      if (!berry.renderer) berry.renderer = "headless-mbjs";
      if (setupInput.writeScripts) {
        berry.scripts = { ...(berry.scripts || {}), build: "sh scripts/build.sh", "build:win": "scripts\\build.cmd" };
      }
      upsertFile("berry.json", JSON.stringify(berry, null, 2) + "\n");
      written.push("berry.json");
      if (setupInput.writeScripts) {
        const sc = buildScripts(berry);
        upsertFile("scripts/build.sh", sc.sh);
        upsertFile("scripts/build.cmd", sc.cmd);
        written.push("scripts/build.sh", "scripts/build.cmd");
      }
    }
    recordSnapshot(`Updated Mochi Setup (${state.setup.execMode} · ${state.setup.targetOs}).`);
    saveWorkspaceState();
    return { ...state, setupWritten: written, setupRoot: state.projectOpen ? activeDiskRoot() : "" };
  }
  function getSetupInfo() {
    const current = readBerryJson();
    return {
      berry: current.json,
      berryRaw: current.json ? "" : current.raw.slice(0, 2000),
      entry: findEntry(current.json && current.json.entry),
      root: state.projectOpen ? activeDiskRoot() : "",
      projectOpen: Boolean(state.projectOpen),
      projectName: state.projectName,
      modes: SETUP_MODES
    };
  }

  function createProject({ projectName: rawName, starterKit, initGit = false, storage = "" }) {
    // Android: "internal" = app storage (full Linux), otherwise the shared /sdcard store
    const storeRoot = projectsRoot === OWNER_PROJECTS_ROOT && storage === "internal" && sandbox.INTERNAL_ROOT ? sandbox.INTERNAL_ROOT : projectsRoot;
    const safeName = String(rawName || "berry-pastel-app").trim() || "berry-pastel-app";
    const kitName = starterKit && STARTER_KITS[starterKit] ? starterKit : "Vue + Crystallium UI";
    // Never reuse an existing folder for "New Project": it used to inherit the
    // previous project's files (rspack.config.js, package.json, .git, ...).
    const baseDirName = safeProjectDirName(safeName);
    let folderName = baseDirName;
    let counter = 2;
    while (statEntry(`${storeRoot}/${folderName}`).exists) {
      folderName = `${baseDirName}-${counter}`;
      counter += 1;
    }
    const kit = STARTER_KITS[kitName](folderName, state.setup);
    const targetRoot = `${storeRoot}/${folderName}`;

    sandbox.withStoreOpen(targetRoot, () => mkdirp(targetRoot));
    if (kitName === "Zero Template (Empty)") {
      const existing = loadDiskTreeIntoState(targetRoot);
      state.folders = existing.folders;
      state.files = existing.files;
    } else {
      state.folders = [...kit.folders];
      state.files = kit.files;
    }

    state.projectOpen = true;
    state.projectName = folderName;
    state.projectSource = targetRoot;
    state.diskWorkspaceRoot = targetRoot;

    if (kitName !== "Zero Template (Empty)") {
      persistBundle(folderName, kit);
    }

    // Ensure the project has an isolated empty git repo (or stays isolated without inheriting parent .git)
    if (initGit && !statEntry(`${targetRoot}/.git`).exists) {
      try {
        let initOut = exec(`git -C "${targetRoot}" init -b main`, { mergeStderr: true });
        if (!initOut.ok) {
          exec(`git -C "${targetRoot}" init`, { mergeStderr: true });
        }
      } catch {
        /* git optional */
      }
    }

    registerSavedProject(folderName, kitName, targetRoot, targetRoot, sandbox.storageOf(targetRoot));
    recordSnapshot(`Created project "${folderName}" (${kitName}).`);
    recordRecent("project", folderName, folderName);
    saveWorkspaceState();
    return state;
  }

  function loadProject({ projectName: rawName }) {
    // exactly the project asked for (falling back to the first one opened a different project)
    const saved = state.savedProjects.find((p) => p.name === rawName);
    if (!saved) return null;
    if (saved.diskPath) {
      // a cloned repo / opened folder: its files are on disk. If the folder is gone say so,
      // instead of quietly showing starter-kit files under its name.
      if (statEntry(saved.diskPath).isDir) return openFolderOnDisk({ folderPath: saved.diskPath });
      const err = new Error(`The folder of "${saved.name}" is missing: ${saved.diskPath}`);
      err.code = "FOLDER_MISSING";
      throw err;
    }
    // a project made in the IDE keeps its files in <projects root>/<name>: open that folder
    const ownDir = `${projectsRoot}/${safeProjectDirName(saved.name)}`;
    if (statEntry(ownDir).isDir) {
      const opened = openFolderOnDisk({ folderPath: ownDir });
      state.projectName = saved.name;
      return opened;
    }
    const kitName = STARTER_KITS[saved.starterKit] ? saved.starterKit : "Vue + Crystallium UI";
    const kit = STARTER_KITS[kitName](saved.name, state.setup);
    state.projectOpen = true;
    state.projectName = saved.name;
    state.projectSource = saved.source;
    state.diskWorkspaceRoot = "";
    state.folders = [...kit.folders];
    state.files = kit.files;
    state.fromTemplate = kitName; // nothing on disk yet: these are the starter-kit files
    saved.lastOpenedAt = new Date().toISOString();
    recordSnapshot(`Loaded project "${saved.name}".`);
    recordRecent("project", saved.name, saved.name);
    return state;
  }

  function openFolderOnDisk({ folderPath } = {}) {
    const clean = normalizeAbsPath(folderPath);
    if (!clean || clean === "/" || clean.includes("..")) {
      throw new Error("A valid local folder path is required.");
    }
    const st = statEntry(clean);
    if (!st.exists || !st.isDir) {
      throw new Error(`Folder not found on disk: ${clean}`);
    }
    const { folders, files, fileCount } = loadDiskTreeIntoState(clean);
    const dirName = clean.split("/").filter(Boolean).pop() || "workspace";
    const hasGit = statEntry(`${clean}/.git`).exists;

    const existingIdx = state.savedProjects.findIndex((p) => p.name === dirName || p.diskPath === clean);
    state.projectOpen = true;
    state.projectName = dirName;
    state.projectSource = clean;
    state.diskWorkspaceRoot = clean;
    state.fromTemplate = "";
    state.folders = folders;
    state.files = files;

    const prev = existingIdx >= 0 ? state.savedProjects[existingIdx] : null;
    const entry = {
      name: dirName,
      starterKit: prev && prev.starterKit && prev.diskPath === clean ? prev.starterKit : (hasGit ? "Git Repository" : "Local Folder"),
      source: clean,
      diskPath: clean,
      ...(sandbox.storageOf(clean) ? { storage: sandbox.storageOf(clean) } : {}),
      lastOpenedAt: new Date().toISOString()
    };
    if (existingIdx >= 0) state.savedProjects[existingIdx] = entry;
    else state.savedProjects.unshift(entry);

    recordSnapshot(`Opened folder "${clean}" (${fileCount} file(s)).`);
    recordRecent("project", dirName, dirName);
    saveWorkspaceState();
    return state;
  }

  /** Workspace Manager: forget a project, and with deleteFiles remove its folder too */
  function removeProject({ name, deleteFiles = false } = {}) {
    const saved = state.savedProjects.find((p) => p.name === name);
    if (!saved) return { ok: false, error: `Project not found: ${name}` };
    const dir = saved.diskPath || `${projectsRoot}/${safeProjectDirName(saved.name)}`;
    const active = state.projectOpen && (state.diskWorkspaceRoot === dir || state.projectName === saved.name);
    if (deleteFiles) {
      const clean = normalizeAbsPath(dir);
      // only folders inside a project store, never "/" or a store itself
      const stores = [projectsRoot, sandbox.INTERNAL_ROOT].filter(Boolean).map((r) => r.replace(/\/+$/, ""));
      if (!stores.some((r) => clean.startsWith(r + "/") && clean.length > r.length + 1)) {
        return { ok: false, error: `Only projects inside the project folders can be deleted from disk: ${clean}` };
      }
      sandbox.withStoreOpen(clean, () => removeRecursive(clean));
    }
    state.savedProjects = state.savedProjects.filter((p) => p !== saved);
    state.recentHistory = state.recentHistory.filter((r) => r.projectName !== saved.name);
    if (active) {
      state.projectOpen = false;
      state.projectName = "";
      state.diskWorkspaceRoot = "";
      state.folders = [];
      state.files = {};
    }
    saveWorkspaceState();
    return { ok: true, closed: active, dir };
  }

  function getDiskWorkspaceRoot() {
    return state.diskWorkspaceRoot || (projectsRoot === OWNER_PROJECTS_ROOT ? WORKSPACE_ROOT : projectsRoot);
  }

  function closeProject() {
    state.projectOpen = false;
    recordSnapshot(`Returned to Main launcher from "${state.projectName}".`);
    saveWorkspaceState();
    return state;
  }

  function gitFailTail(out) {
    const text = String((out && (out.stderr || out.stdout)) || "").trim();
    return text.split(/\r?\n/).filter(Boolean).slice(-4).join("\n") || "Unknown git error";
  }

  /*
   * Clone like VS Code: a full clone (history, branches, push works), run asynchronously when
   * the caller passes execAsync (mbjsReplService.execBounded) so the server keeps answering
   * other requests during a long download; a failed clone leaves no half-written folder behind.
   */
  async function cloneGitRepo({ repoUrl, branch, targetDir: rawTargetDir, execAsync = null, timeoutMs = 110000 }) {
    const run = async (cmd) => {
      if (typeof execAsync === "function") {
        const r = await execAsync(cmd, { cwd: IS_WINDOWS ? "" : "/", timeoutMs });
        if (r) return { ok: r.ok, stdout: r.output || "", stderr: "", timedOut: r.timedOut };
      }
      return exec(cmd, { mergeStderr: true });
    };
    const cleanUrl = String(repoUrl || "").trim();
    if (!cleanUrl) return { ok: false, error: "Repository URL is required." };
    const safeUrl = normalizeGitRemoteUrl(cleanUrl);
    if (!safeUrl) return { ok: false, error: "Invalid repository URL." };
    const safeBranch = branch ? String(branch).replace(/[^A-Za-z0-9._/-]/g, "") : "";
    const repoName =
      safeUrl.replace(/\.git$/i, "").split(/[\\/]/).filter(Boolean).pop() || "cloned-berry-repo";
    const isOwnerStore = projectsRoot === OWNER_PROJECTS_ROOT;
    /* Optional parent folder for the clone (owner only; guests stay inside
     * their isolated projects root). */
    const customBase = isOwnerStore ? normalizeAbsPath(rawTargetDir || "") : "";
    if (customBase && (customBase.includes("..") || /["`$]/.test(customBase))) {
      return { ok: false, error: "Invalid target folder." };
    }
    const reposBase = customBase || (isOwnerStore ? `${IDE_ROOT}/repos` : projectsRoot);
    const targetDir = `${reposBase}/${safeProjectDirName(repoName)}`;
    // cmd.exe syntax only on Windows: on Linux / Android `sh` read "<nul" as a file named nul
    // ("cannot open nul: No such file") and `set "X=1"` sets nothing
    const envPrefix = IS_WINDOWS
      ? [
        'set "GIT_TERMINAL_PROMPT=0"',
        'set "GIT_SSH_COMMAND=ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15"',
        'set "GIT_HTTP_LOW_SPEED_LIMIT=1000"',
        'set "GIT_HTTP_LOW_SPEED_TIME=15"'
      ].join(" && ") + " && "
      : 'GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=15" ' +
        "GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=15 ";
    const stdinNul = IS_WINDOWS ? "<nul" : "</dev/null";

    let checkGit;
    try {
      checkGit = exec("git --version", { mergeStderr: true });
    } catch (err) {
      return { ok: false, error: `Git is unavailable: ${String(err && err.message ? err.message : err)}` };
    }
    if (!checkGit.ok) return { ok: false, error: "Git binary is not available on this system." };
    ensureGitSafeDirectory();

    try {
      mkdirp(reposBase);
      const alreadyExists = statEntry(`${targetDir}/.git`).exists;
      if (alreadyExists) {
        const pullRes = await run(`${envPrefix}git -C "${targetDir}" pull --ff-only ${stdinNul} 2>&1`);
        if (!pullRes.ok) return { ok: false, error: gitFailTail(pullRes) };
        return finalizeCloneWorkspace({ state, targetDir, repoName, cleanUrl, branch: safeBranch, cloneInfo: `Updated existing clone in ${targetDir}` });
      }

      const existedBefore = statEntry(targetDir).exists;
      const branchFlag = safeBranch ? `-b "${safeBranch}"` : "";
      const res = await run(`${envPrefix}git clone --no-progress ${branchFlag} "${safeUrl}" "${targetDir}" ${stdinNul} 2>&1`);
      if (!res.ok || !statEntry(`${targetDir}/.git`).exists) {
        if (!existedBefore) removeRecursive(targetDir); // no half-cloned folder (the next try would "pull" into it)
        const why = res.timedOut ? "Clone took too long (network). Try again, or clone in the terminal." : gitFailTail(res);
        return { ok: false, error: why };
      }
      return finalizeCloneWorkspace({ state, targetDir, repoName, cleanUrl, branch: safeBranch, cloneInfo: `Cloned ${cleanUrl} into ${targetDir}` });
    } catch (err) {
      return { ok: false, error: `Clone failed: ${String(err && err.message ? err.message : err)}` };
    }
  }

  function finalizeCloneWorkspace({ state, targetDir, repoName, cleanUrl, branch, cloneInfo }) {
    const { folders, files } = loadDiskTreeIntoState(targetDir);
    state.projectOpen = true;
    state.projectName = repoName;
    state.projectSource = cleanUrl;
    state.diskWorkspaceRoot = targetDir;
    state.folders = folders;
    state.files = files;

    const entry = {
      name: repoName,
      starterKit: "Git Repository",
      source: cleanUrl,
      branch: branch || "main",
      diskPath: targetDir,
      lastOpenedAt: new Date().toISOString()
    };
    const idx = state.savedProjects.findIndex((p) => p.name === repoName || p.diskPath === targetDir);
    if (idx >= 0) state.savedProjects[idx] = entry;
    else state.savedProjects.unshift(entry);

    recordSnapshot(`Cloned Git repository "${repoName}" into ${targetDir}.`);
    recordRecent("project", repoName, repoName);
    saveWorkspaceState();
    return { ok: true, workspace: state, cloneInfo };
  }

  /* Resume the previous workspace only if it was still open at shutdown. An
   * explicit return to the Main launcher remains on Welcome; the environment
   * flag can force reopening the last folder for managed deployments. */
  try {
    const savedState = readWorkspaceState();
    if (savedState) {
      if (Array.isArray(savedState.savedProjects) && savedState.savedProjects.length) {
        if (projectsRoot === OWNER_PROJECTS_ROOT) {
          for (const p of savedState.savedProjects) {
            if (p && p.diskPath) p.diskPath = sandbox.migratePath(p.diskPath);
            if (p && p.source && p.source.startsWith("/")) p.source = sandbox.migratePath(p.source);
          }
          if (savedState.lastDiskWorkspaceRoot) savedState.lastDiskWorkspaceRoot = sandbox.migratePath(savedState.lastDiskWorkspaceRoot);
        }
        state.savedProjects = savedState.savedProjects.filter(
          (p) => p && p.name && (!p.diskPath || statEntry(p.diskPath).isDir)
        );
      }
      if (Array.isArray(savedState.recentHistory)) {
        state.recentHistory = savedState.recentHistory;
      }
    }
    const lastRoot = savedState && savedState.lastDiskWorkspaceRoot;
    const forceRestore = String((typeof std.getenv === "function" && std.getenv("MBBIDE_RESTORE_LAST")) || "") === "1";
    const shouldRestoreLast = forceRestore || Boolean(savedState && savedState.lastProjectOpen);
    let restoredLast = false;
    let restoreWarning = "";
    if (shouldRestoreLast) {
      try {
        if (lastRoot && statEntry(lastRoot).isDir) {
          openFolderOnDisk({ folderPath: lastRoot });
          restoredLast = true;
        } else if (savedState && savedState.lastProjectName) {
          const restored = loadProject({ projectName: savedState.lastProjectName });
          restoredLast = Boolean(restored && restored.projectOpen);
        }
      } catch (err) {
        restoredLast = false;
        restoreWarning = `Could not restore the previous workspace: ${String(err && err.message ? err.message : err)}`;
      }
    }
    if (shouldRestoreLast && !restoredLast && !restoreWarning) {
      const lastProject = savedState && savedState.lastProjectName;
      restoreWarning = lastProject
        ? `The previous project "${lastProject}" could not be found or opened.`
        : "The previous workspace could not be found or opened.";
    }
    state.restoreWarning = restoreWarning;
    if (projectsRoot === OWNER_PROJECTS_ROOT && !restoredLast) {
      if (lastRoot && statEntry(lastRoot).isDir &&
          !state.savedProjects.some((p) => p.diskPath === lastRoot)) {
        state.savedProjects.unshift({
          name: savedState.lastProjectName || lastRoot.split("/").pop(),
          starterKit: "Local Folder",
          source: lastRoot,
          diskPath: lastRoot,
          lastOpenedAt: new Date().toISOString()
        });
      }
      state.projectOpen = false;
      state.projectName = "";
      state.diskWorkspaceRoot = "";
      state.folders = [];
      state.files = {};
    }
  } catch {
    /* ignore persistence errors on boot */
  }

  return {
    kind: "workspace-store",
    projectsRoot,
    getWorkspace,
    getDiskWorkspaceRoot,
    updateFile,
    createFile,
    createFolder,
    dropFilesToStorage,
    renameFile,
    movePath,
    copyPath,
    renamePath,
    deleteFile,
    deletePathOnDisk,
    applySetup,
    getSetupInfo,
    createProject,
    loadProject,
    removeProject,
    openFolderOnDisk,
    closeProject,
    cloneGitRepo,
    recordRecent
  };
}

/* Owner context: unchanged root and behaviour. */
export const workspaceStore = createWorkspaceStore({ projectsRoot: OWNER_PROJECTS_ROOT });

/**
 * Cheap fingerprint of the on-disk workspace tree for live-reload polling.
 * Walks the same tree the Explorer shows (skipping node_modules / .git / dist …) and folds
 * each entry's relative path + size into an FNV-1a hash. No mtime, no content read, no native
 * watcher — safe on Alpine/proot/Android and cheap enough to poll every couple of seconds.
 * A change in the set of files/folders or any size => a different hash => the client reloads.
 */
export function workspaceFingerprint(store = workspaceStore) {
  const root = store.getDiskWorkspaceRoot();
  let hash = 0x811c9dc5;
  let count = 0;
  const LIMIT = 20000;

  function fold(text) {
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  function walk(absDir, relPrefix, depth) {
    if (depth > 12 || count >= LIMIT) return;
    let entries = [];
    try {
      const res = os.readdir(absDir);
      entries = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : Array.isArray(res) ? res : [];
    } catch {
      return;
    }
    for (const name of entries) {
      if (count >= LIMIT) return;
      if (!name || name === "." || name === "..") continue;
      if (FOLDER_SKIP_DIRS.has(String(name).toLowerCase())) continue;
      const full = `${absDir}/${name}`;
      const st = statEntry(full);
      if (!st.exists) continue;
      count += 1;
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      fold(`${rel}|${st.isDir ? "d" : st.size}|`);
      if (st.isDir) walk(full, rel, depth + 1);
    }
  }

  try {
    if (root) walk(root, "", 0);
  } catch {
    /* best-effort: a failed walk just yields a stable hash */
  }
  return {
    ok: true,
    hash: `fnv1a-${hash.toString(16).padStart(8, "0")}`,
    entries: count,
    truncated: count >= LIMIT,
    root
  };
}

export const getWorkspace = () => workspaceStore.getWorkspace();
export const updateFile = (key, content) => workspaceStore.updateFile(key, content);
export const createFile = (path) => workspaceStore.createFile(path);
export const createFolder = (path) => workspaceStore.createFolder(path);
export const dropFilesToStorage = (payload) => workspaceStore.dropFilesToStorage(payload);
export const renameFile = (key, newPath) => workspaceStore.renameFile(key, newPath);
export const movePath = (fromPath, toFolder) => workspaceStore.movePath(fromPath, toFolder);
export const copyPath = (fromPath, toFolder) => workspaceStore.copyPath(fromPath, toFolder);
export const renamePath = (fromPath, newName) => workspaceStore.renamePath(fromPath, newName);
export const deleteFile = (key) => workspaceStore.deleteFile(key);
export const deletePathOnDisk = (path) => workspaceStore.deletePathOnDisk(path);
export const applySetup = (setupInput) => workspaceStore.applySetup(setupInput);
export const createProject = (payload) => workspaceStore.createProject(payload);
export const loadProject = (payload) => workspaceStore.loadProject(payload);
export const openFolderOnDisk = (payload) => workspaceStore.openFolderOnDisk(payload);
export const getDiskWorkspaceRoot = () => workspaceStore.getDiskWorkspaceRoot();
export const closeProject = () => workspaceStore.closeProject();
export const cloneGitRepo = (payload) => workspaceStore.cloneGitRepo(payload);
export const recordRecent = (kind, name, projectName) => workspaceStore.recordRecent(kind, name, projectName);
