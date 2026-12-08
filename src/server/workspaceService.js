/*
 * workspaceService.js — per-context workspace store.
 *
 * createWorkspaceStore({ projectsRoot, ... }) returns an isolated store: its own
 * in-memory state, its own disk root, its own history. The owner context is the
 * module-level `workspaceStore` (projectsRoot E:/mochiide/projects); every
 * Hotspot guest gets its own store rooted inside its device directory, so no
 * two contexts can write into the same tree.
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "E:/bcf/sevm/node_modules/mochinode/index.js";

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
  const clean = normalizeCleanPath(rawDir) || "E:/mochiide";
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

export const OWNER_PROJECTS_ROOT = "E:/mochiide/projects";
const BASE64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function normalizeCleanPath(p) {
  return String(p || "")
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

function mkdirp(dirPath) {
  const clean = normalizeCleanPath(dirPath);
  if (!clean) return;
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
 * rspack.config.js — HVM (Rspack + Vue 3) · ${projectName}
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
        "HVM template — Vue 3 compiled with Rspack. Output is plain ESM (dist/main.js + dist/style.css) that mbjs-host can load.",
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
    <h1>MochiBerry HVM</h1>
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

export const STARTER_KITS = {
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
  "HVM (Rspack + Vue 3)": (projectName, setup) => ({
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
    <title>${projectName} — HVM</title>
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
                mode: "node-hosted",
                note:
                  "Rspack's core is a Node-API native addon; mbjs cannot load it. The IDE runs `rspack serve` on Node and mbjs-host consumes dist/."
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
        `# ${projectName} — HVM (Rspack + Vue 3)\n\n\`\`\`sh\nnpm install\nnpm run build     # -> dist/main.js + dist/main.css\nnpm run dev       # rspack serve on 127.0.0.1:5174\n\`\`\`\n\nRspack runs on **Node** (its core is a Node-API native addon).\nmbjs-host loads the built \`dist/main.js\` — plain ESM, no bundler runtime.\n`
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

  function registerSavedProject(name, starterKit, source) {
    const entry = { name, starterKit: starterKit || "Vue + Crystallium UI", source: source || `local://${name}`, lastOpenedAt: new Date().toISOString() };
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

  function loadDiskTreeIntoState(dirPath, { maxFiles = 260, maxDepth = 5 } = {}) {
    const cleanRoot = normalizeCleanPath(dirPath);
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
        } else if (st.size > 512 * 1024) {
          loadedFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            diskPath: full,
            content: `// Large file (${st.size} bytes): ${rel}\n`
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
        f.write(bytes, 0, bytes.length);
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
    if (!existing || !cleanPath) return null;
    const oldPath = existing.path;
    const { lang, badge } = inferMeta(cleanPath);
    existing.path = cleanPath;
    existing.lang = lang;
    existing.badge = badge;
    recordSnapshot(`Renamed ${oldPath} to ${cleanPath}.`);
    recordRecent("file", cleanPath);
    return { key, file: existing };
  }

  function deleteFile(key) {
    if (!state.files[key]) return false;
    const removedPath = state.files[key].path;
    delete state.files[key];
    recordSnapshot(`Removed file ${removedPath}.`);
    return true;
  }

  function applySetup(setupInput) {
    state.setup = {
      execMode: setupInput.execMode || "JIT Fast",
      targetOs: setupInput.targetOs || "UBerryNix",
      packages: Array.isArray(setupInput.packages) ? [...setupInput.packages] : []
    };
    if (state.files["berry.json"]) {
      state.files["berry.json"].content = JSON.stringify(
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
    }
    recordSnapshot(`Updated Mochi Setup (${state.setup.execMode} · ${state.setup.targetOs}).`);
    return state;
  }

  function createProject({ projectName: rawName, starterKit }) {
    const safeName = String(rawName || "berry-pastel-app").trim() || "berry-pastel-app";
    const kitName = starterKit && STARTER_KITS[starterKit] ? starterKit : "Vue + Crystallium UI";
    const kit = STARTER_KITS[kitName](safeName, state.setup);

    state.projectOpen = true;
    state.projectName = safeName;
    state.projectSource = `local://${safeName}`;
    state.diskWorkspaceRoot = "";
    state.folders = [...kit.folders];
    state.files = kit.files;

    persistBundle(safeName, kit);
    registerSavedProject(safeName, kitName, state.projectSource);
    recordSnapshot(`Created project "${safeName}" (${kitName}).`);
    recordRecent("project", safeName, safeName);
    return state;
  }

  function loadProject({ projectName: rawName }) {
    const saved = state.savedProjects.find((p) => p.name === rawName) || state.savedProjects[0];
    if (!saved) return null;
    if (saved.diskPath && statEntry(saved.diskPath).isDir) {
      return openFolderOnDisk({ folderPath: saved.diskPath });
    }
    const kitName = STARTER_KITS[saved.starterKit] ? saved.starterKit : "Vue + Crystallium UI";
    const kit = STARTER_KITS[kitName](saved.name, state.setup);
    state.projectOpen = true;
    state.projectName = saved.name;
    state.projectSource = saved.source;
    state.diskWorkspaceRoot = "";
    state.folders = [...kit.folders];
    state.files = kit.files;
    saved.lastOpenedAt = new Date().toISOString();
    recordSnapshot(`Loaded project "${saved.name}".`);
    recordRecent("project", saved.name, saved.name);
    return state;
  }

  function openFolderOnDisk({ folderPath } = {}) {
    const clean = normalizeCleanPath(folderPath);
    if (!clean || clean.includes("..")) {
      throw new Error("A valid local folder path is required.");
    }
    const st = statEntry(clean);
    if (!st.exists || !st.isDir) {
      throw new Error(`Folder not found on disk: ${clean}`);
    }
    const { folders, files, fileCount } = loadDiskTreeIntoState(clean);
    const dirName = clean.split("/").filter(Boolean).pop() || "workspace";
    const hasGit = statEntry(`${clean}/.git`).exists;

    state.projectOpen = true;
    state.projectName = dirName;
    state.projectSource = clean;
    state.diskWorkspaceRoot = clean;
    state.folders = folders;
    state.files = files;

    const existingIdx = state.savedProjects.findIndex((p) => p.name === dirName || p.diskPath === clean);
    const entry = {
      name: dirName,
      starterKit: hasGit ? "Git Repository" : "Local Folder",
      source: clean,
      diskPath: clean,
      lastOpenedAt: new Date().toISOString()
    };
    if (existingIdx >= 0) state.savedProjects[existingIdx] = entry;
    else state.savedProjects.unshift(entry);

    recordSnapshot(`Opened folder "${clean}" (${fileCount} file(s)).`);
    recordRecent("project", dirName, dirName);
    return state;
  }

  function getDiskWorkspaceRoot() {
    return state.diskWorkspaceRoot || (projectsRoot === OWNER_PROJECTS_ROOT ? "E:/mochiide" : projectsRoot);
  }

  function closeProject() {
    state.projectOpen = false;
    recordSnapshot(`Returned to Main launcher from "${state.projectName}".`);
    return state;
  }

  function cloneGitRepo({ repoUrl, branch }) {
    const cleanUrl = String(repoUrl || "").trim();
    if (!cleanUrl) return null;
    const repoName =
      cleanUrl.replace(/\.git$/i, "").split(/[\\/]/).filter(Boolean).pop() || "cloned-berry-repo";
    const reposBase = projectsRoot === OWNER_PROJECTS_ROOT ? "E:/mochiide/ide/repos" : projectsRoot;
    const targetDir = `${reposBase}/${safeProjectDirName(repoName)}`;
    let cloneInfo = "Imported repository template (git binary offline or skipped)";
    let clonedRealDisk = false;

    try {
      const checkGit = exec("git --version", { mergeStderr: true });
      if (checkGit.ok) {
        mkdirp(reposBase);
        const alreadyExists = statEntry(`${targetDir}/.git`).exists;
        if (alreadyExists) {
          const pullRes = exec(`git -C "${targetDir}" pull --ff-only`, { mergeStderr: true });
          cloneInfo = pullRes.ok
            ? `Updated existing clone in ${targetDir}`
            : `Opened existing clone ${targetDir}`;
          clonedRealDisk = true;
        } else {
          const branchFlag = branch ? `-b "${String(branch).replace(/"/g, "")}"` : "";
          const res = exec(`git clone --depth 1 ${branchFlag} "${cleanUrl}" "${targetDir}"`, { mergeStderr: true });
          if (res.ok && statEntry(targetDir).isDir) {
            cloneInfo = `Cloned ${cleanUrl} into ${targetDir}`;
            clonedRealDisk = true;
          } else {
            cloneInfo = `Git clone fallback (${res.stdout.trim().slice(0, 140)})`;
          }
        }
      }
    } catch {
      /* keep graceful fallback metadata */
    }

    if (clonedRealDisk) {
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
        diskPath: targetDir,
        lastOpenedAt: new Date().toISOString()
      };
      const idx = state.savedProjects.findIndex((p) => p.name === repoName || p.diskPath === targetDir);
      if (idx >= 0) state.savedProjects[idx] = entry;
      else state.savedProjects.unshift(entry);

      recordSnapshot(`Cloned Git repository "${repoName}" into ${targetDir}.`);
      recordRecent("project", repoName, repoName);
      return { workspace: state, cloneInfo };
    }

    state.projectOpen = true;
    state.projectName = repoName;
    state.projectSource = cleanUrl;
    state.diskWorkspaceRoot = "";
    state.folders = ["src"];
    state.files = {
      "README.md": fileEntry("README.md", "MD", "MD", `# ${repoName}\n\nRepository URL: ${cleanUrl}\nStatus: ${cloneInfo}\n`),
      "main.js": fileEntry("src/main.js", "MBJS", "JS", `// Cloned workspace entry for ${repoName}\nconsole.log("Running ${repoName} from ${cleanUrl}");\n`),
      "berry.json": fileEntry(
        "berry.json",
        "JSON",
        "SETUP",
        JSON.stringify(
          {
            name: repoName,
            repository: cleanUrl,
            branch: branch || "main",
            entry: "src/main.js",
            mode: state.setup.execMode,
            target: state.setup.targetOs,
            packages: state.setup.packages
          },
          null,
          2
        )
      )
    };
    registerSavedProject(repoName, "Git Repository", cleanUrl);
    recordSnapshot(`Cloned repository "${repoName}" from ${cleanUrl}.`);
    recordRecent("project", repoName, repoName);
    return { workspace: state, cloneInfo };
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
    deleteFile,
    applySetup,
    createProject,
    loadProject,
    openFolderOnDisk,
    closeProject,
    cloneGitRepo,
    recordRecent
  };
}

