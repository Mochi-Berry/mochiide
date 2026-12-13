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
      const logOpen = ref(localStorage.getItem("mbbide_scm_graph_open") !== "0");
      const incoming = ref([]);
      const moreMenuOpen = ref(false);
      const commitMenuOpen = ref(false);
      const stashes = ref([]);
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

      // Source Control Graph: local history + incoming (upstream only) / outgoing (not pushed)
      async function loadLog(limit = 30) {
        try {
          const data = await apiClient.getScmGraph(limit);
          commits.value = Array.isArray(data.commits) ? data.commits : [];
          incoming.value = Array.isArray(data.incoming) ? data.incoming : [];
        } catch {
          try {
            const data = await apiClient.getScmLog(limit);
            commits.value = Array.isArray(data.commits) ? data.commits : [];
          } catch { commits.value = []; }
          incoming.value = [];
        }
      }
      const refLabel = (r) => String(r || "").replace(/^HEAD -> /, "").replace(/^tag: /, "🏷 ");
      const refClass = (r) => /^HEAD -> /.test(r) ? "ref-head" : /^tag: /.test(r) ? "ref-tag" : /\//.test(r) ? "ref-remote" : "ref-local";

      /* VS Code's primary button: Commit when there is something to commit, else Publish Branch
         (no upstream yet) or Sync Changes n↓ m↑ */
      const primaryAction = computed(() => {
        const any = stagedChanges.value.length + totalChanges.value;
        if (any > 0) return "commit";
        if (!upstream.value && remotes.value.length) return "publish";
        if (upstream.value && (ahead.value || behind.value)) return "sync";
        return "commit";
      });
      async function runPrimary() {
        commitMenuOpen.value = false;
        if (primaryAction.value === "publish") return syncRepo("push");
        if (primaryAction.value === "sync") return syncChanges();
        return commitChanges(stagedChanges.value.length === 0);
      }
      async function syncChanges() {
        await syncRepo("pull");
        if (!/fail|error/i.test(feedback.value)) await syncRepo("push");
      }
      async function commitThen(mode) {
        commitMenuOpen.value = false;
        moreMenuOpen.value = false;
        const all = stagedChanges.value.length === 0;
        if (mode === "amend") return commitChanges(all, { amend: true });
        if (mode === "staged") return commitChanges(false);
        if (mode === "all") return commitChanges(true);
        const ok = await commitChanges(all);
        if (!ok) return;
        if (mode === "push") await syncRepo("push");
        if (mode === "sync") await syncChanges();
      }
      function toggleGraph() {
        logOpen.value = !logOpen.value;
        try { localStorage.setItem("mbbide_scm_graph_open", logOpen.value ? "1" : "0"); } catch (_e) { /* private mode */ }
        if (logOpen.value) loadLog();
      }
      function menuDo(fn) {
        moreMenuOpen.value = false;
        commitMenuOpen.value = false;
        return fn();
      }
      async function loadStashes() {
        try {
          const res = await apiClient.stashScm("list");
          stashes.value = (res && res.stashes) || [];
        } catch { stashes.value = []; }
      }
      async function stashAction(action, index = 0) {
        moreMenuOpen.value = false;
        loading.value = true;
        feedback.value = "";
        try {
          const message = action === "push" ? commitMessage.value.trim() : "";
          const res = await apiClient.stashScm(action, { index, message });
          feedback.value = res && res.ok === false ? (res.error || "git stash failed") : ((res && res.output) || "Stash " + action + " done.");
          if (action !== "push") window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { freshOpen: false } }));
          await refreshStatus();
          await loadStashes();
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "git stash failed");
        } finally {
          loading.value = false;
        }
      }
      // the ··· menu is fixed to the viewport: the side bar would clip it
      const moreMenuStyle = ref({});
      function toggleMoreMenu(e) {
        commitMenuOpen.value = false;
        moreMenuOpen.value = !moreMenuOpen.value;
        if (!moreMenuOpen.value) return;
        loadStashes();
        const r = e.currentTarget.getBoundingClientRect();
        const width = Math.min(260, window.innerWidth - 16);
        const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
        moreMenuStyle.value = { position: "fixed", left: left + "px", top: r.bottom + 4 + "px", right: "auto", width: width + "px", maxHeight: Math.max(160, window.innerHeight - r.bottom - 12) + "px" };
      }
      function onDocDown(e) {
        const t = e.target;
        if (t && t.closest && t.closest(".scm-pop-wrap")) return;
        moreMenuOpen.value = false;
        commitMenuOpen.value = false;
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

      async function commitChanges(all = false, { amend = false } = {}) {
        if (!commitMessage.value.trim()) {
          feedback.value = "Enter a commit message first.";
          return false;
        }
        loading.value = true;
        feedback.value = "";
        try {
          const res = await apiClient.commitScmChanges(commitMessage.value.trim(), all, amend);
          if (res && res.ok === false) { feedback.value = res.error || res.output || "Commit failed."; return false; }
          commitMessage.value = "";
          feedback.value = res.output || "Changes committed!";
          closeDiff();
          await refreshStatus();
          await loadLog();
          return true;
        } catch (err) {
          feedback.value = String(err && err.message ? err.message : "Commit failed.");
          return false;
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

      const refreshAll = async () => { await refreshStatus(); if (logOpen.value) await loadLog(); };
      onMounted(() => {
        refreshAll();
        loadStashes();
        window.addEventListener("mbbide:scm-refresh", refreshAll);
        document.addEventListener("pointerdown", onDocDown, true);
      });

      onBeforeUnmount(() => {
        window.removeEventListener("mbbide:scm-refresh", refreshAll);
        document.removeEventListener("pointerdown", onDocDown, true);
      });

      return {
        moreMenuStyle,
        toggleMoreMenu,
        incoming,
        moreMenuOpen,
        commitMenuOpen,
        stashes,
        refLabel,
        refClass,
        primaryAction,
        runPrimary,
        syncChanges,
        commitThen,
        toggleGraph,
        menuDo,
        stashAction,
        loadStashes,
        refreshAll,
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
            <button type="button" class="mini-icon-btn vs-action" title="Refresh" aria-label="Refresh" @click="refreshAll"><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
            <div class="scm-pop-wrap">
              <button type="button" class="mini-icon-btn vs-action" :class="{ active: moreMenuOpen }" title="More Actions..." aria-label="More Actions..." aria-haspopup="menu" @click="toggleMoreMenu($event)"><span class="ico-emoji" aria-hidden="true">⋯</span><i class="ico-code codicon codicon-ellipsis" aria-hidden="true"></i></button>
              <div v-if="moreMenuOpen" class="scm-menu pastel-popup-menu" :style="moreMenuStyle" role="menu">
                <template v-if="initialized">
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => syncRepo('pull'))"><span class="ico-emoji" aria-hidden="true">↓</span><i class="ico-code codicon codicon-arrow-down" aria-hidden="true"></i><span>Pull</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => syncRepo('push'))"><span class="ico-emoji" aria-hidden="true">↑</span><i class="ico-code codicon codicon-arrow-up" aria-hidden="true"></i><span>Push</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(syncChanges)"><span class="ico-emoji" aria-hidden="true">⟳</span><i class="ico-code codicon codicon-sync" aria-hidden="true"></i><span>Sync</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => syncRepo('fetch'))"><span class="ico-emoji" aria-hidden="true">⇓</span><i class="ico-code codicon codicon-repo-fetch" aria-hidden="true"></i><span>Fetch</span></button>
                  <div class="scm-menu-sep"></div>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => { branchMenuOpen = true; })"><span class="ico-emoji" aria-hidden="true">🌿</span><i class="ico-code codicon codicon-git-branch" aria-hidden="true"></i><span>Checkout to...</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => { branchMenuOpen = true; })"><span class="ico-emoji" aria-hidden="true">＋</span><i class="ico-code codicon codicon-git-branch-create" aria-hidden="true"></i><span>Create Branch...</span></button>
                  <div class="scm-menu-sep"></div>
                  <div class="scm-menu-label">Commit</div>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!stagedChanges.length || !commitMessage.trim()" @click="commitThen('staged')"><span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check" aria-hidden="true"></i><span>Commit Staged</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!commitMessage.trim()" @click="commitThen('all')"><span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check-all" aria-hidden="true"></i><span>Commit All</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!commitMessage.trim() || !commits.length" @click="commitThen('amend')"><span class="ico-emoji" aria-hidden="true">✎</span><i class="ico-code codicon codicon-edit" aria-hidden="true"></i><span>Commit (Amend)</span></button>
                  <div class="scm-menu-sep"></div>
                  <div class="scm-menu-label">Stash</div>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!(stagedChanges.length + totalChanges)" @click="stashAction('push')"><span class="ico-emoji" aria-hidden="true">📥</span><i class="ico-code codicon codicon-archive" aria-hidden="true"></i><span>Stash (Include Untracked)</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!stashes.length" @click="stashAction('pop', 0)"><span class="ico-emoji" aria-hidden="true">📤</span><i class="ico-code codicon codicon-inbox" aria-hidden="true"></i><span>Pop Latest Stash</span></button>
                  <button v-for="(st, si) in stashes.slice(0, 5)" :key="st.name" type="button" class="scm-menu-item scm-menu-sub" role="menuitem" :title="st.subject + ' · ' + st.date" @click="stashAction('apply', si)"><span class="ico-emoji" aria-hidden="true">•</span><i class="ico-code codicon codicon-git-stash-apply" aria-hidden="true"></i><span>Apply {{ st.name }} — {{ st.subject }}</span></button>
                  <div class="scm-menu-sep"></div>
                  <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => { remotesOpen = !remotesOpen; })"><span class="ico-emoji" aria-hidden="true">☁️</span><i class="ico-code codicon codicon-remote" aria-hidden="true"></i><span>Remote</span><span class="scm-menu-hint">{{ remotes.length }}</span></button>
                </template>
                <button type="button" class="scm-menu-item" role="menuitem" @click="menuDo(() => $emit('open-modal', 'gitClone'))"><span class="ico-emoji" aria-hidden="true">⇄</span><i class="ico-code codicon codicon-repo-clone" aria-hidden="true"></i><span>Clone</span></button>
              </div>
            </div>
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
              <div v-if="branchMenuOpen" class="scm-branch-menu">
                <div class="scm-branch-menu-head"><span>Checkout to... (current: {{ branch }})</span><button type="button" class="vs-action" title="Close" aria-label="Close" @click="branchMenuOpen = false"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-close" aria-hidden="true"></i></button></div>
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

              <div class="scm-commit-split scm-pop-wrap">
                <button
                  type="button"
                  class="scm-commit-btn scm-primary-btn"
                  :disabled="loading || (primaryAction === 'commit' && !canCommit)"
                  :title="primaryAction === 'publish' ? 'Publish Branch' : primaryAction === 'sync' ? 'Sync Changes' : 'Commit'"
                  @click="runPrimary"
                >
                  <template v-if="primaryAction === 'publish'"><span class="ico-emoji" aria-hidden="true">☁</span><i class="ico-code codicon codicon-cloud-upload" aria-hidden="true"></i><span class="ico-label">Publish Branch</span></template>
                  <template v-else-if="primaryAction === 'sync'"><span class="ico-emoji" aria-hidden="true">⟳</span><i class="ico-code codicon codicon-sync" aria-hidden="true"></i><span class="ico-label">Sync Changes</span><span class="scm-sync-count"><template v-if="behind"> {{ behind }}↓</template><template v-if="ahead"> {{ ahead }}↑</template></span></template>
                  <template v-else><span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check" aria-hidden="true"></i><span class="ico-label">Commit</span></template>
                </button>
                <button type="button" class="scm-primary-btn scm-commit-drop" :class="{ open: commitMenuOpen }" title="More Commit Actions" aria-label="More Commit Actions" aria-haspopup="menu" :disabled="loading" @click="commitMenuOpen = !commitMenuOpen; moreMenuOpen = false"><span class="ico-emoji" aria-hidden="true">▾</span><i class="ico-code codicon codicon-chevron-down" aria-hidden="true"></i></button>
                <div v-if="commitMenuOpen" class="scm-menu scm-commit-menu pastel-popup-menu" role="menu">
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!canCommit" @click="commitThen('commit')"><span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-check" aria-hidden="true"></i><span>Commit</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!commitMessage.trim() || !commits.length" @click="commitThen('amend')"><span class="ico-emoji" aria-hidden="true">✎</span><i class="ico-code codicon codicon-edit" aria-hidden="true"></i><span>Commit (Amend)</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!canCommit" @click="commitThen('push')"><span class="ico-emoji" aria-hidden="true">↑</span><i class="ico-code codicon codicon-arrow-up" aria-hidden="true"></i><span>Commit &amp; Push</span></button>
                  <button type="button" class="scm-menu-item" role="menuitem" :disabled="!canCommit" @click="commitThen('sync')"><span class="ico-emoji" aria-hidden="true">⟳</span><i class="ico-code codicon codicon-sync" aria-hidden="true"></i><span>Commit &amp; Sync</span></button>
                </div>
              </div>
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

            <div v-if="remotesOpen" class="scm-group">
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
              <div class="scm-group-head scm-section-head" @click="toggleGraph">
                <span class="scm-group-caret" aria-hidden="true"><span class="ico-emoji">{{ logOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="logOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
                <span class="scm-group-title">GRAPH</span>
                <span class="scm-row-actions" @click.stop>
                  <button type="button" class="vs-action" title="Fetch" aria-label="Fetch" @click="syncRepo('fetch')"><span class="ico-emoji" aria-hidden="true">⇓</span><i class="ico-code codicon codicon-repo-fetch" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Pull" aria-label="Pull" @click="syncRepo('pull')"><span class="ico-emoji" aria-hidden="true">↓</span><i class="ico-code codicon codicon-repo-pull" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Push" aria-label="Push" @click="syncRepo('push')"><span class="ico-emoji" aria-hidden="true">↑</span><i class="ico-code codicon codicon-repo-push" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Refresh" aria-label="Refresh" @click="loadLog()"><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
                </span>
                <span class="scm-group-count">{{ commits.length }}</span>
              </div>
              <template v-if="logOpen">
                <div v-if="!commits.length" class="search-empty-hint">No commits yet.</div>
                <div v-if="incoming.length" class="scm-graph-sep"><span class="ico-emoji" aria-hidden="true">↓</span><i class="ico-code codicon codicon-cloud-download" aria-hidden="true"></i><span>Incoming Changes</span><span class="scm-group-count">{{ incoming.length }}</span></div>
                <div v-for="c in incoming" :key="'in-' + c.hash" class="scm-commit-item incoming" :title="c.hash + ' — ' + c.author + ' · ' + c.date">
                  <span class="scm-graph-dot incoming" aria-hidden="true"></span>
                  <span class="scm-commit-subject">{{ c.subject }}</span>
                  <span v-for="r in c.refs" :key="r" class="scm-ref" :class="refClass(r)">{{ refLabel(r) }}</span>
                  <span class="scm-commit-meta">{{ c.author }}</span>
                </div>
                <div v-if="incoming.length && commits.length" class="scm-graph-sep"><span class="ico-emoji" aria-hidden="true">●</span><i class="ico-code codicon codicon-git-commit" aria-hidden="true"></i><span>Local</span></div>
                <div v-for="(c, ci) in commits" :key="c.hash" class="scm-commit-item" :class="{ outgoing: c.outgoing }" :title="c.hash + ' — ' + c.author + ' · ' + c.date + (c.outgoing ? ' · not pushed yet' : '')">
                  <span class="scm-graph-dot" :class="{ head: ci === 0, outgoing: c.outgoing, merge: c.merge }" aria-hidden="true"></span>
                  <span class="scm-commit-subject">{{ c.subject }}</span>
                  <span v-if="c.outgoing" class="scm-ref ref-out" title="Outgoing: not pushed yet">↑</span>
                  <span v-for="r in (c.refs || [])" :key="r" class="scm-ref" :class="refClass(r)">{{ refLabel(r) }}</span>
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
