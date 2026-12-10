<template>
  <main class="notebook-spread">
    <SourceControlPanel
      v-if="activeView === 'scm'"
      :git="git"
      :is-drawer-open="isDrawerOpen"
      @refresh="$emit('refresh-git')"
      @open-remote="$emit('open-remote')"
    />

    <ExplorerSidebar
      v-else
      :project-name="projectName"
      :project-source="projectSource"
      :disk-root="diskRoot"
      :target-os="setupState.targetOs"
      :tree-groups="treeGroups"
      :active-file-key="activeFileKey"
      :is-drawer-open="isDrawerOpen"
      :git-status-map="gitStatusMap"
      :bubble-berry="bubbleBerry"
      :bubble-chan="bubbleChan"
      :custom-images="customImages"
      @select-file="$emit('select-file', $event)"
      @toggle-folder="$emit('toggle-folder', $event)"
      @open-modal="$emit('open-modal', $event)"
      @pick-mascot="$emit('pick-mascot', $event)"
      @rename-path="$emit('rename-path', $event)"
      @delete-path="$emit('delete-path', $event)"
      @refresh="$emit('refresh-workspace')"
      @load-folder="$emit('load-folder')"
    />

    <SpiralSpine />

    <section class="editor-page">
      <EditorTabs
        :tabs="openTabs"
        :active-file-key="activeFileKey"
        @select-file="$emit('select-file', $event)"
        @close-tab="$emit('close-tab', $event)"
      />

      <EditorBreadcrumbs
        :segments="breadcrumbSegments"
        :exec-mode="setupState.execMode"
        :target-os="setupState.targetOs"
        @open-setup="$emit('open-modal', 'mochiSetup')"
      />

      <CodeEditor
        :model-value="activeFile?.content || ''"
        :font-size="editorFontSize"
        @update:model-value="$emit('update-content', $event)"
        @cursor-change="$emit('cursor-change', $event)"
      />
    </section>
  </main>
</template>

<script setup>
import ExplorerSidebar from "./ExplorerSidebar.vue";
import SourceControlPanel from "./SourceControlPanel.vue";
import SpiralSpine from "./SpiralSpine.vue";
import EditorTabs from "./EditorTabs.vue";
import EditorBreadcrumbs from "./EditorBreadcrumbs.vue";
import CodeEditor from "./CodeEditor.vue";

defineProps({
  projectName: { type: String, required: true },
  projectSource: { type: String, default: "" },
  diskRoot: { type: String, default: "" },
  setupState: { type: Object, required: true },
  treeGroups: { type: Object, required: true },
  openTabs: { type: Array, required: true },
  activeFileKey: { type: String, required: true },
  activeFile: { type: Object, default: null },
  breadcrumbSegments: { type: Array, required: true },
  editorFontSize: { type: String, default: "13.5px" },
  isDrawerOpen: { type: Boolean, default: false },
  activeView: { type: String, default: "explorer" },
  git: { type: Object, default: null },
  gitStatusMap: { type: Object, default: () => ({}) },
  bubbleBerry: { type: String, required: true },
  bubbleChan: { type: String, required: true },
  customImages: { type: Object, required: true }
});

defineEmits([
  "select-file",
  "close-tab",
  "update-content",
  "cursor-change",
  "open-modal",
  "pick-mascot",
  "toggle-folder",
  "rename-path",
  "delete-path",
  "refresh-workspace",
  "refresh-git",
  "open-remote",
  "load-folder"
]);
</script>

<style scoped>
.notebook-spread {
  flex: 1;
  min-width: 0;
  min-height: 0;
  margin: 8px;
  background: var(--lavender-100);
  border: var(--border-main);
  border-radius: 16px;
  padding: 7px;
  display: grid;
  grid-template-columns: 270px 24px 1fr;
  box-shadow: var(--shadow-hard);
  overflow: hidden;
}

.editor-page {
  background: var(--white);
  border: var(--border-soft);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
</style>
