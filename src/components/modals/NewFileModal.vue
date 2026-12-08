<template>
  <BaseModal
    :open="open"
    title="📄 New File in Workspace"
    @close="$emit('close')"
  >
    <label class="setup-label" for="newFileInput">
      New File Name (e.g. src/helper.js or native/mod.c)
    </label>
    <input
      id="newFileInput"
      v-model="fileName"
      type="text"
      class="pastel-input"
      placeholder="src/kawaii.js"
      @keydown.enter="submit"
    />

    <template #footer>
      <button type="button" class="tool-pill" @click="$emit('close')">
        Cancel
      </button>
      <button type="button" class="tool-pill pill-newfile" @click="submit">
        + Create File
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
const fileName = ref("");

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) fileName.value = "";
  }
);

function submit() {
  if (!fileName.value.trim()) return;
  emit("create", fileName.value.trim());
  emit("close");
}
</script>
