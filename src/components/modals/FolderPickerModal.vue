<template>
  <BaseModal :open="open" title="📂 Open Folder on Disk" @close="$emit('close')">
    <div class="picker-path-row">
      <button type="button" class="tool-pill" title="Parent folder" :disabled="!parentPath" @click="load(parentPath)">
        ↑ Up
      </button>
      <input
        v-model="pathInput"
        class="pastel-input picker-path-input"
        placeholder="E:/mochiide/projects"
        @keydown.enter="load(pathInput)"
      />
      <button type="button" class="tool-pill" @click="load(pathInput)">Go</button>
    </div>

    <p v-if="error" class="picker-error">{{ error }}</p>
    <div class="picker-current">
      <span>Current:</span>
      <code>{{ currentPath || "(default)" }}</code>
    </div>

    <div class="picker-list" role="listbox">
      <button
        v-for="dir in dirs"
        :key="dir.path"
        type="button"
        class="picker-row"
        :title="dir.path"
        @click="load(dir.path)"
      >
        <span class="picker-icon">📁</span>
        <span class="picker-name">{{ dir.name }}</span>
        <span v-if="dir.hasGit" class="picker-tag">git</span>
        <span v-if="dir.hasProject" class="picker-tag project">berry</span>
        <span class="picker-enter">›</span>
      </button>
      <p v-if="!loading && !dirs.length" class="picker-empty">
        No subfolders here. Use “Open This Folder” to pick this directory.
      </p>
      <p v-if="loading" class="picker-empty">Loading…</p>
    </div>

    <template #footer>
      <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
      <button type="button" class="tool-pill pill-newproj" :disabled="!currentPath" @click="choose(currentPath)">
        📂 Open This Folder
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import { apiClient } from "@/services/apiClient";

const props = defineProps({
  open: { type: Boolean, default: false },
  startPath: { type: String, default: "" }
});

const emit = defineEmits(["close", "select"]);

const currentPath = ref("");
const parentPath = ref("");
const pathInput = ref("");
const dirs = ref([]);
const loading = ref(false);
const error = ref("");

const canOpen = computed(() => Boolean(currentPath.value));

async function load(target) {
  loading.value = true;
  error.value = "";
  try {
    const data = await apiClient.browseFolders(target || "");
    if (data?.ok === false) {
      error.value = "Folder is not readable.";
      return;
    }
    currentPath.value = data.path || "";
    parentPath.value = data.parent || "";
    pathInput.value = currentPath.value;
    dirs.value = Array.isArray(data.dirs) ? data.dirs : [];
  } catch (err) {
    error.value = String(err && err.message ? err.message : err);
  } finally {
    loading.value = false;
  }
}

function choose(folderPath) {
  if (!folderPath) return;
  emit("select", folderPath);
  emit("close");
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    error.value = "";
    dirs.value = [];
    load(props.startPath || "");
  }
);
</script>

<style scoped>
.picker-path-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.picker-path-input {
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 11px;
}

.picker-error {
  margin: 6px 0 0;
  font-size: 11px;
  color: #b4234d;
  font-weight: 700;
}

.picker-current {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 10.5px;
  color: var(--ink-soft);
  margin: 6px 0;
}

.picker-current code {
  font-family: var(--font-mono);
  background: var(--blue-100);
  border: 1px solid var(--ink);
  border-radius: 5px;
  padding: 1px 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.picker-list {
  border: var(--border-soft);
  border-radius: 8px;
  background: var(--cream-100);
  max-height: 260px;
  overflow-y: auto;
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.picker-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  text-align: left;
  border: 1.5px solid transparent;
  border-radius: 6px;
  background: var(--white);
  padding: 5px 8px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
}

.picker-row:hover {
  background: var(--pink-100);
  border-color: var(--ink);
}

.picker-icon {
  flex-shrink: 0;
}

.picker-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.picker-tag {
  font-family: var(--font-mono);
  font-size: 8.5px;
  border: 1px solid var(--ink);
  border-radius: 4px;
  padding: 0 3px;
  background: var(--yellow-100);
}

.picker-tag.project {
  background: var(--blue-100);
}

.picker-enter {
  color: var(--ink-soft);
}

.picker-empty {
  font-size: 11px;
  color: var(--ink-soft);
  padding: 8px;
  margin: 0;
}
</style>
