<template>
  <BaseModal :open="open" title="⌨️ Keyboard Shortcuts" @close="$emit('close')">
    <div class="shortcut-list">
      <div v-for="group in GROUPS" :key="group.title" class="shortcut-group">
        <h4>{{ group.title }}</h4>
        <div v-for="item in group.items" :key="item.keys" class="shortcut-row">
          <span>{{ item.action }}</span>
          <kbd>{{ item.keys }}</kbd>
        </div>
      </div>
    </div>

    <template #footer>
      <button type="button" class="tool-pill pill-settings" @click="$emit('close')">
        Done
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import BaseModal from "./BaseModal.vue";

defineProps({
  open: { type: Boolean, default: false }
});

defineEmits(["close"]);

const GROUPS = [
  {
    title: "Workspace",
    items: [
      { action: "Save active file now", keys: "Ctrl+S" },
      { action: "New file", keys: "Ctrl+N" },
      { action: "New project", keys: "Ctrl+Shift+N" },
      { action: "Open folder on disk", keys: "Ctrl+O" },
      { action: "Quick open file", keys: "Ctrl+P" },
      { action: "Toggle explorer", keys: "Ctrl+B" },
      { action: "Focus explorer", keys: "Ctrl+Shift+E" },
      { action: "Close active tab", keys: "Ctrl+W" },
      { action: "Refresh explorer", keys: "Ctrl+Shift+R" }
    ]
  },
  {
    title: "Help",
    items: [
      { action: "Show shortcuts", keys: "F1" },
      { action: "Close dialog / drawer", keys: "Esc" }
    ]
  }
];
</script>

<style scoped>
.shortcut-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 360px;
  overflow-y: auto;
}

.shortcut-group h4 {
  margin: 0 0 4px;
  font-size: 11px;
  letter-spacing: 0.5px;
  color: var(--ink-soft);
  text-transform: uppercase;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 12px;
}

.shortcut-row:nth-child(odd) {
  background: var(--cream-100);
}

kbd {
  font-family: var(--font-mono);
  font-size: 10px;
  background: var(--white);
  border: 1.5px solid var(--ink);
  border-radius: 5px;
  padding: 1px 6px;
  box-shadow: 1px 1px 0 var(--ink);
}
</style>
