<template>
  <nav class="mbb-toolbar" aria-label="Workspace Toolbar">
    <div class="tool-group">
      <button
        type="button"
        class="tool-pill drawer-toggle-btn"
        @click="$emit('toggle-drawer')"
      >
        📂 Explorer &amp; Mascots
      </button>
      <button
        type="button"
        class="tool-pill pill-newfile"
        @click="$emit('open-modal', 'newFile')"
      >
        📄 New File
      </button>
      <button
        type="button"
        class="tool-pill pill-newproj"
        @click="$emit('open-modal', 'newProject')"
      >
        📁 New Project
      </button>
      <button
        type="button"
        class="tool-pill pill-open-folder"
        @click="$emit('load-folder')"
      >
        📂 Open Folder
      </button>
      <button
        type="button"
        class="tool-pill pill-history"
        @click="$emit('open-modal', 'history')"
      >
        🕒 History
      </button>
      <button
        type="button"
        class="tool-pill pill-settings"
        @click="$emit('open-modal', 'settings')"
      >
        ⚙️ Settings
      </button>
    </div>

    <div class="tool-group">
      <button
        type="button"
        class="tool-pill pill-setup"
        @click="$emit('open-modal', 'mochiSetup')"
      >
        🎀 Mochi Setup
      </button>
      <button
        type="button"
        class="tool-pill pill-run"
        :disabled="isRunning"
        @click="$emit('run-app')"
      >
        {{ isRunning ? "⏳ Running..." : "▶ Run App" }}
      </button>
    </div>
  </nav>
</template>

<script setup>
defineProps({
  isRunning: {
    type: Boolean,
    default: false
  }
});

defineEmits(["toggle-drawer", "open-modal", "run-app", "load-folder"]);
</script>

<style scoped>
.mbb-toolbar {
  background: var(--cream-100);
  border-bottom: var(--border-soft);
  padding: 5px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.mbb-toolbar::-webkit-scrollbar {
  display: none;
}

.tool-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.drawer-toggle-btn {
  display: none;
  background: var(--yellow-100);
}
</style>
