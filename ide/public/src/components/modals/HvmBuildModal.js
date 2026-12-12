window.__MBB.define("components/modals/HvmBuildModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { apiClient } = require("services/apiClient");
  const { defineComponent, onMounted, ref, watch } = window.Vue;

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!n) return "0 B";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  module.exports = defineComponent({
    name: "HvmBuildModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      projectDir: { type: String, default: "" }
    },
    emits: ["close"],
    setup(props) {
      const status = ref(null);
      const busy = ref(false);
      const result = ref(null);
      const note = ref("");

      async function load() {
        note.value = "";
        try {
          status.value = await apiClient.getRspackStatus(props.projectDir || "");
        } catch (err) {
          note.value = String(err && err.message ? err.message : err);
        }
      }

      async function build(mode) {
        busy.value = true;
        result.value = null;
        note.value = "";
        try {
          result.value = await apiClient.runRspackBuild({ projectDir: props.projectDir || "", mode });
          await load();
        } catch (err) {
          note.value = String(err && err.message ? err.message : err);
        } finally {
          busy.value = false;
        }
      }

      const devCommand = ref("");
      const devUrl = ref("");

      async function serve() {
        busy.value = true;
        result.value = null;
        note.value = "";
        try {
          const out = await apiClient.serveRspack({ projectDir: props.projectDir || "" });
          devCommand.value = out.command || "";
          devUrl.value = out.url || "";
          note.value = out.running
            ? `Something already answers on ${out.url}`
            : `${out.note || ""}${out.logHint ? " — " + out.logHint : ""}`;
        } catch (err) {
          note.value = String(err && err.message ? err.message : err);
        } finally {
          busy.value = false;
        }
      }

      function copyCommand() {
        if (devCommand.value && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(devCommand.value).catch(() => {});
        }
      }

      onMounted(load);
      watch(() => props.open, (isOpen) => {
        if (isOpen) load();
      });

      return { status, busy, result, note, build, serve, load, formatBytes, devCommand, devUrl, copyCommand };
    },
    template: `
      <BaseModal :open="open" title="🧱 HRVM · Rspack build" @close="$emit('close')">
        <div class="hvm-build">
          <div class="meta-kv-row">
            <span>Mode</span>
            <strong>{{ status ? status.mode : '…' }}</strong>
          </div>
          <div class="meta-kv-row">
            <span>mbjs</span>
            <strong :title="status && status.mbjs ? status.mbjs.reason : ''">{{ !status || !status.mbjs ? '—' : status.mbjs.runnable ? 'runs Rspack (MochiBerry node layer)' : 'cannot run Rspack: ' + status.mbjs.reason }}</strong>
          </div>
          <div class="meta-kv-row">
            <span>Node</span>
            <strong>{{ status && status.node && status.node.available ? status.node.path : 'not found' }}</strong>
          </div>
          <div class="meta-kv-row">
            <span>Project</span>
            <strong>{{ status ? status.projectDir : '' }}</strong>
          </div>
          <div class="meta-kv-row">
            <span>dist/</span>
            <strong>{{ status && status.dist && status.dist.exists ? formatBytes(status.dist.totalBytes) + ' · ' + status.dist.files.length + ' files' : 'not built yet' }}</strong>
          </div>

          <p v-if="status && !status.dependenciesInstalled" class="launcher-desc">
            Dependencies missing — run <code>npm install</code> in the project directory.
          </p>
          <p v-if="status && status.mbjs" class="launcher-desc">{{ status.mbjs.reason }}</p>

          <div v-if="result" class="hvm-result">
            <div class="meta-kv-row">
              <span>Result</span>
              <strong>{{ result.ok ? 'ok' : 'failed' }} · {{ result.mode }} · {{ result.durationMs }} ms</strong>
            </div>
            <pre v-if="result.output" class="hvm-log">{{ result.output.slice(-2000) }}</pre>
            <pre v-if="note" class="hvm-log">{{ note }}</pre>
          </div>

          <p v-if="note && !result" class="launcher-desc">{{ note }}</p>

          <div v-if="devCommand" class="hvm-result">
            <div class="meta-kv-row">
              <span>Dev server</span>
              <strong>{{ devUrl }}</strong>
            </div>
            <pre class="hvm-log">{{ devCommand }}</pre>
            <button type="button" class="mini-icon-btn" title="Copy command" @click="copyCommand">⧉ copy</button>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill" :disabled="busy" @click="build('production')">Build (production)</button>
          <button type="button" class="tool-pill" :disabled="busy" @click="build('development')">Build (development)</button>
          <button type="button" class="tool-pill blue" :disabled="busy" @click="serve">Dev server command</button>
        </template>
      </BaseModal>
    `
  });
});
