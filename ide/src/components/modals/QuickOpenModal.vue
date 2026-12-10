<template>
  <BaseModal :open="open" title="🔎 Quick Open (Ctrl+P)" @close="$emit('close')">
    <input
      ref="inputRef"
      v-model="query"
      class="pastel-input"
      placeholder="Type a file name…"
      @keydown.down.prevent="move(1)"
      @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="choose(filtered[activeIndex])"
      @keydown.esc.prevent="$emit('close')"
    />

    <p class="quick-hint">↑ ↓ to navigate · Enter to open · Esc to close</p>

    <div class="quick-list">
      <button
        v-for="(file, idx) in filtered"
        :key="file.key"
        type="button"
        class="quick-row"
        :class="{ active: idx === activeIndex }"
        @click="choose(file)"
      >
        <span class="quick-path">{{ file.path }}</span>
      </button>
      <p v-if="!filtered.length" class="quick-empty">No matching files.</p>
    </div>
  </BaseModal>
</template>

<script setup>
import { computed, nextTick, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";

const props = defineProps({
  open: { type: Boolean, default: false },
  files: { type: Array, default: () => [] }
});

const emit = defineEmits(["close", "select"]);

const query = ref("");
const activeIndex = ref(0);
const inputRef = ref(null);

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return props.files;
  return props.files.filter((file) => file.path.toLowerCase().includes(needle));
});

function move(delta) {
  if (!filtered.value.length) return;
  activeIndex.value =
    (activeIndex.value + delta + filtered.value.length) % filtered.value.length;
}

function choose(file) {
  if (!file) return;
  emit("select", file.key);
  emit("close");
}

watch(query, () => {
  activeIndex.value = 0;
});

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    query.value = "";
    activeIndex.value = 0;
    nextTick(() => inputRef.value?.focus());
  }
);
</script>

<style scoped>
.quick-hint {
  margin: 6px 0;
  font-size: 10px;
  color: var(--ink-soft);
}

.quick-list {
  border: var(--border-soft);
  border-radius: 8px;
  background: var(--cream-100);
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.quick-row {
  text-align: left;
  border: 1.5px solid transparent;
  border-radius: 6px;
  background: var(--white);
  padding: 5px 8px;
  cursor: pointer;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink);
}

.quick-row:hover,
.quick-row.active {
  background: var(--yellow-100);
  border-color: var(--ink);
}

.quick-empty {
  margin: 0;
  padding: 8px;
  font-size: 11px;
  color: var(--ink-soft);
}
</style>
