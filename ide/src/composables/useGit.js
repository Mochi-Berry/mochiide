import { computed, ref, watch } from "vue";
import { apiClient } from "@/services/apiClient";

export function useGit(rootRef) {
  const isRepo = ref(false);
  const root = ref("");
  const branch = ref("");
  const upstream = ref("");
  const ahead = ref(0);
  const behind = ref(0);
  const changes = ref([]);
  const remotes = ref([]);
  const branches = ref([]);
  const commits = ref([]);
  const busy = ref(false);
  const error = ref("");
  const message = ref("");
  const lastAction = ref("");

  const diff = ref("");
  const diffPath = ref("");
  const diffStaged = ref(false);

  const clean = computed(() => changes.value.length === 0);
  const stagedChanges = computed(() => changes.value.filter((c) => c.staged && !c.untracked));
  const unstagedChanges = computed(() => changes.value.filter((c) => !c.staged && !c.untracked));
  const untrackedChanges = computed(() => changes.value.filter((c) => c.untracked));

  const statusMap = computed(() => {
    const map = {};
    const ws = rootRef?.value || root.value;
    const repo = root.value;
    let prefix = "";
    if (ws && repo && (ws === repo || ws.startsWith(repo + "/"))) {
      prefix = ws.slice(repo.length).replace(/^\/+/, "");
    }
    for (const change of changes.value) {
      let key = change.path;
      if (prefix && key.startsWith(prefix + "/")) {
        key = key.slice(prefix.length + 1);
      }
      let letter = "M";
      if (change.untracked) letter = "U";
      else if (change.status === "added") letter = "A";
      else if (change.status === "deleted") letter = "D";
      else if (change.status === "renamed") letter = "R";
      else if (change.status === "conflicted") letter = "C";
      map[key] = letter;
    }
    return map;
  });

  async function refresh() {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) {
      resetState();
      return { ok: true, isRepo: false };
    }
    busy.value = true;
    error.value = "";
    try {
      const data = await apiClient.gitStatus(currentRoot);
      isRepo.value = Boolean(data.isRepo);
      root.value = data.root || currentRoot;
      branch.value = data.branch || "";
      upstream.value = data.upstream || "";
      ahead.value = Number(data.ahead) || 0;
      behind.value = Number(data.behind) || 0;
      changes.value = data.changes || [];
      return { ok: true, ...data };
    } catch (err) {
      error.value = String(err && err.message ? err.message : err);
      resetState();
      return { ok: false, error: error.value };
    } finally {
      busy.value = false;
    }
  }

  function resetState() {
    isRepo.value = false;
    root.value = "";
    branch.value = "";
    upstream.value = "";
    ahead.value = 0;
    behind.value = 0;
    changes.value = [];
    diff.value = "";
  }

  async function loadRemotes() {
    if (!(rootRef?.value || root.value)) return;
    try {
      const data = await apiClient.gitRemotes(rootRef.value || root.value);
      remotes.value = data.remotes || [];
    } catch {
      remotes.value = [];
    }
  }

  async function loadBranches() {
    if (!(rootRef?.value || root.value)) return;
    try {
      const data = await apiClient.gitBranches({ root: rootRef.value || root.value });
      branches.value = data.branches || [];
    } catch {
      branches.value = [];
    }
  }

  async function loadLog(limit = 20) {
    if (!(rootRef?.value || root.value)) return;
    try {
      const data = await apiClient.gitLog(limit, rootRef.value || root.value);
      commits.value = data.commits || [];
    } catch {
      commits.value = [];
    }
  }

  async function loadDiff({ path = "", staged = false } = {}) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return;
    busy.value = true;
    error.value = "";
    try {
      const data = await apiClient.gitDiff({ path, staged, root: currentRoot });
      diff.value = data.diff || "";
      diffPath.value = path;
      diffStaged.value = staged;
      return data;
    } catch (err) {
      error.value = String(err && err.message ? err.message : err);
      diff.value = "";
      return { ok: false, error: error.value };
    } finally {
      busy.value = false;
    }
  }

  async function stage(paths) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitStage(paths, currentRoot);
    if (!result.ok) {
      error.value = result.error || "Stage failed.";
      return result;
    }
    await refresh();
    return { ok: true };
  }

  async function unstage(paths) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitUnstage(paths, currentRoot);
    if (!result.ok) {
      error.value = result.error || "Unstage failed.";
      return result;
    }
    await refresh();
    return { ok: true };
  }

  async function discard(paths) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitDiscard(paths, currentRoot);
    if (!result.ok) {
      error.value = result.error || "Discard failed.";
      return result;
    }
    await refresh();
    return { ok: true };
  }

  async function stageAll() {
    return stage([]);
  }

  async function unstageAll() {
    return unstage([]);
  }

  async function commit(messageText, { all = false } = {}) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitCommit(messageText, { all, root: currentRoot });
    if (!result.ok) {
      error.value = result.error || "Commit failed.";
      return result;
    }
    message.value = result.output || "";
    lastAction.value = "commit";
    await refresh();
    await loadLog();
    return { ok: true, output: result.output };
  }

  async function push(opts = {}) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitPush({ root: currentRoot, ...opts });
    if (!result.ok) {
      error.value = result.error || "Push failed.";
      return result;
    }
    message.value = result.output || "";
    lastAction.value = "push";
    await refresh();
    return { ok: true, output: result.output };
  }

  async function pull(opts = {}) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitPull({ root: currentRoot, ...opts });
    if (!result.ok) {
      error.value = result.error || "Pull failed.";
      return result;
    }
    message.value = result.output || "";
    lastAction.value = "pull";
    await refresh();
    return { ok: true, output: result.output };
  }

  async function fetch(opts = {}) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitFetch(opts.remote || "origin", currentRoot);
    if (!result.ok) {
      error.value = result.error || "Fetch failed.";
      return result;
    }
    message.value = result.output || "";
    lastAction.value = "fetch";
    await refresh();
    return { ok: true, output: result.output };
  }

  async function addRemote(name, url) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitRemoteAction("add", name, url, currentRoot);
    if (!result.ok) {
      error.value = result.error || "Add remote failed.";
      return result;
    }
    await loadRemotes();
    return { ok: true };
  }

  async function removeRemote(name) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitRemoteAction("remove", name, "", currentRoot);
    if (!result.ok) {
      error.value = result.error || "Remove remote failed.";
      return result;
    }
    await loadRemotes();
    return { ok: true };
  }

  async function init() {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "Open a folder first." };
    const result = await apiClient.gitInit(currentRoot);
    if (!result.ok) {
      error.value = result.error || "Init failed.";
      return result;
    }
    await refresh();
    return { ok: true };
  }

  async function createBranch(name) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitBranchAction("create", name, { root: currentRoot });
    if (!result.ok) {
      error.value = result.error || "Create branch failed.";
      return result;
    }
    await refresh();
    await loadBranches();
    return { ok: true };
  }

  async function checkoutBranch(name) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitBranchAction("checkout", name, { root: currentRoot });
    if (!result.ok) {
      error.value = result.error || "Checkout failed.";
      return result;
    }
    await refresh();
    await loadBranches();
    return { ok: true };
  }

  async function deleteBranch(name, force = false) {
    const currentRoot = rootRef?.value || root.value;
    if (!currentRoot) return { ok: false, error: "No repo open." };
    const result = await apiClient.gitBranchAction("delete", name, { force, root: currentRoot });
    if (!result.ok) {
      error.value = result.error || "Delete branch failed.";
      return result;
    }
    await loadBranches();
    return { ok: true };
  }

  function watchRoot() {
    if (rootRef && typeof rootRef === "object" && rootRef.__v_isRef) {
      watch(
        rootRef,
        (value) => {
          if (value) {
            refresh();
            loadRemotes();
            loadBranches();
            loadLog();
          }
        },
        { immediate: true }
      );
    }
  }

  watchRoot();

  return {
    isRepo,
    root,
    branch,
    upstream,
    ahead,
    behind,
    changes,
    stagedChanges,
    unstagedChanges,
    untrackedChanges,
    clean,
    statusMap,
    remotes,
    branches,
    commits,
    busy,
    error,
    message,
    lastAction,
    diff,
    diffPath,
    diffStaged,
    refresh,
    loadRemotes,
    loadBranches,
    loadLog,
    loadDiff,
    stage,
    unstage,
    discard,
    stageAll,
    unstageAll,
    commit,
    push,
    pull,
    fetch,
    addRemote,
    removeRemote,
    init,
    createBranch,
    checkoutBranch,
    deleteBranch
  };
}
