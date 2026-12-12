window.__MBB.define("components/workbench/EmptyEditorWelcome", (require, _exports, module) => {
  const MascotPolaroids = require("components/workbench/MascotPolaroids");
  const { formatRelativeTime } = require("composables/useWorkspace");
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "EmptyEditorWelcome",
    components: { MascotPolaroids },
    props: {
      projectOpen: { type: Boolean, default: true },
      projectName: { type: String, required: true },
      bubbleBerry: { type: String, required: true },
      bubbleChan: { type: String, required: true },
      customImages: { type: Object, required: true },
      recentHistory: { type: Array, default: () => [] }
    },
    emits: ["open-modal", "open-recent", "pick-mascot", "context-menu"],
    setup() {
      function iconForKind(kind) {
        if (kind === "folder") return "📁";
        if (kind === "project") return "🎀";
        return "📄";
      }
      function codiconForKind(kind) {
        if (kind === "folder") return "folder";
        if (kind === "project") return "project";
        return "file";
      }
      return { iconForKind, codiconForKind, formatRelativeTime };
    },
    template: `
      <div
        class="empty-editor-welcome"
        @contextmenu.prevent="$emit('context-menu', $event)"
      >
        <div class="welcome-heading">
          <h2>
            {{ projectOpen ? "MochiBerry BundleIDE — No Open Editor Tabs" : "Welcome to MochiBerry BundleIDE" }}
          </h2>
          <p>
            {{
              projectOpen
                ? "Select a file from Explorer, create a new file/folder, or reopen a recent item below."
                : "You are on the Main Launcher. Create, load, or clone a project on the left or start a file below."
            }}
          </p>
        </div>

        <MascotPolaroids
          :bubble-berry="bubbleBerry"
          :bubble-chan="bubbleChan"
          :custom-images="customImages"
          @pick-mascot="$emit('pick-mascot', $event)"
        />

        <div class="welcome-actions-row">
          <button type="button" class="tool-pill pill-newfile" @click="$emit('open-modal', 'newFile')">
            <span class="ico-emoji" aria-hidden="true">📄</span><i class="ico-code codicon codicon-new-file" aria-hidden="true"></i> <span class="ico-label">New File</span>
          </button>
          <button type="button" class="tool-pill pill-newproj" @click="$emit('open-modal', 'newFolder')">
            <span class="ico-emoji" aria-hidden="true">📁</span><i class="ico-code codicon codicon-new-folder" aria-hidden="true"></i> <span class="ico-label">New Folder</span>
          </button>
          <button
            v-if="!projectOpen"
            type="button"
            class="tool-pill pill-loadproj"
            @click="$emit('open-modal', 'loadProject')"
          >
            <span class="ico-emoji" aria-hidden="true">📂</span><i class="ico-code codicon codicon-folder-library" aria-hidden="true"></i> <span class="ico-label">Load Project</span>
          </button>
          <button
            v-if="!projectOpen"
            type="button"
            class="tool-pill pill-loadproj"
            @click="$emit('open-modal', 'folderPicker')"
          >
            <span class="ico-emoji" aria-hidden="true">📂</span><i class="ico-code codicon codicon-folder-opened" aria-hidden="true"></i> <span class="ico-label">Load Folder from Disk…</span>
          </button>
          <button type="button" class="tool-pill pill-setup" @click="$emit('open-modal', 'mochiSetup')">
            <span class="ico-emoji" aria-hidden="true">🎀</span><i class="ico-code codicon codicon-settings" aria-hidden="true"></i> <span class="ico-label">Mochi Setup</span>
          </button>
        </div>

        <section class="welcome-recent-panel">
          <div class="welcome-recent-head">
            <span><span class="ico-emoji" aria-hidden="true">🕒</span><i class="ico-code codicon codicon-history" aria-hidden="true"></i> <span class="ico-label">RECENT (FILES · FOLDERS · PROJECTS)</span></span>
            <span>{{ recentHistory.length }} items</span>
          </div>

          <ul class="recent-list">
            <li
              v-for="item in recentHistory"
              :key="item.id"
              class="recent-row"
              @click="$emit('open-recent', item)"
            >
              <div class="recent-left">
                <span class="recent-kind-badge" :class="item.kind">
                  <span class="ico-emoji" aria-hidden="true">{{ iconForKind(item.kind) }}</span><i class="ico-code codicon" :class="'codicon-' + codiconForKind(item.kind)" aria-hidden="true"></i> {{ item.kind }}
                </span>
                <span class="recent-name">
                  {{ item.name }}
                  <span v-if="item.projectName && item.kind !== 'project'" class="recent-proj">
                    ({{ item.projectName }})
                  </span>
                </span>
              </div>
              <span class="recent-time">{{ formatRelativeTime(item.lastOpenedAt) }}</span>
            </li>
          </ul>
        </section>
      </div>
    `
  });
});
