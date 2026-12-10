<template>
  <BaseModal
    :open="open"
    title="🕒 Local File History (Auto-Snapshot)"
    @close="$emit('close')"
  >
    <div v-for="item in historyItems" :key="item.id" class="setup-section">
      <strong>{{ item.title }}</strong>
      <p class="history-desc">{{ item.description }}</p>
    </div>

    <template #footer>
      <button type="button" class="tool-pill pill-history" @click="$emit('close')">
        Close
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import BaseModal from "./BaseModal.vue";

defineProps({
  open: { type: Boolean, default: false },
  historyItems: { type: Array, required: true }
});

defineEmits(["close"]);
</script>

<style scoped>
.history-desc {
  margin-top: 3px;
  color: var(--ink-soft);
}
</style>
