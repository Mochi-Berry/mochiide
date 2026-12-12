window.__MBB.define("components/workbench/ScmSidebar", (require, _exports, module) => {
  const { defineComponent, computed, onBeforeUnmount, onMounted, ref } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const { FILE_ICON_MAP, vsFileIcon } = require("constants/ideDefaults");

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

      const baseName = (p) => String(p || "").split("/").pop();
      const dirName = (p) => { const s2 = String(p || ""); const i = s2.lastIndexOf("/"); return i > 0 ? s2.slice(0, i) : ""; };
      const vsIcon = (p) => vsFileIcon(p);
      const emojiFor = (p) => { const m = /\.([A-Za-z0-9]+)$/.exec(String(p || "")); return (m && FILE_ICON_MAP[m[1].toUpperCase()]) || "📄"; };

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
        baseName,
        dirName,
        vsIcon,
        emojiFor,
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
      <aside class="sidebar-page scm-view" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span class="explorer-title">SOURCE CONTROL</span>
          <div class="explorer-mini-actions">
            <button v-if="initialized" type="button" class="mini-icon-btn vs-action" title="Commit" aria-label="Commit" :disabled="loading || !canCommit" @click="commitChanges(stagedChanges.length === 0)"><span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check" aria-hidden="true"></i></button>
            <button type="button" class="mini-icon-btn vs-action" title="Refresh" aria-label="Refresh" @click="refreshStatus"><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
            <button type="button" class="mini-icon-btn vs-action" title="Clone Repository" aria-label="Clone Repository" @click="$emit('open-modal', 'gitClone')"><span class="ico-emoji" aria-hidden="true">⇄</span><i class="ico-code codicon codicon-repo-clone" aria-hidden="true"></i></button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <div v-if="loading && !initialized" class="search-empty-hint">Reading Git status…</div>

          <template v-if="!initialized">
            <div class="scm-welcome">
              <p class="scm-welcome-text">The folder currently open doesn't have a Git repository. You can initialize a repository which will enable source control features powered by Git.</p>
              <button type="button" class="scm-primary-btn" :disabled="loading" @click="initializeRepo">
                <span class="ico-emoji" aria-hidden="true">✨</span><span class="ico-label">Initialize Repository</span>
              </button>
              <p class="scm-welcome-text">You can also clone a repository from a URL, or pull a GitHub repository into this folder.</p>
              <button type="button" class="scm-primary-btn" @click="$emit('open-modal', 'gitClone')">
                <span class="ico-emoji" aria-hidden="true">📥</span><span class="ico-label">Clone Repository</span>
              </button>
              <div class="scm-pull-row">
                <input
                  v-model="quickPullUrl"
                  class="scm-input"
                  placeholder="Pull GitHub (owner/repo or URL)…"
                  @keydown.enter="pullQuickRemote"
                />
                <button type="button" class="scm-secondary-btn" :disabled="loading || !quickPullUrl.trim()" @click="pullQuickRemote">Pull</button>
              </div>
            </div>
          </template>

          <template v-else>
            <div class="scm-repo">
              <div class="scm-branch-row">
                <button type="button" class="scm-branch-pill" :title="'Checkout Branch… (current: ' + branch + ')'" @click="branchMenuOpen = !branchMenuOpen">
                  <span class="ico-emoji" aria-hidden="true">🌿</span><i class="ico-code codicon codicon-git-branch" aria-hidden="true"></i>
                  <span class="scm-branch-name">{{ branch }}</span>
                  <span class="scm-branch-caret" aria-hidden="true"><span class="ico-emoji">{{ branchMenuOpen ? '▴' : '▾' }}</span><i class="ico-code codicon" :class="branchMenuOpen ? 'codicon-chevron-up' : 'codicon-chevron-down'"></i></span>
                </button>
                <span class="scm-sync-info" :title="upstream ? 'Upstream: ' + upstream : 'No upstream branch'">
                  <template v-if="ahead || behind"><span v-if="behind">{{ behind }}↓</span> <span v-if="ahead">{{ ahead }}↑</span></template>
                  <template v-else-if="upstream"><i class="ico-code codicon codicon-check" aria-hidden="true"></i><span class="ico-emoji" aria-hidden="true">✔</span></template>
                </span>
                <div class="scm-row-actions">
                  <button type="button" class="vs-action" title="Pull" aria-label="Pull" @click="syncRepo('pull')"><span class="ico-emoji" aria-hidden="true">↓</span><i class="ico-code codicon codicon-arrow-down" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Push" aria-label="Push" @click="syncRepo('push')"><span class="ico-emoji" aria-hidden="true">↑</span><i class="ico-code codicon codicon-arrow-up" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Fetch" aria-label="Fetch" @click="syncRepo('fetch')"><span class="ico-emoji" aria-hidden="true">⇓</span><i class="ico-code codicon codicon-repo-fetch" aria-hidden="true"></i></button>
                </div>
              </div>

              <div v-if="branchMenuOpen" class="scm-branch-menu">
                <input
                  v-model="newBranchName"
                  class="scm-input"
                  placeholder="Create new branch… (Enter)"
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
                    <span class="ico-emoji" aria-hidden="true">🌿</span><i class="ico-code codicon codicon-git-branch" aria-hidden="true"></i>
                    <span class="scm-branch-option-name">{{ b }}</span>
                    <span v-if="b !== branch" class="scm-branch-delete vs-action" title="Delete Branch" @click.stop="deleteBranch(b)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-trash" aria-hidden="true"></i></span>
                  </button>
                </div>
              </div>

              <textarea
                v-model="commitMessage"
                class="scm-commit-box"
                rows="1"
                :placeholder="'Message (Ctrl+Enter to commit on \\'' + branch + '\\')'"
                @keydown.ctrl.enter.prevent="commitChanges(stagedChanges.length === 0)"
                @keydown.meta.enter.prevent="commitChanges(stagedChanges.length === 0)"
              ></textarea>

              <button
                type="button"
                class="scm-commit-btn scm-primary-btn"
                :disabled="loading || !canCommit"
                @click="commitChanges(stagedChanges.length === 0)"
              >
                <span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check" aria-hidden="true"></i>
                <span class="ico-label">Commit{{ stagedChanges.length ? '' : ' All' }}</span>
              </button>
            </div>

            <div v-if="stagedChanges.length" class="scm-group">
              <div class="scm-group-head" @click="stagedOpen = !stagedOpen">
                <span class="scm-group-caret" aria-hidden="true"><span class="ico-emoji">{{ stagedOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="stagedOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
                <span class="scm-group-title">Staged Changes</span>
                <span class="scm-row-actions" @click.stop>
                  <button type="button" class="vs-action" title="Unstage All Changes" aria-label="Unstage All Changes" @click="unstageAll"><span class="ico-emoji" aria-hidden="true">−</span><i class="ico-code codicon codicon-remove" aria-hidden="true"></i></button>
                </span>
                <span class="scm-group-count">{{ stagedChanges.length }}</span>
              </div>
              <template v-if="stagedOpen">
                <div
                  v-for="item in stagedChanges"
                  :key="'s-' + item.path"
                  class="scm-change-item"
                  :class="[{ selected: selectedPath === item.path }, statusClass(item)]"
                  :title="item.path"
                  @click="openDiffInEditor(item.path, true)"
                >
                  <span class="tree-icon ico-emoji" aria-hidden="true">{{ emojiFor(item.path) }}</span><i class="tree-icon ico-code codicon" :class="'codicon-' + vsIcon(item.path).icon" :style="vsIcon(item.path).color ? { color: vsIcon(item.path).color } : null" aria-hidden="true"></i>
                  <span class="scm-change-name">{{ baseName(item.path) }}</span>
                  <span class="scm-change-dir">{{ dirName(item.path) }}</span>
                  <span class="scm-change-actions scm-row-actions">
                    <button type="button" class="vs-action" title="Unstage Changes" aria-label="Unstage Changes" @click.stop="unstagePath(item.path)"><span class="ico-emoji" aria-hidden="true">−</span><i class="ico-code codicon codicon-remove" aria-hidden="true"></i></button>
                  </span>
                  <span class="scm-status-letter" :class="statusClass(item)">{{ letterFor(item) }}</span>
                </div>
              </template>
            </div>

            <div class="scm-group">
              <div class="scm-group-head" @click="changesOpen = !changesOpen">
                <span class="scm-group-caret" aria-hidden="true"><span class="ico-emoji">{{ changesOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="changesOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
                <span class="scm-group-title">Changes</span>
                <span v-if="totalChanges" class="scm-row-actions" @click.stop>
                  <button type="button" class="vs-action" title="Stage All Changes" aria-label="Stage All Changes" @click="stageAll"><span class="ico-emoji" aria-hidden="true">＋</span><i class="ico-code codicon codicon-add" aria-hidden="true"></i></button>
                </span>
                <span class="scm-group-count">{{ totalChanges }}</span>
              </div>
              <template v-if="changesOpen">
                <div v-if="!totalChanges" class="search-empty-hint">No changes.</div>
                <div
                  v-for="item in unstagedChanges.concat(untrackedChanges)"
                  :key="'u-' + item.path"
                  class="scm-change-item"
                  :class="[{ selected: selectedPath === item.path }, statusClass(item)]"
                  :title="item.path"
                  @click="openDiffInEditor(item.path, false)"
                >
                  <span class="tree-icon ico-emoji" aria-hidden="true">{{ emojiFor(item.path) }}</span><i class="tree-icon ico-code codicon" :class="'codicon-' + vsIcon(item.path).icon" :style="vsIcon(item.path).color ? { color: vsIcon(item.path).color } : null" aria-hidden="true"></i>
                  <span class="scm-change-name">{{ baseName(item.path) }}</span>
                  <span class="scm-change-dir">{{ dirName(item.path) }}</span>
                  <span class="scm-change-actions scm-row-actions">
                    <button type="button" class="vs-action" title="Discard Changes" aria-label="Discard Changes" @click.stop="discardPath(item.path)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-discard" aria-hidden="true"></i></button>
                    <button type="button" class="vs-action" title="Stage Changes" aria-label="Stage Changes" @click.stop="stagePath(item.path)"><span class="ico-emoji" aria-hidden="true">＋</span><i class="ico-code codicon codicon-add" aria-hidden="true"></i></button>
                  </span>
                  <span class="scm-status-letter" :class="statusClass(item)">{{ letterFor(item) }}</span>
                </div>
              </template>
            </div>

            <div class="scm-group">
              <div class="scm-group-head scm-section-head" @click="remotesOpen = !remotesOpen">
                <span class="scm-group-caret" aria-hidden="true"><span class="ico-emoji">{{ remotesOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="remotesOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
                <span class="scm-group-title">REMOTES</span>
                <span class="scm-group-count">{{ remotes.length }}</span>
              </div>
              <template v-if="remotesOpen">
                <div class="scm-remote-form">
                  <input v-model="remoteName" class="scm-input scm-name-input" placeholder="origin" />
                  <input v-model="remoteUrl" class="scm-input" placeholder="https://…" @keydown.enter="addRemote" />
                  <button type="button" class="vs-action" title="Add Remote" aria-label="Add Remote" @click="addRemote"><span class="ico-emoji" aria-hidden="true">＋</span><i class="ico-code codicon codicon-add" aria-hidden="true"></i></button>
                </div>
                <div v-if="!remotes.length" class="search-empty-hint">No remotes configured.</div>
                <div v-for="r in remotes" :key="r.name" class="scm-remote-item">
                  <span class="ico-emoji" aria-hidden="true">☁️</span><i class="ico-code codicon codicon-cloud" aria-hidden="true"></i>
                  <span class="scm-remote-name">{{ r.name }}</span>
                  <span class="scm-remote-url" :title="r.fetchUrl || r.url">{{ r.fetchUrl || r.url }}</span>
                  <span class="scm-row-actions">
                    <button type="button" class="vs-action" title="Remove Remote" aria-label="Remove Remote" @click="removeRemote(r.name)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-trash" aria-hidden="true"></i></button>
                  </span>
                </div>
              </template>
            </div>

            <div class="scm-group">
              <div class="scm-group-head scm-section-head" @click="toggleLog">
                <span class="scm-group-caret" aria-hidden="true"><span class="ico-emoji">{{ logOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="logOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
                <span class="scm-group-title">GRAPH</span>
                <span class="scm-group-count">{{ commits.length }}</span>
              </div>
              <template v-if="logOpen">
                <div v-if="!commits.length" class="search-empty-hint">No commits yet.</div>
                <div v-for="(c, ci) in commits" :key="c.hash" class="scm-commit-item" :title="c.hash + ' — ' + c.author + ' · ' + c.date">
                  <span class="scm-graph-dot" :class="{ head: ci === 0 }" aria-hidden="true"></span>
                  <span class="scm-commit-subject">{{ c.subject }}</span>
                  <span class="scm-commit-meta">{{ c.author }}</span>
                  <span class="scm-commit-hash">{{ c.hash }}</span>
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
