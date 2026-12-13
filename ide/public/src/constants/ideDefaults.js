window.__MBB.define("constants/ideDefaults", (_require, exports) => {
  /* values stay as before (saved in berry.json); labels say the real command each one runs */
  const EXEC_MODE_OPTIONS = [
    { value: "JIT Fast", label: "⚡ Run (mbjs --std)", detail: "Runs the entry with mbjs; ES module or script is detected." },
    { value: "Bytecode .mbc", label: "📦 Bytecode .mbc (mbjsc -b)", detail: "Compiles build/<name>.mbc with mbjsc, then runs the entry." },
    { value: "Native AOT", label: "🚀 Native AOT (mbjs -c)", detail: "Builds a standalone executable in build/ and runs it (for this machine)." },
    { value: "Interpreter", label: "🍓 Classic script (mbjs --script)", detail: "Runs the entry as a classic (non-module) script." }
  ];

  /* short names for the status bar / Run and Debug view */
  const EXEC_MODE_SHORT = { "JIT Fast": "mbjs", "Bytecode .mbc": "mbc", "Native AOT": "AOT", "Interpreter": "script" };
  const execModeShort = (v) => EXEC_MODE_SHORT[v] || String(v || "");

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
    { value: "Zero Template (Empty)", label: "🫙 No Template (Empty)" },
    { value: "Vue + Crystallium UI", label: "🌸 Vue + Crystallium UI" },
    { value: "HRVM (Rspack + Vue 3)", label: "🌱 HRVM (Rspack + Vue 3)" },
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


  /* VS Code look (Seti-like colors) for a file: a codicon and its color, by extension */
  const VS_FILE_ICONS = [
    [/\.(m?js|cjs|mbjs)$/i, 'file-code', '#cbcb41'], [/\.(ts|tsx|mts)$/i, 'file-code', '#519aba'],
    [/\.jsx$/i, 'file-code', '#519aba'], [/\.json5?$/i, 'json', '#cbcb41'], [/\.vue$/i, 'file-code', '#8dc149'],
    [/\.(c|h|c99|cc|cpp|hpp)$/i, 'file-code', '#519aba'], [/\.(md|markdown)$/i, 'markdown', '#519aba'],
    [/\.html?$/i, 'file-code', '#e37933'], [/\.(css|scss|less)$/i, 'symbol-color', '#519aba'],
    [/\.(svgz?)$/i, 'file-media', '#ffb13b'], [/\.(png|jpe?g|webp|gif|bmp|ico|avif)$/i, 'file-media', '#a074c4'],
    [/\.(mp3|wav|ogg|flac|aac|m4a|opus)$/i, 'file-media', '#f55385'], [/\.(mp4|webm|mkv|mov)$/i, 'file-media', '#f55385'],
    [/\.(zip|tar|gz|tgz|xz|7z|vsix|apk)$/i, 'file-zip', '#cc6d2e'], [/\.(sh|bash|zsh|ps1|bat|cmd)$/i, 'terminal', '#4d5a5e'],
    [/\.(py)$/i, 'file-code', '#519aba'], [/\.(rs|go|java|kt|swift|rb|php|lua)$/i, 'file-code', '#8dc149'],
    [/\.(ya?ml|toml|ini|env|conf)$/i, 'settings-gear', '#a074c4'], [/(^|\/)\.git(ignore|attributes|modules)$/i, 'git-commit', '#41535b'],
    [/(^|\/)license(\.\w+)?$/i, 'law', '#cbcb41'], [/\.(txt|log)$/i, 'file', '']
  ];
  function vsFileIcon(path) {
    const p = String(path || '');
    for (const [re, icon, color] of VS_FILE_ICONS) if (re.test(p)) return { icon, color };
    return { icon: 'file', color: '' };
  }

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
    execModeShort,
    TARGET_OS_OPTIONS,
    MOCHI_PACKAGES,
    STARTER_KIT_OPTIONS,
    FONT_SIZE_OPTIONS,
    MASCOT_MOOD_OPTIONS,
    FILE_ICON_MAP,
    vsFileIcon,
    createStarterBundle,
    INITIAL_SAVED_PROJECTS,
    INITIAL_RECENT_HISTORY,
    INITIAL_HISTORY
  });
});
