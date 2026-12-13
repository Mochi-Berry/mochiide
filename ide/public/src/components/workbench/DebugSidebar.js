window.__MBB.define("components/workbench/DebugSidebar", (_require, _exports, module) => {
  const { computed, defineComponent, reactive } = window.Vue;
  const { execModeShort, EXEC_MODE_OPTIONS } = _require("constants/ideDefaults");
  const modeLabel = (v) => ((EXEC_MODE_OPTIONS.find((o) => o.value === v) || {}).label || String(v || ""));

  /* Run and Debug, laid out like VS Code: a welcome view with the blue "Run and Debug" button,
   * then collapsible sections (launch profile, last run, variables, breakpoints). */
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
    setup(props) {
      const open = reactive({ profile: true, last: true, variables: false, breakpoints: true });
      const lastOutput = computed(() => {
        const r = props.lastRunResult;
        if (!r) return "";
        const out = typeof r.output === "string" ? r.output : r.stdout || "";
        return String(out || r.stderr || r.error || "").slice(0, 600);
      });
      return { open, lastOutput, execModeShort, modeLabel };
    },
    template: `
      <aside class="sidebar-page debug-view" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span class="explorer-title">RUN AND DEBUG</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn vs-action" title="Open Settings" aria-label="Open Settings" @click="$emit('open-modal', 'settings')"><span class="ico-emoji" aria-hidden="true">⚙️</span><i class="ico-code codicon codicon-gear" aria-hidden="true"></i></button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <div class="vs-welcome">
            <button type="button" class="vs-primary-btn" :disabled="isRunning" @click="$emit('run-app')">
              <span class="ico-emoji" aria-hidden="true">{{ isRunning ? '⏳' : '▶' }}</span><i class="ico-code codicon" :class="isRunning ? 'codicon-loading codicon-modifier-spin' : 'codicon-debug-alt'" aria-hidden="true"></i>
              <span>{{ isRunning ? 'Running…' : 'Run and Debug' }}</span>
            </button>
            <p class="vs-welcome-text">{{ 'Run the active file with mbjs (' + execModeShort(setupState.execMode) + ' · ' + setupState.targetOs + '). Console output goes to the MOCHI panel below.' }}</p>
            <button type="button" class="vs-secondary-btn" @click="$emit('open-mbjs-launcher')">
              <span class="ico-emoji" aria-hidden="true">⚡</span><i class="ico-code codicon codicon-terminal" aria-hidden="true"></i>
              <span>Launch Interactive REPL</span>
            </button>
            <p class="vs-welcome-text">
              <a href="#" class="vs-link" @click.prevent="$emit('open-modal', 'runOutput')">View Run Output</a>
              ·
              <a href="#" class="vs-link" @click.prevent="$emit('open-modal', 'mochiSetup')">Change runtime (Mochi Setup)</a>
            </p>
          </div>

          <div class="vs-section">
            <div class="vs-section-head" role="button" tabindex="0" @click="open.profile = !open.profile">
              <span class="vs-twistie" aria-hidden="true"><span class="ico-emoji">{{ open.profile ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open.profile ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
              <span class="vs-section-title">LAUNCH PROFILE</span>
            </div>
            <div v-if="open.profile" class="vs-section-body">
              <div class="vs-kv"><span>Entry</span><strong>{{ activeFile?.path || 'No file selected' }}</strong></div>
              <div class="vs-kv"><span>Exec Mode</span><strong>{{ modeLabel(setupState.execMode) }}</strong></div>
              <div class="vs-kv"><span>Target OS</span><strong>{{ setupState.targetOs }}</strong></div>
            </div>
          </div>

          <div class="vs-section">
            <div class="vs-section-head" role="button" tabindex="0" @click="open.last = !open.last">
              <span class="vs-twistie" aria-hidden="true"><span class="ico-emoji">{{ open.last ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open.last ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
              <span class="vs-section-title">LAST RUN</span>
              <span v-if="lastRunResult" class="vs-section-badge" :class="lastRunResult.ok ? 'ok' : 'fail'">{{ lastRunResult.ok ? 'passed' : 'failed' }}</span>
            </div>
            <div v-if="open.last" class="vs-section-body">
              <div v-if="!lastRunResult" class="vs-empty">No run yet.</div>
              <template v-else>
                <div class="vs-kv"><span>Exit Code</span><strong>{{ lastRunResult.exitCode }} ({{ lastRunResult.durationMs }} ms)</strong></div>
                <pre v-if="lastOutput" class="mini-output-box vs-output">{{ lastOutput }}</pre>
              </template>
            </div>
          </div>

          <div class="vs-section">
            <div class="vs-section-head" role="button" tabindex="0" @click="open.variables = !open.variables">
              <span class="vs-twistie" aria-hidden="true"><span class="ico-emoji">{{ open.variables ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open.variables ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
              <span class="vs-section-title">VARIABLES</span>
            </div>
            <div v-if="open.variables" class="vs-section-body"><div class="vs-empty">Not paused. Variables show while a debug session is paused.</div></div>
          </div>

          <div class="vs-section">
            <div class="vs-section-head" role="button" tabindex="0" @click="open.breakpoints = !open.breakpoints">
              <span class="vs-twistie" aria-hidden="true"><span class="ico-emoji">{{ open.breakpoints ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open.breakpoints ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
              <span class="vs-section-title">BREAKPOINTS</span>
            </div>
            <div v-if="open.breakpoints" class="vs-section-body">
              <label class="vs-check-row"><input type="checkbox" checked disabled /> <span>Uncaught Exceptions</span></label>
              <div class="vs-empty">No breakpoints.</div>
            </div>
          </div>
        </div>
      </aside>
    `
  });
});
