window.__MBB.define("App", (require, _exports, module) => {
  const TitleBar = require("components/layout/TitleBar");
  const ActionToolbar = require("components/layout/ActionToolbar");
  const ActivityBar = require("components/layout/ActivityBar");
  const StatusBar = require("components/layout/StatusBar");
  const NotificationCenter = require("components/layout/NotificationCenter");
  const { notify } = require("services/notifications");
  const NotebookSpread = require("components/workbench/NotebookSpread");
  const RightPanel = require("components/workbench/RightPanel");
  const TerminalPanel = require("components/terminal/TerminalPanel");
  const ContextMenu = require("components/common/ContextMenu");
  const MochiSetupModal = require("components/modals/MochiSetupModal");
  const NewFileModal = require("components/modals/NewFileModal");
  const NewFolderModal = require("components/modals/NewFolderModal");
  const NewProjectModal = require("components/modals/NewProjectModal");
  const LoadProjectModal = require("components/modals/LoadProjectModal");
  const WorkspaceManagerModal = require("components/modals/WorkspaceManagerModal");
  const projectLock = require("services/projectLock");
  const GitCloneModal = require("components/modals/GitCloneModal");
  const FolderPickerModal = require("components/modals/FolderPickerModal");
  const RenameModal = require("components/modals/RenameModal");
  const HistoryModal = require("components/modals/HistoryModal");
  const SettingsModal = require("components/modals/SettingsModal");
  const RunOutputModal = require("components/modals/RunOutputModal");
  const MbjsLaunchModal = require("components/modals/MbjsLaunchModal");
  const CommandPalette = require("components/modals/CommandPalette");
  const StarterPackModal = require("components/modals/StarterPackModal");
  const starterPack = require("services/starterPack");
  const windowFrame = require("services/windowFrame");

  const { apiClient } = require("services/apiClient");
  const { useWorkspace } = require("composables/useWorkspace");
  const { useExtensions } = require("composables/useExtensions");
  const { useMochiEngine } = require("composables/useMochiEngine");
  const { useMascots } = require("composables/useMascots");
  const { useModals } = require("composables/useModals");
  const { useContextMenu } = require("composables/useContextMenu");
  const { useTerminal } = require("composables/useTerminal");
  const { useEditorGroups } = require("composables/useEditorGroups");

  const { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "App",
    components: {
      TitleBar,
      ActionToolbar,
      ActivityBar,
      StatusBar,
      NotificationCenter,
      NotebookSpread,
      RightPanel,
      TerminalPanel,
      ContextMenu,
      MochiSetupModal,
      StarterPackModal,
      NewFileModal,
      NewFolderModal,
      NewProjectModal,
      LoadProjectModal,
      WorkspaceManagerModal,
      GitCloneModal,
      FolderPickerModal,
      RenameModal,
      HistoryModal,
      SettingsModal,
      RunOutputModal,
      MbjsLaunchModal,
      CommandPalette
    },
    setup() {
      const isMaximized = ref(false);
      const isMinimized = ref(false);
      const notebookRef = ref(null);
      const cssZoomPct = ref(100);
      const activeSidebarView = ref("explorer");
      const RIGHT_PANEL_OPEN_KEY = "mbbide_right_panel_open_v1";
      const rightPanelOpen = ref((() => {
        try { return window.localStorage.getItem(RIGHT_PANEL_OPEN_KEY) === "1"; } catch (_e) { return false; }
      })());
      watch(rightPanelOpen, (open) => {
        try { window.localStorage.setItem(RIGHT_PANEL_OPEN_KEY, open ? "1" : "0"); } catch (_e) { /* storage unavailable */ }
      }, { flush: "sync" });
      const primarySidebarVisible = ref(true);

      const workspace = useWorkspace();
      const editorGroups = useEditorGroups({
        files: workspace.files,
        openTabKeys: workspace.openTabKeys,
        activeFileKey: workspace.activeFileKey
      });
      const extensionsMgr = useExtensions();
      const engine = useMochiEngine();
      const mascots = useMascots();
      const modals = useModals();
      const contextMenu = useContextMenu();
      const terminal = useTerminal();

      /* every mbjs run ends in a notification (VS Code: the bell), with a way to its output */
      watch(
        () => engine.lastRunResult.value,
        (r) => {
          if (!r) return;
          const file = String(r.filePath || "").split("/").pop() || "mbjs";
          const firstErr = String(r.stderr || r.error || "").split("\n").find((l) => l.trim()) || "";
          notify({
            severity: r.ok === false ? "error" : "info",
            message: r.ok === false ? `Run failed: ${file}` : `Run finished: ${file}`,
            detail: [r.exitCode != null ? `exit ${r.exitCode}` : "", r.durationMs != null ? `${r.durationMs} ms` : "", firstErr.slice(0, 160)].filter(Boolean).join(" · "),
            source: "mbjs",
            actions: [{ label: "Show Output", run: () => showPanelView("mochi") }]
          });
        }
      );

      terminal.setMochiShellContext({
        workspace,
        engine,
        mascots,
        modals,
        terminal
      });

      // Hydrate synchronously from server-injected bootstrap payload if present
      if (window.__MBBIDE_BOOTSTRAP__) {
        const boot = window.__MBBIDE_BOOTSTRAP__;
        if (boot.workspace) workspace.hydrateWorkspace(boot.workspace, { restoreSession: true });
        if (boot.engineStatus) engine.hydrateEngineStatus(boot.engineStatus);
        /* Owner lease: heartbeat keeps this session the holder; a read-only
         * session (another device holds the workspace) is told up front and
         * offered takeover with the owner token instead of failing later. */
        try {
          const { apiClient } = require("services/apiClient");
          const beat = () => apiClient.ownerHeartbeat().catch(() => {});
          beat();
          window.setInterval(beat, 20000);
          if (boot.ownerAccess && boot.ownerAccess.mode === "readonly") {
            notify({
              severity: "warning",
              source: "Owner workspace",
              message: "Workspace sedang dibuka di perangkat lain — sesi ini hanya-baca.",
              detail: "Simpan/run/terminal/MCP ditolak sampai sesi ini mengambil alih dengan owner token, atau sesi lain berhenti (lease kedaluwarsa).",
              actions: [{
                label: "Ambil alih…",
                run: async () => {
                  const token = window.prompt("Owner token (dari file owner.token di host):", "");
                  if (!token) return;
                  try {
                    await apiClient.ownerTakeover(token);
                    window.location.reload();
                  } catch (err) {
                    notify({ severity: "error", source: "Owner workspace", message: String(err && err.message ? err.message : err) });
                  }
                }
              }]
            });
          }
        } catch { /* owner lease is best-effort in the UI; the server enforces it */ }
      }

      function getEditorComponent() {
        return notebookRef.value?.codeEditorRef || null;
      }

      function copyText(text) {
        if (!text) return;
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
      }

      function toggleMinimize() {
        isMinimized.value = !isMinimized.value;
      }

      function toggleMaximize() {
        isMinimized.value = false;
        isMaximized.value = !isMaximized.value;
      }

      /* ---- the window frame (services/windowFrame): transparent background, move / resize, close ---- */
      const transparentBg = windowFrame.transparent;
      const nativeFloating = windowFrame.nativeFloating;
      const lockPrompt = projectLock.prompt;
      const lockPassword = ref("");
      function submitLockPassword() { const v = lockPassword.value; lockPassword.value = ""; projectLock.answer(v); }
      function cancelLockPassword() { lockPassword.value = ""; projectLock.answer(""); }
      function onWorkspaceManagerChanged(ws) {
        if (ws) workspace.hydrateWorkspace(ws, { freshOpen: !ws.projectOpen });
      }
      const windowDirs = windowFrame.DIRS;
      const windowFrameStyle = computed(() => windowFrame.frameStyle(isMaximized.value, isMinimized.value));
      watch(isMaximized, (on) => {
        if (nativeFloating.value) windowFrame.setNativeFullscreen(on);
      });
      watch(nativeFloating, (on) => {
        if (on) windowFrame.setNativeFullscreen(isMaximized.value);
      });
      window.addEventListener("mochi-floating-fullscreen", (e) => {
        if (e.detail) isMaximized.value = Boolean(e.detail.on);
      });
      function startWindowDrag(dir, ev) {
        windowFrame.startDrag(dir, ev, { maximized: isMaximized.value, minimized: isMinimized.value });
      }
      function onTitleBarPointerDown(ev) { startWindowDrag("move", ev); }
      function onTitleBarDblClick(ev) {
        if (ev.target.closest("button, input, select, textarea, a")) return;
        toggleMaximize();
      }
      function toggleTransparentBackground() {
        windowFrame.toggleTransparent();
        require("services/notifications").notify({
          message: windowFrame.transparent.value ? "Transparent background: on. Drag the title bar to move the window, its edges to resize it." : "Transparent background: off.",
          severity: "info",
          source: "Window"
        });
      }
      /* X (and the Android back key): unsaved files ask first, like VS Code; otherwise the IDE closes */
      const closePrompt = ref(false);
      const closeBusy = ref(false);
      function exitApp() {
        closePrompt.value = false;
        const bridge = window.MochiAndroid;
        if (bridge && typeof bridge.exitApp === "function") { bridge.exitApp(); return; }
        window.close(); // a window opened as an app (Edge --app, the launcher) closes
        window.setTimeout(() => { if (!window.closed) closedScreen.value = true; }, 250);
      }
      const closedScreen = ref(false);
      function requestCloseWindow() {
        if (workspace.dirtyKeys.value.length) closePrompt.value = true;
        else exitApp();
      }
      async function closeSaveAll() {
        closeBusy.value = true;
        try { await workspace.saveAll(); } finally { closeBusy.value = false; }
        if (!workspace.dirtyKeys.value.length) exitApp();
      }
      window.mbbideRequestClose = () => { if (closePrompt.value) closePrompt.value = false; else requestCloseWindow(); return true; };

      function resetWindow() {
        isMinimized.value = false;
        isMaximized.value = false;
        modals.closeModal();
        contextMenu.closeMenu();
        workspace.closeExplorerDrawer();
      }

      const runOutputText = computed(() => {
        const r = engine.lastRunResult?.value;
        if (!r) return "";
        const parts = [];
        if (typeof r.output === "string") parts.push(r.output);
        else if (r.output != null) parts.push(String(JSON.stringify(r.output, null, 2)));
        if (r.stderr) parts.push(`stderr:\n${r.stderr}`);
        else if (r.error) parts.push(`error:\n${r.error}`);
        return parts.join("\n").trim() || (r.ok ? "Run finished with no output." : "Run failed.");
      });

      function togglePrimarySidebar() {
        primarySidebarVisible.value = !primarySidebarVisible.value;
      }

      function toggleBottomPanel() {
        terminal.toggleTerminal();
      }

      function toggleRightPanel() {
        rightPanelOpen.value = !rightPanelOpen.value;
      }

      function handleOpenScm() {
        activeSidebarView.value = "scm";
        primarySidebarVisible.value = true;
      }

      async function handleCloneRequest(payload) {
        const result = await workspace.cloneRepository(payload || {});
        if (result && result.ok === false) {
          window.alert(`Git clone failed:\n${result.error || "Unknown error"}`);
        }
        return result;
      }

      function handleLoadFolder() {
        modals.closeModal();
        modals.openModal("folderPicker");
      }

      async function handleOpenFolderFromDisk(folderPath) {
        const result = await workspace.openFolderFromDisk(folderPath || "");
        modals.closeModal();
        if (result && result.ok === false) {
          window.alert(`Load Folder failed:\n${result.error || "Unknown error"}`);
        }
        return result;
      }

      async function handleOpenGitDiff(payload) {
        await workspace.openGitDiff(payload || {});
        // With split editors, show the diff in the focused group (VSCode-like).
        const key = workspace.activeFileKey?.value;
        if (key && String(key).startsWith("__gitdiff__:")) editorGroups.adoptFromMain(key);
      }

      function handleSelectFile(key) {
        if (editorGroups.openInFocused(key)) {
          const f = workspace.files.value[key];
          if (f && f.diskMedia && !f.mediaUrl) workspace.loadMediaFileContent(key);
          return;
        }
        workspace.selectFile(key);
      }

      function handleLoadMedia(key) {
        workspace.loadMediaFileContent(key);
      }

      function handleCloseGitDiff() {
        const key = workspace.activeFileKey?.value;
        if (key && String(key).startsWith("__gitdiff__:")) {
          workspace.closeTab(key);
        }
      }

      /* Explorer ⟳ (VS Code "Refresh Explorer"): re-read the tree from disk; unsaved files are kept */
      async function handleRefreshExplorer() {
        if ((workspace.dirtyKeys?.value || []).length) return; // never clobber unsaved edits
        try { await workspace.loadFromServer({ preserveView: true }); } catch { /* keep current tree */ }
        handleRefreshScm();
      }

      function handleCreateEntry({ type, path }) {
        if (type === "folder") workspace.createNewFolder(path);
        else workspace.createNewFile(path);
      }

      async function handleMoveEntries(payload) {
        await workspace.moveExplorerEntries(payload);
        handleRefreshScm();
      }

      /* Explorer keyboard / panes (VS Code parity) */
      async function handleRenameEntry(payload) {
        if (await workspace.renameExplorerEntry(payload)) handleRefreshScm();
      }
      function handleClipboardEntries({ mode, items }) {
        workspace.setExplorerClipboard(mode, items);
      }
      async function handlePasteEntries({ targetFolder }) {
        if (await workspace.pasteFromClipboard(targetFolder || "")) handleRefreshScm();
      }
      async function handleExplorerUndo(redo) {
        if (await (redo ? workspace.redoExplorer() : workspace.undoExplorer())) handleRefreshScm();
      }
      function handleOpenToSide(key) {
        if (!key) return;
        const id = editorGroups.splitRight();
        if (id && editorGroups.openInFocused(key)) {
          const f = workspace.files.value[key];
          if (f && f.diskMedia && !f.mediaUrl) workspace.loadMediaFileContent(key);
          return;
        }
        handleSelectFile(key);
      }
      function handleOpenDiffDocument(payload) {
        workspace.openDiffDocument(payload || {});
        const key = workspace.activeFileKey?.value;
        if (key && String(key).startsWith("__gitdiff__:")) editorGroups.adoptFromMain(key);
      }
      function handleRestoreContent({ key, content }) {
        if (!key || !workspace.files.value[key]) return;
        workspace.updateFileContentByKey(key, content);
        notify({ message: "Contents restored from Local History.", severity: "info", source: "Timeline" });
      }
      const startInlineRename = (path) => window.dispatchEvent(new CustomEvent("mbbide:explorer-rename", { detail: { path } }));

      /* status bar >< : the Remote Explorer (VS Code "Open a Remote Window") */
      function handleOpenRemote() {
        activeSidebarView.value = "remote";
        primarySidebarVisible.value = true;
      }

      function handleRefreshScm() {
        window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
      }

      function handleOpenRunOutput() {
        modals.openModal("runOutput");
      }

      function handleFocusExplorer() {
        modals.closeModal();
        activeSidebarView.value = "explorer";
        workspace.toggleExplorerDrawer();
      }

      function handleSelectSidebar(view) {
        modals.closeModal();
        if (activeSidebarView.value === view) {
          workspace.toggleExplorerDrawer();
          return;
        }
        activeSidebarView.value = view;
        if (window.innerWidth <= 900) {
          workspace.isExplorerDrawerOpen.value = true;
        }
      }

      function handleJumpToSearchResult(hit) {
        if (!hit || !hit.key) return;
        workspace.selectFile(hit.key);
        setTimeout(() => {
          getEditorComponent()?.revealRange?.(hit.startIdx || 0, hit.length || 0);
        }, 40);
      }

      function handleUpdateFileContent({ key, content }) {
        workspace.updateFileContentByKey(key, content);
      }

      function handleOpenExtension(extId) {
        activeSidebarView.value = "extensions";
        extensionsMgr.selectedExtId.value = extId || "";
        const found =
          extensionsMgr.extensions.value.find((e) => e.id === extId) ||
          extensionsMgr.marketplaceResults.value.find((e) => e.id === extId);
        if (found) {
          handleOpenExtensionPreview(found);
        }
      }

      function handleOpenExtensionPreview(extObj) {
        if (!extObj?.id) return;
        workspace.openExtensionTab(extObj);
        extensionsMgr.loadExtensionPreviewDetails(extObj);
      }

      function handleCursorChange({ line, col }) {
        workspace.updateCursor(line, col);
      }

      function handlePickMascot({ slot, file }) {
        mascots.setCustomImage(slot, file);
      }

      function applyBodyFallbackZoom(pct) {
        // --mbb-zoom: CSS that must stay in screen pixels under body zoom (the Android
        // system-bar insets) divides by it; otherwise zooming out slides the IDE under the bars.
        if (pct === 100) {
          document.documentElement.style.removeProperty("--mbb-zoom");
          document.documentElement.style.zoom = "";
          document.body.style.zoom = "";
          document.body.style.width = "";
          document.body.style.height = "";
          return;
        }
        const z = pct / 100;
        document.documentElement.style.setProperty("--mbb-zoom", String(z));
        document.documentElement.style.zoom = "";
        document.body.style.zoom = String(z);
        document.body.style.width = `${(100 / z).toFixed(4)}vw`;
        document.body.style.height = `${(100 / z).toFixed(4)}dvh`;
      }

      async function handleBrowserZoom(action = "reset") {
        const beforeDpr = window.devicePixelRatio || 1;
        const beforeWidth = window.innerWidth;

        let nativeTriggered = false;
        try {
          const res = await apiClient.triggerBrowserZoom(action);
          nativeTriggered = Boolean(res && res.triggered);
        } catch {
          nativeTriggered = false;
        }

        if (nativeTriggered) {
          await new Promise((resolve) => setTimeout(resolve, 160));
          const afterDpr = window.devicePixelRatio || 1;
          const afterWidth = window.innerWidth;
          if (Math.abs(afterDpr - beforeDpr) > 0.001 || afterWidth !== beforeWidth) {
            cssZoomPct.value = 100;
            applyBodyFallbackZoom(100);
            return;
          }
        }

        // Fallback proportional full-viewport zoom if native Chrome shortcut did not fire
        if (action === "in") {
          cssZoomPct.value = Math.min(200, cssZoomPct.value + 10);
        } else if (action === "out") {
          cssZoomPct.value = Math.max(50, cssZoomPct.value - 10);
        } else {
          cssZoomPct.value = 100;
        }
        applyBodyFallbackZoom(cssZoomPct.value);
      }

      function openMbjsLauncher(targetTabId = null) {
        modals.openModal("mbjsLaunch", { targetTabId });
      }

      function handleLaunchMbjs(options) {
        const targetTabId = modals.modalPayload.value?.targetTabId || null;
        if (targetTabId) {
          terminal.toggleTabShellMode(targetTabId, options);
        } else {
          terminal.createTerminalTab("mbjs", options);
        }
      }

      function handleRunApp() {
        engine.runActiveFile({
          activeFile: workspace.activeFile.value,
          files: workspace.files.value,
          setupState: workspace.setupState
        });
      }

      async function handleMenuCommand(cmdId) {
        const editor = getEditorComponent();

        switch (cmdId) {
          case "newFile":
            modals.openModal("newFile");
            break;
          case "newFolder":
            modals.openModal("newFolder");
            break;
          case "newProject":
            modals.openModal("newProject");
            break;
          case "loadProject":
            modals.openModal("loadProject");
            break;
          case "gitClone":
            modals.openModal("gitClone");
            break;
          case "mochiSetup":
            modals.openModal("mochiSetup");
            break;
          case "history":
            modals.openModal("history");
            break;
          case "settings":
            modals.openModal("settings");
            break;
          case "newMochicodeTab":
            terminal.createTerminalTab("mochicode");
            break;
          case "openMcpSettings":
            modals.openModal("settings", { section: "mcp" });
            break;
          case "openInspectorSettings":
            modals.openModal("settings", { section: "mcp" });
            break;
          case "openBackupSettings":
            modals.openModal("settings", { section: "backup" });
            break;
          case "colorTheme":
            // Settings opens on the Theme Studio gallery
            modals.openModal("settings");
            window.setTimeout(() => {
              const g = document.querySelector(".theme-gallery");
              if (g) {
                g.scrollIntoView({ block: "start" });
                const q = g.querySelector(".theme-gallery-search");
                if (q && window.innerWidth > 900) q.focus();
              }
            }, 60);
            break;
          case "openRunOutput":
            modals.openModal("runOutput");
            break;
          case "newTerminal":
            terminal.createTerminalTab("mochicode");
            break;
          case "newMbjsTerminal":
            openMbjsLauncher(null);
            break;
          case "toggleTerminal":
            terminal.toggleTerminal();
            break;
          case "clearTerminal":
            terminal.clearTerminal();
            break;
          case "closeTab":
            if (workspace.activeFileKey.value) {
              workspace.closeTab(workspace.activeFileKey.value);
            }
            break;
          case "closeAllTabs":
            workspace.closeAllTabs();
            break;
          case "returnMain":
            workspace.returnToMain();
            break;
          case "undo":
            document.execCommand("undo");
            break;
          case "redo":
            document.execCommand("redo");
            break;
          case "cut": {
            const selected = editor?.getSelectionText() || "";
            if (selected) {
              copyText(selected);
              editor?.replaceSelection("");
            }
            break;
          }
          case "copy": {
            const selected = editor?.getSelectionText() || "";
            if (selected) copyText(selected);
            break;
          }
          case "paste":
            if (navigator.clipboard?.readText && editor) {
              try {
                const clip = await navigator.clipboard.readText();
                editor.replaceSelection(clip);
              } catch {
                /* clipboard read denied */
              }
            }
            break;
          case "selectAll":
            editor?.selectAll();
            break;
          case "toggleExplorer":
            workspace.toggleExplorerDrawer();
            break;
          case "toggleStatusBar":
            workspace.statusBarVisible.value = !workspace.statusBarVisible.value;
            break;
          case "save":
            workspace.saveActive();
            break;
          case "saveAs":
            workspace.saveActiveAs();
            break;
          case "saveAll":
            workspace.saveAll();
            break;
          case "toggleAutoSave": {
            const ff = window.__MBB.require("services/featureFlags");
            workspace.setAutoSave(!ff.flags.autoSave);
            break;
          }
          case "toggleEditorMenuButton": {
            const ff = window.__MBB.require("services/featureFlags");
            ff.setFlag("editorMenuButton", !ff.flags.editorMenuButton);
            break;
          }
          case "collapseFolders":
            workspace.collapseAllFolders();
            break;
          case "fontSmall":
            workspace.editorFontSize.value = "12px";
            break;
          case "fontNormal":
            workspace.editorFontSize.value = "13.5px";
            break;
          case "fontLarge":
            workspace.editorFontSize.value = "16px";
            break;
          case "zoomOut":
            await handleBrowserZoom("out");
            break;
          case "zoomIn":
            await handleBrowserZoom("in");
            break;
          case "zoomReset":
            await handleBrowserZoom("reset");
            break;
          case "runApp":
            handleRunApp();
            break;
          case "runSample":
            await engine.runSampleSnippet(workspace.setupState);
            break;
          case "nextTab":
            workspace.cycleTab(1);
            break;
          case "prevTab":
            workspace.cycleTab(-1);
            break;
          case "focusEditor":
            editor?.focusEditor();
            break;
        }
      }

      /* ---------------- command palette (VS Code style) ---------------- */
      const paletteOpen = ref(false);
      const paletteMode = ref("file"); // "file" (Ctrl+P) | "command" (F1 / Ctrl+Shift+P)

      function openPalette(mode = "file") {
        paletteMode.value = mode;
        paletteOpen.value = true;
      }
      function closePalette() {
        paletteOpen.value = false;
      }

      /* every file the workspace knows (open tabs first) */
      const paletteFiles = computed(() => {
        const open = new Set(workspace.openTabKeys.value || []);
        return Object.entries(workspace.files.value || {}).map(([key, f]) => ({
          key,
          path: String(f.path || key),
          mediaKind: f.mediaKind || null,
          isOpen: open.has(key)
        }));
      });

      /* symbols of the open files: functions, classes, methods, constants */
      const SYMBOL_RE = [
        { kind: "function", re: /(?:^|\s)(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/ },
        { kind: "method", re: /(?:^|\s)(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/ },
        { kind: "class", re: /(?:^|\s)(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/ },
        { kind: "constant", re: /(?:^|\s)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/ },
        { kind: "function", re: /^\s*def\s+([A-Za-z_][\w]*)/ },
        { kind: "function", re: /^\s*(?:pub\s+)?fn\s+([A-Za-z_][\w]*)/ },
        { kind: "section", re: /^\s*#\s+(.+)$/ }
      ];
      const paletteSymbols = computed(() => {
        const out = [];
        const activeKey = workspace.activeFileKey.value;
        const keys = workspace.openTabKeys.value || [];
        for (const key of keys) {
          const file = (workspace.files.value || {})[key];
          const content = typeof file?.content === "string" ? file.content : "";
          if (!content) continue;
          const lines = content.split("\n");
          const seen = new Set();
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            for (const { kind, re } of SYMBOL_RE) {
              const m = re.exec(line);
              if (!m) continue;
              const name = String(m[1] || "").trim();
              if (!name || name.length > 80) continue;
              const id = `${key}:${name}:${i}`;
              if (seen.has(id)) continue;
              seen.add(id);
              out.push({
                name,
                kind,
                fileKey: key,
                path: String(file.path || key),
                line: i + 1,
                index: line.indexOf(name) >= 0 ? line.indexOf(name) : 0,
                inActiveFile: key === activeKey
              });
            }
          }
        }
        return out;
      });

      /* VS Code-ish command list (id -> the existing menu commands) */
      const paletteCommands = computed(() => [
        { id: "newFile", icon: "📄", title: "File: New File", category: "File", shortcut: "" },
        { id: "newFolder", icon: "📁", title: "File: New Folder", category: "File", shortcut: "" },
        { id: "save", icon: "💾", title: "File: Save", category: "File", shortcut: "Ctrl+S" },
        { id: "saveAs", icon: "💾", title: "File: Save As...", category: "File", shortcut: "Ctrl+Shift+S" },
        { id: "saveAll", icon: "💾", title: "File: Save All", category: "File", shortcut: "Ctrl+Alt+S" },
        { id: "closeTab", icon: "✖", title: "View: Close Editor", category: "View", shortcut: "Ctrl+W" },
        { id: "closeAllTabs", icon: "✖", title: "View: Close All Editors", category: "View", shortcut: "" },
        { id: "nextTab", icon: "➡", title: "View: Open Next Editor", category: "View", shortcut: "Ctrl+Tab" },
        { id: "prevTab", icon: "⬅", title: "View: Open Previous Editor", category: "View", shortcut: "Ctrl+Shift+Tab" },
        { id: "splitRight", icon: "↔", title: "View: Split Editor Right", category: "View", shortcut: "Ctrl+\\" },
        { id: "splitDown", icon: "↕", title: "View: Split Editor Down", category: "View", shortcut: "Ctrl+Shift+\\" },
        { id: "toggleExplorer", icon: "📂", title: "View: Toggle Explorer", category: "View", shortcut: "Ctrl+B" },
        { id: "toggleTerminal", icon: "💻", title: "View: Toggle Terminal", category: "View", shortcut: "Ctrl+`" },
        { id: "toggleRightPanel", icon: "🤖", title: "View: Toggle Agent Panel", category: "View", shortcut: "Ctrl+Alt+B" },
        { id: "toggleStatusBar", icon: "📊", title: "View: Toggle Status Bar", category: "View", shortcut: "" },
        { id: "resetLayout", icon: "🧹", title: "View: Reset Layout", category: "View", shortcut: "" },
        { id: "colorTheme", icon: "🎨", title: "Preferences: Color Theme", category: "Preferences", shortcut: "Ctrl+K Ctrl+T" },
        { id: "themeModeAuto", icon: "🌗", title: "Preferences: Color Theme Mode: Auto (Follow System)", category: "Preferences", shortcut: "" },
        { id: "themeModeManual", icon: "🎨", title: "Preferences: Color Theme Mode: Manual", category: "Preferences", shortcut: "" },
        { id: "toggleAutoDetectColorScheme", icon: "🌓", title: "Preferences: Toggle Auto Detect Color Scheme", category: "Preferences", shortcut: "" },
        { id: "starterPack", icon: "🌱", title: "Welcome: Open Starter Pack", category: "Welcome", shortcut: "" },
        { id: "toggleTransparentBackground", icon: "🪟", title: "Preferences: Make to transparent background", category: "Preferences", shortcut: "" },
        { id: "resetWindowPosition", icon: "🪟", title: "View: Reset Window Size and Position", category: "View", shortcut: "" },
        { id: "closeWindow", icon: "✖", title: "File: Close Window", category: "File", shortcut: "" },
        { id: "workspaceManager", icon: "🗂", title: "Workspaces: Open Workspace Manager", category: "Workspaces", shortcut: "" },
        ...(windowFrame.canFloat ? [
          { id: "switchToFloating", icon: "🪟", title: "View: Switch to floating", category: "View", shortcut: "" },
          { id: "switchToAppWindow", icon: "📱", title: "View: Switch to app window", category: "View", shortcut: "" }
        ] : []),
        { id: "settings", icon: "⚙️", title: "Preferences: Open Settings", category: "Preferences", shortcut: "" },
        { id: "toggleAutoSave", icon: "💾", title: "Preferences: Toggle Auto Save", category: "Preferences", shortcut: "" },
        { id: "newFile", icon: "📄", title: "Explorer: New File", category: "Explorer", shortcut: "" },
        { id: "newProject", icon: "✨", title: "Explorer: New Project", category: "Explorer", shortcut: "" },
        { id: "loadProject", icon: "📂", title: "Explorer: Load Project", category: "Explorer", shortcut: "" },
        { id: "gitClone", icon: "🔗", title: "Git: Clone Repository", category: "Git", shortcut: "" },
        { id: "openRunOutput", icon: "📤", title: "Run: Show Run Output", category: "Run", shortcut: "" },
        { id: "runApp", icon: "▶", title: "Run: Run Project", category: "Run", shortcut: "" },
        { id: "runSample", icon: "🧪", title: "Run: Run Sample Snippet", category: "Run", shortcut: "" },
        { id: "newTerminal", icon: "💻", title: "Terminal: New Terminal", category: "Terminal", shortcut: "" },
        { id: "newMbjsTerminal", icon: "🍡", title: "Terminal: New MochiBerry Terminal", category: "Terminal", shortcut: "" },
        { id: "clearTerminal", icon: "🧹", title: "Terminal: Clear Terminal", category: "Terminal", shortcut: "" },
        { id: "undo", icon: "↩️", title: "Edit: Undo", category: "Edit", shortcut: "Ctrl+Z" },
        { id: "redo", icon: "↪️", title: "Edit: Redo", category: "Edit", shortcut: "Ctrl+Y" },
        { id: "copy", icon: "📋", title: "Edit: Copy", category: "Edit", shortcut: "Ctrl+C" },
        { id: "cut", icon: "✂️", title: "Edit: Cut", category: "Edit", shortcut: "Ctrl+X" },
        { id: "paste", icon: "📌", title: "Edit: Paste", category: "Edit", shortcut: "Ctrl+V" },
        { id: "selectAll", icon: "🔲", title: "Edit: Select All", category: "Edit", shortcut: "Ctrl+A" },
        { id: "focusEditor", icon: "🎯", title: "Editor: Focus Editor", category: "Editor", shortcut: "" },
        { id: "zoomIn", icon: "➕", title: "View: Zoom In", category: "View", shortcut: "Ctrl+=" },
        { id: "zoomOut", icon: "➖", title: "View: Zoom Out", category: "View", shortcut: "Ctrl+-" },
        { id: "zoomReset", icon: "🔍", title: "View: Reset Zoom", category: "View", shortcut: "Ctrl+0" },
        { id: "history", icon: "🕒", title: "History: Open Recent Activity", category: "History", shortcut: "" },
        { id: "mochiSetup", icon: "🎀", title: "Mochi: Setup", category: "Mochi", shortcut: "" },
        { id: "newMochicodeTab", icon: "🍓", title: "Terminal: New MochiCode Shell", category: "Mochi", shortcut: "" },
        { id: "openMcpSettings", icon: "🔌", title: "Mochi: Open MCP & Agent Bridge Settings", category: "Mochi", shortcut: "" },
        { id: "openInspectorSettings", icon: "🔎", title: "Mochi: Open Inspector", category: "Mochi", shortcut: "" },
        { id: "openBackupSettings", icon: "💾", title: "Preferences: Backup & Restore", category: "Preferences", shortcut: "" },
        { id: "webSearch", icon: "🌐", title: "Web: Search the Internet", category: "Web", shortcut: "" },
        // VS Code workbench commands (workbench.action.*)
        { id: "toggleFullScreen", icon: "⛶", title: "View: Toggle Full Screen", category: "View", shortcut: "F11" },
        { id: "toggleKeyboard", icon: "⌨", title: "View: Toggle Keyboard (Extra Keys)", category: "View", shortcut: "" },
        { id: "toggleZenMode", icon: "🧘", title: "View: Toggle Zen Mode", category: "View", shortcut: "Ctrl+K Z" },
        { id: "togglePrimarySidebar", icon: "◧", title: "View: Toggle Primary Side Bar Visibility", category: "View", shortcut: "Ctrl+B" },
        { id: "togglePanel", icon: "⬓", title: "View: Toggle Panel Visibility", category: "View", shortcut: "Ctrl+J" },
        { id: "showExplorer", icon: "📂", title: "View: Show Explorer", category: "View", shortcut: "Ctrl+Shift+E" },
        { id: "showSearch", icon: "🔍", title: "View: Show Search", category: "View", shortcut: "Ctrl+Shift+F" },
        { id: "showScm", icon: "🌿", title: "View: Show Source Control", category: "View", shortcut: "Ctrl+Shift+G" },
        { id: "showDebug", icon: "🐞", title: "View: Show Run and Debug", category: "View", shortcut: "Ctrl+Shift+D" },
        { id: "showExtensions", icon: "🧩", title: "View: Show Extensions", category: "View", shortcut: "Ctrl+Shift+X" },
        { id: "showRemote", icon: "🖥️", title: "View: Show Remote Explorer", category: "View", shortcut: "" },
        { id: "showProblems", icon: "⚠", title: "View: Toggle Problems", category: "View", shortcut: "Ctrl+Shift+M" },
        { id: "showDebugConsole", icon: "🐛", title: "View: Toggle Debug Console", category: "View", shortcut: "Ctrl+Shift+Y" },
        { id: "showPorts", icon: "📡", title: "View: Show Ports", category: "View", shortcut: "" },
        { id: "gotoLine", icon: "↧", title: "Go to Line/Column...", category: "Go", shortcut: "Ctrl+G" },
        { id: "gotoSymbol", icon: "ƒ", title: "Go to Symbol in Editor...", category: "Go", shortcut: "Ctrl+Shift+O" },
        { id: "quickOpen", icon: "📄", title: "Go to File...", category: "Go", shortcut: "Ctrl+P" },
        { id: "showShortcuts", icon: "⌨", title: "Help: Keyboard Shortcuts Reference", category: "Help", shortcut: "Ctrl+K Ctrl+R" },
        { id: "reloadWindow", icon: "🔄", title: "Developer: Reload Window", category: "Developer", shortcut: "Ctrl+R" },
        { id: "showNotifications", icon: "🔔", title: "Notifications: Show Notifications", category: "Notifications", shortcut: "" },
        { id: "clearNotifications", icon: "🧹", title: "Notifications: Clear All Notifications", category: "Notifications", shortcut: "" },
        { id: "toggleDnd", icon: "🔕", title: "Notifications: Toggle Do Not Disturb Mode", category: "Notifications", shortcut: "" },
        { id: "markdownPreview", icon: "📖", title: "Markdown: Open Preview", category: "Markdown", shortcut: "Ctrl+Shift+V" },
        { id: "markdownPreviewSide", icon: "📖", title: "Markdown: Open Preview to the Side", category: "Markdown", shortcut: "Ctrl+K V" },
        { id: "htmlPreview", icon: "🧾", title: "HTML: Open Preview", category: "HTML", shortcut: "" },
        { id: "browserOpen", icon: "🌐", title: "MochiBrowser: Open URL...", category: "MochiBrowser", shortcut: "" },
        /* Commands contributed by installed extensions.
         * Two sources, because extensions register in both ways:
         *   - contributes.commands (manifest): id + human title + category. Present before the
         *     extension has ever been activated.
         *   - hostState.commands (runtime): ids registered through `commands.registerCommand`.
         *     GitLens registers 802 of these but declares only 20 in its manifest, so reading
         *     the manifest alone leaves 786 commands unreachable from the palette.
         * A command declared in both is listed once, with the human title from the manifest. */
        ...(extensionsMgr.extensions.value || [])
          .filter((ext) => ext.installed !== false && ext.enabled !== false)
          .flatMap((ext) => {
            const declared = (ext.contributes && ext.contributes.commands) || [];
            const runtimeIds = (ext.hostState && ext.hostState.commands) || [];
            const seen = new Set();
            const rows = [];

            for (const cmd of declared) {
              if (!cmd || !cmd.command || seen.has(cmd.command)) continue;
              seen.add(cmd.command);
              rows.push({
                id: `ext:${ext.id}:${cmd.command}`,
                icon: "🧩",
                title: `${cmd.category ? `${cmd.category}: ` : ""}${cmd.title || cmd.command}`,
                category: ext.name || ext.id,
                shortcut: "",
                extensionId: ext.id,
                commandId: cmd.command
              });
            }
            for (const commandId of runtimeIds) {
              if (typeof commandId !== "string" || !commandId || seen.has(commandId)) continue;
              seen.add(commandId);
              rows.push({
                id: `ext:${ext.id}:${commandId}`,
                icon: "🧩",
                /* runtime-only commands have no title, so derive a readable one from the id:
                 * "gitlens.action.openPullRequest" -> "gitlens action openPullRequest" */
                title: commandId.replace(/[.:]/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2"),
                category: ext.name || ext.id,
                shortcut: "",
                extensionId: ext.id,
                commandId
              });
            }
            return rows;
          })
      ]);

      /* README / Markdown + HTML preview of the active file, MochiBrowser tabs */
      const builtinExt = require("services/builtinExtensions");
      function previewKindFor(file) {
        const p = String((file && file.path) || "").toLowerCase();
        if (/\.(md|markdown|mdx)$/.test(p)) return "markdown";
        if (/\.(html?|xhtml|svg)$/.test(p)) return "html";
        return "";
      }
      function openPreview(kindWanted, toSide = false) {
        const key = workspace.activeFileKey.value;
        const file = key && workspace.files.value[key];
        if (file && file.isPreviewTab) return;
        const kind = kindWanted || previewKindFor(file);
        if (!file || !kind || (kindWanted && previewKindFor(file) && previewKindFor(file) !== kindWanted)) {
          notify({ message: "Open a Markdown or HTML file first.", severity: "info", source: "Preview" });
          return;
        }
        if (toSide) editorGroups.splitRight();
        workspace.openPreviewTab({ kind, sourceKey: key });
      }
      function openBrowser(url = "") {
        if (!builtinExt.isInstalled("mochibrowser")) {
          if (url && /^https?:/i.test(url)) { window.open(url, "_blank", "noopener"); return; }
          notify({ message: "MochiBrowser is not installed.", detail: "Install it from the Extensions view (built-in).", severity: "info", source: "MochiBrowser", actions: [{ label: "Install", run: async () => { await builtinExt.install("mochibrowser"); openBrowser(url); } }] });
          return;
        }
        workspace.openPreviewTab({ kind: "browser", url });
      }
      function onPreviewAction(e) {
        const d = (e && e.detail) || {};
        if (d.type === "open-browser") openBrowser(String(d.value || ""));
        else if (d.type === "install-browser") { builtinExt.install("mochibrowser"); }
        else if (d.type === "open-source" && d.value && workspace.files.value[d.value]) workspace.selectFile(d.value);
        else if (d.type === "open-path" && d.value) {
          const clean = String(d.value).replace(/^\.?\//, "");
          const hit = Object.entries(workspace.files.value).find(([, f]) => f && !f.isPreviewTab && String(f.path || "") === clean);
          if (hit) workspace.selectFile(hit[0]);
          else workspace.openDiskFile({ path: clean });
        }
      }

      /* View: Toggle Full Screen (F11): the Android host's immersive mode, the Fullscreen API elsewhere */
      function toggleFullScreen() {
        if (nativeFloating.value) {
          const next = !windowFrame.isNativeFullscreen();
          if (windowFrame.setNativeFullscreen(next)) {
            isMaximized.value = next;
            return;
          }
        }
        if (typeof window.MochiAndroid !== "undefined" && window.MochiAndroid.toggleFullscreen) {
          window.MochiAndroid.toggleFullscreen();
          return;
        }
        const d = document;
        if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        else {
          const el = d.documentElement;
          const req = el.requestFullscreen || el.webkitRequestFullscreen;
          if (req) Promise.resolve(req.call(el)).catch(() => {});
        }
      }
      /* View: Toggle Zen Mode: hides the side bars, the panel and the status bar; again restores them */
      let zenSaved = null;
      function toggleZenMode() {
        if (zenSaved) {
          const s = zenSaved;
          zenSaved = null;
          primarySidebarVisible.value = s.side;
          rightPanelOpen.value = s.right;
          workspace.statusBarVisible.value = s.status;
          if (s.panel && !terminal.isTerminalOpen.value) terminal.toggleTerminal();
          document.body.classList.remove("zen-mode");
          return;
        }
        zenSaved = { side: primarySidebarVisible.value, right: rightPanelOpen.value, status: workspace.statusBarVisible.value, panel: terminal.isTerminalOpen.value };
        primarySidebarVisible.value = false;
        rightPanelOpen.value = false;
        workspace.statusBarVisible.value = false;
        if (terminal.isTerminalOpen.value) terminal.toggleTerminal();
        document.body.classList.add("zen-mode");
      }
      function showSidebarView(view) {
        modals.closeModal();
        activeSidebarView.value = view;
        primarySidebarVisible.value = true;
        if (window.innerWidth <= 900) workspace.isExplorerDrawerOpen.value = true;
      }
      function showPanelView(id, toggle) {
        const open = terminal.isTerminalOpen.value;
        const current = (() => { try { return localStorage.getItem("mbbide_panel_tab"); } catch (_e) { return ""; } })();
        if (toggle && open && current === id) { terminal.toggleTerminal(); return; }
        if (id === "terminal") {
          terminal.openTerminal();
        } else {
          if (terminal.terminalHeight.value < 90) terminal.terminalHeight.value = 185;
          terminal.isTerminalOpen.value = true;
        }
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("mbbide:panel-view", { detail: id })), 0);
      }
      function openProblemsPanel() { showPanelView("problems", true); }
      /* ---- Welcome Starter Pack + color theme mode (services/starterPack) ---- */
      function setThemeMode(mode) {
        starterPack.setMode(mode);
        const notes = require("services/notifications");
        if (mode === "auto") {
          const pref = starterPack.getPreferred();
          const name = (id) => (extensionsMgr.availableThemes.value.find((t) => t.id === id) || {}).label || id;
          notes.notify({ message: "Color theme follows the system: light " + name(pref.light) + ", dark " + name(pref.dark) + ".", severity: "info", source: "Theme" });
        } else {
          notes.notify({ message: "Color theme mode: Manual.", severity: "info", source: "Theme" });
        }
      }
      function openStarterPackEvent() { modals.openModal("starterPack"); }
      /* Mochi Setup from the installer window: back to the installer when Mochi Setup closes */
      let starterResume = "";
      function openSetupFromStarter() {
        starterResume = "install";
        modals.openModal("mochiSetup");
      }
      watch(() => modals.activeModal.value, (now, before) => {
        if (before === "mochiSetup" && !now && starterResume) {
          const page = starterResume;
          starterResume = "";
          engine.refreshEngineStatus();
          modals.openModal("starterPack", { page });
        }
      });
      function browseThemesFromStarter() {
        modals.closeModal();
        window.setTimeout(() => handleMenuCommand("colorTheme"), 0);
      }
      function previewStarterTheme(id) {
        extensionsMgr.applyThemeById(id, { save: false });
      }
      function finishStarterPack({ themeId, mode, light, dark }) {
        const find = (id) => extensionsMgr.availableThemes.value.find((t) => t.id === id);
        if (mode === "auto") {
          // Automatic: the light and dark themes are set, the system decides which one is shown
          if (light) starterPack.setPreferred("light", light);
          if (dark) starterPack.setPreferred("dark", dark);
          starterPack.setMode("auto");
          extensionsMgr.applyThemeById(starterPack.autoThemeId());
        } else {
          // a picked theme stays, whatever the system appearance is
          starterPack.setMode("manual");
          const now = find(themeId);
          if (now) extensionsMgr.applyContributedTheme(now);
          else if (themeId) extensionsMgr.applyThemeById(themeId);
        }
        starterPack.markDone();
        modals.closeModal();
      }
      /* A theme picked by hand (Theme Studio / Settings). In Auto mode it becomes the theme of its
       * appearance; when that is not the appearance the system shows now, Auto would switch it away
       * at once (the "bounce"), so the mode turns to Manual and the picked theme stays. */
      function applyPickedTheme(theme) {
        if (theme && starterPack.getMode() === "auto" && starterPack.isDarkTheme(theme) !== starterPack.systemIsDark()) {
          starterPack.setMode("manual");
          require("services/notifications").notify({ message: "Color Theme Mode: Manual. The picked theme stays.", severity: "info", source: "Theme" });
        }
        extensionsMgr.applyContributedTheme(theme);
      }
      function skipStarterPack({ originalId }) {
        if (originalId) extensionsMgr.applyThemeById(originalId, { save: false });
        starterPack.markDone();
        modals.closeModal();
      }

      function runWorkbenchCommand(id) {
        const notes = require("services/notifications");
        switch (id) {
          case "toggleFullScreen": toggleFullScreen(); return true;
          case "toggleKeyboard": require("services/mobileExtraKeys").togglePinned(); return true;
          case "themeModeAuto": setThemeMode("auto"); return true;
          case "themeModeManual": setThemeMode("manual"); return true;
          case "toggleAutoDetectColorScheme": setThemeMode(starterPack.getMode() === "auto" ? "manual" : "auto"); return true;
          case "starterPack": modals.openModal("starterPack"); return true;
          case "toggleTransparentBackground": toggleTransparentBackground(); return true;
          case "resetWindowPosition": windowFrame.resetGeometry(); isMaximized.value = false; return true;
          case "closeWindow": requestCloseWindow(); return true;
          case "workspaceManager": modals.openModal("workspaceManager"); return true;
          case "switchToFloating": windowFrame.setFloating(true); return true;
          case "switchToAppWindow": windowFrame.setFloating(false); return true;
          case "toggleZenMode": toggleZenMode(); return true;
          case "togglePrimarySidebar": togglePrimarySidebar(); return true;
          case "togglePanel": toggleBottomPanel(); return true;
          case "showExplorer": showSidebarView("explorer"); return true;
          case "showSearch": showSidebarView("search"); return true;
          case "showScm": showSidebarView("scm"); return true;
          case "showDebug": showSidebarView("debug"); return true;
          case "showExtensions": showSidebarView("extensions"); return true;
          case "showRemote": showSidebarView("remote"); return true;
          case "showProblems": showPanelView("problems", true); return true;
          case "showDebugConsole": showPanelView("debug", true); return true;
          case "showPorts": showPanelView("ports", false); return true;
          case "gotoLine": window.setTimeout(() => openPalette("goto"), 0); return true;
          case "gotoSymbol": window.setTimeout(() => openPalette("symbol"), 0); return true;
          case "quickOpen": window.setTimeout(() => openPalette("file"), 0); return true;
          case "showShortcuts": window.setTimeout(() => openPalette("help"), 0); return true;
          case "reloadWindow": window.location.reload(); return true;
          case "showNotifications": notes.openCenter(true); return true;
          case "clearNotifications": notes.clearAll(); return true;
          case "toggleDnd": notes.toggleDnd(); return true;
          case "markdownPreview": openPreview("markdown"); return true;
          case "markdownPreviewSide": openPreview("markdown", true); return true;
          case "htmlPreview": openPreview("html"); return true;
          case "browserOpen": openBrowser(""); return true;
          default: return false;
        }
      }

      const paletteHelpItems = [
        { label: "Command Palette", shortcut: "F1 / Ctrl+Shift+P" },
        { label: "Go to File", shortcut: "Ctrl+P" },
        { label: "Save", shortcut: "Ctrl+S" },
        { label: "Save As", shortcut: "Ctrl+Shift+S" },
        { label: "Find in Files", shortcut: "Ctrl+Shift+F" },
        { label: "Toggle Terminal", shortcut: "Ctrl+`" },
        { label: "Toggle Explorer", shortcut: "Ctrl+B" },
        { label: "Toggle Agent Panel", shortcut: "Ctrl+Alt+B" },
        { label: "Split Editor Right", shortcut: "Ctrl+\\" },
        { label: "Color Theme", shortcut: "Ctrl+K Ctrl+T" },
        { label: "Close Editor", shortcut: "Ctrl+W" },
        { label: "Undo", shortcut: "Ctrl+Z" },
        { label: "Redo", shortcut: "Ctrl+Y" },
        { label: "Select All", shortcut: "Ctrl+A" },
        { label: "Zoom In / Out", shortcut: "Ctrl+= / Ctrl+-" }
      ];

      /* status bar >< (VS Code "Open a Remote Window"): a quick pick of the remote commands */
      const remoteQuickItems = [
        { id: "remote.explorer", codicon: "remote-explorer", icon: "🖥️", title: "Open Remote Explorer", desc: "Remote", group: "Remote" },
        { id: "remote.device", codicon: "broadcast", icon: "📡", title: "Connect a Device (Hotspot / LAN)…", desc: "Remote" },
        { id: "remote.pull", codicon: "github", icon: "🐙", title: "Pull a GitHub Repository…", desc: "Git" },
        { id: "remote.clone", codicon: "repo-clone", icon: "🔗", title: "Clone Git Repository…", desc: "Git" },
        { id: "remote.scm", codicon: "source-control", icon: "🌿", title: "Source Control: Branches, Pull & Push", desc: "Git" },
        { id: "remote.extensions", codicon: "extensions", icon: "🧩", title: "Install Additional Remote Extensions…", desc: "Extensions" }
      ];
      function openRemotePicker() {
        openPalette("quick");
      }

      function runPaletteCommand(id) {
        /* Extension command picked from the palette: "ext:<extensionId>:<commandId>".
         * The host can only run a command from an activated extension, so activate first
         * (cheap when it is already active) and surface the error instead of failing mute. */
        if (String(id).startsWith("ext:")) {
          const rest = String(id).slice(4);
          const sep = rest.indexOf(":");
          const extensionId = sep === -1 ? "" : rest.slice(0, sep);
          const commandId = sep === -1 ? "" : rest.slice(sep + 1);
          if (!extensionId || !commandId) return;
          (async () => {
            try {
              await apiClient.activateExtension(extensionId);
              const res = await apiClient.runExtensionCommand(extensionId, commandId);
              if (res && res.ok === false && res.error) {
                notify({ message: res.error, severity: "error", source: commandId });
              }
            } catch (err) {
              notify({
                message: `${commandId}: ${String((err && err.message) || err)}`,
                severity: "error",
                source: "Command"
              });
            }
          })();
          return;
        }
        if (String(id).startsWith("remote.")) {
          if (id === "remote.clone") modals.openModal("gitClone");
          else if (id === "remote.scm") handleOpenScm();
          else if (id === "remote.extensions") { activeSidebarView.value = "extensions"; primarySidebarVisible.value = true; }
          else handleOpenRemote();
          return;
        }
        if (id === "webSearch") {
          openPalette("file");
          return;
        }
        if (runWorkbenchCommand(id)) return;
        if (id === "splitRight") {
          editorGroups.splitRight();
          return;
        }
        if (id === "splitDown") {
          editorGroups.splitDown();
          return;
        }
        if (id === "toggleRightPanel") {
          toggleRightPanel();
          return;
        }
        if (id === "resetLayout") {
          resetWindow();
          return;
        }
        handleMenuCommand(id);
      }

      function openPaletteFile(file) {
        if (!file) return;
        if (file.key && workspace.files.value[file.key]) workspace.selectFile(file.key);
        else if (file.path) workspace.openDiskFile({ path: file.path });
      }

      async function openPaletteSymbol(sym) {
        if (!sym) return;
        if (sym.fileKey && sym.fileKey !== workspace.activeFileKey.value) {
          workspace.selectFile(sym.fileKey);
          await new Promise((resolve) => window.setTimeout(resolve, 120));
        }
        const editor = getEditorComponent();
        if (editor?.revealRange && typeof sym.index === "number") {
          const content = workspace.files.value[sym.fileKey]?.content || "";
          const before = content.split("\n").slice(0, Math.max(0, sym.line - 1)).join("\n").length + (sym.line > 1 ? 1 : 0);
          editor.revealRange(before + sym.index, String(sym.name || "").length);
        }
      }

      function goToLineInPalette(target) {
        if (!target) return;
        const editor = getEditorComponent();
        if (!editor?.revealRange) return;
        const content = workspace.activeFile.value?.content || "";
        const lines = content.split("\n");
        const line = Math.max(1, Math.min(Number(target.line) || 1, lines.length));
        const col = Math.max(1, Number(target.col) || 1);
        const before = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
        editor.revealRange(before + col - 1, 0);
      }

      function searchWebFromPalette(queryText) {
        const q = String(queryText || "").trim();
        if (!q) return;
        const url = `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;
        window.open(url, "_blank", "noopener");
      }

      function openFileContextMenu({ event, file }) {
        const hasClip = Boolean(workspace.fileClipboard.value);
        const sel = workspace.selectedExplorerPaths.value || [];
        const isMulti = sel.length > 1 && sel.includes(file.path);
        const folderOfFile = file.path.includes("/")
          ? file.path.slice(0, file.path.lastIndexOf("/"))
          : "";
        contextMenu.openMenu(event, [
          ...(isMulti
            ? [
                {
                  icon: "🗂️",
                  label: `Open Selected (${sel.length})`,
                  action: () => workspace.openMultipleFilesByPath(sel)
                },
                {
                  icon: "🗑️",
                  label: `Delete Selected (${sel.length})`,
                  danger: true,
                  action: () => workspace.deleteExplorerPaths(sel)
                },
                { divider: true }
              ]
            : []),
          { icon: "📄", label: "Open in Editor", action: () => workspace.selectFile(file.key) },
          ...(previewKindFor(file)
            ? [{
                icon: previewKindFor(file) === "markdown" ? "📖" : "🧾",
                label: "Open Preview",
                shortcut: "Ctrl+Shift+V",
                action: () => { workspace.selectFile(file.key); openPreview(previewKindFor(file)); }
              }]
            : []),
          { icon: "📄", label: "New File...", action: () => explorerNew("file", folderOfFile || "") },
          { divider: true },
          { icon: "✂️", label: "Cut", shortcut: "Ctrl+X", action: () => workspace.cutFileToClipboard(file.key) },
          { icon: "📋", label: "Copy", shortcut: "Ctrl+C", action: () => workspace.copyFileToClipboard(file.key) },
          {
            icon: "📌",
            label: "Paste (0, 1, 2...)",
            shortcut: "Ctrl+V",
            disabled: !hasClip,
            action: () => workspace.pasteFromClipboard(folderOfFile)
          },
          { icon: "📑", label: "Duplicate (0, 1, 2...)", action: () => workspace.duplicateWorkspaceFile(file.key) },
          { divider: true },
          {
            icon: "✏️",
            label: "Rename...",
            shortcut: "F2",
            action: () => (activeSidebarView.value === "explorer" ? startInlineRename(file.path) : modals.openModal("renameFile", file))
          },
          { icon: "🔗", label: "Copy Relative Path", shortcut: "Ctrl+Shift+Alt+C", action: () => copyText(file.path) },
          { icon: "↔️", label: "Open to the Side", shortcut: "Ctrl+Enter", action: () => handleOpenToSide(file.key) },
          { divider: true },
          {
            icon: "🗑️",
            label: "Delete File",
            shortcut: "Del",
            danger: true,
            action: () => workspace.deleteWorkspaceFile(file.key)
          }
        ]);
      }

      /* VS Code: New File / New Folder from the explorer = an input row in the tree, no dialog.
       * Falls back to the dialog when the explorer tree is not on screen. */
      function explorerNew(type, parent = "") {
        if (document.querySelector(".explorer-section-header")) {
          window.dispatchEvent(new CustomEvent("mbbide:explorer-new", { detail: { type, parent } }));
          return;
        }
        if (type === "folder") modals.openModal("newFolder");
        else modals.openModal("newFile", parent ? parent + "/" : "");
      }

      function openFolderContextMenu({ event, folder }) {
        const hasClip = Boolean(workspace.fileClipboard.value);
        contextMenu.openMenu(event, [
          {
            icon: "📄",
            label: "New File in Folder...",
            action: () => explorerNew("file", folder)
          },
          {
            icon: "📁",
            label: "New Folder...",
            action: () => explorerNew("folder", folder)
          },
          {
            icon: "📌",
            label: "Paste Here (0, 1, 2...)",
            shortcut: "Ctrl+V",
            disabled: !hasClip,
            action: () => workspace.pasteFromClipboard(folder)
          },
          { icon: "✂️", label: "Cut", shortcut: "Ctrl+X", action: () => workspace.setExplorerClipboard("cut", [{ path: folder, isFolder: true }]) },
          { icon: "📋", label: "Copy", shortcut: "Ctrl+C", action: () => workspace.setExplorerClipboard("copy", [{ path: folder, isFolder: true }]) },
          { icon: "✏️", label: "Rename...", shortcut: "F2", action: () => startInlineRename(folder) },
          { divider: true },
          {
            icon: "📂",
            label: "Toggle Expand / Collapse",
            action: () => workspace.toggleFolder(folder)
          },
          { icon: "📋", label: "Copy Folder Path", action: () => copyText(folder) },
          { icon: "📦", label: "Collapse All Folders", action: () => workspace.collapseAllFolders() },
          { divider: true },
          {
            icon: "🗑️",
            label: "Delete Folder",
            danger: true,
            action: () => workspace.deleteFolder(folder)
          }
        ]);
      }

      function openExplorerContextMenu(event) {
        if (!workspace.projectOpen.value) {
          contextMenu.openMenu(event, [
            { icon: "✨", label: "New Project...", action: () => modals.openModal("newProject") },
            { icon: "📂", label: "Load Project...", action: () => modals.openModal("loadProject") },
            { icon: "🔗", label: "Git Clone URL...", action: () => modals.openModal("gitClone") }
          ]);
          return;
        }
        const hasClip = Boolean(workspace.fileClipboard.value);
        contextMenu.openMenu(event, [
          { icon: "📄", label: "New File...", action: () => explorerNew("file", "") },
          { icon: "📁", label: "New Folder...", action: () => explorerNew("folder", "") },
          {
            icon: "📌",
            label: "Paste (0, 1, 2...)",
            shortcut: "Ctrl+V",
            disabled: !hasClip,
            action: () => workspace.pasteFromClipboard("")
          },
          { divider: true },
          { icon: "📦", label: "Collapse All Folders", action: () => workspace.collapseAllFolders() },
          {
            icon: "🏠",
            label: "Return Main (Exit Project)",
            danger: true,
            action: () => workspace.returnToMain()
          }
        ]);
      }

      function openTabContextMenu({ event, tab }) {
        const hasClip = Boolean(workspace.fileClipboard.value);
        const folderOfTab = tab.path.includes("/")
          ? tab.path.slice(0, tab.path.lastIndexOf("/"))
          : "";
        contextMenu.openMenu(event, [
          { icon: "×", label: "Close", shortcut: "Ctrl+W", action: () => workspace.closeTab(tab.key) },
          { icon: "🗂️", label: "Close Others", action: () => workspace.closeOtherTabs(tab.key) },
          { icon: "🧹", label: "Close All", action: () => workspace.closeAllTabs() },
          { divider: true },
          { icon: "✂️", label: "Cut File", action: () => workspace.cutFileToClipboard(tab.key) },
          { icon: "📋", label: "Copy File", action: () => workspace.copyFileToClipboard(tab.key) },
          {
            icon: "📌",
            label: "Paste (0, 1, 2...)",
            disabled: !hasClip,
            action: () => workspace.pasteFromClipboard(folderOfTab)
          },
          { icon: "📑", label: "Duplicate (0, 1, 2...)", action: () => workspace.duplicateWorkspaceFile(tab.key) },
          {
            icon: "✏️",
            label: "Rename...",
            action: () => modals.openModal("renameFile", tab)
          },
          { divider: true },
          { icon: "🔗", label: "Copy Path", action: () => copyText(tab.path) },
          {
            icon: "🗑️",
            label: "Delete File",
            danger: true,
            action: () => workspace.deleteWorkspaceFile(tab.key)
          }
        ]);
      }

      function openEditorContextMenu(event) {
        const hasOpenTabs = workspace.openTabs.value.length > 0 && workspace.activeFile.value;
        const editor = getEditorComponent();
        if (!hasOpenTabs) {
          contextMenu.openMenu(event, [
            { icon: "📄", label: "New File...", action: () => modals.openModal("newFile") },
            { icon: "📁", label: "New Folder...", action: () => modals.openModal("newFolder") },
            { divider: true },
            { icon: "📂", label: "Load Project...", action: () => modals.openModal("loadProject") },
            { icon: "🔗", label: "Git Clone URL...", action: () => modals.openModal("gitClone") },
            { icon: "💻", label: "Toggle Terminal", action: () => terminal.toggleTerminal() }
          ]);
          return;
        }

        const active = workspace.activeFile.value;
        contextMenu.openMenu(event, [
          { icon: "↩️", label: "Undo", shortcut: "Ctrl+Z", action: () => handleMenuCommand("undo") },
          { icon: "↪️", label: "Redo", shortcut: "Ctrl+Y", action: () => handleMenuCommand("redo") },
          { divider: true },
          { icon: "✂️", label: "Cut", shortcut: "Ctrl+X", action: () => handleMenuCommand("cut") },
          { icon: "📋", label: "Copy", shortcut: "Ctrl+C", action: () => handleMenuCommand("copy") },
          { icon: "📌", label: "Paste", shortcut: "Ctrl+V", action: () => handleMenuCommand("paste") },
          { icon: "📑", label: "Duplicate Line", action: () => editor?.duplicateCurrentLine() },
          { icon: "▣", label: "Select All", shortcut: "Ctrl+A", action: () => handleMenuCommand("selectAll") },
          { divider: true },
          { icon: "✏️", label: "Rename File...", action: () => modals.openModal("renameFile", { key: workspace.activeFileKey.value, ...active }) },
          { icon: "📑", label: "Duplicate File (0, 1, 2...)", action: () => workspace.duplicateWorkspaceFile(workspace.activeFileKey.value) },
          { icon: "🗑️", label: "Delete File", danger: true, action: () => workspace.deleteWorkspaceFile(workspace.activeFileKey.value) },
          { divider: true },
          { icon: "▶", label: "Run with MochiBerry (mbjs)", action: handleRunApp },
          { icon: "💻", label: "Toggle Terminal", action: () => terminal.toggleTerminal() },
          { divider: true },
          { icon: "×", label: "Close Tab", action: () => handleMenuCommand("closeTab") },
          { icon: "🗂️", label: "Close All Tabs", action: () => workspace.closeAllTabs() }
        ]);
      }

      function openTerminalContextMenu(event) {
        const active = terminal.activeTerminal.value;
        const selectedTermText = window.getSelection ? window.getSelection().toString() : "";
        contextMenu.openMenu(event, [
          { icon: "🍓", label: "New MochiCode Tab (mochicode)", action: () => terminal.createTerminalTab("mochicode") },
          { icon: "⚡", label: "New MochiBerry Tab (mbjs)...", action: () => openMbjsLauncher(null) },
          { divider: true },
          {
            icon: "🔄",
            label: "Switch MochiCode / MBJS Mode",
            disabled: !active,
            action: () => {
              if (!active) return;
              if (active.shellMode === "mochicode") openMbjsLauncher(active.id);
              else terminal.toggleTabShellMode(active.id);
            }
          },
          {
            icon: "📋",
            label: selectedTermText ? "Copy Selection" : "Copy Last Line",
            disabled:
              !active ||
              (!selectedTermText &&
                (active.shellMode === "mbjs" ? active.ptyRows.length === 0 : active.lines.length === 0)),
            action: () => {
              if (selectedTermText) {
                copyText(selectedTermText);
                return;
              }
              if (active?.shellMode === "mbjs") {
                const lastRow = active.ptyRows[active.ptyRows.length - 1];
                const text = lastRow ? lastRow.segments.map((s) => s.text).join("").trimEnd() : "";
                if (text) copyText(text);
                return;
              }
              const last = active?.lines[active.lines.length - 1];
              if (last) copyText(last.text);
            }
          },
          {
            icon: "📌",
            label: "Paste into PTY",
            disabled: !active || active.shellMode !== "mbjs",
            action: async () => {
              if (!active || active.shellMode !== "mbjs") return;
              try {
                const text = await navigator.clipboard.readText();
                if (text) terminal.sendPtyData(active.id, text.replace(/\r?\n/g, "\r"));
              } catch {
                /* clipboard denied */
              }
            }
          },
          {
            icon: "⛔",
            label: "Send Ctrl+C (SIGINT)",
            disabled: !active || active.shellMode !== "mbjs",
            action: () => active && terminal.sendPtyData(active.id, "\x03")
          },
          {
            icon: "🧹",
            label: "Clear Terminal",
            disabled: !active,
            action: () => terminal.clearTerminal()
          },
          { divider: true },
          {
            icon: "⤢",
            label: terminal.isTerminalMaximized.value ? "Restore Panel Size" : "Maximize Panel",
            action: () => terminal.toggleTerminalMaximize()
          },
          {
            icon: "×",
            label: "Close Active Tab",
            disabled: !active,
            danger: true,
            action: () => active && terminal.closeTerminalTab(active.id)
          }
        ]);
      }

      let chordK = 0;
      // panels outside App (the agent panel) open a Settings section: detail = section id or ""
      function handleOpenSettingsEvent(e) {
        const section = e && e.detail;
        if (section) modals.openModal("settings", { section });
        else modals.openModal("settings");
      }
      function handleKeyDown(event) {
        const ctrl = event.ctrlKey || event.metaKey;
        const inXterm = Boolean(event.target && event.target.closest && event.target.closest(".xterm"));
        // F11 full screen (the Android host's F11 is handled by the status bar)
        if (event.key === "F11" && typeof window.MochiAndroid === "undefined") {
          event.preventDefault();
          toggleFullScreen();
          return;
        }
        // VS Code chord Ctrl+K Z (Zen Mode), Ctrl+K Ctrl+R (shortcuts reference)
        if (chordK && Date.now() - chordK < 1500 && !event.altKey && !event.shiftKey && !["Control", "Meta"].includes(event.key)) {
          const k = event.key.toLowerCase();
          if (k === "z" && !ctrl) { chordK = 0; event.preventDefault(); toggleZenMode(); return; }
          if (k === "r" && ctrl) { chordK = 0; event.preventDefault(); openPalette("help"); return; }
          if (k === "v" && !ctrl) { chordK = 0; event.preventDefault(); openPreview("", true); return; }
        }
        // VS Code view shortcuts (Ctrl+Shift+E/G/D/X/M/Y/O, Ctrl+G, Ctrl+J)
        if (ctrl && event.shiftKey && !event.altKey && !inXterm) {
          if (event.key.toLowerCase() === "v") { event.preventDefault(); openPreview(""); return; }
          const map = { e: "showExplorer", g: "showScm", d: "showDebug", x: "showExtensions", m: "showProblems", y: "showDebugConsole", o: "gotoSymbol" };
          const cmd = map[event.key.toLowerCase()];
          if (cmd) { event.preventDefault(); runWorkbenchCommand(cmd); return; }
        }
        if (ctrl && !event.shiftKey && !event.altKey && !inXterm) {
          const k = event.key.toLowerCase();
          if (k === "g") { event.preventDefault(); openPalette("goto"); return; }
          if (k === "j") { event.preventDefault(); toggleBottomPanel(); return; }
        }
        // VS Code: F1 / Ctrl+Shift+P -> Command Palette, Ctrl+P -> Go to File
        if (event.key === "F1" || ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p")) {
          event.preventDefault();
          openPalette("command");
          return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p") {
          event.preventDefault();
          openPalette("file");
          return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "e") {
          event.preventDefault();
          openPalette("command");
          return;
        }
        // VS Code chord Ctrl+K Ctrl+T: Color Theme
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !event.shiftKey && !event.altKey) {
          chordK = Date.now();
          event.preventDefault();
          return;
        }
        if (chordK && Date.now() - chordK < 1500 && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "t") {
          chordK = 0;
          event.preventDefault();
          handleMenuCommand("colorTheme");
          return;
        }
        if (!["Control", "Meta"].includes(event.key)) chordK = 0;
        // Ctrl+S save, Ctrl+Shift+S save as, Ctrl+Alt+S save all (VS Code)
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (event.shiftKey) handleMenuCommand("saveAs");
          else if (event.altKey) handleMenuCommand("saveAll");
          else handleMenuCommand("save");
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          modals.closeModal();
          activeSidebarView.value = "search";
          if (window.innerWidth <= 900) {
            workspace.isExplorerDrawerOpen.value = true;
          }
          return;
        }

        if ((event.ctrlKey || event.metaKey) && event.key === "`") {
          event.preventDefault();
          terminal.toggleTerminal();
          return;
        }

        // VSCode: Ctrl+\ split editor right (Ctrl+Shift+\ = split down).
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === "\\") {
          event.preventDefault();
          if (event.shiftKey) editorGroups.splitDown();
          else editorGroups.splitRight();
          return;
        }

        // VSCode: Ctrl+1..8 focus editor group N (row-major order).
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && /^[1-8]$/.test(event.key)) {
          const ids = editorGroups.rows.value.flat();
          const id = ids[Number(event.key) - 1];
          if (id) {
            event.preventDefault();
            editorGroups.focusGroup(id);
          }
          return;
        }

        if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === "b") {
          event.preventDefault();
          toggleRightPanel();
          return;
        }

        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
          event.preventDefault();
          togglePrimarySidebar();
          return;
        }

        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "j") {
          event.preventDefault();
          terminal.toggleTerminal();
          return;
        }

        if (event.key === "Escape") {
          if (contextMenu.menuState.open) {
            contextMenu.closeMenu();
            return;
          }
          if (modals.activeModal.value) {
            modals.closeModal();
          }
        }
      }

      function handleGlobalClick() {
        contextMenu.closeMenu();
      }

      async function handleWorkspaceReload(event) {
        const ws = event?.detail?.workspace;
        if (ws && ws.files) {
          workspace.hydrateWorkspace({ ...ws, projectOpen: true }, { freshOpen: Boolean(event?.detail?.freshOpen) });
        } else {
          await workspace.loadFromServer();
        }
        handleRefreshScm();
      }

      onMounted(() => {
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("click", handleGlobalClick);
        window.addEventListener("mbbide:workspace-reload", handleWorkspaceReload);
        window.addEventListener("mbbide:open-settings", handleOpenSettingsEvent);
        window.addEventListener("mbbide:open-starter-pack", openStarterPackEvent);
        window.addEventListener("mbbide:preview", onPreviewAction);
        if (!window.__MBBIDE_BOOTSTRAP__) {
          workspace.loadFromServer({ restoreSession: true });
          engine.refreshEngineStatus();
        }
        workspace.syncDiskMediaFiles();
        // a fresh install opens the Welcome Starter Pack once the themes are known
        extensionsMgr.loadExtensions().then(() => {
          if (!starterPack.isDone() && !modals.activeModal.value) modals.openModal("starterPack");
        });
        // Start the first terminal's shell right away (like VSCode) instead of
        // lazily on the first keystroke, so the banner/prompt shows on open.
        terminal.ensureInitialTerminalSession();
      });

      onBeforeUnmount(() => {
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("click", handleGlobalClick);
        window.removeEventListener("mbbide:workspace-reload", handleWorkspaceReload);
        window.removeEventListener("mbbide:open-settings", handleOpenSettingsEvent);
        window.removeEventListener("mbbide:open-starter-pack", openStarterPackEvent);
        window.removeEventListener("mbbide:preview", onPreviewAction);
      });

      return {
        isMaximized,
        isMinimized,
        notebookRef,
        activeSidebarView,
        rightPanelOpen,
        primarySidebarVisible,
        runOutputText,
        togglePrimarySidebar,
        toggleBottomPanel,
        toggleRightPanel,
        handleOpenScm,
        handleOpenGitDiff,
        handleCloseGitDiff,
        handleRefreshScm,
        handleRefreshExplorer,
        handleOpenRemote,
        handleCreateEntry,
        handleMoveEntries,
        handleRenameEntry,
        handleClipboardEntries,
        handlePasteEntries,
        handleExplorerUndo,
        handleOpenToSide,
        handleOpenDiffDocument,
        handleRestoreContent,
        handleOpenRunOutput,
        handleLoadFolder,
        handleOpenFolderFromDisk,
        handleCloneRequest,
        handleSelectFile,
        handleLoadMedia,
        editorGroups,
        ...workspace,
        ...extensionsMgr,
        ...engine,
        ...mascots,
        ...modals,
        ...terminal,
        previewStarterTheme,
        openSetupFromStarter,
        browseThemesFromStarter,
        finishStarterPack,
        skipStarterPack,
        menuState: contextMenu.menuState,
        closeContextMenu: contextMenu.closeMenu,
        toggleMinimize,
        applyPickedTheme,
        transparentBg,
        nativeFloating,
        lockPrompt,
        lockPassword,
        submitLockPassword,
        cancelLockPassword,
        onWorkspaceManagerChanged,
        windowDirs,
        windowFrameStyle,
        startWindowDrag,
        onTitleBarPointerDown,
        onTitleBarDblClick,
        closePrompt,
        closeBusy,
        closedScreen,
        requestCloseWindow,
        closeSaveAll,
        exitApp,
        toggleMaximize,
        resetWindow,
        handleFocusExplorer,
        handleSelectSidebar,
        handleJumpToSearchResult,
        handleUpdateFileContent,
        handleOpenExtension,
        handleOpenExtensionPreview,
        handleCursorChange,
        handlePickMascot,
        handleBrowserZoom,
        openMbjsLauncher,
        handleLaunchMbjs,
        handleRunApp,
        handleMenuCommand,
        openPalette,
        closePalette,
        paletteOpen,
        paletteMode,
        remoteQuickItems,
        openRemotePicker,
        paletteFiles,
        paletteSymbols,
        paletteCommands,
        paletteHelpItems,
        runPaletteCommand,
        openProblemsPanel,
        openPaletteFile,
        openPaletteSymbol,
        goToLineInPalette,
        searchWebFromPalette,
        openFileContextMenu,
        openFolderContextMenu,
        openExplorerContextMenu,
        openTabContextMenu,
        openEditorContextMenu,
        openTerminalContextMenu
      };
    },
    template: `
      <div class="sky-stars"></div>
      <div class="city-pastel"></div>

      <div class="mbb-window" :class="{ maximized: isMaximized, minimized: isMinimized, floating: transparentBg && !isMaximized }" :style="windowFrameStyle">
        <template v-if="(transparentBg || nativeFloating) && !isMaximized">
          <div v-for="d in windowDirs" :key="d" class="mbb-resize" :class="'mbb-resize-' + d" aria-hidden="true" @pointerdown="startWindowDrag(d, $event)"></div>
        </template>
        <TitleBar
          @pointerdown="onTitleBarPointerDown"
          @dblclick="onTitleBarDblClick"
          @close-window="requestCloseWindow"
          :primary-sidebar-visible="primarySidebarVisible"
          :bottom-panel-visible="isTerminalOpen"
          :right-panel-visible="rightPanelOpen"
          :status-bar-visible="statusBarVisible"
          :maximized="isMaximized"
          :unsaved-count="dirtyKeys.length"
          :has-active-file="Boolean(activeFile && !activeFile.isExtensionTab)"
          @save="handleMenuCommand('save')"
          @save-as="handleMenuCommand('saveAs')"
          @toggle-auto-save="handleMenuCommand('toggleAutoSave')"
          @minimize="toggleMinimize"
          @maximize="toggleMaximize"
          @reset="resetWindow"
          @toggle-primary-sidebar="togglePrimarySidebar"
          @toggle-panel="toggleBottomPanel"
          @toggle-right-panel="toggleRightPanel"
          @toggle-status-bar="handleMenuCommand('toggleStatusBar')"
          @open-palette="openPalette('file')"
          @reset-layout="if (!primarySidebarVisible) togglePrimarySidebar(); if (isTerminalOpen) toggleBottomPanel(); if (!statusBarVisible) handleMenuCommand('toggleStatusBar'); resetWindow()"
        />

        <template v-if="!isMinimized">
          <div class="workbench-body-shell">
            <div class="workbench-left-area">
              <ActionToolbar
                :is-running="isRunning"
                @toggle-drawer="toggleExplorerDrawer"
                @open-modal="openModal"
                @run-app="handleRunApp"
                @return-main="returnToMain"
                @menu-command="handleMenuCommand"
                @zoom="handleBrowserZoom"
              />

              <div class="vscode-workbench">
            <ActivityBar
              :active-modal="activeModal"
              :active-sidebar-view="activeSidebarView"
              @select-sidebar="handleSelectSidebar"
              @open-modal="openModal"
            />

            <div class="workbench-main-col">
              <NotebookSpread
                v-show="!isTerminalMaximized"
                ref="notebookRef"
                :active-sidebar-view="activeSidebarView"
                :project-open="projectOpen"
                :project-name="projectName"
                :setup-state="setupState"
                :tree-groups="treeGroups"
                :files="files"
                :open-tab-keys="openTabKeys"
                :saved-projects="savedProjects"
                :recent-history="recentHistory"
                :open-tabs="openTabs"
                :active-file-key="activeFileKey"
                :selected-paths="selectedExplorerPaths"
                :focused-path="focusedExplorerPath"
                :active-file="activeFile"
                :cursor-line="cursorLine"
                :explorer-clipboard="fileClipboard"
                :breadcrumb-segments="breadcrumbSegments"
                :editor-font-size="editorFontSize"
                :is-drawer-open="isExplorerDrawerOpen"
                :sidebar-visible="primarySidebarVisible"
                :is-running="isRunning"
                :last-run-result="lastRunResult"
                :extensions="extensions"
                :host-info="hostInfo"
                :marketplace-results="marketplaceResults"
                :marketplace-loading="marketplaceLoading"
                :ext-versions-map="extVersionsMap"
                :preview-ext-map="previewExtMap"
                :loading-preview-details="loadingPreviewDetails"
                :ext-busy="extBusy"
                :ext-message="extMessage"
                :ext-error="extError"
                :selected-ext-id="selectedExtId"
                :active-theme="activeTheme"
                :active-theme-label="activeThemeLabel"
                :bubble-berry="bubbleBerry"
                :bubble-chan="bubbleChan"
                :custom-images="customImages"
                :editor-groups="editorGroups"
                @select-file="handleSelectFile"
                @load-media="handleLoadMedia"
                @open-disk-file="openDiskFile"
                @close-tab="closeTab"
                @reorder-tab="reorderTab"
                @toggle-folder="toggleFolder"
                @update-content="updateActiveContent"
                @update-file-content="handleUpdateFileContent"
                @jump-result="handleJumpToSearchResult"
                @cursor-change="handleCursorChange"
                @open-modal="openModal"
                @open-diff="handleOpenGitDiff"
                @close-diff="handleCloseGitDiff"
                @refresh-scm="handleRefreshScm"
                @load-project="loadProject"
                @import-media="importMediaFiles"
                @drop-files="handleDropFilesToExplorer"
                @drop-to-editor="handleDropToEditor"
                @update:selected-paths="selectedExplorerPaths = $event"
                @update:focused-path="focusedExplorerPath = $event"
                @open-selected-files="openMultipleFilesByPath"
                @delete-selected-paths="deleteExplorerPaths"
                @open-recent="openRecentItem"
                @pick-mascot="handlePickMascot"
                @run-app="handleRunApp"
                @open-mbjs-launcher="openMbjsLauncher"
                @open-extension="handleOpenExtension"
                @load-extensions="loadExtensions"
                @search-marketplace="searchOpenVsx"
                @install-archive="installArchive"
                @upload-extension-file="uploadExtensionFile"
                @install-openvsx="installFromOpenVsx($event.ext, $event.version)"
                @fetch-versions="fetchExtensionVersions"
                @toggle-ext-install="toggleInstall"
                @toggle-ext-enable="toggleEnable"
                @toggle-ext-auto="toggleAutoUpdate"
                @trust-extension="trustExtension"
                @activate-extension="activateExt"
                @restart-extension="restartExt"
                @run-command="runExtensionCommand($event.id, $event.commandId)"
                @open-extension-preview="handleOpenExtensionPreview"
                @select-extension="selectedExtId = $event"
                @file-context="openFileContextMenu"
                @folder-context="openFolderContextMenu"
                @explorer-context="openExplorerContextMenu"
                @refresh-explorer="handleRefreshExplorer"
                @create-entry="handleCreateEntry"
                @move-entries="handleMoveEntries"
                @rename-entry="handleRenameEntry"
                @clipboard-entries="handleClipboardEntries"
                @paste-entries="handlePasteEntries"
                @clear-clipboard="clearExplorerClipboard()"
                @explorer-undo="handleExplorerUndo(false)"
                @explorer-redo="handleExplorerUndo(true)"
                @open-to-side="handleOpenToSide"
                @open-diff-doc="handleOpenDiffDocument"
                @restore-content="handleRestoreContent"
                @collapse-all="collapseAllFolders"
                @tab-context="openTabContextMenu"
                @editor-context="openEditorContextMenu"
              />

              <TerminalPanel
                :open="isTerminalOpen"
                :maximized="isTerminalMaximized"
                :height="terminalHeight"
                :terminals="terminals"
                :active-terminal-id="activeTerminalId"
                :active-terminal="activeTerminal"
                :project-name="projectName"
                :last-run-result="lastRunResult"
                :setup-state="setupState"
                @resize="(h, maxH) => setTerminalHeight(h, maxH)"
                @close-panel="closeTerminalPanel"
                @toggle-maximize="toggleTerminalMaximize"
                :shell-profiles="shellProfiles"
                @refresh-profiles="loadShellProfiles(true)"
                @switch-mode="setTabShellMode($event.id, $event.shell)"
                @create-tab="createTerminalTab"
                @select-tab="selectTerminalTab"
                @close-tab="closeTerminalTab"
                @toggle-mode="toggleTabShellMode"
                @clear-tab="clearTerminal()"
                @submit-command="submitCommand()"
                @recall-history="recallHistory"
                @pty-data="sendPtyData"
                @pty-resize="resizePtyTab"
                @open-mbjs-launcher="openMbjsLauncher"
                @terminal-context="openTerminalContextMenu"
              />
            </div>

              </div>
            </div>

            <RightPanel
              v-show="rightPanelOpen"
              :run-output="runOutputText"
              :is-running="isRunning"
              @close="rightPanelOpen = false"
              @toggle-primary-sidebar="togglePrimarySidebar"
              @toggle-panel="toggleBottomPanel"
              @open-scm="handleOpenScm"
              @open-diff="handleOpenGitDiff"
              @open-run-output="handleOpenRunOutput"
            />
          </div>

          <StatusBar
            v-if="statusBarVisible"
            :setup-state="setupState"
            :engine-status="engineStatus"
            :terminal-count="terminals.length"
            :terminal-open="isTerminalOpen"
            :cursor-line="cursorLine"
            :cursor-col="cursorCol"
            :lang="activeFile?.lang || 'WELCOME'"
            :live-sync-note="liveSyncNote || ''"
            @open-modal="openModal"
            @toggle-terminal="toggleTerminal"
            @open-remote="openRemotePicker"
            @open-scm="handleOpenScm"
            @open-problems="openProblemsPanel"
          />
        </template>

        <NotificationCenter />

        <ContextMenu
          :open="menuState.open"
          :x="menuState.x"
          :y="menuState.y"
          :items="menuState.items"
          :avoid="menuState.avoid"
          :seq="menuState.seq"
          @close="closeContextMenu"
        />

        <CommandPalette
          :open="paletteOpen"
          :mode="paletteMode"
          :files="paletteFiles"
          :commands="paletteCommands"
          :symbols="paletteSymbols"
          :help-items="paletteHelpItems"
          :quick-items="remoteQuickItems"
          @close="closePalette"
          @open-file="openPaletteFile"
          @run-command="runPaletteCommand"
          @open-symbol="openPaletteSymbol"
          @goto-line="goToLineInPalette"
          @search-web="searchWebFromPalette"
        />

        <div v-if="closePrompt" class="mbb-close-prompt" role="alertdialog" aria-modal="true" aria-labelledby="mbb-close-q">
          <div class="mbb-close-box">
            <div class="mbb-close-icon" aria-hidden="true">⚠</div>
            <div class="mbb-close-text">
              <p id="mbb-close-q" class="mbb-close-q">Do you want to save the changes you made to {{ dirtyKeys.length }} files?</p>
              <p class="mbb-close-note">Your changes will be lost if you don't save them.</p>
              <ul class="mbb-close-files" data-i18n-skip><li v-for="k in dirtyKeys.slice(0, 6)" :key="k">{{ k.split('/').pop() }}</li><li v-if="dirtyKeys.length > 6">…</li></ul>
            </div>
            <div class="mbb-close-actions">
              <button type="button" class="mbb-close-btn primary" :disabled="closeBusy" @click="closeSaveAll">Save All</button>
              <button type="button" class="mbb-close-btn" :disabled="closeBusy" @click="exitApp">Don't Save</button>
              <button type="button" class="mbb-close-btn" :disabled="closeBusy" @click="closePrompt = false">Cancel</button>
            </div>
          </div>
        </div>
        <div v-if="closedScreen" class="mbb-closed-screen">
          <p>Mochi IDE is closed. You can close this tab.</p>
          <button type="button" class="mbb-close-btn primary" @click="closedScreen = false">Reopen</button>
        </div>
        <StarterPackModal
          :open="isModalOpen('starterPack')"
          :engine-status="engineStatus"
          :current-theme-id="activeTheme && activeTheme.id ? activeTheme.id : ''"
          @preview="previewStarterTheme"
          @finish="finishStarterPack"
          @skip="skipStarterPack"
          :initial-page="isModalOpen('starterPack') && modalPayload && modalPayload.page ? modalPayload.page : ''"
          @open-setup="openSetupFromStarter"
          @browse-themes="browseThemesFromStarter"
        />

        <MochiSetupModal
          :open="isModalOpen('mochiSetup')"
          :setup-state="setupState"
          @close="closeModal"
          @apply="applyMochiSetup"
        />

        <NewFileModal
          :open="isModalOpen('newFile')"
          :initial-prefix="typeof modalPayload === 'string' ? modalPayload : ''"
          @close="closeModal"
          @create="createNewFile"
        />

        <NewFolderModal
          :open="isModalOpen('newFolder')"
          @close="closeModal"
          @create="createNewFolder"
        />

        <NewProjectModal
          :open="isModalOpen('newProject')"
          @close="closeModal"
          @create="createNewProject"
          @load-folder="handleLoadFolder"
        />

        <FolderPickerModal
          :open="isModalOpen('folderPicker')"
          @close="closeModal"
          @open="handleOpenFolderFromDisk"
        />

        <WorkspaceManagerModal
          :open="isModalOpen('workspaceManager')"
          @close="closeModal"
          @load="loadProject"
          @open-new="openModal('newProject')"
          @changed="onWorkspaceManagerChanged"
        />

        <div v-if="lockPrompt.open" class="mbb-close-prompt" role="dialog" aria-modal="true" aria-labelledby="mbb-lock-q">
          <form class="mbb-close-box" @submit.prevent="submitLockPassword">
            <div class="mbb-close-icon" aria-hidden="true">🔒</div>
            <div class="mbb-close-text">
              <p id="mbb-lock-q" class="mbb-close-q">This project is locked.</p>
              <p class="mbb-close-note" data-i18n-skip>{{ lockPrompt.name }}</p>
              <input v-model="lockPassword" type="password" class="pastel-input" autocomplete="current-password" placeholder="Password" aria-label="Project password" style="margin-top:8px;width:100%" autofocus />
              <p v-if="lockPrompt.wrong" class="mbb-pw-error">Wrong password.</p>
            </div>
            <div class="mbb-close-actions">
              <button type="submit" class="mbb-close-btn primary" :disabled="!lockPassword">Unlock</button>
              <button type="button" class="mbb-close-btn" @click="cancelLockPassword">Cancel</button>
            </div>
          </form>
        </div>

        <LoadProjectModal
          :open="isModalOpen('loadProject')"
          :saved-projects="savedProjects"
          @close="closeModal"
          @load="loadProject"
          @open-manager="openModal('workspaceManager')"
          @open-clone="openModal('gitClone')"
          @open-new="openModal('newProject')"
        />

        <GitCloneModal
          :open="isModalOpen('gitClone')"
          :on-clone="handleCloneRequest"
          @close="closeModal"
        />

        <RenameModal
          :open="isModalOpen('renameFile')"
          :target-file="modalPayload"
          @close="closeModal"
          @rename="renameWorkspaceFile($event.key, $event.newPath)"
        />

        <HistoryModal
          :open="isModalOpen('history')"
          :history-items="historyItems"
          @close="closeModal"
        />

        <SettingsModal
          :open="isModalOpen('settings')"
          :initial-section="modalPayload && modalPayload.section ? modalPayload.section : ''"
          :font-size="editorFontSize"
          :mascot-mood="mascotMood"
          :available-themes="availableThemes"
          :active-theme="activeTheme"
          :panel-style-override="panelStyleOverride"
          :ext-busy="extBusy"
          :ext-message="extMessage"
          :ext-error="extError"
          @close="closeModal"
          @update:font-size="editorFontSize = $event"
          @update:mascot-mood="setMood"
          @apply-theme="applyPickedTheme"
          @set-panel-style="setPanelStyleOverride"
          @upload-theme-zip="uploadThemeZipFile"
          @delete-theme="deleteCustomTheme"
          @export-theme-zip="exportThemeZip"
          @install-theme-ext="installFromOpenVsx($event)"
          @search-theme-ext="activeSidebarView = 'extensions'; closeModal(); searchOpenVsx($event)"
        />

        <RunOutputModal
          :open="isModalOpen('runOutput')"
          :engine-status="engineStatus"
          :last-run-result="lastRunResult"
          :is-running="isRunning"
          @close="closeModal"
          @run-sample="runSampleSnippet(setupState)"
        />

        <MbjsLaunchModal
          :open="isModalOpen('mbjsLaunch')"
          @close="closeModal"
          @launch="handleLaunchMbjs"
        />
      </div>
    `
  });
});