/* Owner context: unchanged root and behaviour. */
export const workspaceStore = createWorkspaceStore({ projectsRoot: OWNER_PROJECTS_ROOT });

export const getWorkspace = () => workspaceStore.getWorkspace();
export const updateFile = (key, content) => workspaceStore.updateFile(key, content);
export const createFile = (path) => workspaceStore.createFile(path);
export const createFolder = (path) => workspaceStore.createFolder(path);
export const dropFilesToStorage = (payload) => workspaceStore.dropFilesToStorage(payload);
export const renameFile = (key, newPath) => workspaceStore.renameFile(key, newPath);
export const deleteFile = (key) => workspaceStore.deleteFile(key);
export const applySetup = (setupInput) => workspaceStore.applySetup(setupInput);
export const createProject = (payload) => workspaceStore.createProject(payload);
export const loadProject = (payload) => workspaceStore.loadProject(payload);
export const openFolderOnDisk = (payload) => workspaceStore.openFolderOnDisk(payload);
export const getDiskWorkspaceRoot = () => workspaceStore.getDiskWorkspaceRoot();
export const closeProject = () => workspaceStore.closeProject();
export const cloneGitRepo = (payload) => workspaceStore.cloneGitRepo(payload);
export const recordRecent = (kind, name, projectName) => workspaceStore.recordRecent(kind, name, projectName);
