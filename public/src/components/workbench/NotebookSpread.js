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
  const MediaViewer = require("components/workbench/MediaViewer");
  const ExtensionDetailView = require("components/workbench/ExtensionDetailView");
  const EmptyEditorWelcome = require("components/workbench/EmptyEditorWelcome");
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
      MediaViewer,
      ExtensionDetailView,
      EmptyEditorWelcome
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
      breadcrumbSegments: { type: Array, required: true },
      editorFontSize: { type: String, default: "13.5px" },
      isDrawerOpen: { type: Boolean, default: false },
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
      customImages: { type: Object, required: true }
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
      "tab-context",
      "editor-context"
    ],
    setup(props, { emit, expose }) {
      const spreadRef = ref(null);
      const codeEditorRef = ref(null);
      const savedWidth = (() => {
        try {
          const n = Number(localStorage.getItem("mbbide_sidebar_width"));
          return Number.isFinite(n) && n >= 185 && n <= 640 ? n : 270;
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
        startSidebarResize
      };
    },
    template: `
      <main
        ref="spreadRef"
        class="notebook-spread"
        :style="{ '--sidebar-width': sidebarWidth + 'px' }"
      >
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

        <section
          class="editor-page"
          :class="{ 'drop-active': isEditorDropOver }"
          @dragover.prevent="onEditorDragOver"
          @dragleave="onEditorDragLeave"
          @drop.prevent="onEditorDrop"
        >
          <template v-if="openTabs.length > 0 && activeFile">
            <EditorTabs
              :tabs="openTabs"
              :active-file-key="activeFileKey"
              @select-file="$emit('select-file', $event)"
              @close-tab="$emit('close-tab', $event)"
              @reorder-tab="$emit('reorder-tab', $event)"
              @tab-context="$emit('tab-context', $event)"
            />

            <EditorBreadcrumbs
              :segments="breadcrumbSegments"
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
              @media-zoom-out="mediaZoomOut"
              @media-zoom-in="mediaZoomIn"
              @media-zoom-reset="mediaZoomReset"
              @media-zoom-fit="mediaZoomFit"
              @toggle-svg-mode="toggleSvgMode"
            />

            <ExtensionDetailView
              v-if="activeFile.isExtensionTab && activePreviewExt"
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

            <CodeEditor
              v-else
              ref="codeEditorRef"
              :model-value="activeFile.content"
              :font-size="editorFontSize"
              :lang="activeFile.lang"
              :active-theme="activeTheme"
              @update:model-value="$emit('update-content', $event)"
              @cursor-change="$emit('cursor-change', $event)"
              @editor-context="$emit('editor-context', $event)"
            />
          </template>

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
        </section>
      </main>
    `
  });
});
