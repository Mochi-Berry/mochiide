<template>
  <header class="mbb-titlebar">
    <div class="title-text">
      · · ✧ ☆ WELCOME TO MBBIDE — MOCHIBERRY BUNDLE IDE ★ ☆ ✧ · ·
    </div>
    <div class="win-controls">
      <button
        type="button"
        class="win-btn"
        title="Minimize"
        @click="$emit('minimize')"
      >
        _
      </button>
      <button
        type="button"
        class="win-btn"
        title="Maximize"
        @click="$emit('maximize')"
      >
        □
      </button>
      <button
        type="button"
        class="win-btn close"
        title="Reset View"
        @click="$emit('reset')"
      >
        ×
      </button>
    </div>
  </header>
</template>

<script setup>
defineEmits(["minimize", "maximize", "reset"]);
</script>

<style scoped>
.mbb-titlebar {
  background: linear-gradient(90deg, #f7d6ff 0%, #ffe0f0 50%, #d4f1ff 100%);
  border-bottom: var(--border-soft);
  padding: 5px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  user-select: none;
}

.title-text {
  font-size: 12.5px;
  font-weight: 900;
  letter-spacing: 0.8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.win-controls {
  display: flex;
  gap: 5px;
  flex-shrink: 0;
}
</style>
