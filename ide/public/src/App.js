window.__MBB.define("App", (require, _exports, module) => {
  const TitleBar = require("components/layout/TitleBar");
  const ActionToolbar = require("components/layout/ActionToolbar");
  const ActivityBar = require("components/layout/ActivityBar");
  const StatusBar = require("components/layout/StatusBar");
  const NotebookSpread = require("components/workbench/NotebookSpread");
  const RightPanel = require("components/workbench/RightPanel");
  const TerminalPanel = require("components/terminal/TerminalPanel");
  const ContextMenu = require("components/common/ContextMenu");
  const MochiSetupModal = require("components/modals/MochiSetupModal");
  const NewFileModal = require("components/modals/NewFileModal");
  const NewFolderModal = require("components/modals/NewFolderModal");
  const NewProjectModal = require("components/modals/NewProjectModal");
  const LoadProjectModal = require("components/modals/LoadProjectModal");
  const GitCloneModal = require("components/modals/GitCloneModal");
  const FolderPickerModal = require("components/modals/FolderPickerModal");
  const RenameModal = require("components/modals/RenameModal");
  const HistoryModal = require("components/modals/HistoryModal");
  const SettingsModal = require("components/modals/SettingsModal");
  const RunOutputModal = require("components/modals/RunOutputModal");
  const MbjsLaunchModal = require("components/modals/MbjsLaunchModal");

  const { apiClient } = require("services/apiClient");
  const { useWorkspace } = require("composables/useWorkspace");
  const { useExtensions } = require("composables/useExtensions");
  const { useMochiEngine } = require("composables/useMochiEngine");
  const { useMascots } = require("composables/useMascots");
  const { useModals } = require("composables/useModals");
  const { useContextMenu } = require("composables/useContextMenu");
  const { useTerminal } = require("composables/useTerminal");
  const { useEditorGroups } = require("composables/useEditorGroups");

  const { computed, defineComponent, onBeforeUnmount, onMounted, ref } = window.Vue;

  module.exports = defineComponent({
    name: "App",
    components: {
      TitleBar,
      ActionToolbar,
      ActivityBar,
      StatusBar,
      NotebookSpread,
      RightPanel,
      TerminalPanel,
      ContextMenu,
      MochiSetupModal,
      NewFileModal,
      NewFolderModal,
      NewProjectModal,
      LoadProjectModal,
      GitCloneModal,
      FolderPickerModal,
      RenameModal,
      HistoryModal,
      SettingsModal,
      RunOutputModal,
      MbjsLaunchModal
    },
    setup() {
      const isMaximized = ref(false);
      const isMinimized = ref(false);
      const notebookRef = ref(null);
      const cssZoomPct = ref(100);
      const activeSidebarView = ref("explorer");
      const rightPanelOpen = ref(true);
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
        if (boot.workspace) workspace.hydrateWorkspace(boot.workspace);
        if (boot.engineStatus) engine.hydrateEngineStatus(boot.engineStatus);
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
        if (pct === 100) {
          document.documentElement.style.zoom = "";
          document.body.style.zoom = "";
          document.body.style.width = "";
          document.body.style.height = "";
          return;
        }
        const z = pct / 100;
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
          { icon: "📄", label: "New File...", action: () => modals.openModal("newFile", folderOfFile ? `${folderOfFile}/` : "") },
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
            action: () => modals.openModal("renameFile", file)
          },
          { icon: "🔗", label: "Copy Relative Path", action: () => copyText(file.path) },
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

      function openFolderContextMenu({ event, folder }) {
        const hasClip = Boolean(workspace.fileClipboard.value);
        contextMenu.openMenu(event, [
          {
            icon: "📄",
            label: "New File in Folder...",
            action: () => modals.openModal("newFile", `${folder}/`)
          },
          {
            icon: "📁",
            label: "New Folder...",
            action: () => modals.openModal("newFolder")
          },
          {
            icon: "📌",
            label: "Paste Here (0, 1, 2...)",
            shortcut: "Ctrl+V",
            disabled: !hasClip,
            action: () => workspace.pasteFromClipboard(folder)
          },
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
          { icon: "📄", label: "New File...", action: () => modals.openModal("newFile") },
          { icon: "📁", label: "New Folder...", action: () => modals.openModal("newFolder") },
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
      function handleKeyDown(event) {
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
        if (!window.__MBBIDE_BOOTSTRAP__) {
          workspace.loadFromServer();
          engine.refreshEngineStatus();
        }
        workspace.syncDiskMediaFiles();
        extensionsMgr.loadExtensions();
        // Start the first terminal's shell right away (like VSCode) instead of
        // lazily on the first keystroke, so the banner/prompt shows on open.
        terminal.ensureInitialTerminalSession();
      });

      onBeforeUnmount(() => {
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("click", handleGlobalClick);
        window.removeEventListener("mbbide:workspace-reload", handleWorkspaceReload);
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
        menuState: contextMenu.menuState,
        closeContextMenu: contextMenu.closeMenu,
        toggleMinimize,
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

      <div class="mbb-window" :class="{ maximized: isMaximized, minimized: isMinimized }">
        <TitleBar
          :primary-sidebar-visible="primarySidebarVisible"
          :bottom-panel-visible="isTerminalOpen"
          :right-panel-visible="rightPanelOpen"
          :status-bar-visible="statusBarVisible"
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
              v-if="rightPanelOpen"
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
            @open-modal="openModal"
            @toggle-terminal="toggleTerminal"
          />
        </template>

        <ContextMenu
          :open="menuState.open"
          :x="menuState.x"
          :y="menuState.y"
          :items="menuState.items"
          :avoid="menuState.avoid"
          :seq="menuState.seq"
          @close="closeContextMenu"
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

        <LoadProjectModal
          :open="isModalOpen('loadProject')"
          :saved-projects="savedProjects"
          @close="closeModal"
          @load="loadProject"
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
          @apply-theme="applyContributedTheme"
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
