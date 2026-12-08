<template>
  <BaseModal
    :open="open"
    title="🎀 Mochi Setup — Visual Runtime & Package Config"
    @close="$emit('close')"
  >
    <div class="setup-section">
      <span class="setup-label">1. ENGINE EXECUTION MODE (Replaces mbjs CLI flags)</span>
      <div class="chip-row">
        <button
          v-for="opt in EXEC_MODE_OPTIONS"
          :key="opt.value"
          type="button"
          class="choice-chip"
          :class="{ selected: draft.execMode === opt.value }"
          @click="draft.execMode = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>
    </div>

    <div class="setup-section">
      <span class="setup-label">2. TARGET PLATFORM &amp; RENDERER</span>
      <div class="chip-row">
        <button
          v-for="opt in TARGET_OS_OPTIONS"
          :key="opt.value"
          type="button"
          class="choice-chip"
          :class="{ selected: draft.targetOs === opt.value }"
          @click="draft.targetOs = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>
    </div>

    <div class="setup-section">
      <span class="setup-label">3. MOCHI MODULES (Replaces npm install — Click to toggle)</span>
      <div class="chip-row">
        <button
          v-for="pkg in MOCHI_PACKAGES"
          :key="pkg.id"
          type="button"
          class="choice-chip"
          :class="{ selected: draft.packages.includes(pkg.id) }"
          @click="togglePackage(pkg.id)"
        >
          {{ draft.packages.includes(pkg.id) ? "✓" : "+" }} {{ pkg.label }}
        </button>
      </div>
    </div>

    <template #footer>
      <button type="button" class="tool-pill" @click="$emit('close')">
        Cancel
      </button>
      <button type="button" class="tool-pill pill-setup" @click="save">
        ✨ Save to berry.json
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { reactive, watch } from "vue";
import {
  EXEC_MODE_OPTIONS,
  MOCHI_PACKAGES,
  TARGET_OS_OPTIONS
} from "@/constants/ideDefaults";
import BaseModal from "./BaseModal.vue";

const props = defineProps({
  open: { type: Boolean, default: false },
  setupState: { type: Object, required: true }
});

const emit = defineEmits(["close", "apply"]);

const draft = reactive({
  execMode: props.setupState.execMode,
  targetOs: props.setupState.targetOs,
  packages: [...props.setupState.packages]
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      draft.execMode = props.setupState.execMode;
      draft.targetOs = props.setupState.targetOs;
      draft.packages = [...props.setupState.packages];
    }
  }
);

function togglePackage(pkgId) {
  const idx = draft.packages.indexOf(pkgId);
  if (idx === -1) {
    draft.packages.push(pkgId);
  } else {
    draft.packages.splice(idx, 1);
  }
}

function save() {
  emit("apply", {
    execMode: draft.execMode,
    targetOs: draft.targetOs,
    packages: [...draft.packages]
  });
  emit("close");
}
</script>
