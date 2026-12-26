window.__MBB.define("services/apiClient", (_require, exports) => {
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
      const err = new Error(data.error || data.stderr || `Request failed (${response.status})`);
      err.status = response.status;
      err.code = data.code || "";
      err.data = data;
      throw err;
    }
    return data;
  }

  exports.apiClient = {
    getEngineStatus() {
      return request("/api/engine/status");
    },

    runMochiCode(payload) {
      return request("/api/engine/run", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    execTerminalCommand(payload) {
      return request("/api/terminal/exec", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    getTerminalProfiles(force = false) {
      return request(`/api/terminal/profiles${force ? "?force=1" : ""}`);
    },

    startMbjsRepl(payload = {}) {
      return request("/api/terminal/mbjs/start", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    sendMbjsRepl(payload) {
      return request("/api/terminal/mbjs/send", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    pollMbjsRepl(sessionId, waitMs = 120) {
      return request("/api/terminal/mbjs/poll", {
        method: "POST",
        body: JSON.stringify({ sessionId, waitMs })
      });
    },

    attachMbjsRepl(sessionId) {
      return request("/api/terminal/mbjs/attach", {
        method: "POST",
        body: JSON.stringify({ sessionId })
      });
    },

    resizeMbjsRepl(sessionId, cols, rows) {
      return request("/api/terminal/mbjs/resize", {
        method: "POST",
        body: JSON.stringify({ sessionId, cols, rows })
      });
    },

    stopMbjsRepl(sessionId) {
      return request("/api/terminal/mbjs/stop", {
        method: "POST",
        body: JSON.stringify({ sessionId })
      });
    },

    triggerBrowserZoom(action) {
      return request("/api/browser/zoom", {
        method: "POST",
        body: JSON.stringify({ action })
      });
    },

    getWorkspace() {
      return request("/api/workspace");
    },

    /** Cheap tree fingerprint for live-reload polling (see /api/workspace/fingerprint). */
    getWorkspaceFingerprint() {
      return request("/api/workspace/fingerprint");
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

    createWorkspaceFolder(folderPath) {
      return request("/api/workspace/folders", {
        method: "POST",
        body: JSON.stringify({ path: folderPath })
      });
    },

    dropFilesToWorkspace(payload) {
      return request("/api/workspace/drop-files", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    moveWorkspacePath(from, toFolder) {
      return request("/api/workspace/paths/move", {
        method: "PUT",
        body: JSON.stringify({ from, toFolder })
      });
    },

    renameWorkspaceFile(key, newPath) {
      return request("/api/workspace/files/rename", {
        method: "PUT",
        body: JSON.stringify({ key, newPath })
      });
    },

    deleteWorkspaceFile(key) {
      return request(`/api/workspace/files/${encodeURIComponent(key)}`, {
        method: "DELETE"
      });
    },

    deleteWorkspacePath(path) {
      return request("/api/workspace/delete-path", {
        method: "POST",
        body: JSON.stringify({ path })
      });
    },

    getMochiSetupInfo() {
      return request("/api/mochisetup/info");
    },

    runMochiSetup(payload = {}) {
      return request("/api/mochisetup/run", { method: "POST", body: JSON.stringify(payload) });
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

    browseDiskFolders(folderPath = "") {
      return request(`/api/workspace/browse-folders?path=${encodeURIComponent(folderPath)}`);
    },

    openWorkspaceFolder(folderPath, password = "") {
      return request("/api/workspace/open-folder", {
        method: "POST",
        body: JSON.stringify(password ? { folderPath, password } : { folderPath })
      });
    },

    loadWorkspaceProject(projectName, password = "") {
      return request("/api/workspace/project/load", {
        method: "POST",
        body: JSON.stringify(password ? { projectName, password } : { projectName })
      });
    },

    /* Workspace Manager (server: projectSandbox.js) */
    manageProjects() {
      return request("/api/workspace/projects/manage");
    },
    setProjectPassword(name, password, oldPassword = "") {
      return request("/api/workspace/projects/password", { method: "POST", body: JSON.stringify({ name, password, oldPassword }) });
    },
    deleteProject(name, { deleteFiles = false, password = "" } = {}) {
      return request("/api/workspace/projects/delete", { method: "POST", body: JSON.stringify({ name, deleteFiles, password }) });
    },

    closeWorkspaceProject() {
      return request("/api/workspace/project/close", {
        method: "POST"
      });
    },

    cloneGitRepository(payload) {
      return request("/api/workspace/clone", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    recordRecentActivity(payload) {
      return request("/api/workspace/recent", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    getScmStatus() {
      return request("/api/scm/status");
    },

    initScmRepo() {
      return request("/api/scm/init", {
        method: "POST",
        body: JSON.stringify({})
      });
    },

    commitScmChanges(message, all = false, amend = false) {
      return request("/api/scm/commit", {
        method: "POST",
        body: JSON.stringify({ message, all, amend })
      });
    },

    stageScmPaths(paths) {
      return request("/api/scm/stage", {
        method: "POST",
        body: JSON.stringify({ paths })
      });
    },

    unstageScmPaths(paths) {
      return request("/api/scm/unstage", {
        method: "POST",
        body: JSON.stringify({ paths })
      });
    },

    discardScmPaths(paths) {
      return request("/api/scm/discard", {
        method: "POST",
        body: JSON.stringify({ paths })
      });
    },

    getScmDiff({ staged = false, path = "" } = {}) {
      const params = new URLSearchParams();
      if (staged) params.set("staged", "1");
      if (path) params.set("path", path);
      return request(`/api/scm/diff?${params.toString()}`);
    },

    getScmLog(limit = 20) {
      return request(`/api/scm/log?limit=${limit}`);
    },

    /* Source Control Graph: commits with refs + incoming / outgoing against the upstream */
    getScmGraph(limit = 30) {
      return request(`/api/scm/graph?limit=${limit}`);
    },

    /* MochiBrowser: the server fetches the page (no CORS, no frame refusal) */
    browserFetch(url, lang = "") {
      return request(`/api/browser/fetch?url=${encodeURIComponent(url)}&lang=${encodeURIComponent(lang)}`);
    },

    stashScm(action, { index = 0, message = "" } = {}) {
      return request("/api/scm/stash", { method: "POST", body: JSON.stringify({ action, index, message }) });
    },

    /* Timeline: one file's Git history, and one commit's change to it */
    getScmFileLog(path, limit = 50) {
      return request(`/api/scm/file-log?${new URLSearchParams({ path, limit: String(limit) })}`);
    },

    getScmCommitDiff(path, hash) {
      return request(`/api/scm/commit-diff?${new URLSearchParams({ path, hash })}`);
    },

    /* Explorer copy/paste (binary-safe, folders too) and inline rename */
    copyWorkspacePath(from, toFolder) {
      return request("/api/workspace/paths/copy", { method: "PUT", body: JSON.stringify({ from, toFolder }) });
    },

    renameWorkspacePath(from, newName) {
      return request("/api/workspace/paths/rename", { method: "PUT", body: JSON.stringify({ from, newName }) });
    },

    scmBranchAction(action, name, opts = {}) {
      return request("/api/scm/branch", {
        method: "POST",
        body: JSON.stringify({ action, name, ...opts })
      });
    },

    manageScmRemote(payload) {
      return request("/api/scm/remote", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    syncScmRepo(payload) {
      return request("/api/scm/sync", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    checkoutScmBranch(payload) {
      return request("/api/scm/checkout", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    getRemoteRepos() {
      return request("/api/remote/repos");
    },

    getRemoteInfo() {
      return request("/api/remote/info");
    },

    addRemoteSshHost(payload) {
      return request("/api/remote/ssh", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    getExtensions() {
      return request("/api/extensions");
    },

    searchMarketplace(query = "", limit = 12) {
      return request(`/api/extensions/marketplace?q=${encodeURIComponent(query)}&limit=${limit}`);
    },

    getExtensionVersions(namespace, name) {
      return request(
        `/api/extensions/versions?namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`
      );
    },

    getExtensionDetails({ id = "", namespace = "", name = "" }) {
      return request(
        `/api/extensions/details?id=${encodeURIComponent(id)}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`
      );
    },

    uploadExtensionArchive(payload) {
      return request("/api/extensions/upload", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    installExtensionArchive(payload) {
      return request("/api/extensions/install-vsix", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    toggleExtensionState(payload) {
      return request("/api/extensions/toggle", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    activateExtension(id) {
      return request("/api/extensions/activate", {
        method: "POST",
        body: JSON.stringify({ id })
      });
    },

    restartExtension(id) {
      return request("/api/extensions/restart", {
        method: "POST",
        body: JSON.stringify({ id })
      });
    },

    runExtensionCommand(id, commandId) {
      return request("/api/extensions/command", {
        method: "POST",
        body: JSON.stringify({ id, commandId })
      });
    },

    uninstallExtension(id) {
      return request(`/api/extensions/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
    },

    getThemes() {
      return request("/api/themes");
    },

    /** one theme with all its colors (the list only has summaries) */
    getTheme(id) {
      return request(`/api/themes/full?id=${encodeURIComponent(id)}`);
    },

    listDiskMediaFiles() {
      return request("/api/media/list");
    },

    readMediaFile(relPath) {
      return request(`/api/media/read?path=${encodeURIComponent(relPath)}`);
    },

    searchDiskFiles(query = "", scope = "all", limit = 140) {
      return request(
        `/api/workspace/search-files?q=${encodeURIComponent(query)}&scope=${encodeURIComponent(scope)}&limit=${limit}`
      );
    },

    readDiskWorkspaceFile(relPath) {
      return request(`/api/workspace/read-disk-file?path=${encodeURIComponent(relPath)}`);
    },

    uploadThemeZip(payload) {
      return request("/api/themes/upload", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    exportThemeZip(extId = "") {
      return request(`/api/themes/export?id=${encodeURIComponent(extId)}`);
    },

    deleteCustomTheme(dirName) {
      return request(`/api/themes/${encodeURIComponent(dirName)}`, {
        method: "DELETE"
      });
    },

    /* ---- HRVM / Rspack ---- */
    getRspackStatus(projectDir = "") {
      return request(`/api/build/rspack/status?projectDir=${encodeURIComponent(projectDir)}`);
    },

    runRspackBuild(payload) {
      return request("/api/build/rspack/run", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    serveRspack(payload) {
      return request("/api/build/rspack/serve", {
        method: "POST",
        body: JSON.stringify(payload)
      });
    },

    /* ---- Hotspot Remote Workspace ---- */
    getHotspotStatus() {
      return request("/api/hotspot/status");
    },

    getHotspotDevices() {
      return request("/api/hotspot/devices");
    },

    enableHotspot(basePort) {
      return request("/api/hotspot/enable", {
        method: "POST",
        body: JSON.stringify(basePort ? { basePort } : {})
      });
    },

    disableHotspot() {
      return request("/api/hotspot/disable", { method: "POST", body: JSON.stringify({}) });
    },

    ownerStatus() {
      return request("/api/hotspot/owner/status");
    },

    ownerHeartbeat() {
      return request("/api/hotspot/owner/heartbeat", { method: "POST", body: JSON.stringify({}) });
    },

    ownerTakeover(token) {
      return request("/api/hotspot/owner/takeover", {
        method: "POST",
        body: JSON.stringify({ token: String(token || "") })
      });
    },

    prepareHotspotDevice(label = "") {
      return request("/api/hotspot/devices", {
        method: "POST",
        body: JSON.stringify({ label })
      });
    },

    getHotspotMe() {
      return request("/api/hotspot/me");
    },

    /* ---- Preferences backup / restore (hybrid file + URL) ---- */
    getPreferenceMeta() {
      return request("/api/preferences/meta");
    },

    exportPreferences(payload) {
      return request("/api/preferences/export", {
        method: "POST",
        body: JSON.stringify(payload || {})
      });
    },

    importPreferences(payload) {
      return request("/api/preferences/import", {
        method: "POST",
        body: JSON.stringify(payload || {})
      });
    },

    importPreferencesFromUrl(url, opts = {}) {
      return request("/api/preferences/import-url", {
        method: "POST",
        body: JSON.stringify({ url, ...opts })
      });
    },

    listPreferenceSnapshots() {
      return request("/api/preferences/snapshots");
    },

    savePreferenceSnapshot(payload) {
      return request("/api/preferences/snapshots", {
        method: "POST",
        body: JSON.stringify(payload || {})
      });
    },

    readPreferenceSnapshot(name) {
      return request(`/api/preferences/snapshots/${encodeURIComponent(name)}`);
    },

    deletePreferenceSnapshot(name) {
      return request(`/api/preferences/snapshots/${encodeURIComponent(name)}`, {
        method: "DELETE"
      });
    }
  };
});
