/* Language packs (ide/lang): auto.js + one file per language, bundled right after the module
   loader. The folder is scanned at every build (fs.readdirSync: SEVM fs on mbjs, Node fs in
   server/app.js), so a new <language>.js needs no list here. */
const LANG_ROOTS = ["lang/", "../lang/"];
const LANG_FALLBACK = ["lang/auto.js", "lang/english.js", "lang/indonesian.js"];

function langFiles(fs) {
  for (const root of LANG_ROOTS) {
    const dir = root.slice(0, -1);
    let names = null;
    try {
      if (typeof fs.readdirSync === "function") names = fs.readdirSync(dir);
    } catch {
      names = null;
    }
    const js = (names || []).map(String).filter((n) => /^[\w-]+\.js$/.test(n));
    if (js.length) {
      js.sort((a, b) => (a === "auto.js" ? -1 : b === "auto.js" ? 1 : a.localeCompare(b)));
      return js.map((n) => `lang/${n}`);
    }
  }
  return LANG_FALLBACK;
}

/* The default theme (Y2K Scrapbook) lives in the theme package like every other theme; it is
   inlined as window.__MBB_DEFAULT_THEME so the first paint needs no request. */
const DEFAULT_THEME_FILES = [
  "themes/mochiberry.mochi-themes/themes/y2k-scrapbook-default.json",
  "../themes/mochiberry.mochi-themes/themes/y2k-scrapbook-default.json"
];

function defaultThemeScript(fs) {
  try {
    const raw = readFirst(fs, DEFAULT_THEME_FILES);
    if (raw) return `window.__MBB_DEFAULT_THEME = ${JSON.stringify(JSON.parse(raw))};`;
  } catch {
    /* broken file: the engine falls back to the stylesheet defaults */
  }
  return "window.__MBB_DEFAULT_THEME = null;";
}

const PUBLIC_ROOTS = [
  "public/",
  "../public/"
];

/* Built-in extensions (ide/extensions/default/<name>) ship their own web modules; only their
   web/ folder is served and bundled, never their server code or other files. */
const EXT_ROOTS = ["", "../"];
const BUILTIN_EXT_WEB = /^extensions\/default\/[\w.-]+\/web\/[\w.-]+\.js$/;

const VENDOR_VUE_CANDIDATES = [
  "public/vendor/vue.global.prod.js"
];

const CSS_FILES = [
  "vendor/codicons/codicon-inline.css",
  "vendor/codicons/vsicons-inline.css",
  "vendor/xterm.css",
  "styles/tokens.css",
  "styles/workbench.css",
  "styles/extra-keys.css",
  "styles/themes.css",
  "styles/starter-pack.css",
  "styles/window-frame.css"
];

const BUNDLE_MODULE_FILES = [
  "src/moduleLoader.js",
  "src/constants/ideDefaults.js",
  "src/data/extensionsCatalog.js",
  "src/services/apiClient.js",
  "src/services/hostInfo.js",
  "src/services/notifications.js",
  "src/services/outlineSymbols.js",
  "src/services/localHistory.js",
  "src/services/lineDiff.js",
  "src/services/markdown.js",
  "src/services/builtinExtensions.js",
  "src/services/ideTrace.js",
  "src/services/featureFlags.js",
  "src/services/starterPack.js",
  "src/services/windowFrame.js",
  "src/services/projectLock.js",
  "src/services/touchTiming.js",
  "src/services/mobileExtraKeys.js",
  "src/services/mochiAgent.js",
  "src/services/mochiProviders.js",
  "src/services/preferencesBackup.js",
  "src/services/agentDiary.js",
  "src/services/mochiSession.js",
  "src/services/vscodeThemeEngine.js",
  "src/services/mochicodeShell.js",
  "src/services/agentBridge.js",
  "src/services/fileSave.js",
  "src/services/vtScreen.js",
  "src/composables/useModals.js",
  "src/composables/useContextMenu.js",
  "src/composables/useMascots.js",
  "src/composables/useTerminal.js",
  "src/composables/useWorkspace.js",
  "src/composables/useExtensions.js",
  "src/composables/useMochiEngine.js",
  "src/composables/useEditorGroups.js",
  "src/components/common/ThemeSelect.js",
  "src/components/common/ContextMenu.js",
  "src/components/layout/TitleBar.js",
  "src/components/layout/ActionToolbar.js",
  "src/components/layout/ActivityBar.js",
  "src/components/layout/NotificationCenter.js",
  "src/components/layout/StatusBar.js",
  "src/components/workbench/MascotPolaroids.js",
  "src/components/workbench/SpiralSpine.js",
  "src/components/workbench/EditorTabs.js",
  "src/components/workbench/EditorBreadcrumbs.js",
  "src/components/workbench/CodeEditor.js",
  "src/components/workbench/MediaViewer.js",
  "src/components/workbench/ExtensionDetailView.js",
  "src/components/workbench/ExplorerOutline.js",
  "src/components/workbench/ExplorerTimeline.js",
  "extensions/default/mochibrowser-extide/web/core.js",
  "extensions/default/mochibrowser-extide/web/BrowserView.js",
  "src/components/workbench/PreviewView.js",
  "src/components/workbench/ExplorerSidebar.js",
  "src/components/workbench/SearchSidebar.js",
  "src/components/workbench/ScmSidebar.js",
  "src/components/workbench/GitDiffView.js",
  "src/components/workbench/AgentModelMenu.js",
  "src/components/workbench/AgentJoystick.js",
  "src/components/workbench/AgentMembersModal.js",
  "src/components/workbench/RightPanel.js",
  "src/components/workbench/DebugSidebar.js",
  "src/components/workbench/RemoteSidebar.js",
  "src/components/workbench/ExtensionsSidebar.js",
  "src/components/workbench/EmptyEditorWelcome.js",
  "src/components/workbench/EditorGroupPane.js",
  "src/components/workbench/NotebookSpread.js",
  "src/components/terminal/PanelViews.js",
  "src/components/terminal/TerminalPanel.js",
  "src/components/modals/BaseModal.js",
  "src/components/modals/MochiSetupModal.js",
  "src/components/modals/NewFileModal.js",
  "src/components/modals/NewFolderModal.js",
  "src/components/modals/NewProjectModal.js",
  "src/components/modals/LoadProjectModal.js",
  "src/components/modals/WorkspaceManagerModal.js",
  "src/components/modals/GitCloneModal.js",
  "src/components/modals/FolderPickerModal.js",
  "src/components/modals/RenameModal.js",
  "src/components/modals/HistoryModal.js",
  "src/components/settings/ThemeGallery.js",
  "src/components/modals/SettingsModal.js",
  "src/components/modals/RunOutputModal.js",
  "src/components/modals/MbjsLaunchModal.js",
  "src/components/modals/QrCodeModal.js",
  "src/components/modals/HvmBuildModal.js",
  "src/components/modals/CommandPalette.js",
  "src/components/modals/StarterPackModal.js",
  "src/App.js",
  "src/main.js"
];

