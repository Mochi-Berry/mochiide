<template>
  <BaseModal
    :open="open"
    title="⚙️ MBBIDE Pastel Settings"
    @close="$emit('close')"
  >
    <div class="setup-section">
      <span class="setup-label">Editor Font Size</span>
      <div class="chip-row">
        <button
          v-for="opt in FONT_SIZE_OPTIONS"
          :key="opt.value"
          type="button"
          class="choice-chip"
          :class="{ selected: fontSize === opt.value }"
          @click="$emit('update:fontSize', opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>
    </div>

    <div class="setup-section">
      <span class="setup-label">Polaroid Mascot Expression Style</span>
      <div class="chip-row">
        <button
          v-for="opt in MASCOT_MOOD_OPTIONS"
          :key="opt.value"
          type="button"
          class="choice-chip"
          :class="{ selected: mascotMood === opt.value }"
          @click="$emit('update:mascotMood', opt.value)"
        >
          {{ opt.label }}
        </button>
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
import {
  FONT_SIZE_OPTIONS,
  MASCOT_MOOD_OPTIONS
} from "@/constants/ideDefaults";
import BaseModal from "./BaseModal.vue";

defineProps({
  open: { type: Boolean, default: false },
  fontSize: { type: String, required: true },
  mascotMood: { type: String, required: true }
});

defineEmits(["close", "update:fontSize", "update:mascotMood"]);
</script>
