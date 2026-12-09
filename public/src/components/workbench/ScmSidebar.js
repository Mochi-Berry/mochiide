window.__MBB.define("components/workbench/ScmSidebar", (require, _exports, module) => {
  const { defineComponent, computed, onBeforeUnmount, onMounted, ref } = window.Vue;
  const { apiClient } = require("services/apiClient");

  module.exports = defineComponent({
    name: "ScmSidebar",
    props: {
      projectName: { type: String, default: "mochiberry-app" },
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: ["open-modal", "open-diff"],
    setup(_props, { emit }) {
      const loading = ref(false);
      const initialized = ref(false);
      const branch = ref("main");
      const upstream = ref("");
      const ahead = ref(0);
      const behind = ref(0);
      const changes = ref([]);
      const stagedChanges = ref([]);
      const unstagedChanges = ref([]);
      const untrackedChanges = ref([]);
      const remotes = ref([]);
      const branches = ref([]);
      const commits = ref([]);
      const commitMessage = ref("");
      const feedback = ref("");
      const branchMenuOpen = ref(false);
      const newBranchName = ref("");
      const stagedOpen = ref(true);
      const changesOpen = ref(true);
      const remotesOpen = ref(false);
      const logOpen = ref(false);
      const remoteName = ref("origin");
      const remoteUrl = ref("");
      const quickPullUrl = ref("");
      const diff = ref("");
      const diffPath = ref("");
      const diffStaged = ref(false);
      const selectedPath = ref("");

      const totalChanges = computed(
        () => unstagedChanges.value.length + untrackedChanges.value.length
      );
      const canCommit = computed(() => {
        const msg = commitMessage.value.trim();
        const any = stagedChanges.value.length + totalChanges.value;
        return msg && any > 0;
      });

      function letterFor(item) {
        if (item.untracked) return "U";
        if (item.status === "added") return "A";
        if (item.status === "deleted") return "D";
        if (item.status === "renamed") return "R";
        if (item.status === "conflicted") return "C";
        return "M";
      }

      function statusClass(item) {
        return {
          "st-mod": item.status === "modified",
          "st-add": item.status === "added" || item.untracked,
          "st-del": item.status === "deleted",
          "st-ren": item.status === "renamed",
          "st-con": item.status === "conflicted"
        };
      }

      async function refreshStatus() {
        loading.value = true;
        try {
          const data = await apiClient.getScmStatus();
          initialized.value = Boolean(data.initialized);
          branch.value = data.branch || "main";
          upstream.value = data.upstream || "";
          ahead.value = Number(data.ahead) || 0;
          behind.value = Number(data.behind) || 0;
          changes.value = Array.isArray(data.changes) ? data.changes : [];
          stagedChanges.value = Array.isArray(data.staged) ? data.staged : [];
          unstagedChanges.value = Array.isArray(data.unstaged) ? data.unstaged : [];
          untrackedChanges.value = Array.isArray(data.untracked) ? data.untracked : [];
          remotes.value = Array.isArray(data.remotes) ? data.remotes : [];
          branches.value = Array.isArray(data.branches) ? data.branches : [];
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Failed to load Git status.");
        } finally {
          loading.value = false;
        }
      }

      async function loadLog(limit = 15) {
        try {
          const data = await apiClient.getScmLog(limit);
          commits.value = Array.isArray(data.commits) ? data.commits : [];
        } catch {
          commits.value = [];
        }
      }

      async function loadDiff(path, staged) {
        diffPath.value = path;
        diffStaged.value = staged;
        try {
          const data = await apiClient.getScmDiff({ path, staged });
          diff.value = data.diff || "";
        } catch (err) {
          diff.value = "";
          feedback.value = String(err && err.message ? err.message : "Could not load diff.");
        }
      }

      function closeDiff() {
        diff.value = "";
        diffPath.value = "";
        diffStaged.value = false;
        selectedPath.value = "";
      }

      function openDiffInEditor(path, staged) {
        selectedPath.value = path;
        emit("open-diff", { path, staged });
      }

      async function initializeRepo() {
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.initScmRepo();
          feedback.value = res.output || "Initialized Git repository.";
          await refreshStatus();
          await loadLog();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Git init failed.");
        } finally {
          loading.value = false;
        }
      }

      async function commitChanges(all = false) {
        if (!commitMessage.value.trim()) {
          feedback.value = "Enter a commit message first.";
          return;
        }
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.commitScmChanges(commitMessage.value.trim(), all);
          commitMessage.value = "";
          feedback.value = res.output || "Changes committed!";
          closeDiff();
          await refreshStatus();
          await loadLog();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Commit failed.");
        } finally {
          loading.value = false;
        }
      }

      async function stagePath(path) {
        await apiClient.stageScmPaths([path]);
        await refreshStatus();
      }

      async function unstagePath(path) {
        await apiClient.unstageScmPaths([path]);
        closeDiff();
        await refreshStatus();
      }

      async function discardPath(path) {
        if (!window.confirm(`Discard changes to ${path}? This cannot be undone.`)) return;
        await apiClient.discardScmPaths([path]);
        closeDiff();
        await refreshStatus();
      }

      async function stageAll() {
        await apiClient.stageScmPaths([]);
        await refreshStatus();
      }

      async function unstageAll() {
        await apiClient.unstageScmPaths([]);
        closeDiff();
        await refreshStatus();
      }

      async function syncRepo(action) {
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.syncScmRepo({ action });
          if (res && res.ok === false) {
            feedback.value = res.error || `${action} failed.`;
            return;
          }
          feedback.value = (res && res.output) || `${action} completed`;
          if (action === "pull") {
            window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          }
          await refreshStatus();
          await loadLog();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : `${action} failed.`);
        } finally {
          loading.value = false;
        }
      }

      async function pullQuickRemote() {
        const url = quickPullUrl.value.trim();
        if (!url) {
          feedback.value = "Enter a GitHub / Git remote URL (e.g. owner/repo or https://github.com/user/repo.git).";
          return;
        }
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.syncScmRepo({
            action: "pull",
            remote: "origin",
            url
          });
          if (res && res.ok === false) {
            feedback.value = res.error || "Pull failed.";
            return;
          }
          quickPullUrl.value = "";
          feedback.value = (res && res.output) || "Pulled repository!";
          window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          await refreshStatus();
          await loadLog();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Pull failed.");
        } finally {
          loading.value = false;
        }
      }

      async function createBranch() {
        const name = newBranchName.value.trim();
        if (!name) return;
        try {
          await apiClient.scmBranchAction("create", name, { checkout: true });
          newBranchName.value = "";
          branchMenuOpen.value = false;
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Create branch failed.");
        }
      }

      async function switchBranch(name) {
        if (name === branch.value) {
          branchMenuOpen.value = false;
          return;
        }
        try {
          await apiClient.scmBranchAction("checkout", name);
          branchMenuOpen.value = false;
          closeDiff();
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Checkout failed.");
        }
      }

      async function deleteBranch(name) {
        if (name === branch.value) {
          feedback.value = "Cannot delete the current branch.";
          return;
        }
        if (!window.confirm(`Delete branch "${name}"?`)) return;
        try {
          await apiClient.scmBranchAction("delete", name, { force: true });
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Delete branch failed.");
        }
      }

      async function addRemote() {
        if (!remoteName.value.trim() || !remoteUrl.value.trim()) {
          feedback.value = "Remote name and URL are required.";
          return;
        }
        try {
          await apiClient.manageScmRemote({
            action: "add",
            name: remoteName.value.trim(),
            url: remoteUrl.value.trim()
          });
          remoteUrl.value = "";
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Add remote failed.");
        }
      }

      async function removeRemote(name) {
        if (!window.confirm(`Remove remote "${name}"?`)) return;
        try {
          await apiClient.manageScmRemote({ action: "remove", name });
          await refreshStatus();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Remove remote failed.");
        }
      }

      async function toggleLog() {
        logOpen.value = !logOpen.value;
        if (logOpen.value) await loadLog();
      }

      onMounted(() => {
        refreshStatus();
        if (typeof window !== "undefined") {
          window.addEventListener("mbbide:scm-refresh", refreshStatus);
        }
      });

      onBeforeUnmount(() => {
        if (typeof window !== "undefined") {
          window.removeEventListener("mbbide:scm-refresh", refreshStatus);
        }
      });

      return {
        loading,
        initialized,
        branch,
        upstream,
        ahead,
        behind,
        changes,
        stagedChanges,
        unstagedChanges,
        untrackedChanges,
        totalChanges,
        remotes,
        branches,
        commits,
        commitMessage,
        feedback,
        branchMenuOpen,
        newBranchName,
        stagedOpen,
        changesOpen,
        remotesOpen,
        logOpen,
        remoteName,
        remoteUrl,
        quickPullUrl,
        pullQuickRemote,
        diff,
        diffPath,
        diffStaged,
        selectedPath,
        canCommit,
        letterFor,
        statusClass,
        refreshStatus,
        loadDiff,
        closeDiff,
        openDiffInEditor,
        initializeRepo,
        commitChanges,
        stagePath,
        unstagePath,
        discardPath,
        stageAll,
        unstageAll,
        syncRepo,
        createBranch,
        switchBranch,
        deleteBranch,
        addRemote,
        removeRemote,
        toggleLog
      };
    },
    template: `
      <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span>SOURCE CONTROL</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Refresh Git Status" @click="refreshStatus">↻</button>
            <button type="button" class="mini-icon-btn" title="Clone / Open Remote Workspace" @click="$emit('open-modal', 'gitClone')">⇄</button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <div v-if="loading && !initialized" class="search-empty-hint">Reading Git status…</div>

          <template v-if="!initialized">
            <div class="launcher-card">
              <div class="launcher-title">🌿 No Git Repository Found</div>
              <p class="launcher-desc">
                The folder currently open doesn't have a Git repository. You can initialize a repository to enable source control powered by Git.
              </p>
              <div class="scm-toolbar">
                <button type="button" class="launcher-btn blue" :disabled="loading" @click="initializeRepo">
                  <span>✨ Initialize</span>
                </button>
                <button type="button" class="launcher-btn lavender" @click="$emit('open-modal', 'gitClone')">
                  <span>📥 Clone…</span>
                </button>
              </div>
              <div class="search-input-row" style="margin-top:6px;gap:4px">
                <input
                  v-model="quickPullUrl"
                  class="search-subinput"
                  placeholder="Pull GitHub (owner/repo or URL)…"
                  @keydown.enter="pullQuickRemote"
                />
                <button type="button" class="mini-icon-btn" :disabled="loading || !quickPullUrl.trim()" @click="pullQuickRemote">↓ Pull</button>
              </div>
            </div>
          </template>

          <template v-else>
            <div class="launcher-card">
              <div class="scm-branch-row">
                <button type="button" class="scm-branch-pill" :title="'Branch: ' + branch" @click="branchMenuOpen = !branchMenuOpen">
                  🌿 {{ branch }}
                  <span class="scm-branch-caret">{{ branchMenuOpen ? '▴' : '▾' }}</span>
                </button>
                <span class="folder-count">{{ changes.length }} changed</span>
              </div>

              <div v-if="branchMenuOpen" class="scm-branch-menu">
                <input
                  v-model="newBranchName"
                  class="scm-branch-input"
                  placeholder="New branch name…"
                  @keydown.enter="createBranch"
                />
                <div class="scm-branch-list">
                  <button
                    v-for="b in branches"
                    :key="b"
                    type="button"
                    class="scm-branch-option"
                    :class="{ current: b === branch }"
                    @click="switchBranch(b)"
                  >
                    <span>{{ b }}</span>
                    <span class="scm-branch-delete" v-if="b !== branch" title="Delete branch" @click.stop="deleteBranch(b)">✕</span>
                  </button>
                </div>
              </div>

              <div class="scm-ahead-behind" v-if="ahead || behind">
                <span v-if="ahead" class="scm-ahead">▲ {{ ahead }} ahead</span>
                <span v-if="behind" class="scm-behind">▼ {{ behind }} behind</span>
              </div>
              <div class="scm-ahead-behind" v-else-if="upstream">
                <span>✔ synced with {{ upstream }}</span>
              </div>

              <div class="scm-toolbar" style="margin-top:0.3rem">
                <button type="button" class="mini-icon-btn" title="Pull" @click="syncRepo('pull')">↓ Pull</button>
                <button type="button" class="mini-icon-btn" title="Push" @click="syncRepo('push')">↑ Push</button>
                <button type="button" class="mini-icon-btn" title="Fetch" @click="syncRepo('fetch')">⇓ Fetch</button>
              </div>

              <textarea
                v-model="commitMessage"
                class="scm-commit-box"
                rows="2"
                placeholder="Commit message (Ctrl+Enter)"
                @keydown.ctrl.enter.prevent="commitChanges(stagedChanges.length === 0)"
                @keydown.meta.enter.prevent="commitChanges(stagedChanges.length === 0)"
              ></textarea>

              <button
                type="button"
                class="scm-commit-btn"
                :disabled="loading || !canCommit"
                @click="commitChanges(stagedChanges.length === 0)"
              >
                ✓ Commit {{ stagedChanges.length ? '(' + stagedChanges.length + ')' : 'All' }}
              </button>
            </div>

            <div class="search-section">
              <div class="scm-group-head">
                <span class="scm-group-caret" @click="stagedOpen = !stagedOpen">{{ stagedOpen ? '▾' : '▸' }}</span>
                <span class="scm-group-title">STAGED CHANGES</span>
                <span class="scm-group-count">{{ stagedChanges.length }}</span>
                <button v-if="stagedChanges.length" type="button" class="scm-ghost-btn" title="Unstage all" @click="unstageAll">−</button>
              </div>
              <template v-if="stagedOpen">
                <div v-if="!stagedChanges.length" class="search-empty-hint">No staged changes</div>
                <div
                  v-for="item in stagedChanges"
                  :key="'s-' + item.path"
                  class="scm-change-item"
                  :class="{ selected: selectedPath === item.path }"
                  @click="openDiffInEditor(item.path, true)"
                >
                  <span class="scm-status-letter" :class="statusClass(item)">{{ letterFor(item) }}</span>
                  <span class="scm-change-path" :title="item.path">{{ item.path }}</span>
                  <span class="scm-change-actions">
                    <button type="button" class="scm-ghost-btn" title="Unstage" @click.stop="unstagePath(item.path)">−</button>
                  </span>
                </div>
              </template>
            </div>

            <div class="search-section">
              <div class="scm-group-head">
                <span class="scm-group-caret" @click="changesOpen = !changesOpen">{{ changesOpen ? '▾' : '▸' }}</span>
                <span class="scm-group-title">CHANGES</span>
                <span class="scm-group-count">{{ totalChanges }}</span>
                <button v-if="totalChanges" type="button" class="scm-ghost-btn" title="Stage all" @click="stageAll">＋</button>
              </div>
              <template v-if="changesOpen">
                <div v-if="!totalChanges" class="search-empty-hint">Working tree clean — no uncommitted changes.</div>
                <div
                  v-for="item in unstagedChanges.concat(untrackedChanges)"
                  :key="'u-' + item.path"
                  class="scm-change-item"
                  :class="{ selected: selectedPath === item.path }"
                  @click="openDiffInEditor(item.path, false)"
                >
                  <span class="scm-status-letter" :class="statusClass(item)">{{ letterFor(item) }}</span>
                  <span class="scm-change-path" :title="item.path">{{ item.path }}</span>
                  <span class="scm-change-actions">
                    <button type="button" class="scm-ghost-btn" title="Stage" @click.stop="stagePath(item.path)">＋</button>
                    <button type="button" class="scm-ghost-btn danger" title="Discard" @click.stop="discardPath(item.path)">✕</button>
                  </span>
                </div>
              </template>
            </div>

            <div class="search-section">
              <div class="scm-group-head" @click="remotesOpen = !remotesOpen">
                <span class="scm-group-caret">{{ remotesOpen ? '▾' : '▸' }}</span>
                <span class="scm-group-title">REMOTES</span>
                <span class="scm-group-count">{{ remotes.length }}</span>
              </div>
              <template v-if="remotesOpen">
                <div class="scm-remote-form">
                  <input v-model="remoteName" class="search-subinput scm-name-input" placeholder="origin" />
                  <input v-model="remoteUrl" class="search-subinput" placeholder="https://…" />
                </div>
                <div class="scm-toolbar" style="margin:0.2rem 0 0.4rem">
                  <button type="button" class="mini-icon-btn" title="Add remote" @click="addRemote">＋ Add</button>
                  <button type="button" class="mini-icon-btn" title="Open clone dialog" @click="$emit('open-modal', 'gitClone')">⇄ Clone</button>
                </div>
                <div v-if="!remotes.length" class="search-empty-hint">No remotes configured.</div>
                <div v-for="r in remotes" :key="r.name" class="scm-remote-item">
                  <span class="scm-remote-name">{{ r.name }}</span>
                  <span class="scm-remote-url" :title="r.fetchUrl || r.url">{{ r.fetchUrl || r.url }}</span>
                  <button type="button" class="scm-ghost-btn danger" title="Remove remote" @click="removeRemote(r.name)">✕</button>
                </div>
              </template>
            </div>

            <div class="search-section">
              <div class="scm-group-head" @click="toggleLog">
                <span class="scm-group-caret">{{ logOpen ? '▾' : '▸' }}</span>
                <span class="scm-group-title">COMMITS</span>
                <span class="scm-group-count">{{ commits.length }}</span>
              </div>
              <template v-if="logOpen">
                <div v-if="!commits.length" class="search-empty-hint">No commits yet.</div>
                <div v-for="c in commits" :key="c.hash" class="scm-commit-item">
                  <span class="scm-commit-hash">{{ c.hash }}</span>
                  <span class="scm-commit-subject" :title="c.subject">{{ c.subject }}</span>
                  <span class="scm-commit-meta">{{ c.author }} · {{ c.date }}</span>
                </div>
              </template>
            </div>
          </template>

          <div v-if="feedback" class="search-status-banner">{{ feedback }}</div>
        </div>
      </aside>
    `
  });
});
