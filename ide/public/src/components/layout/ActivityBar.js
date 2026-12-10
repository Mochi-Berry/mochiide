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
          >📁</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'search' }"
            title="Search (Files, Code, Symbols & Extensions)"
            @click="$emit('select-sidebar', 'search')"
          >🔍</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'scm' }"
            title="Source Control (Git)"
            @click="$emit('select-sidebar', 'scm')"
          >🌿</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'debug' }"
            title="Run and Debug"
            @click="$emit('select-sidebar', 'debug')"
          >🐞</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'remote' }"
            title="Remote Explorer"
            @click="$emit('select-sidebar', 'remote')"
          >🖥️</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: !activeModal && activeSidebarView === 'extensions' }"
            title="Extensions"
            @click="$emit('select-sidebar', 'extensions')"
          >🧩</button>
        </div>
        <div class="act-bottom">
          <button
            type="button"
            class="act-btn"
            :class="{ active: activeModal === 'mochiSetup' }"
            title="Mochi Setup (Runtime & Packages)"
            @click="$emit('open-modal', 'mochiSetup')"
          >🎀</button>
          <button
            type="button"
            class="act-btn"
            :class="{ active: activeModal === 'settings' }"
            title="Settings"
            @click="$emit('open-modal', 'settings')"
          >⚙️</button>
        </div>
      </aside>
    `
  });
});