/*
 * The lists above are re-read from this file on every build(), so "Delete cache" in a running
 * server also picks up modules added after it started (otherwise main.js would require a module
 * that is not in the bundle: "MBBIDE module not found: services/touchTiming").
 */
const SELF_CANDIDATES = [
  "src/server/frontendCache.js",
  "../src/server/frontendCache.js"
];

function liveList(fs, name, fallback) {
  const src = readFirst(fs, SELF_CANDIDATES);
  if (!src) return fallback;
  const m = new RegExp("const " + name + " = \\[([\\s\\S]*?)\\];").exec(src);
  if (!m) return fallback;
  const items = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  return items.length ? items : fallback;
}

function readFirst(fs, candidates) {
  for (const fullPath of candidates) {
    try {
      const data = fs.readFileSync(fullPath);
      if (data !== null && data !== undefined && String(data).length > 0) {
        return String(data);
      }
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/* Small, fast content hash (FNV-1a 32-bit) used as the build id of the in-memory bundle. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function createFrontendCache(fs, { faviconUrl = "/favicon.svg", version = "dev", autoReload = true } = {}) {
  const fileCache = new Map();

  function readPublic(relPath) {
    const cleanRel = String(relPath).replace(/^\/+/, "");
    if (cleanRel.includes("..")) return null;
    if (fileCache.has(cleanRel)) return fileCache.get(cleanRel);

    const candidates =
      cleanRel === "vendor/vue.global.prod.js"
        ? VENDOR_VUE_CANDIDATES
        : cleanRel.startsWith("lang/")
          ? LANG_ROOTS.map((root) => root + cleanRel.slice(5))
          : BUILTIN_EXT_WEB.test(cleanRel)
            ? EXT_ROOTS.map((root) => root + cleanRel)
            : PUBLIC_ROOTS.map((root) => root + cleanRel);

    const data = readFirst(fs, candidates);
    if (data !== null) {
      fileCache.set(cleanRel, data);
    }
    return data;
  }

  // CSS and JS bundles are built in memory at boot and rebuilt by flush() (Delete cache /
  // npm run flush), so an updated IDE is served without restarting 8080 / 8090 / 9000+.
  let cssBundle = "";
  let jsBundle = "";
  let buildId = "";
  let builtAt = 0;
  let buildMs = 0;

  function build() {
    const started = Date.now();
    const cssFiles = liveList(fs, "CSS_FILES", CSS_FILES);
    const listed = liveList(fs, "BUNDLE_MODULE_FILES", BUNDLE_MODULE_FILES);
    // module loader, then the language packs (they localize everything mounted after them)
    const moduleFiles = [listed[0], ...langFiles(fs), ...listed.slice(1)];
    // the CSS is inlined into the page: url("./x") of a file (codicon.ttf) must point at the
    // file's own folder, not at the page
    cssBundle = cssFiles.map((f) => {
      const dir = "/" + f.replace(/[^/]*$/, "");
      return (readPublic(f) || "").replace(/url\(\s*(["']?)\.\/([^)"']+)\1\s*\)/g, (m, q, rel) => `url("${dir}${rel}")`);
    }).join("\n");
    jsBundle = [defaultThemeScript(fs), ...moduleFiles.map((f) => readPublic(f) || "")]
      .join("\n")
      .replace(/<\/script/gi, "<\\/script");
    readPublic("vendor/vue.global.prod.js"); // pre-warm the Vue runtime
    buildId = fnv1a(version + "\n" + cssBundle + "\n" + jsBundle);
    builtAt = Date.now();
    buildMs = builtAt - started;
  }

  /* Watcher state is declared before the first startWatcher() call below (a `let` used
   * earlier would be a temporal-dead-zone ReferenceError). */
  let watcherTimer = null;
  let lastFingerprint = "";

  build();
  startWatcher(); // dev convenience: rebuild the in-memory bundle when a bundled file changes on disk

  /** Drop every cached file and rebuild the bundles from disk. */
  function flush() {
    const before = buildId;
    const files = fileCache.size;
    fileCache.clear();
    build();
    startWatcher(); // re-baseline the mtime fingerprint so the edit that triggered this isn't re-detected
    return { ok: true, version, previousBuildId: before, buildId, changed: before !== buildId, filesDropped: files, buildMs };
  }

  function buildInfo() {
    return { version, buildId, builtAt, buildMs };
  }

  /* ---- Dev auto-reload ----
   * jsBundle / cssBundle are built once at boot, so a frontend edit (public/src/**,
   * lang/**, styles/**) never reaches the browser until someone flushes — a disk fix
   * silently stays stale. Watch the mtimes of exactly the files build() reads and
   * flush() on change, so an edit goes live on the next reload with no manual 🧹.
   * Fail-safe: engines without statSync/getComputedStyle timers (some mbjs/Android
   * targets) just never start the watcher; production behaviour is unchanged. */

  function watchFiles() {
    const listed = liveList(fs, "BUNDLE_MODULE_FILES", BUNDLE_MODULE_FILES);
    return [...CSS_FILES, ...listed, ...langFiles(fs), ...DEFAULT_THEME_FILES];
  }

  function mtimeOf(relPath) {
    for (const root of PUBLIC_ROOTS) {
      try {
        const st = typeof fs.statSync === "function" ? fs.statSync(root + relPath) : null;
        if (st) return typeof st.mtimeMs === "number" ? st.mtimeMs : (st.mtime ? Number(new Date(st.mtime).getTime()) : 0);
      } catch {
        /* not at this root; try the next */
      }
    }
    return -1; // missing files still contribute a stable value to the fingerprint
  }

  function fingerprint() {
    const files = watchFiles();
    let out = files.length + ":";
    for (const f of files) out += mtimeOf(f) + ",";
    return out;
  }

  function startWatcher() {
    if (!autoReload) return;
    if (watcherTimer) return; // already watching (a flush() restarts it)
    if (typeof fs.statSync !== "function" || typeof globalThis === "undefined" || typeof globalThis.setInterval !== "function") return;
    lastFingerprint = fingerprint();
    try {
      watcherTimer = globalThis.setInterval(() => {
        let fp = "";
        try {
          fp = fingerprint();
        } catch {
          return; // transient fs error: keep the current bundle, retry next tick
        }
        if (fp !== lastFingerprint) {
          flush(); // restarts the watcher with a fresh baseline
        }
      }, 1000);
    } catch {
      watcherTimer = null; // timers unavailable: fall back to manual flush only
    }
  }

  function renderHtml(bootstrapPayload) {
    const safeBootstrap = JSON.stringify(bootstrapPayload || {}).replace(/</g, "\\u003c");
    const safeFavicon = String(faviconUrl || "/favicon.svg").replace(/"/g, "&quot;");
    const iconType = safeFavicon.startsWith("data:image/png") ? "image/png" : "image/svg+xml";
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content" />
    <title>MochiBerry BundleIDE (MBBIDE) v${version}</title>
    <meta name="mbbide-build" content="${buildId}" />
    <link rel="icon" type="${iconType}" href="${safeFavicon}" />
    <link rel="shortcut icon" type="${iconType}" href="${safeFavicon}" />
    <style>${cssBundle}</style>
    <script src="/vendor/vue.global.prod.js?v=${buildId}"></script>
    <script src="/vendor/qrcode.js?v=${buildId}"></script>
    <script src="/vendor/xterm.js?v=${buildId}"></script>
    <script src="/vendor/addon-fit.js?v=${buildId}"></script>
  </head>
  <body>
    <div id="app"></div>
    <script>window.__MBBIDE_BOOTSTRAP__ = ${safeBootstrap};window.__MBBIDE_BUILD__ = ${JSON.stringify({ version, buildId })};</script>
    <script>${jsBundle}</script>
  </body>
</html>`;
  }

  return {
    readPublic,
    renderHtml,
    flush,
    buildInfo
  };
}
