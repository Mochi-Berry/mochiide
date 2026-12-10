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
      return { iconForKind, formatRelativeTime };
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
            📄 New File
          </button>
          <button type="button" class="tool-pill pill-newproj" @click="$emit('open-modal', 'newFolder')">
            📁 New Folder
          </button>
          <button
            v-if="!projectOpen"
            type="button"
            class="tool-pill pill-loadproj"
            @click="$emit('open-modal', 'loadProject')"
          >
            📂 Load Project
          </button>
          <button
            v-if="!projectOpen"
            type="button"
            class="tool-pill pill-loadproj"
            @click="$emit('open-modal', 'folderPicker')"
          >
            📂 Load Folder from Disk…
          </button>
          <button type="button" class="tool-pill pill-setup" @click="$emit('open-modal', 'mochiSetup')">
            🎀 Mochi Setup
          </button>
        </div>

        <section class="welcome-recent-panel">
          <div class="welcome-recent-head">
            <span>🕒 RECENT (FILES · FOLDERS · PROJECTS)</span>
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
                  {{ iconForKind(item.kind) }} {{ item.kind }}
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
