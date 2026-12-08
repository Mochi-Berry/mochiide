const DEFAULT_SETUP = {
  execMode: "JIT Fast",
  targetOs: "UBerryNix",
  packages: ["berry:ui", "mochi:fs"]
};

const STARTER_KITS = {
  "Vue + Crystallium UI": (projectName, setup) => ({
    "main.js": {
      path: "src/main.js",
      lang: "MBJS",
      badge: "JS",
      content: `// MochiBerry BundleIDE — Zero-Terminal Workspace
import { createApp } from "berry:ui";
import App from "./App.vue";

const runtimeInfo = {
  engine: "MochiBerry (mbjs)",
  renderer: "Crystallium BCF",
  platforms: ["Android", "Linux", "Windows", "Apple", "UBerryNix"]
};

createApp(App, runtimeInfo).mount("#root");`
    },
    "berry.json": {
      path: "berry.json",
      lang: "JSON",
      badge: "SETUP",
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
    },
    "ui.vue": {
      path: "src/App.vue",
      lang: "Vue",
      badge: "VUE",
      content: `<template>
  <div class="pastel-card">
    <h1>Hello from Mochi Berry &amp; Mochi Chan!</h1>
    <p>Vue.js UI running directly on Crystallium BCF.</p>
  </div>
</template>`
    },
    "bridge.c": {
      path: "native/bcf.c",
      lang: "C99",
      badge: "C99",
      content: `/* Modular Native Bridge for Crystallium & MochiBerry */
#include <stdint.h>

int bcf_present_frame(uint32_t width, uint32_t height) {
    return (width > 0 && height > 0) ? 0 : -1;
}`
    }
  }),
  "Pure MBJS Script": (projectName, setup) => ({
    "main.js": {
      path: "src/main.js",
      lang: "MBJS",
      badge: "JS",
      content: `// Runnable directly on MochiBerry (mbjs.exe --std)
const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));

console.log("Hello from MochiBerry (mbjs)!");
console.log("Project:", "${projectName}");
console.log("Fibonacci(0..10):", Array.from({ length: 11 }, (_, i) => fib(i)).join(", "));
console.log("ES2026 BigInt check:", (2n ** 64n).toString());`
    },
    "berry.json": {
      path: "berry.json",
      lang: "JSON",
      badge: "SETUP",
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
  }),
  "C99 + MBJS Hybrid": (projectName, setup) => ({
    "main.js": {
      path: "src/main.js",
      lang: "MBJS",
      badge: "JS",
      content: `// Hybrid MochiBerry + C99 Native Bridge Entry
const hostInfo = {
  project: "${projectName}",
  abi: "MBJS_C99_BRIDGE",
  target: "${setup.targetOs}"
};

console.log("Initializing C99 hybrid host:", JSON.stringify(hostInfo));`
    },
    "berry.json": {
      path: "berry.json",
      lang: "JSON",
      badge: "SETUP",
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
    },
    "bridge.c": {
      path: "native/bcf.c",
      lang: "C99",
      badge: "C99",
      content: `/* C99 Host Adapter for MochiBerry */
#include <stdint.h>

int mbjs_host_init(uint32_t flags) {
    return flags == 0 ? 0 : 1;
}`
    }
  })
};

let workspaceState = {
  projectName: "mochiberry-app",
  setup: { ...DEFAULT_SETUP, packages: [...DEFAULT_SETUP.packages] },
  files: STARTER_KITS["Vue + Crystallium UI"]("mochiberry-app", DEFAULT_SETUP),
  history: [
    {
      id: 3,
      title: "Snapshot #3 — Just now",
      description: "MochiBerry JIT + Crystallium BCF setup active.",
      createdAt: new Date().toISOString()
    },
    {
      id: 2,
      title: "Snapshot #2 — 5 minutes ago",
      description: "Added Vue UI component in src/App.vue.",
      createdAt: new Date(Date.now() - 5 * 60_000).toISOString()
    },
    {
      id: 1,
      title: "Snapshot #1 — Project init",
      description: "Initialized berry.json workspace.",
      createdAt: new Date(Date.now() - 15 * 60_000).toISOString()
    }
  ]
};

function recordSnapshot(description) {
  const nextId = (workspaceState.history[0]?.id || 0) + 1;
  workspaceState.history.unshift({
    id: nextId,
    title: `Snapshot #${nextId} — Just now`,
    description,
    createdAt: new Date().toISOString()
  });
  workspaceState.history = workspaceState.history.slice(0, 20);
}

export function getWorkspace() {
  return workspaceState;
}

export function updateFile(key, content) {
  if (!workspaceState.files[key]) {
    return null;
  }
  workspaceState.files[key].content = content;
  return workspaceState.files[key];
}

export function createFile(rawPath) {
  const cleanPath = String(rawPath || "").trim();
  if (!cleanPath) {
    return null;
  }
  const key = cleanPath.split("/").pop();
  const ext = key.includes(".") ? key.split(".").pop().toUpperCase() : "TEXT";

  const fileRecord = {
    path: cleanPath,
    lang: ext || "TEXT",
    badge: ext.slice(0, 4) || "FILE",
    content: `// New file: ${cleanPath}\n`
  };

  workspaceState.files[key] = fileRecord;
  recordSnapshot(`Created file ${cleanPath}.`);
  return { key, file: fileRecord };
}

export function deleteFile(key) {
  if (!workspaceState.files[key] || Object.keys(workspaceState.files).length <= 1) {
    return false;
  }
  const removedPath = workspaceState.files[key].path;
  delete workspaceState.files[key];
  recordSnapshot(`Removed file ${removedPath}.`);
  return true;
}

export function applySetup(setupInput) {
  workspaceState.setup = {
    execMode: setupInput.execMode || "JIT Fast",
    targetOs: setupInput.targetOs || "UBerryNix",
    packages: Array.isArray(setupInput.packages) ? [...setupInput.packages] : []
  };

  if (workspaceState.files["berry.json"]) {
    workspaceState.files["berry.json"].content = JSON.stringify(
      {
        name: workspaceState.projectName,
        entry: "src/main.js",
        mode: workspaceState.setup.execMode,
        target: workspaceState.setup.targetOs,
        renderer: "crystallium-bcf",
        packages: workspaceState.setup.packages
      },
      null,
      2
    );
  }

  recordSnapshot(
    `Updated Mochi Setup (${workspaceState.setup.execMode} · ${workspaceState.setup.targetOs}).`
  );

  return workspaceState;
}

export function createProject({ projectName, starterKit }) {
  const safeName = String(projectName || "berry-pastel-app").trim() || "berry-pastel-app";
  const kitFactory = STARTER_KITS[starterKit] || STARTER_KITS["Vue + Crystallium UI"];

  workspaceState.projectName = safeName;
  workspaceState.files = kitFactory(safeName, workspaceState.setup);
  recordSnapshot(`Created project "${safeName}" (${starterKit || "Vue + Crystallium UI"}).`);

  return workspaceState;
}
