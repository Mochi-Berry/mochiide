<template>
  <BaseModal
    :open="open"
    title="⚡ MochiBerry Engine Output (mbjs.exe)"
    @close="$emit('close')"
  >
    <div class="setup-section">
      <span class="setup-label">ENGINE STATUS</span>
      <p class="meta-line">
        <strong>Version:</strong> {{ engineStatus.version }}
      </p>
      <p class="meta-line">
        <strong>Binary:</strong> <code>{{ engineStatus.binaryPath }}</code>
      </p>
    </div>

    <div v-if="lastRunResult" class="setup-section">
      <div class="result-meta">
        <span class="badge" :class="lastRunResult.ok ? 'ok' : 'err'">
          {{ lastRunResult.ok ? "✓ Exit 0" : `✕ Exit ${lastRunResult.exitCode}` }}
        </span>
        <span>{{ lastRunResult.filePath }}</span>
        <span>{{ lastRunResult.durationMs }} ms</span>
      </div>

      <pre class="output-pre">{{
        lastRunResult.stdout || lastRunResult.stderr || "(no output)"
      }}</pre>
    </div>

    <div v-else class="setup-section">
      <p class="meta-line">
        Click <strong>Run App</strong> or <strong>Run Sample</strong> to execute JavaScript directly on <code>mbjs.exe</code> via the Hono server.
      </p>
    </div>

    <template #footer>
      <button
        type="button"
        class="tool-pill pill-setup"
        :disabled="isRunning"
        @click="$emit('run-sample')"
      >
        🍓 Run Sample
      </button>
      <button type="button" class="tool-pill pill-run" @click="$emit('close')">
        Close
      </button>
    </template>
  </BaseModal>
</template>

<script setup>
import BaseModal from "./BaseModal.vue";

defineProps({
  open: { type: Boolean, default: false },
  engineStatus: { type: Object, required: true },
  lastRunResult: { type: Object, default: null },
  isRunning: { type: Boolean, default: false }
});

defineEmits(["close", "run-sample"]);
</script>

<style scoped>
.meta-line {
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.result-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 11.5px;
  font-weight: 800;
}

.badge {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1.5px solid var(--ink);
}

.badge.ok {
  background: var(--mint-200);
}

.badge.err {
  background: var(--pink-200);
}

.output-pre {
  background: #fffcfe;
  border: 1.5px solid var(--ink);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.45;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
