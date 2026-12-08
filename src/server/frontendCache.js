const PUBLIC_ROOTS = [
  "public/",
  "E:/mochiide/ide/public/",
  "../public/"
];

const VENDOR_VUE_CANDIDATES = [
  "public/vendor/vue.global.prod.js",
  "E:/mochiide/ide/public/vendor/vue.global.prod.js",
  "E:/bcf/sevm/examples/sevm-app/public/vue.global.prod.js",
  "E:/bcf/sevm/examples/sevm-notes/public/vue.global.prod.js"
];

const CSS_FILES = [
  "styles/tokens.css",
  "styles/workbench.css"
];

const BUNDLE_MODULE_FILES = [
  "src/moduleLoader.js",
  "src/constants/ideDefaults.js",
  "src/data/extensionsCatalog.js",
  "src/services/apiClient.js",
  "src/services/vscodeThemeEngine.js",
  "src/services/mochicodeShell.js",
  "src/services/vtScreen.js",
  "src/composables/useModals.js",
  "src/composables/useContextMenu.js",
  "src/composables/useMascots.js",
  "src/composables/useTerminal.js",
  "src/composables/useWorkspace.js",
  "src/composables/useExtensions.js",
  "src/composables/useMochiEngine.js",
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
  "src/components/workbench/DebugSidebar.js",
  "src/components/workbench/RemoteSidebar.js",
  "src/components/workbench/ExtensionsSidebar.js",
  "src/components/workbench/EmptyEditorWelcome.js",
  "src/components/workbench/NotebookSpread.js",
  "src/components/terminal/TerminalPanel.js",
  "src/components/modals/BaseModal.js",
  "src/components/modals/MochiSetupModal.js",
  "src/components/modals/NewFileModal.js",
  "src/components/modals/NewFolderModal.js",
  "src/components/modals/NewProjectModal.js",
  "src/components/modals/LoadProjectModal.js",
  "src/components/modals/GitCloneModal.js",
  "src/components/modals/RenameModal.js",
  "src/components/modals/HistoryModal.js",
  "src/components/modals/SettingsModal.js",
  "src/components/modals/RunOutputModal.js",
  "src/components/modals/MbjsLaunchModal.js",
  "src/components/modals/QrCodeModal.js",
  "src/components/modals/HvmBuildModal.js",
  "src/App.js",
  "src/main.js"
];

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

export function createFrontendCache(fs, { faviconUrl = "/favicon.svg" } = {}) {
  const fileCache = new Map();

  function readPublic(relPath) {
    const cleanRel = String(relPath).replace(/^\/+/, "");
    if (cleanRel.includes("..")) return null;
    if (fileCache.has(cleanRel)) return fileCache.get(cleanRel);

    const candidates =
      cleanRel === "vendor/vue.global.prod.js"
        ? VENDOR_VUE_CANDIDATES
        : PUBLIC_ROOTS.map((root) => root + cleanRel);

    const data = readFirst(fs, candidates);
    if (data !== null) {
      fileCache.set(cleanRel, data);
    }
    return data;
  }

  // Pre-build CSS and JS bundles once in memory at server boot
  const cssBundle = CSS_FILES.map((f) => readPublic(f) || "").join("\n");
  const jsBundle = BUNDLE_MODULE_FILES
    .map((f) => readPublic(f) || "")
    .join("\n")
    .replace(/<\/script/gi, "<\\/script");

  // Pre-warm Vue runtime in memory
  readPublic("vendor/vue.global.prod.js");

  function renderHtml(bootstrapPayload) {
    const safeBootstrap = JSON.stringify(bootstrapPayload || {}).replace(/</g, "\\u003c");
    const safeFavicon = String(faviconUrl || "/favicon.svg").replace(/"/g, "&quot;");
    const iconType = safeFavicon.startsWith("data:image/png") ? "image/png" : "image/svg+xml";
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MochiBerry BundleIDE (MBBIDE)</title>
    <link rel="icon" type="${iconType}" href="${safeFavicon}" />
    <link rel="shortcut icon" type="${iconType}" href="${safeFavicon}" />
    <style>${cssBundle}</style>
    <script src="/vendor/vue.global.prod.js"></script>
    <script src="/vendor/qrcode.js"></script>
  </head>
  <body>
    <div id="app"></div>
    <script>window.__MBBIDE_BOOTSTRAP__ = ${safeBootstrap};</script>
    <script>${jsBundle}</script>
  </body>
</html>`;
  }

  return {
    readPublic,
    renderHtml
  };
}
