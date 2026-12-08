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
  }
};
