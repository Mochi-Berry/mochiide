window.__MBB.define("constants/ideDefaults", (_require, exports) => {
  const EXEC_MODE_OPTIONS = [
    { value: "JIT Fast", label: "⚡ JIT Fast (--jit)" },
    { value: "Bytecode .mbc", label: "📦 Compile .mbc" },
    { value: "Native AOT", label: "🚀 Native AOT" },
    { value: "Interpreter", label: "🍓 Interpreter" }
  ];

  const TARGET_OS_OPTIONS = [
    { value: "UBerryNix", label: "🍓 UBerryNix (BCF)" },
    { value: "Android", label: "📱 Android" },
    { value: "Linux", label: "🐧 Linux" },
    { value: "Windows", label: "🪟 Windows" },
    { value: "Apple", label: "🍎 Apple" }
  ];

  const MOCHI_PACKAGES = [
    { id: "berry:ui", label: "berry:ui (Vue Bridge)" },
    { id: "mochi:fs", label: "mochi:fs" },
    { id: "mochi:ws", label: "mochi:ws" },
    { id: "mochi:sqlite", label: "mochi:sqlite" },
    { id: "mochi:wasmy", label: "mochi:wasmy" }
  ];

  const STARTER_KIT_OPTIONS = [
    { value: "Zero Template (Empty)", label: "🫙 No Use Template (Kosongan)" },
    { value: "Vue + Crystallium UI", label: "🌸 Vue + Crystallium UI" },
    { value: "HVM (Rspack + Vue 3)", label: "🌱 HVM (Rspack + Vue 3)" },
    { value: "SHVM (static bundle)", label: "📦 SHVM (static bundle)" },
    { value: "Pure MBJS Script", label: "🍓 Pure MBJS Script" },
    { value: "C99 + MBJS Hybrid", label: "⚙️ C99 + MBJS Hybrid" }
  ];

  const FONT_SIZE_OPTIONS = [
    { value: "12px", label: "Small (12px)" },
    { value: "13.5px", label: "Normal (13.5px)" },
    { value: "16px", label: "Large (16px)" }
  ];

  const MASCOT_MOOD_OPTIONS = [
    { value: "active", label: "🎀 Active Reactions" },
    { value: "calm", label: "💤 Calm Mode" }
  ];

  const FILE_ICON_MAP = {
    EXT: "🧩",
    JS: "📄",
    MBJS: "📄",
    JSON: "🎀",
    VUE: "🌸",
    C: "⚙️",
    C99: "⚙️",
    MD: "📝",
    HTML: "🌐",
    CSS: "🎨",
    SVG: "📐",
    SVGZ: "📐",
    IMG: "🖼️",
    PNG: "🖼️",
    JPG: "🖼️",
    JPEG: "🖼️",
    WEBP: "🖼️",
    GIF: "🖼️",
    BMP: "🖼️",
    ICO: "🖼️",
    AVIF: "🖼️",
    AUDIO: "🎵",
    MP3: "🎵",
    WAV: "🎵",
    OGG: "🎵",
    FLAC: "🎵",
    AAC: "🎵",
    M4A: "🎵",
    VIDEO: "🎬",
    MP4: "🎬",
    WEBM: "🎬",
    MKV: "🎬",
    MOV: "🎬"
  };

  function createStarterBundle(projectName, starterKit, setup) {
    if (starterKit === "Zero Template (Empty)") {
      return {
        folders: [],
        files: {}
      };
    }

    const mode = setup?.execMode || "JIT Fast";
    const target = setup?.targetOs || "UBerryNix";
    const packages = setup?.packages || ["berry:ui", "mochi:fs"];

    if (starterKit === "Pure MBJS Script") {
      return {
        folders: ["src"],
        files: {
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
                mode,
                target,
                renderer: "headless-mbjs",
                packages
              },
              null,
              2
            )
          }
        }
      };
    }

    if (starterKit === "C99 + MBJS Hybrid") {
      return {
        folders: ["src", "native"],
        files: {
          "main.js": {
            path: "src/main.js",
            lang: "MBJS",
            badge: "JS",
            content: `// Hybrid MochiBerry + C99 Native Bridge Entry
const hostInfo = {
  project: "${projectName}",
  abi: "MBJS_C99_BRIDGE",
  target: "${target}"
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
                mode,
                target,
                renderer: "crystallium-native",
                packages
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
        }
      };
    }

    return {
      folders: ["src", "native"],
      files: {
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
              mode,
              target,
              renderer: "crystallium-bcf",
              packages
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
      }
    };
  }

  const INITIAL_SAVED_PROJECTS = [
    {
      name: "mochiberry-app",
      starterKit: "Vue + Crystallium UI",
      source: "local://mochiberry-app",
      lastOpenedAt: new Date().toISOString()
    },
    {
      name: "mbjs-bench-suite",
      starterKit: "Pure MBJS Script",
      source: "local://mbjs-bench-suite",
      lastOpenedAt: new Date(Date.now() - 3600_000).toISOString()
    },
    {
      name: "crystallium-native-bridge",
      starterKit: "C99 + MBJS Hybrid",
      source: "local://crystallium-native-bridge",
      lastOpenedAt: new Date(Date.now() - 86400_000).toISOString()
    }
  ];

  const INITIAL_RECENT_HISTORY = [
    {
      id: 4,
      kind: "file",
      name: "src/main.js",
      projectName: "mochiberry-app",
      lastOpenedAt: new Date().toISOString()
    },
    {
      id: 3,
      kind: "folder",
      name: "src",
      projectName: "mochiberry-app",
      lastOpenedAt: new Date(Date.now() - 120_000).toISOString()
    },
    {
      id: 2,
      kind: "project",
      name: "mochiberry-app",
      projectName: "mochiberry-app",
      lastOpenedAt: new Date(Date.now() - 300_000).toISOString()
    },
    {
      id: 1,
      kind: "file",
      name: "berry.json",
      projectName: "mochiberry-app",
      lastOpenedAt: new Date(Date.now() - 900_000).toISOString()
    }
  ];

  const INITIAL_HISTORY = [
    {
      id: 3,
      title: "Snapshot #3 — Just now",
      description: "MochiBerry JIT + Crystallium BCF setup active."
    },
    {
      id: 2,
      title: "Snapshot #2 — 5 minutes ago",
      description: "Added Vue UI component in src/App.vue."
    },
    {
      id: 1,
      title: "Snapshot #1 — Project init",
      description: "Initialized berry.json workspace."
    }
  ];

  Object.assign(exports, {
    EXEC_MODE_OPTIONS,
    TARGET_OS_OPTIONS,
    MOCHI_PACKAGES,
    STARTER_KIT_OPTIONS,
    FONT_SIZE_OPTIONS,
    MASCOT_MOOD_OPTIONS,
    FILE_ICON_MAP,
    createStarterBundle,
    INITIAL_SAVED_PROJECTS,
    INITIAL_RECENT_HISTORY,
    INITIAL_HISTORY
  });
});
