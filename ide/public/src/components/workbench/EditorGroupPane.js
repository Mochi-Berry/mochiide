window.__MBB.define("components/workbench/EditorGroupPane", (require, _exports, module) => {
  const EditorTabs = require("components/workbench/EditorTabs");
  const EditorBreadcrumbs = require("components/workbench/EditorBreadcrumbs");
  const CodeEditor = require("components/workbench/CodeEditor");
  const GitDiffView = require("components/workbench/GitDiffView");
  const MediaViewer = require("components/workbench/MediaViewer");
  const { computed, defineComponent, ref, watch } = window.Vue;

  const MEDIA_EXT = {
    image: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff"],
    vector: ["svg", "svgz"],
    audio: ["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "weba"],
    video: ["mp4", "webm", "mov", "mkv", "ogv", "m4v", "avi"]
  };

  function mediaKindOf(file) {
    if (!file) return null;
    if (file.mediaKind) return file.mediaKind;
    const ext = String(file.path || "").split(".").pop().toLowerCase();
    for (const [kind, list] of Object.entries(MEDIA_EXT)) {
      if (list.includes(ext)) return kind;
    }
    return null;
  }

  /* A secondary editor group (split editor). The primary group lives in
   * NotebookSpread; this pane renders any other group with its own tabs. */
  module.exports = defineComponent({
    name: "EditorGroupPane",
    components: { EditorTabs, EditorBreadcrumbs, CodeEditor, GitDiffView, MediaViewer, PreviewView: require("components/workbench/PreviewView") },
    props: {
      group: { type: Object, required: true },
      files: { type: Object, default: () => ({}) },
      projectName: { type: String, default: "" },
      focused: { type: Boolean, default: false },
      canSplitRight: { type: Boolean, default: false },
      canSplitDown: { type: Boolean, default: false },
      editorFontSize: { type: String, default: "13.5px" },
      activeTheme: { type: Object, default: null },
      dropZone: { type: String, default: null },
      dropCopy: { type: Boolean, default: false }
    },
    emits: [
      "focus",
      "select-tab",
      "close-tab",
      "reorder-tab",
      "split-right",
      "split-down",
      "close-group",
      "update-file-content",
      "load-media",
      "refresh-scm",
      "cursor-change",
      "open-file"
    ],
    setup(props, { emit }) {
      const zoomPct = ref(100);
      const fitMode = ref(true);

      const tabs = computed(() =>
        props.group.tabKeys
          .filter((k) => Boolean(props.files[k]))
          .map((k) => ({ key: k, ...props.files[k] }))
      );
      const activeFile = computed(() =>
        props.group.activeKey ? props.files[props.group.activeKey] || null : null
      );
      const mediaKind = computed(() => mediaKindOf(activeFile.value));
      /* VS Code: every editor group has its own breadcrumbs (path; click = file/folder picker) */
      const bcSegments = computed(() => {
        const f = activeFile.value;
        if (!f || !f.path) return [];
        return [props.projectName || "/", ...String(f.path).split("/").filter(Boolean)];
      });

      watch(
        () => props.group.activeKey,
        (key) => {
          zoomPct.value = 100;
          fitMode.value = true;
          const f = key ? props.files[key] : null;
          if (f && f.diskMedia && !f.mediaUrl) emit("load-media", key);
        },
        { immediate: true }
      );

      function onInput(content) {
        if (!props.group.activeKey) return;
        emit("update-file-content", { key: props.group.activeKey, content });
      }

      function zoomIn() {
        fitMode.value = false;
        zoomPct.value = Math.min(800, Math.round(zoomPct.value * 1.25));
      }
      function zoomOut() {
        fitMode.value = false;
        zoomPct.value = Math.max(10, Math.round(zoomPct.value / 1.25));
      }

      function dropLabel(zone) {
        const verb = props.dropCopy ? "Copy" : "Move";
        if (zone === "center") return verb + " here";
        return "Split " + zone + (props.dropCopy ? " (copy)" : "");
      }

      return { tabs, activeFile, mediaKind, bcSegments, zoomPct, fitMode, onInput, zoomIn, zoomOut, dropLabel };
    },
    template: `
      <div
        class="editor-group-pane"
        :class="{ focused }"
        @pointerdown.capture="$emit('focus')"
      >
        <div v-if="dropZone" class="eg-drop-overlay" :class="'zone-' + dropZone" aria-hidden="true"><span class="eg-drop-label">{{ dropLabel(dropZone) }}</span></div>
        <div class="editor-group-bar">
          <EditorTabs
            v-if="tabs.length"
            class="editor-group-tabs"
            :group-id="group.id"
            :tabs="tabs"
            :active-file-key="group.activeKey"
            @select-file="$emit('select-tab', $event)"
            @close-tab="$emit('close-tab', $event)"
            @reorder-tab="$emit('reorder-tab', $event)"
          />
          <div v-else class="editor-group-tabs editor-group-empty-bar">Empty group</div>
          <div class="editor-group-actions">
            <button type="button" class="eg-btn" :disabled="!canSplitRight" title="Split Editor Right" @click.stop="$emit('split-right')">⫴</button>
            <button type="button" class="eg-btn" :disabled="!canSplitDown" title="Split Editor Down" @click.stop="$emit('split-down')">⬓</button>
            <button type="button" class="eg-btn" title="Close Group" @click.stop="$emit('close-group')">✕</button>
          </div>
        </div>

        <EditorBreadcrumbs
          v-if="bcSegments.length && !activeFile.isGitDiff && !activeFile.isExtensionTab && !activeFile.isPreviewTab"
          :segments="bcSegments"
          :files="files"
          :active-file-key="group.activeKey"
          exec-mode=""
          target-os=""
          :show-setup="false"
          @select-file="$emit('open-file', $event)"
        />

        <div class="editor-group-body">
          <GitDiffView
            v-if="activeFile && activeFile.isGitDiff"
            :file="activeFile"
            @refresh="$emit('refresh-scm')"
            @close="$emit('close-tab', group.activeKey)"
          />
          <MediaViewer
            v-else-if="activeFile && mediaKind"
            :file="activeFile"
            :zoom-pct="zoomPct"
            :fit-mode="fitMode"
            @zoom-in="zoomIn"
            @zoom-out="zoomOut"
            @zoom-fit="fitMode = true"
          />
          <PreviewView v-else-if="activeFile && activeFile.isPreviewTab" :key="group.activeKey" :file="activeFile" :files="files" />
          <div v-else-if="activeFile && activeFile.isExtensionTab" class="editor-group-placeholder">
            Extension details open in the main editor group.
          </div>
          <CodeEditor
            v-else-if="activeFile"
            :model-value="activeFile.content || ''"
            :font-size="editorFontSize"
            :lang="activeFile.lang"
            :active-theme="activeTheme"
            @update:model-value="onInput"
            @cursor-change="$emit('cursor-change', $event)"
          />
          <div v-else class="editor-group-placeholder">
            <div class="egp-title">Empty editor group</div>
            <div>Focus this group, then pick a file in the Explorer to open it here.</div>
          </div>
        </div>
      </div>
    `
  });
});
