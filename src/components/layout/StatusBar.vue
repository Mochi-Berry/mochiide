<template>
  <footer class="vscode-statusbar">
    <div class="status-left">
      <button
        type="button"
        class="status-pill"
        @click="$emit('open-modal', 'mochiSetup')"
      >
        🎀 Mochi Setup: {{ setupState.execMode }} ({{ setupState.targetOs }})
      </button>
      <button
        type="button"
        class="status-pill engine-pill"
        :class="{ ready: engineStatus.available }"
        :title="engineStatus.binaryPath"
        @click="$emit('open-modal', 'runOutput')"
      >
        {{ engineStatus.available ? "⚡ mbjs.exe ready" : "○ mbjs.exe offline" }}
      </button>
      <span class="status-ok">✓ 0 Errors · 0 Warnings</span>
    </div>
    <div class="status-right">
      <span>Ln {{ cursorLine }}, Col {{ cursorCol }}</span>
      <span>UTF-8</span>
      <span>{{ lang }}</span>
    </div>
  </footer>
</template>

<script setup>
defineProps({
  setupState: {
    type: Object,
    required: true
  },
  engineStatus: {
    type: Object,
    required: true
  },
  cursorLine: {
    type: Number,
    default: 1
  },
  cursorCol: {
    type: Number,
    default: 1
  },
  lang: {
    type: String,
    default: "MBJS"
  }
});

defineEmits(["open-modal"]);
</script>

<style scoped>
.vscode-statusbar {
  background: linear-gradient(
    90deg,
    var(--pink-200) 0%,
    var(--lavender-200) 50%,
    var(--blue-200) 100%
  );
  border-top: var(--border-soft);
  padding: 3px 12px;
  font-size: 11px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
}

.status-left,
.status-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.status-pill {
  background: rgba(255, 255, 255, 0.78);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 800;
  color: var(--ink);
  cursor: pointer;
}

.engine-pill.ready {
  background: var(--mint-100);
}

@media (max-width: 640px) {
  .status-ok {
    display: none;
  }
}
</style>
