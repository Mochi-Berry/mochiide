window.__MBB.define("components/modals/RunOutputModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "RunOutputModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      engineStatus: { type: Object, required: true },
      lastRunResult: { type: Object, default: null },
      isRunning: { type: Boolean, default: false }
    },
    emits: ["close", "run-sample"],
    template: `
      <BaseModal :open="open" title="⚡ MochiBerry Engine Output (mbjs.exe)" @close="$emit('close')">
        <div class="setup-section">
          <span class="setup-label">ENGINE STATUS</span>
          <p class="meta-line"><strong>Version:</strong> {{ engineStatus.version }}</p>
          <p class="meta-line"><strong>Binary:</strong> <code>{{ engineStatus.binaryPath }}</code></p>
        </div>

        <div v-if="lastRunResult" class="setup-section">
          <div class="result-meta">
            <span class="badge" :class="lastRunResult.ok ? 'ok' : 'err'">
              {{ lastRunResult.ok ? "✓ Exit 0" : "✕ Exit " + lastRunResult.exitCode }}
            </span>
            <span>{{ lastRunResult.filePath }}</span>
            <span>{{ lastRunResult.durationMs }} ms</span>
          </div>

          <pre class="output-pre">{{ lastRunResult.stdout || lastRunResult.stderr || "(no output)" }}</pre>
        </div>

        <div v-else class="setup-section">
          <p class="meta-line">
            Click <strong>Run App</strong> or <strong>Run Sample</strong> to execute JavaScript directly on
            <code>mbjs.exe</code> via the MochiBerry Hono server.
          </p>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-setup" :disabled="isRunning" @click="$emit('run-sample')">
            🍓 Run Sample
          </button>
          <button type="button" class="tool-pill pill-run" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
