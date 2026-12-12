window.__MBB.define("components/layout/ActivityBar", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "ActivityBar",
    props: {
      activeModal: { type: String, default: null },
      activeSidebarView: { type: String, default: "explorer" }
    },
    emits: ["select-sidebar", "open-modal"],
    template: `
      <aside class="vscode-activitybar" aria-label="Activity Bar">
        <div class="act-top">
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'explorer' }"
            title="Explorer"
            @click="$emit('select-sidebar', 'explorer')"
          ><span class="ico-emoji" aria-hidden="true">📁</span><i class="ico-code codicon codicon-files" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'search' }"
            title="Search (Files, Code, Symbols & Extensions)"
            @click="$emit('select-sidebar', 'search')"
          ><span class="ico-emoji" aria-hidden="true">🔍</span><i class="ico-code codicon codicon-search" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'scm' }"
            title="Source Control (Git)"
            @click="$emit('select-sidebar', 'scm')"
          ><span class="ico-emoji" aria-hidden="true">🌿</span><i class="ico-code codicon codicon-source-control" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'debug' }"
            title="Run and Debug"
            @click="$emit('select-sidebar', 'debug')"
          ><span class="ico-emoji" aria-hidden="true">🐞</span><i class="ico-code codicon codicon-debug-alt" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'remote' }"
            title="Remote Explorer"
            @click="$emit('select-sidebar', 'remote')"
          ><span class="ico-emoji" aria-hidden="true">🖥️</span><i class="ico-code codicon codicon-remote-explorer" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'extensions' }"
            title="Extensions"
            @click="$emit('select-sidebar', 'extensions')"
          ><span class="ico-emoji" aria-hidden="true">🧩</span><i class="ico-code codicon codicon-extensions" aria-hidden="true"></i></button>
        </div>
        <div class="act-bottom">
          <button
            type="button"
            class="act-btn"
            :class="{ active: activeModal === 'mochiSetup' }"
            title="Mochi Setup (Runtime & Packages)"
            @click="$emit('open-modal', 'mochiSetup')"
          ><span class="ico-emoji" aria-hidden="true">🎀</span><i class="ico-code codicon codicon-settings" aria-hidden="true"></i></button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: activeModal === 'settings' }"
            title="Settings"
            @click="$emit('open-modal', 'settings')"
          ><span class="ico-emoji" aria-hidden="true">⚙️</span><i class="ico-code codicon codicon-settings-gear" aria-hidden="true"></i></button>
        </div>
      </aside>
    `
  });
});
