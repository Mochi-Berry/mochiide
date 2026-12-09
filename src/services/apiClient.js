async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || data.stderr || `Request failed (${response.status})`);
  }
  return data;
}

export const apiClient = {
  getEngineStatus() {
    return request("/api/engine/status");
  },

  runMochiCode(payload) {
    return request("/api/engine/run", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },

  getWorkspace() {
    return request("/api/workspace");
  },

  saveFileContent(key, content) {
    return request("/api/workspace/files", {
      method: "PUT",
      body: JSON.stringify({ key, content })
    });
  },

  createWorkspaceFile(filePath) {
    return request("/api/workspace/files", {
      method: "POST",
      body: JSON.stringify({ path: filePath })
    });
  },

  applyWorkspaceSetup(setup) {
    return request("/api/workspace/setup", {
      method: "POST",
      body: JSON.stringify(setup)
    });
  },

  createWorkspaceProject(projectConfig) {
    return request("/api/workspace/project", {
      method: "POST",
      body: JSON.stringify(projectConfig)
    });
  },

  loadWorkspaceProject(projectName) {
    return request("/api/workspace/project/load", {
      method: "POST",
      body: JSON.stringify({ projectName })
    });
  },

  createWorkspaceFolder(folderPath) {
    return request("/api/workspace/folders", {
      method: "POST",
      body: JSON.stringify({ path: folderPath })
    });
  },

  renameWorkspacePath(key, newPath) {
    return request("/api/workspace/files/rename", {
      method: "PUT",
      body: JSON.stringify({ key, newPath })
    });
  },

  deleteWorkspacePath(key) {
    return request(`/api/workspace/file?key=${encodeURIComponent(key)}`, {
      method: "DELETE"
    });
  },

  browseFolders(folderPath = "") {
    const suffix = folderPath ? `?path=${encodeURIComponent(folderPath)}` : "";
    return request(`/api/workspace/browse-folders${suffix}`);
  },

  openWorkspaceFolder(folderPath) {
    return request("/api/workspace/open-folder", {
      method: "POST",
      body: JSON.stringify({ folderPath })
    });
  },

  readDiskFile(filePath) {
    return request(`/api/workspace/read-disk-file?path=${encodeURIComponent(filePath)}`);
  },

  gitStatus(root) {
    const suffix = root ? `?root=${encodeURIComponent(root)}` : "";
    return request(`/api/git/status${suffix}`);
  },

  gitAvailability() {
    return request("/api/git/availability");
  },

  gitInit(root) {
    return request("/api/git/init", { method: "POST", body: JSON.stringify({ root }) });
  },

  gitStage(paths, root) {
    return request("/api/git/stage", {
      method: "POST",
      body: JSON.stringify({ paths, root })
    });
  },

  gitUnstage(paths, root) {
    return request("/api/git/unstage", {
      method: "POST",
      body: JSON.stringify({ paths, root })
    });
  },

  gitDiscard(paths, root) {
    return request("/api/git/discard", {
      method: "POST",
      body: JSON.stringify({ paths, root })
    });
  },

  gitCommit(message, { all = false, root = "" } = {}) {
    return request("/api/git/commit", {
      method: "POST",
      body: JSON.stringify({ message, all, root })
    });
  },

  gitDiff({ staged = false, path = "", root = "" } = {}) {
    const params = new URLSearchParams();
    if (staged) params.set("staged", "1");
    if (path) params.set("path", path);
    if (root) params.set("root", root);
    return request(`/api/git/diff?${params.toString()}`);
  },

  gitBranches({ remote = false, root = "" } = {}) {
    const params = new URLSearchParams();
    if (remote) params.set("remote", "1");
    if (root) params.set("root", root);
    return request(`/api/git/branches?${params.toString()}`);
  },

  gitBranchAction(action, name, { force = false, checkout = true, root = "" } = {}) {
    return request("/api/git/branch", {
      method: "POST",
      body: JSON.stringify({ action, name, force, checkout, root })
    });
  },

  gitRemotes(root) {
    const suffix = root ? `?root=${encodeURIComponent(root)}` : "";
    return request(`/api/git/remotes${suffix}`);
  },

  gitRemoteAction(action, name, url, root) {
    return request("/api/git/remote", {
      method: "POST",
      body: JSON.stringify({ action, name, url, root })
    });
  },

  gitFetch(remote = "origin", root) {
    return request("/api/git/fetch", {
      method: "POST",
      body: JSON.stringify({ remote, root })
    });
  },

  gitPull({ remote = "", branch = "", root = "" } = {}) {
    return request("/api/git/pull", {
      method: "POST",
      body: JSON.stringify({ remote, branch, root })
    });
  },

  gitPush({ remote = "", branch = "", setUpstream = false, root = "" } = {}) {
    return request("/api/git/push", {
      method: "POST",
      body: JSON.stringify({ remote, branch, setUpstream, root })
    });
  },

  gitLog(limit = 20, root = "") {
    const params = new URLSearchParams();
    if (limit) params.set("limit", String(limit));
    if (root) params.set("root", root);
    return request(`/api/git/log?${params.toString()}`);
  },

  remoteClone({ url, targetDir = "", open = true }) {
    return request("/api/remote/clone", {
      method: "POST",
      body: JSON.stringify({ url, targetDir, open })
    });
  },

  remoteList() {
    return request("/api/remote/list");
  },

  remoteRecent() {
    return request("/api/remote/recent");
  }
};
