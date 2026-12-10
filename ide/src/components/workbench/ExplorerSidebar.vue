<template>
  <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
    <div class="explorer-header">
      <span>EXPLORER</span>
      <div class="explorer-mini-actions">
        <button type="button" class="mini-icon-btn" title="New File (Ctrl+N)" @click="$emit('open-modal', 'newFile')">
          +File
        </button>
        <button type="button" class="mini-icon-btn" title="New Folder" @click="$emit('open-modal', 'newFolder')">
          +Dir
        </button>
        <button type="button" class="mini-icon-btn" title="Open Folder (Ctrl+O)" @click="$emit('load-folder')">
          Open
        </button>
        <button type="button" class="mini-icon-btn" title="Refresh Explorer" @click="$emit('refresh')">
          ⟳
        </button>
      </div>
    </div>

    <div class="project-folder-label">
      <span class="project-name" :title="projectSource || projectName">▾ {{ projectName.toUpperCase() }}</span>
      <span class="project-kind">{{ diskRoot ? 'DISK' : targetOs }}</span>
    </div>
    <div v-if="diskRoot" class="disk-path" :title="diskRoot">{{ diskRoot }}</div>

    <ul class="file-tree">
      <li v-if="!rows.length" class="tree-empty">
        No files yet. Create a file or open a folder.
      </li>
      <li
        v-for="row in rows"
        :key="row.fullPath"
        class="tree-item"
        :class="{
          active: row.rowType === 'file' && row.file?.key === activeFileKey,
          folder: row.rowType === 'folder'
        }"
        :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
        :data-tree-path="row.fullPath"
        @click="onRowClick(row)"
      >
        <span class="row-label" :title="row.fullPath">
          <span v-if="row.rowType === 'folder'" class="chevron">{{ row.collapsed ? '▸' : '▾' }}</span>
          <span v-else class="chevron-spacer" />
          <span class="row-icon">{{ row.rowType === 'folder' ? '📁' : iconFor(row.file?.badge) }}</span>
          <span class="row-text">{{ row.label }}</span>
          <span v-if="gitLetter(row.fullPath)" class="row-git" :class="'g-' + gitLetter(row.fullPath).toLowerCase()">
            {{ gitLetter(row.fullPath) }}
          </span>
        </span>

        <span class="row-actions">
          <button
            type="button"
            class="row-action"
            title="Rename"
            @click.stop="emitRename(row)"
          >
            ✎
          </button>
          <button
            type="button"
            class="row-action danger"
            title="Delete"
            @click.stop="emitDelete(row)"
          >
            🗑
          </button>
        </span>
      </li>
    </ul>

    <MascotPolaroids
      :bubble-berry="bubbleBerry"
      :bubble-chan="bubbleChan"
      :custom-images="customImages"
      @pick-mascot="$emit('pick-mascot', $event)"
    />
  </aside>
</template>

<script setup>
import { computed } from "vue";
import { FILE_ICON_MAP } from "@/constants/ideDefaults";
import MascotPolaroids from "./MascotPolaroids.vue";

const props = defineProps({
  projectName: { type: String, required: true },
  projectSource: { type: String, default: "" },
  diskRoot: { type: String, default: "" },
  targetOs: { type: String, required: true },
  treeGroups: { type: Object, required: true },
  activeFileKey: { type: String, default: null },
  isDrawerOpen: { type: Boolean, default: false },
  gitStatusMap: { type: Object, default: () => ({}) },
  bubbleBerry: { type: String, required: true },
  bubbleChan: { type: String, required: true },
  customImages: { type: Object, required: true }
});

const emit = defineEmits([
  "select-file",
  "toggle-folder",
  "open-modal",
  "pick-mascot",
  "rename-path",
  "delete-path",
  "refresh",
  "load-folder"
]);

const rows = computed(() => props.treeGroups?.flatRows || []);

function iconFor(badge) {
  return FILE_ICON_MAP[badge] || "📄";
}

function gitLetter(fullPath) {
  const map = props.gitStatusMap || {};
  return map[fullPath] || "";
}

function onRowClick(row) {
  if (row.rowType === "folder") {
    emit("toggle-folder", row.fullPath);
    return;
  }
  if (row.file?.key) emit("select-file", row.file.key);
}

function emitRename(row) {
  emit("rename-path", {
    type: row.rowType,
    key: row.file?.key || row.fullPath,
    path: row.fullPath
  });
}

function emitDelete(row) {
  emit("delete-path", {
    type: row.rowType,
    key: row.file?.key || row.fullPath,
    path: row.fullPath
  });
}
</script>

<style scoped>
.sidebar-page {
  background: var(--white);
  border: var(--border-soft);
  border-radius: 12px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  overflow: hidden;
}

.explorer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: linear-gradient(90deg, var(--pink-100), var(--blue-100));
  border: 1.5px solid var(--ink);
  border-radius: 8px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.4px;
  flex-shrink: 0;
  gap: 6px;
}

.explorer-mini-actions {
  display: flex;
  gap: 3px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.mini-icon-btn {
  background: var(--white);
  border: 1.5px solid var(--ink);
  border-radius: 5px;
  padding: 0 5px;
  font-size: 10.5px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.mini-icon-btn:hover {
  background: var(--yellow-100);
}

.project-folder-label {
  font-size: 11.5px;
  font-weight: 900;
  color: var(--ink-soft);
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-shrink: 0;
}

.project-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-kind {
  font-family: var(--font-mono);
  font-size: 9px;
  background: var(--blue-100);
  border: 1px solid var(--ink);
  border-radius: 5px;
  padding: 0 4px;
}

.disk-path {
  font-family: var(--font-mono);
  font-size: 9px;
  color: var(--ink-soft);
  padding: 0 4px 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
}

.file-tree {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  padding-right: 2px;
}

.tree-empty {
  font-size: 11px;
  color: var(--ink-soft);
  padding: 8px;
  line-height: 1.4;
}

.tree-item {
  padding: 4px 8px;
  border-radius: 7px;
  border: 1.5px solid transparent;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-height: 24px;
}

.tree-item:hover {
  background: var(--pink-100);
}

.tree-item.active {
  background: var(--yellow-100);
  border-color: var(--ink);
  box-shadow: 2px 2px 0 var(--ink);
}

.row-label {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.chevron {
  width: 10px;
  font-size: 9px;
  color: var(--ink-soft);
  flex-shrink: 0;
}

.chevron-spacer {
  width: 10px;
  flex-shrink: 0;
}

.row-icon {
  font-size: 12px;
  flex-shrink: 0;
}

.row-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-git {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 900;
  flex-shrink: 0;
  padding: 0 3px;
  border-radius: 4px;
}

.row-git.g-m {
  color: #b45309;
}

.row-git.g-a,
.row-git.g-u {
  color: #15803d;
}

.row-git.g-d {
  color: #b91c1c;
}

.row-git.g-r {
  color: #7c3aed;
}

.row-actions {
  display: none;
  gap: 2px;
  flex-shrink: 0;
}

.tree-item:hover .row-actions,
.tree-item.active .row-actions {
  display: flex;
}

.row-action {
  border: 1px solid var(--ink);
  background: var(--white);
  border-radius: 4px;
  font-size: 9px;
  line-height: 1;
  padding: 2px 3px;
  cursor: pointer;
}

.row-action.danger:hover {
  background: var(--pink-100);
}
</style>
