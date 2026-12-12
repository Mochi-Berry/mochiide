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

    <div class="setup-section">
      <span class="setup-label">Language — Auto follows the system</span>
      <div class="chip-row">
        <button
          type="button"
          class="choice-chip"
          :class="{ selected: langChoice === 'auto' }"
          @click="pickLanguage('auto')"
        >
          🌐 Auto (system language)
        </button>
        <button
          v-for="p in langPacks"
          :key="p.id"
          type="button"
          class="choice-chip"
          :class="{ selected: langChoice === p.id }"
          @click="pickLanguage(p.id)"
        >
          {{ p.nativeName }}
        </button>
      </div>
      <div v-if="langSystem" class="setup-label">
        System language: <code data-i18n-skip>{{ langSystem }}</code> →
        <code data-i18n-skip>{{ langCurrent }}</code>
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
import { ref } from "vue";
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

const i18n = typeof window !== "undefined" ? window.__MBB_I18N : null;
const langPacks = ref(i18n && typeof i18n.packs === "function" ? i18n.packs() : []);
const langChoice = ref(i18n && typeof i18n.getChoice === "function" ? i18n.getChoice() : "auto");
const langSystem = ref(
  i18n && typeof i18n.systemLanguages === "function" ? i18n.systemLanguages()[0] || "" : ""
);
const langCurrent = ref(i18n && typeof i18n.current === "function" && i18n.current() ? i18n.current().id : "");

function pickLanguage(value) {
  if (!i18n || typeof i18n.setLanguage !== "function") return;
  i18n.setLanguage(value);
  langChoice.value = value;
  langCurrent.value = i18n.current() ? i18n.current().id : value;
}
</script>
