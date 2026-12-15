window.__MBB.define("components/modals/LoadProjectModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { formatRelativeTime } = require("composables/useWorkspace");
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "LoadProjectModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      savedProjects: { type: Array, default: () => [] }
    },
    emits: ["close", "load", "open-clone", "open-new", "open-manager"],
    setup() {
      return { formatRelativeTime };
    },
    template: `
      <BaseModal :open="open" title="📂 Load Project Workspace" @close="$emit('close')">
        <div class="setup-section">
          <span class="setup-label">SAVED PROJECTS</span>
          <div class="saved-proj-list">
            <button
              v-for="proj in savedProjects"
              :key="proj.name"
              type="button"
              class="saved-proj-item"
              @click="$emit('load', proj.name); $emit('close')"
            >
              <span>📁 <strong>{{ proj.name }}</strong> · {{ proj.starterKit }}</span>
              <span class="recent-time">{{ formatRelativeTime(proj.lastOpenedAt) }}</span>
            </button>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-newproj" @click="$emit('close'); $emit('open-new')">
            ✨ New Project
          </button>
          <button type="button" class="tool-pill pill-loadproj" @click="$emit('close'); $emit('open-clone')">
            🔗 Git Clone URL
          </button>
          <button type="button" class="tool-pill" @click="$emit('close'); $emit('open-manager')">🗂 Workspace Manager</button>
          <button type="button" class="tool-pill" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
