<template>
  <BaseModal :open="open" title="📁 New Folder in Workspace" @close="$emit('close')">
    <label class="setup-label" for="newFolderInput">
      Folder Path (e.g. src/components or assets/icons)
    </label>
    <input
      id="newFolderInput"
      v-model="folderPath"
      type="text"
      class="pastel-input"
      placeholder="src/components"
      @keydown.enter="submit"
    />

    <template #footer>
      <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
      <button type="button" class="tool-pill pill-newfile" @click="submit">
        + Create Folder
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";

const props = defineProps({
  open: { type: Boolean, default: false }
});

const emit = defineEmits(["close", "create"]);
const folderPath = ref("");

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) folderPath.value = "";
  }
);

function submit() {
  const clean = folderPath.value.trim();
  if (!clean) return;
  emit("create", clean);
  emit("close");
}
</script>
