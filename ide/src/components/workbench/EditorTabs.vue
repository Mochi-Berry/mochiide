<template>
  <div class="vscode-tabs" role="tablist">
    <div
      v-for="tab in tabs"
      :key="tab.key"
      class="tab-item"
      :class="{ active: tab.key === activeFileKey }"
      role="tab"
      :aria-selected="tab.key === activeFileKey"
      @click="$emit('select-file', tab.key)"
    >
      <span>{{ iconFor(tab.badge) }} {{ fileName(tab.path) }}</span>
      <button
        v-if="tabs.length > 1"
        type="button"
        class="tab-close"
        title="Close tab"
        @click.stop="$emit('close-tab', tab.key)"
      >
        ×
      </button>
    </div>
  </div>
</template>

<script setup>
import { FILE_ICON_MAP } from "@/constants/ideDefaults";

defineProps({
  tabs: { type: Array, required: true },
  activeFileKey: { type: String, required: true }
});

defineEmits(["select-file", "close-tab"]);

function fileName(filePath) {
  return String(filePath || "").split("/").pop();
}

function iconFor(badge) {
  return FILE_ICON_MAP[badge] || "📄";
}
</script>

<style scoped>
.vscode-tabs {
  background: var(--lavender-100);
  border-bottom: 2px solid var(--ink);
  padding: 5px 8px 0;
  display: flex;
  align-items: flex-end;
  gap: 5px;
  overflow-x: auto;
  scrollbar-width: none;
  flex-shrink: 0;
}

.vscode-tabs::-webkit-scrollbar {
  display: none;
}

.tab-item {
  background: #f5effc;
  border: 2px solid var(--ink);
  border-bottom: none;
  border-radius: 10px 10px 0 0;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 800;
  color: var(--ink-soft);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.tab-item.active {
  background: var(--white);
  color: var(--ink);
  padding-bottom: 6px;
  margin-bottom: -2px;
  z-index: 2;
}

.tab-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 900;
  opacity: 0.7;
  padding: 0 3px;
  border-radius: 4px;
  cursor: pointer;
}

.tab-close:hover {
  background: var(--pink-200);
  opacity: 1;
}
</style>
