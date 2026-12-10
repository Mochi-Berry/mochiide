<template>
  <div class="vscode-breadcrumbs">
    <span class="breadcrumb-trail">
      <template v-for="(segment, idx) in segments" :key="idx">
        <span v-if="idx > 0" class="sep"> &rsaquo; </span>
        <span>{{ segment }}</span>
      </template>
    </span>

    <button
      type="button"
      class="setup-chip-inline"
      @click="$emit('open-setup')"
    >
      🎀 Mode: {{ execMode }} · Target: {{ targetOs }}
    </button>
  </div>
</template>

<script setup>
defineProps({
  segments: { type: Array, required: true },
  execMode: { type: String, required: true },
  targetOs: { type: String, required: true }
});

defineEmits(["open-setup"]);
</script>

<style scoped>
.vscode-breadcrumbs {
  background: var(--cream-100);
  border-bottom: 1.5px solid #eadcf0;
  padding: 3px 10px;
  font-size: 11px;
  font-weight: 700;
  color: var(--ink-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  white-space: nowrap;
  overflow: hidden;
}

.breadcrumb-trail {
  overflow: hidden;
  text-overflow: ellipsis;
}

.setup-chip-inline {
  background: var(--blue-100);
  border: 1.5px solid var(--ink);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 10.5px;
  font-weight: 800;
  color: var(--ink);
  cursor: pointer;
  flex-shrink: 0;
}
</style>
