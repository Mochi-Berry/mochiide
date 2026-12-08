<template>
  <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
    <div class="explorer-header">
      <span>EXPLORER</span>
      <div class="explorer-mini-actions">
        <button
          type="button"
          class="mini-icon-btn"
          title="New File"
          @click="$emit('open-modal', 'newFile')"
        >
          +File
        </button>
        <button
          type="button"
          class="mini-icon-btn"
          title="New Project"
          @click="$emit('open-modal', 'newProject')"
        >
          +Proj
        </button>
      </div>
    </div>

    <div class="project-folder-label">
      <span>▾ {{ projectName.toUpperCase() }}</span>
      <span>{{ targetOs }}</span>
    </div>

    <ul class="file-tree">
      <li
        v-for="(file, key) in files"
        :key="key"
        class="tree-item"
        :class="{ active: key === activeFileKey }"
        @click="$emit('select-file', key)"
      >
        <span>{{ iconFor(file.badge) }} {{ file.path }}</span>
        <span class="tree-badge">{{ file.badge }}</span>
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
import { FILE_ICON_MAP } from "@/constants/ideDefaults";
import MascotPolaroids from "./MascotPolaroids.vue";

defineProps({
  projectName: { type: String, required: true },
  targetOs: { type: String, required: true },
  files: { type: Object, required: true },
  activeFileKey: { type: String, required: true },
  isDrawerOpen: { type: Boolean, default: false },
  bubbleBerry: { type: String, required: true },
  bubbleChan: { type: String, required: true },
  customImages: { type: Object, required: true }
});

defineEmits(["select-file", "open-modal", "pick-mascot"]);

function iconFor(badge) {
  return FILE_ICON_MAP[badge] || "📄";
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
  gap: 8px;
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
}

.explorer-mini-actions {
  display: flex;
  gap: 4px;
}

.mini-icon-btn {
  background: var(--white);
  border: 1.5px solid var(--ink);
  border-radius: 5px;
  padding: 0 5px;
  font-size: 11px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.project-folder-label {
  font-size: 11.5px;
  font-weight: 900;
  color: var(--ink-soft);
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.file-tree {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  padding-right: 2px;
}

.tree-item {
  padding: 5px 8px;
  border-radius: 8px;
  border: 1.5px solid transparent;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.tree-item:hover {
  background: var(--pink-100);
}

.tree-item.active {
  background: var(--yellow-100);
  border-color: var(--ink);
  box-shadow: 2px 2px 0 var(--ink);
}

.tree-badge {
  font-family: var(--font-mono);
  font-size: 9.5px;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--blue-100);
  border: 1px solid var(--ink);
}
</style>
