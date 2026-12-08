window.__MBB.define("components/workbench/ScmSidebar", (require, _exports, module) => {
  const { defineComponent, onMounted, ref } = window.Vue;
  const { apiClient } = require("services/apiClient");

  module.exports = defineComponent({
    name: "ScmSidebar",
    props: {
      projectName: { type: String, default: "mochiberry-app" },
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: ["open-modal"],
    setup() {
      const loading = ref(false);
      const initialized = ref(false);
      const branch = ref("main");
      const changes = ref([]);
      const commitMessage = ref("");
      const feedback = ref("");

      async function refreshStatus() {
        loading.value = true;
        try {
          const data = await apiClient.getScmStatus();
          initialized.value = Boolean(data.initialized);
          branch.value = data.branch || "main";
          changes.value = Array.isArray(data.changes) ? data.changes : [];
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Failed to load Git status.");
        } finally {
          loading.value = false;
        }
      }

      async function initializeRepo() {
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.initScmRepo();
          feedback.value = res.output || "Initialized Git repository.";
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Git init failed.");
        } finally {
          loading.value = false;
        }
      }

      async function commitChanges() {
        if (!commitMessage.value.trim()) {
          feedback.value = "Enter a commit message first.";
          return;
        }
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.commitScmChanges(commitMessage.value.trim());
          commitMessage.value = "";
          feedback.value = res.output || "Changes committed!";
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Commit failed.");
        } finally {
          loading.value = false;
        }
      }

      onMounted(() => {
        refreshStatus();
      });

      return {
        loading,
        initialized,
        branch,
        changes,
        commitMessage,
        feedback,
        refreshStatus,
        initializeRepo,
        commitChanges
      };
    },
    template: `
      <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span>SOURCE CONTROL</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Refresh Git Status" @click="refreshStatus">↻</button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <template v-if="!initialized">
            <div class="launcher-card">
              <div class="launcher-title">🌿 No Git Repository Found</div>
              <p class="launcher-desc">
                The folder currently open doesn't have a Git repository. You can initialize a repository to enable source control features powered by Git.
              </p>
              <button
                type="button"
                class="launcher-btn blue"
                :disabled="loading"
                @click="initializeRepo"
              >
                <span>✨ Initialize Repository</span>
              </button>
              <button
                type="button"
                class="launcher-btn lavender"
                @click="$emit('open-modal', 'gitClone')"
              >
                <span>📥 Git Clone Repository...</span>
              </button>
              <button
                type="button"
                class="launcher-btn mint"
                @click="refreshStatus"
              >
                <span>↻ Re-check Git Status</span>
              </button>
            </div>
          </template>

          <template v-else>
            <div class="launcher-card">
              <div class="scm-branch-row">
                <span class="scm-branch-pill">🌿 {{ branch }}</span>
                <span class="folder-count">{{ changes.length }} changed</span>
              </div>

              <textarea
                v-model="commitMessage"
                class="scm-commit-box"
                rows="2"
                placeholder="Commit message (e.g. feat: add search sidebar)"
              ></textarea>

              <button
                type="button"
                class="launcher-btn primary"
                :disabled="loading || !changes.length"
                @click="commitChanges"
              >
                <span>✓ Commit All ({{ changes.length }})</span>
              </button>
            </div>

            <div class="search-section">
              <div class="search-section-title">CHANGES ({{ changes.length }})</div>
              <div v-if="!changes.length" class="search-empty-hint">
                Working tree clean — no uncommitted changes.
              </div>
              <div v-for="item in changes" :key="item.path" class="scm-change-row">
                <span class="scm-code-badge">{{ item.code }}</span>
                <span class="search-hit-path">{{ item.path }}</span>
              </div>
            </div>
          </template>

          <div v-if="feedback" class="search-status-banner">
            {{ feedback }}
          </div>
        </div>
      </aside>
    `
  });
});
