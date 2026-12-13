window.__MBB.define("components/workbench/NotebookSpread", (require, _exports, module) => {
  const ExplorerSidebar = require("components/workbench/ExplorerSidebar");
  const SearchSidebar = require("components/workbench/SearchSidebar");
  const ScmSidebar = require("components/workbench/ScmSidebar");
  const DebugSidebar = require("components/workbench/DebugSidebar");
  const RemoteSidebar = require("components/workbench/RemoteSidebar");
  const ExtensionsSidebar = require("components/workbench/ExtensionsSidebar");
  const SpiralSpine = require("components/workbench/SpiralSpine");
  const EditorTabs = require("components/workbench/EditorTabs");
  const EditorBreadcrumbs = require("components/workbench/EditorBreadcrumbs");
  const CodeEditor = require("components/workbench/CodeEditor");
  const GitDiffView = require("components/workbench/GitDiffView");
  const MediaViewer = require("components/workbench/MediaViewer");
  const ExtensionDetailView = require("components/workbench/ExtensionDetailView");
  const PreviewView = require("components/workbench/PreviewView");
  const EmptyEditorWelcome = require("components/workbench/EmptyEditorWelcome");
  const EditorGroupPane = require("components/workbench/EditorGroupPane");
  const { FILE_ICON_MAP } = require("constants/ideDefaults");

  const { computed, defineComponent, ref, watch } = window.Vue;

  const ZOOM_STEPS = [10, 25, 50, 75, 100, 125, 150, 200, 300, 400, 600, 800];

  module.exports = defineComponent({
    name: "NotebookSpread",
    components: {
      ExplorerSidebar,
      SearchSidebar,
      ScmSidebar,
      DebugSidebar,
      RemoteSidebar,
      ExtensionsSidebar,
      SpiralSpine,
      EditorTabs,
      EditorBreadcrumbs,
      CodeEditor,
      GitDiffView,
      MediaViewer,
      ExtensionDetailView,
      PreviewView,
      EmptyEditorWelcome,
      EditorGroupPane
    },
    props: {
      activeSidebarView: { type: String, default: "explorer" },
      projectOpen: { type: Boolean, default: true },
      projectName: { type: String, required: true },
      setupState: { type: Object, required: true },
      treeGroups: { type: Object, required: true },
      files: { type: Object, default: () => ({}) },
      openTabKeys: { type: Array, default: () => [] },
      savedProjects: { type: Array, default: () => [] },
      recentHistory: { type: Array, default: () => [] },
      openTabs: { type: Array, required: true },
      activeFileKey: { type: String, default: null },
      selectedPaths: { type: Array, default: () => [] },
      focusedPath: { type: String, default: "" },
      activeFile: { type: Object, default: null },
      cursorLine: { type: Number, default: 1 },
      explorerClipboard: { type: Object, default: null },
      breadcrumbSegments: { type: Array, required: true },
      editorFontSize: { type: String, default: "13.5px" },
      isDrawerOpen: { type: Boolean, default: false },
      sidebarVisible: { type: Boolean, default: true },
      isRunning: { type: Boolean, default: false },
      lastRunResult: { type: Object, default: null },
      extensions: { type: Array, default: () => [] },
      hostInfo: { type: Object, default: () => ({ triple: "windows-x86_64" }) },
      marketplaceResults: { type: Array, default: () => [] },
      marketplaceLoading: { type: Boolean, default: false },
      extVersionsMap: { type: Object, default: () => ({}) },
      previewExtMap: { type: Object, default: () => ({}) },
      loadingPreviewDetails: { type: Boolean, default: false },
      extBusy: { type: Boolean, default: false },
      extMessage: { type: String, default: "" },
      extError: { type: String, default: "" },
      selectedExtId: { type: String, default: "" },
      activeTheme: { type: Object, default: null },
      activeThemeLabel: { type: String, default: "" },
      bubbleBerry: { type: String, required: true },
      bubbleChan: { type: String, required: true },
      customImages: { type: Object, required: true },
      editorGroups: { type: Object, default: null }
    },
    emits: [
      "select-file",
      "open-disk-file",
      "close-tab",
      "reorder-tab",
      "toggle-folder",
      "update-content",
      "update-file-content",
      "jump-result",
      "cursor-change",
      "open-modal",
      "open-diff",
      "close-diff",
      "refresh-scm",
      "load-project",
      "import-media",
      "drop-files",
      "drop-to-editor",
      "update:selectedPaths",
      "update:focusedPath",
      "open-selected-files",
      "delete-selected-paths",
      "open-recent",
      "pick-mascot",
      "run-app",
      "open-mbjs-launcher",
      "open-extension",
      "load-extensions",
      "search-marketplace",
      "install-archive",
      "upload-extension-file",
      "install-openvsx",
      "fetch-versions",
      "toggle-ext-install",
      "toggle-ext-enable",
      "toggle-ext-auto",
      "trust-extension",
      "activate-extension",
      "restart-extension",
      "run-command",
      "open-extension-preview",
      "select-extension",
      "file-context",
      "folder-context",
      "explorer-context",
      "refresh-explorer",
      "collapse-all",
      "create-entry",
      "move-entries",
      "rename-entry",
      "clipboard-entries",
      "paste-entries",
      "clear-clipboard",
      "explorer-undo",
      "explorer-redo",
      "open-to-side",
      "open-diff-doc",
      "restore-content",
      "tab-context",
      "editor-context",
      "load-media"
    ],
    setup(props, { emit, expose }) {
      const spreadRef = ref(null);
      const codeEditorRef = ref(null);
      const savedWidth = (() => {
        try {
          const n = Number(localStorage.getItem("mbbide_sidebar_width"));
          // Same bounds as the drag handler (185 … window-240). The old hard 640 cap threw away
          // any wider saved width, so the sidebar "reset" to 270 on every refresh.
          if (!Number.isFinite(n) || n < 185) return 270;
          return Math.min(n, Math.max(300, (window.innerWidth || 1280) - 240));
        } catch {
          return 270;
        }
      })();
      const sidebarWidth = ref(savedWidth);
      const mediaZoomPct = ref(100);
      const mediaFitMode = ref(true);
      const svgViewMode = ref("preview");
      const mediaResolution = ref("");
      const isEditorDropOver = ref(false);

      const activeMediaKind = computed(() => {
        const f = props.activeFile;
        if (!f) return null;
        if (f.mediaKind) return f.mediaKind;
        const ext = String(f.path || "").split(".").pop().toLowerCase();
        if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff"].includes(ext)) return "image";
        if (["svg", "svgz"].includes(ext)) return "vector";
        if (["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "weba"].includes(ext)) return "audio";
        if (["mp4", "webm", "mov", "mkv", "ogv", "m4v", "avi"].includes(ext)) return "video";
        return null;
      });

      const isMediaImage = computed(() =>
        activeMediaKind.value === "image" || activeMediaKind.value === "vector"
      );
      const isVectorSvg = computed(() => activeMediaKind.value === "vector");
      const activeFileIcon = computed(() =>
        FILE_ICON_MAP[props.activeFile?.badge] || "🖼️"
      );
      const activePreviewExt = computed(() => {
        if (!props.activeFile?.isExtensionTab) return null;
        const extId = props.activeFile.extId;
        return (
          props.previewExtMap?.[extId] || {
            id: extId,
            name: props.activeFile.path?.replace(/^Extension:\s*/, "") || extId,
            publisher: extId?.split(".")[0] || "",
            version: "",
            description: ""
          }
        );
      });

      watch(
        () => props.activeFileKey,
        () => {
          mediaZoomPct.value = 100;
          mediaFitMode.value = true;
          svgViewMode.value = "preview";
          mediaResolution.value = "";
        }
      );

      function mediaZoomIn() {
        mediaFitMode.value = false;
        const next = ZOOM_STEPS.find((s) => s > mediaZoomPct.value);
        mediaZoomPct.value = next || 800;
      }

      function mediaZoomOut() {
        mediaFitMode.value = false;
        const rev = [...ZOOM_STEPS].reverse();
        const prev = rev.find((s) => s < mediaZoomPct.value);
        mediaZoomPct.value = prev || 10;
      }

      function mediaZoomReset() {
        mediaFitMode.value = false;
        mediaZoomPct.value = 100;
      }

      function mediaZoomFit() {
        mediaFitMode.value = true;
      }

      function toggleSvgMode() {
        svgViewMode.value = svgViewMode.value === "preview" ? "code" : "preview";
      }

      function onMediaMeta(meta) {
        if (meta?.width && meta?.height) {
          mediaResolution.value = `${meta.width}x${meta.height}`;
        } else if (meta?.durationLabel) {
          mediaResolution.value = meta.durationLabel;
        }
      }

      function onEditorDragOver(event) {
        isEditorDropOver.value = true;
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }

      function onEditorDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          isEditorDropOver.value = false;
        }
      }

      function onEditorDrop(event) {
        isEditorDropOver.value = false;
        if (!event.dataTransfer) return;
        emit("drop-to-editor", { dataTransfer: event.dataTransfer });
      }

      function startSidebarResize(event) {
        if (event.button && event.button !== 0) return;
        event.preventDefault();
        const target = event.currentTarget;
        const pointerId = event.pointerId;
        if (target?.setPointerCapture && pointerId != null) {
          try { target.setPointerCapture(pointerId); } catch {}
        }

        const sidebarEl = spreadRef.value?.querySelector(".sidebar-page");
        const startX = event.clientX;
        const startWidth = sidebarEl ? Math.round(sidebarEl.getBoundingClientRect().width) : sidebarWidth.value;
        const spreadWidth = spreadRef.value?.clientWidth || window.innerWidth;
        const maxSidebar = Math.max(300, spreadWidth - 240);

        const prevCursor = document.body.style.cursor;
        const prevSelect = document.body.style.userSelect;
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";

        function applyWidth(clientX) {
          const nextW = startWidth + (clientX - startX);
          const clamped = Math.max(185, Math.min(maxSidebar, Math.round(nextW)));
          sidebarWidth.value = clamped;
          if (spreadRef.value) {
            spreadRef.value.style.setProperty("--sidebar-width", `${clamped}px`);
          }
        }

        function onMove(moveEvent) {
          applyWidth(moveEvent.clientX);
        }

        function onUp() {
          document.body.style.cursor = prevCursor;
          document.body.style.userSelect = prevSelect;
          if (target?.releasePointerCapture && pointerId != null) {
            try { target.releasePointerCapture(pointerId); } catch {}
          }
          try {
            localStorage.setItem("mbbide_sidebar_width", String(sidebarWidth.value));
          } catch {}
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        }

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      }

      /* ---- Split editor groups (up to 4 x 2) ---- */
      const eg = computed(() => props.editorGroups);
      const egRows = computed(() => eg.value?.rows?.value || [["main"]]);
      const egMulti = computed(() => egRows.value.flat().length > 1);
      const egFocused = computed(() => eg.value?.focusedGroupId?.value || "main");

      function egGroup(id) {
        return eg.value?.getGroup(id) || { id, tabKeys: [], activeKey: null };
      }
      function egRowFlex(ri) {
        const v = eg.value?.rowSizes?.value?.[ri] || 1;
        return { flex: v + " 1 0px" };
      }
      function egColFlex(id) {
        const v = eg.value?.colSizes?.value?.[id] || 1;
        return { flex: v + " 1 0px" };
      }
      function egCanSplitRight(id) {
        return Boolean(eg.value && eg.value.canSplitRight(id));
      }
      function egCanSplitDown() {
        return Boolean(eg.value && (eg.value.canSplitDown() ||
          (egRows.value[egRows.value.length - 1] || []).length < 4));
      }
      function egDropZone(id) {
        const st = eg.value?.tabDrag;
        if (!st || !st.active || st.targetGroup !== id || !st.zone || st.zone === "tabs") return null;
        return st.zone;
      }
      function dropLabel(zone) {
        const copy = eg.value?.tabDrag?.copy;
        const verb = copy ? "Copy" : "Move";
        if (zone === "center") return verb + " here";
        return "Split " + zone + (copy ? " (copy)" : "");
      }
      function setCodeEditorRef(el) {
        codeEditorRef.value = el;
      }

      function startSashDrag(event, axis, onDelta, onEnd) {
        if (event.button && event.button !== 0) return;
        event.preventDefault();
        const sash = event.currentTarget;
        const prev = sash.previousElementSibling;
        const next = sash.nextElementSibling;
        if (!prev || !next) return;
        const prop = axis === "x" ? "width" : "height";
        const a = prev.getBoundingClientRect()[prop];
        const b = next.getBoundingClientRect()[prop];
        const start = axis === "x" ? event.clientX : event.clientY;
        const prevCursor = document.body.style.cursor;
        const prevSelect = document.body.style.userSelect;
        document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
        document.body.style.userSelect = "none";
        sash.classList.add("dragging");
        function onMove(ev) {
          const d = (axis === "x" ? ev.clientX : ev.clientY) - start;
          const min = 60;
          const na = Math.max(min, Math.min(a + b - min, a + d));
          onDelta(na / (a + b), (a + b - na) / (a + b));
        }
        function onUp() {
          document.body.style.cursor = prevCursor;
          document.body.style.userSelect = prevSelect;
          sash.classList.remove("dragging");
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (onEnd) onEnd();
        }
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      }

      function startColSash(event, ri, ci) {
        const api = eg.value;
        if (!api) return;
        const row = egRows.value[ri];
        const leftId = row[ci - 1];
        const rightId = row[ci];
        const total = (api.colSizes.value[leftId] || 1) + (api.colSizes.value[rightId] || 1);
        startSashDrag(event, "x", (fa, fb) => {
          api.setColSize(leftId, total * fa);
          api.setColSize(rightId, total * fb);
        }, api.persistLayout);
      }

      function startRowSash(event, ri) {
        const api = eg.value;
        if (!api) return;
        const total = (api.rowSizes.value[ri] || 1) + (api.rowSizes.value[ri + 1] || 1);
        startSashDrag(event, "y", (fa, fb) => {
          api.setRowSize(ri, total * fa);
          api.setRowSize(ri + 1, total * fb);
        }, api.persistLayout);
      }

      watch(
        () => Object.keys(props.files || {}).length,
        () => eg.value && eg.value.pruneMissing()
      );

      expose({ codeEditorRef });
      return {
        spreadRef,
        codeEditorRef,
        sidebarWidth,
        mediaZoomPct,
        mediaFitMode,
        svgViewMode,
        mediaResolution,
        isEditorDropOver,
        activeMediaKind,
        isMediaImage,
        isVectorSvg,
        activeFileIcon,
        activePreviewExt,
        mediaZoomIn,
        mediaZoomOut,
        mediaZoomReset,
        mediaZoomFit,
        toggleSvgMode,
        onMediaMeta,
        onEditorDragOver,
        onEditorDragLeave,
        onEditorDrop,
        startSidebarResize,
        egRows,
        egMulti,
        egFocused,
        egGroup,
        egRowFlex,
        egColFlex,
        egCanSplitRight,
        egCanSplitDown,
        setCodeEditorRef,
        egDropZone,
        dropLabel,
        startColSash,
        startRowSash
      };
    },
    template: `
      <main
        ref="spreadRef"
        class="notebook-spread"
        :class="{ 'primary-hidden': !sidebarVisible }"
        :style="{ '--sidebar-width': sidebarWidth + 'px' }"
      >
        <template v-if="sidebarVisible">
        <ExplorerSidebar
          v-if="activeSidebarView === 'explorer'"
          :project-open="projectOpen"
          :project-name="projectName"
          :target-os="setupState.targetOs"
          :tree-groups="treeGroups"
          :saved-projects="savedProjects"
          :active-file-key="activeFileKey"
          :selected-paths="selectedPaths"
          :focused-path="focusedPath"
          :is-drawer-open="isDrawerOpen"
          :active-file="activeFile"
          :cursor-line="cursorLine"
          :clipboard="explorerClipboard"
          @select-file="$emit('select-file', $event)"
          @toggle-folder="$emit('toggle-folder', $event)"
          @open-modal="$emit('open-modal', $event)"
          @load-project="$emit('load-project', $event)"
          @import-media="$emit('import-media', $event)"
          @drop-files="$emit('drop-files', $event)"
          @update:selected-paths="$emit('update:selectedPaths', $event)"
          @update:focused-path="$emit('update:focusedPath', $event)"
          @open-selected-files="$emit('open-selected-files', $event)"
          @delete-selected-paths="$emit('delete-selected-paths', $event)"
          @file-context="$emit('file-context', $event)"
          @folder-context="$emit('folder-context', $event)"
          @explorer-context="$emit('explorer-context', $event)"
          @refresh-explorer="$emit('refresh-explorer')"
          @collapse-all="$emit('collapse-all')"
          @create-entry="$emit('create-entry', $event)"
          @move-entries="$emit('move-entries', $event)"
          @rename-entry="$emit('rename-entry', $event)"
          @clipboard-entries="$emit('clipboard-entries', $event)"
          @paste-entries="$emit('paste-entries', $event)"
          @clear-clipboard="$emit('clear-clipboard')"
          @explorer-undo="$emit('explorer-undo')"
          @explorer-redo="$emit('explorer-redo')"
          @open-to-side="$emit('open-to-side', $event)"
          @open-diff="$emit('open-diff-doc', $event)"
          @restore-content="$emit('restore-content', $event)"
          @jump-result="$emit('jump-result', $event)"
        />
        <SearchSidebar
          v-else-if="activeSidebarView === 'search'"
          :files="files"
          :open-tab-keys="openTabKeys"
          :extensions="extensions"
          :is-drawer-open="isDrawerOpen"
          @jump-result="$emit('jump-result', $event)"
          @select-file="$emit('select-file', $event)"
          @open-disk-file="$emit('open-disk-file', $event)"
          @update-file-content="$emit('update-file-content', $event)"
          @open-extension="$emit('open-extension', $event)"
        />
        <ScmSidebar
          v-else-if="activeSidebarView === 'scm'"
          :project-name="projectName"
          :is-drawer-open="isDrawerOpen"
          @open-modal="$emit('open-modal', $event)"
          @open-diff="$emit('open-diff', $event)"
        />
        <DebugSidebar
          v-else-if="activeSidebarView === 'debug'"
          :active-file="activeFile"
          :setup-state="setupState"
          :is-running="isRunning"
          :last-run-result="lastRunResult"
          :is-drawer-open="isDrawerOpen"
          @run-app="$emit('run-app')"
          @open-mbjs-launcher="$emit('open-mbjs-launcher')"
          @open-modal="$emit('open-modal', $event)"
        />
        <RemoteSidebar
          v-else-if="activeSidebarView === 'remote'"
          :is-drawer-open="isDrawerOpen"
          @open-mbjs-launcher="$emit('open-mbjs-launcher')"
          @open-modal="$emit('open-modal', $event)"
        />
        <ExtensionsSidebar
          v-else-if="activeSidebarView === 'extensions'"
          :extensions="extensions"
          :host-info="hostInfo"
          :marketplace-results="marketplaceResults"
          :marketplace-loading="marketplaceLoading"
          :ext-versions-map="extVersionsMap"
          :ext-busy="extBusy"
          :ext-message="extMessage"
          :ext-error="extError"
          :selected-ext-id="selectedExtId"
          :is-drawer-open="isDrawerOpen"
          @load-extensions="$emit('load-extensions')"
          @search-marketplace="$emit('search-marketplace', $event)"
          @install-archive="$emit('install-archive', $event)"
          @upload-extension-file="$emit('upload-extension-file', $event)"
          @install-openvsx="$emit('install-openvsx', $event)"
          @fetch-versions="$emit('fetch-versions', $event)"
          @toggle-install="$emit('toggle-ext-install', $event)"
          @toggle-enable="$emit('toggle-ext-enable', $event)"
          @toggle-auto-update="$emit('toggle-ext-auto', $event)"
          @trust-extension="$emit('trust-extension', $event)"
          @activate-extension="$emit('activate-extension', $event)"
          @restart-extension="$emit('restart-extension', $event)"
          @run-command="$emit('run-command', $event)"
          @open-extension-preview="$emit('open-extension-preview', $event)"
          @select-extension="$emit('select-extension', $event)"
        />

        <SpiralSpine @pointerdown="startSidebarResize" />

        <div
          class="sidebar-transparent-resizer"
          title="Drag horizontally to resize left and right panels"
          @pointerdown="startSidebarResize"
        ></div>
        </template>

        <section
          class="editor-page"
          :class="{ 'drop-active': isEditorDropOver }"
          @dragover.prevent="onEditorDragOver"
          @dragleave="onEditorDragLeave"
          @drop.prevent="onEditorDrop"
        >
         <div class="editor-grid">
          <template v-for="(row, ri) in egRows" :key="'egrow-' + ri">
          <div class="editor-grid-row" :style="egRowFlex(ri)">
          <template v-for="(gid, ci) in row" :key="gid">
          <div v-if="ci > 0" class="editor-sash editor-sash-v" title="Drag to resize groups" @pointerdown="startColSash($event, ri, ci)"></div>
          <div
            v-if="gid === 'main'"
            class="editor-group-main"
            :class="{ 'is-multi': egMulti, focused: egMulti && egFocused === 'main' }"
            :style="egColFlex('main')"
            data-editor-group="main"
            @pointerdown.capture="editorGroups && editorGroups.focusGroup('main')"
          >
          <div v-if="egDropZone('main')" class="eg-drop-overlay" :class="'zone-' + egDropZone('main')" aria-hidden="true"><span class="eg-drop-label">{{ dropLabel(egDropZone('main')) }}</span></div>
          <template v-if="openTabs.length > 0 && activeFile">
            <div class="editor-group-bar">
            <EditorTabs
              class="editor-group-tabs"
              group-id="main"
              :tabs="openTabs"
              :active-file-key="activeFileKey"
              @select-file="$emit('select-file', $event)"
              @close-tab="$emit('close-tab', $event)"
              @reorder-tab="$emit('reorder-tab', $event)"
              @tab-context="$emit('tab-context', $event)"
            />
            <div v-if="editorGroups" class="editor-group-actions">
              <button type="button" class="eg-btn" :disabled="!egCanSplitRight('main')" title="Split Editor Right (max 4 per row)" @click.stop="editorGroups.splitRight('main')">⫴</button>
              <button type="button" class="eg-btn" :disabled="!egCanSplitDown()" title="Split Editor Down (2 rows, up to 8 groups)" @click.stop="editorGroups.splitDown('main')">⬓</button>
              <button type="button" class="eg-btn" title="Layout: 4 x 2 grid" @click.stop="editorGroups.makeGrid(4, 2)">▦</button>
              <button v-if="egMulti" type="button" class="eg-btn" title="Single group (reset layout)" @click.stop="editorGroups.resetLayout()">▢</button>
            </div>
            </div>

            <EditorBreadcrumbs
              v-if="!activeFile.isPreviewTab"
              :segments="breadcrumbSegments"
              :files="files"
              :active-file-key="activeFileKey"
              :exec-mode="setupState.execMode"
              :target-os="setupState.targetOs"
              :file-icon="activeFileIcon"
              :is-media-image="isMediaImage"
              :is-vector-svg="isVectorSvg"
              :svg-view-mode="svgViewMode"
              :media-zoom-pct="mediaZoomPct"
              :media-fit-mode="mediaFitMode"
              :media-resolution="mediaResolution"
              @open-setup="$emit('open-modal', 'mochiSetup')"
              @select-file="$emit('select-file', $event)"
              @media-zoom-out="mediaZoomOut"
              @media-zoom-in="mediaZoomIn"
              @media-zoom-reset="mediaZoomReset"
              @media-zoom-fit="mediaZoomFit"
              @toggle-svg-mode="toggleSvgMode"
            />

            <PreviewView
              v-if="activeFile.isPreviewTab"
              :key="activeFileKey"
              :file="activeFile"
              :files="files"
            />
            <ExtensionDetailView
              v-else-if="activeFile.isExtensionTab && activePreviewExt"
              :ext="activePreviewExt"
              :ext-busy="extBusy"
              :loading-details="loadingPreviewDetails"
              :ext-versions="extVersionsMap[activePreviewExt.id] || []"
              :ext-error="extError"
              :ext-message="extMessage"
              @toggle-install="$emit('toggle-ext-install', $event)"
              @toggle-enable="$emit('toggle-ext-enable', $event)"
              @trust-extension="$emit('trust-extension', $event)"
              @activate-extension="$emit('activate-extension', $event)"
              @restart-extension="$emit('restart-extension', $event)"
              @run-command="$emit('run-command', $event)"
              @fetch-versions="$emit('fetch-versions', $event)"
              @install-openvsx="$emit('install-openvsx', $event)"
            />

            <MediaViewer
              v-else-if="activeMediaKind && !(isVectorSvg && svgViewMode === 'code')"
              :file="activeFile"
              :zoom-pct="mediaZoomPct"
              :fit-mode="mediaFitMode"
              @zoom-in="mediaZoomIn"
              @zoom-out="mediaZoomOut"
              @zoom-fit="mediaZoomFit"
              @media-meta="onMediaMeta"
            />

            <GitDiffView
              v-else-if="activeFile.isGitDiff"
              :file="activeFile"
              @stage="$emit('refresh-scm')"
              @unstage="$emit('refresh-scm')"
              @discard="$emit('refresh-scm')"
              @close="$emit('close-diff')"
              @refresh="$emit('refresh-scm')"
            />
            <CodeEditor
              v-else
              :ref="setCodeEditorRef"
              :model-value="activeFile.content"
              :font-size="editorFontSize"
              :lang="activeFile.lang"
              :active-theme="activeTheme"
              @update:model-value="$emit('update-content', $event)"
              @cursor-change="$emit('cursor-change', $event)"
              @editor-context="$emit('editor-context', $event)"
            />
          </template>

          <div v-else-if="egMulti" class="editor-group-placeholder">
            <div class="egp-title">Empty editor group</div>
            <div>Focus this group, then pick a file in the Explorer.</div>
            <button v-if="editorGroups" type="button" class="eg-btn" style="margin-top:8px" @click.stop="editorGroups.resetLayout()">▢ Back to single group</button>
          </div>
          <EmptyEditorWelcome
            v-else
            :project-open="projectOpen"
            :project-name="projectName"
            :bubble-berry="bubbleBerry"
            :bubble-chan="bubbleChan"
            :custom-images="customImages"
            :recent-history="recentHistory"
            @open-modal="$emit('open-modal', $event)"
            @open-recent="$emit('open-recent', $event)"
            @pick-mascot="$emit('pick-mascot', $event)"
            @context-menu="$emit('editor-context', $event)"
          />
          </div>
          <EditorGroupPane
            v-else
            :group="egGroup(gid)"
            :files="files"
            :project-name="projectName"
            :focused="egFocused === gid"
            :can-split-right="egCanSplitRight(gid)"
            :can-split-down="egCanSplitDown()"
            :editor-font-size="editorFontSize"
            :active-theme="activeTheme"
            :style="egColFlex(gid)"
            :data-editor-group="gid"
            :drop-zone="egDropZone(gid)"
            :drop-copy="Boolean(editorGroups && editorGroups.tabDrag.copy)"
            @focus="editorGroups.focusGroup(gid)"
            @select-tab="editorGroups.selectInGroup(gid, $event)"
            @close-tab="editorGroups.closeTabInGroup(gid, $event)"
            @reorder-tab="editorGroups.reorderInGroup(gid, $event)"
            @split-right="editorGroups.splitRight(gid)"
            @split-down="editorGroups.splitDown(gid)"
            @close-group="editorGroups.closeGroup(gid)"
            @open-file="editorGroups.openInGroup(gid, $event); editorGroups.focusGroup(gid)"
            @update-file-content="$emit('update-file-content', $event)"
            @load-media="$emit('load-media', $event)"
            @refresh-scm="$emit('refresh-scm')"
            @cursor-change="$emit('cursor-change', $event)"
          />
          </template>
          </div>
          <div v-if="ri < egRows.length - 1" class="editor-sash editor-sash-h" title="Drag to resize rows" @pointerdown="startRowSash($event, ri)"></div>
          </template>
         </div>
        </section>
      </main>
    `
  });
});
