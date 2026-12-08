window.__MBB.define("components/layout/StatusBar", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "StatusBar",
    props: {
      setupState: { type: Object, required: true },
      engineStatus: { type: Object, required: true },
      terminalCount: { type: Number, default: 1 },
      terminalOpen: { type: Boolean, default: true },
      cursorLine: { type: Number, default: 1 },
      cursorCol: { type: Number, default: 1 },
      lang: { type: String, default: "MBJS" }
    },
    emits: ["open-modal", "toggle-terminal"],
    template: `
      <footer class="vscode-statusbar">
        <div class="status-left">
          <button type="button" class="status-pill status-setup-pill" @click="$emit('open-modal', 'mochiSetup')">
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
          <button
            type="button"
            class="status-pill"
            title="Toggle Integrated Terminal (Ctrl+&#96;)"
            @click="$emit('toggle-terminal')"
          >
            💻 Terminal ({{ terminalCount }}){{ terminalOpen ? " ▾" : " ▸" }}
          </button>
          <span class="status-ok">✓ 0 Errors · 0 Warnings</span>
        </div>
        <div class="status-right">
          <span>Ln {{ cursorLine }}, Col {{ cursorCol }}</span>
          <span>UTF-8</span>
          <span>{{ lang }}</span>
        </div>
      </footer>
    `
  });
});
