window.__MBB.define("components/workbench/DebugSidebar", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "DebugSidebar",
    props: {
      activeFile: { type: Object, default: null },
      setupState: { type: Object, default: () => ({}) },
      isRunning: { type: Boolean, default: false },
      lastRunResult: { type: Object, default: null },
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: ["run-app", "open-mbjs-launcher", "open-modal"],
    template: `
      <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span>RUN AND DEBUG</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Settings" @click="$emit('open-modal', 'settings')">⚙️</button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <div class="launcher-card">
            <div class="launcher-title">🐞 Run and Debug</div>
            <p class="launcher-desc">
              Execute the active file with the configured runtime or open an interactive PTY terminal session.
            </p>
            <button
              type="button"
              class="launcher-btn blue"
              :disabled="isRunning"
              @click="$emit('run-app')"
            >
              <span>{{ isRunning ? '⏳ Running...' : '▶ Run and Debug Active File' }}</span>
            </button>
            <button
              type="button"
              class="launcher-btn primary"
              @click="$emit('open-mbjs-launcher')"
            >
              <span>⚡ Launch Interactive REPL</span>
            </button>
            <button
              type="button"
              class="launcher-btn lavender"
              @click="$emit('open-modal', 'runOutput')"
            >
              <span>📋 View Run Output</span>
            </button>
          </div>

          <div class="launcher-card">
            <div class="launcher-title">⚙️ Active Launch Profile</div>
            <div class="meta-kv-row">
              <span>Entry</span>
              <strong>{{ activeFile?.path || 'No file selected' }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>Exec Mode</span>
              <strong>{{ setupState.execMode }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>Target OS</span>
              <strong>{{ setupState.targetOs }}</strong>
            </div>
          </div>

          <div v-if="lastRunResult" class="launcher-card">
            <div class="launcher-title">
              {{ lastRunResult.ok ? '✅ Last Run Passed' : '⚠️ Last Run Failed' }}
            </div>
            <div class="meta-kv-row">
              <span>Exit Code</span>
              <strong>{{ lastRunResult.exitCode }} ({{ lastRunResult.durationMs }}ms)</strong>
            </div>
            <pre v-if="lastRunResult.stdout || lastRunResult.stderr" class="mini-output-box">{{ (lastRunResult.stdout || lastRunResult.stderr).slice(0, 280) }}</pre>
          </div>
        </div>
      </aside>
    `
  });
});
