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

const VENDOR_VUE_CANDIDATES = [
  "public/vendor/vue.global.prod.js"
];

const CSS_FILES = [
  "vendor/xterm.css",
  "styles/tokens.css",
  "styles/workbench.css",
  "styles/extra-keys.css",
  "styles/themes.css"
];

const BUNDLE_MODULE_FILES = [
  "src/moduleLoader.js",
  "src/constants/ideDefaults.js",
  "src/data/extensionsCatalog.js",
  "src/services/apiClient.js",
  "src/services/ideTrace.js",
  "src/services/featureFlags.js",
  "src/services/touchTiming.js",
  "src/services/mobileExtraKeys.js",
  "src/services/hermesjs.js",
  "src/services/hermesProviders.js",
  "src/services/agentDiary.js",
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
  "src/components/common/ContextMenu.js",
  "src/components/layout/TitleBar.js",
  "src/components/layout/ActionToolbar.js",
  "src/components/layout/ActivityBar.js",
  "src/components/layout/StatusBar.js",
  "src/components/workbench/MascotPolaroids.js",
  "src/components/workbench/SpiralSpine.js",
  "src/components/workbench/EditorTabs.js",
  "src/components/workbench/EditorBreadcrumbs.js",
  "src/components/workbench/CodeEditor.js",
  "src/components/workbench/MediaViewer.js",
  "src/components/workbench/ExtensionDetailView.js",
  "src/components/workbench/ExplorerSidebar.js",
  "src/components/workbench/SearchSidebar.js",
  "src/components/workbench/ScmSidebar.js",
  "src/components/workbench/GitDiffView.js",
  "src/components/workbench/AgentModelMenu.js",
  "src/components/workbench/RightPanel.js",
  "src/components/workbench/DebugSidebar.js",
  "src/components/workbench/RemoteSidebar.js",
  "src/components/workbench/ExtensionsSidebar.js",
  "src/components/workbench/EmptyEditorWelcome.js",
  "src/components/workbench/EditorGroupPane.js",
  "src/components/workbench/NotebookSpread.js",
  "src/components/terminal/TerminalPanel.js",
  "src/components/modals/BaseModal.js",
  "src/components/modals/MochiSetupModal.js",
  "src/components/modals/NewFileModal.js",
  "src/components/modals/NewFolderModal.js",
  "src/components/modals/NewProjectModal.js",
  "src/components/modals/LoadProjectModal.js",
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

export function createFrontendCache(fs, { faviconUrl = "/favicon.svg", version = "dev" } = {}) {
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
    cssBundle = cssFiles.map((f) => readPublic(f) || "").join("\n");
    jsBundle = [defaultThemeScript(fs), ...moduleFiles.map((f) => readPublic(f) || "")]
      .join("\n")
      .replace(/<\/script/gi, "<\\/script");
    readPublic("vendor/vue.global.prod.js"); // pre-warm the Vue runtime
    buildId = fnv1a(version + "\n" + cssBundle + "\n" + jsBundle);
    builtAt = Date.now();
    buildMs = builtAt - started;
  }
  build();

  /** Drop every cached file and rebuild the bundles from disk. */
  function flush() {
    const before = buildId;
    const files = fileCache.size;
    fileCache.clear();
    build();
    return { ok: true, version, previousBuildId: before, buildId, changed: before !== buildId, filesDropped: files, buildMs };
  }

  function buildInfo() {
    return { version, buildId, builtAt, buildMs };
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
