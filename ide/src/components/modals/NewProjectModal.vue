<template>
  <BaseModal
    :open="open"
    title="📁 New Project Template (Zero-CLI)"
    @close="$emit('close')"
  >
    <div>
      <label class="setup-label" for="newProjectInput">Project Name</label>
      <input
        id="newProjectInput"
        v-model="projectName"
        type="text"
        class="pastel-input"
        placeholder="berry-pastel-app"
        @keydown.enter="submit"
      />
      <p v-if="starterKit === 'Zero Template (Empty)'" class="load-folder-hint" style="margin-top:6px">
        Project kosongan tanpa file template — cocok untuk mulai dari nol atau pull repo GitHub/Git remote.
      </p>
    </div>

    <div class="setup-section">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px">
        <input v-model="initGit" type="checkbox" />
        <span>Initialize clean empty Git repository (0 commit, 0 remote)</span>
      </label>
    </div>

    <div class="setup-section">
      <span class="setup-label">Choose Starter Kit</span>
      <div class="chip-row">
        <button
          v-for="kit in STARTER_KIT_OPTIONS"
          :key="kit.value"
          type="button"
          class="choice-chip"
          :class="{ selected: starterKit === kit.value }"
          @click="starterKit = kit.value"
        >
          {{ kit.label }}
        </button>
        <p v-if="starterKit === 'Zero Template (Empty)'" class="load-folder-hint" style="margin-top:6px">
        Project kosongan tanpa file template — cocok untuk mulai dari nol atau pull repo GitHub/Git remote.
      </p>
    </div>

    <div class="setup-section">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px">
        <input v-model="initGit" type="checkbox" />
        <span>Initialize clean empty Git repository (0 commit, 0 remote)</span>
      </label>
    </div>
      <p v-if="starterKit === 'Zero Template (Empty)'" class="load-folder-hint" style="margin-top:6px">
        Project kosongan tanpa file template — cocok untuk mulai dari nol atau pull repo GitHub/Git remote.
      </p>
    </div>

    <div class="setup-section">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px">
        <input v-model="initGit" type="checkbox" />
        <span>Initialize clean empty Git repository (0 commit, 0 remote)</span>
      </label>
    </div>

    <div class="load-folder-section">
      <span class="setup-label">Already have a project?</span>
      <p class="load-folder-hint">
        Open an existing folder from disk and edit its real files in the explorer.
      </p>
      <button type="button" class="tool-pill pill-load-folder" @click="$emit('load-folder')">
        📂 Load Folder from Disk
      </button>
      <p v-if="starterKit === 'Zero Template (Empty)'" class="load-folder-hint" style="margin-top:6px">
        Project kosongan tanpa file template — cocok untuk mulai dari nol atau pull repo GitHub/Git remote.
      </p>
    </div>

    <div class="setup-section">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px">
        <input v-model="initGit" type="checkbox" />
        <span>Initialize clean empty Git repository (0 commit, 0 remote)</span>
      </label>
    </div>

    <template #footer>
      <button type="button" class="tool-pill" @click="$emit('close')">
        Cancel
      </button>
      <button type="button" class="tool-pill pill-newproj" @click="submit">
        ✨ Create Project
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import { ref, watch } from "vue";
import { STARTER_KIT_OPTIONS } from "@/constants/ideDefaults";
import BaseModal from "./BaseModal.vue";

const props = defineProps({
  open: { type: Boolean, default: false }
});

const emit = defineEmits(["close", "create", "load-folder"]);

const projectName = ref("berry-pastel-app");
const starterKit = ref("Zero Template (Empty)");
const initGit = ref(true);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      projectName.value = "berry-pastel-app";
      initGit.value = true;
    }
  }
);

function submit() {
  emit("create", {
    name: projectName.value.trim() || "berry-pastel-app",
    starterKit: starterKit.value,
    initGit: initGit.value
  });
  emit("close");
}
</script>

<style scoped>
.load-folder-section {
  margin-top: 12px;
  padding: 10px;
  border: 1.5px dashed var(--ink);
  border-radius: 9px;
  background: var(--cream-100);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.load-folder-hint {
  margin: 0;
  font-size: 11px;
  color: var(--ink-soft);
  line-height: 1.35;
}

.pill-load-folder {
  margin-top: 2px;
  align-self: flex-start;
  background: var(--blue-100);
}
</style>
