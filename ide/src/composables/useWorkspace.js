import { computed, reactive, ref } from "vue";
import { INITIAL_HISTORY, createStarterFiles } from "@/constants/ideDefaults";
import { apiClient } from "@/services/apiClient";
import { useMascots } from "./useMascots.js";

const initialSetup = {
  execMode: "JIT Fast",
  targetOs: "UBerryNix",
  packages: ["berry:ui", "mochi:fs"]
};

function normalizePath(value) {
  return String(value || "")
    .replace(/\\+/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

function deriveFolders(files) {
  const folders = new Set();
  for (const file of Object.values(files || {})) {
    const clean = normalizePath(file?.path);
    const idx = clean.lastIndexOf("/");
    if (idx <= 0) continue;
    const parts = clean.slice(0, idx).split("/");
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      folders.add(acc);
    }
  }
  return [...folders].sort();
}

function textFileKeys(files, limit = 6) {
  return Object.entries(files || {})
    .filter(([, file]) => !file?.isExtensionTab && !file?.mediaKind)
    .map(([key]) => key)
    .slice(0, limit);
}

const projectName = ref("mochiberry-app");
const projectSource = ref("memory://starter");
const setupState = reactive({
  execMode: initialSetup.execMode,
  targetOs: initialSetup.targetOs,
  packages: [...initialSetup.packages]
});
const files = ref(createStarterFiles("mochiberry-app", "Vue + Crystallium UI", initialSetup));
const folders = ref(deriveFolders(files.value));
const collapsedFolders = reactive({});
const openTabKeys = ref(Object.keys(files.value));
const activeFileKey = ref("main.js");
const historyItems = ref([...INITIAL_HISTORY]);
const savedProjects = ref([]);
const diskWorkspaceRoot = ref("");

const editorFontSize = ref("13.5px");
const isExplorerDrawerOpen = ref(false);
const cursorLine = ref(1);
const cursorCol = ref(1);
const isSaving = ref(false);
const lastSavedAt = ref("");

let syncTimer = null;

export function useWorkspace() {
  const { react } = useMascots();

  const activeFile = computed(() => files.value[activeFileKey.value] || null);

  const openTabs = computed(() =>
    openTabKeys.value
      .filter((key) => Boolean(files.value[key]))
      .map((key) => ({ key, ...files.value[key] }))
  );

  const breadcrumbSegments = computed(() => {
    const file = activeFile.value;
    if (!file) return [projectName.value];
    return [projectName.value, ...String(file.path || "").split("/")];
  });

  const quickOpenFiles = computed(() =>
    Object.entries(files.value)
      .filter(([, file]) => !file?.isExtensionTab && !file?.mediaKind)
      .map(([key, file]) => ({ key, path: file.path || key }))
      .sort((a, b) => a.path.localeCompare(b.path))
  );

  const treeGroups = computed(() => {
    function createDirNode(name, fullPath) {
      return { name, fullPath, subfolders: new Map(), files: [] };
    }

    const root = createDirNode("", "");

    function ensurePathNode(folderPath) {
      const clean = normalizePath(folderPath);
      if (!clean) return root;
      let cur = root;
      let acc = "";
      for (const seg of clean.split("/").filter(Boolean)) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!cur.subfolders.has(seg)) {
          cur.subfolders.set(seg, createDirNode(seg, acc));
        }
        cur = cur.subfolders.get(seg);
      }
      return cur;
    }

    for (const folder of folders.value) ensurePathNode(folder);

    for (const [key, file] of Object.entries(files.value)) {
      if (file?.isExtensionTab) continue;
      const cleanPath = normalizePath(file.path || key);
      const idx = cleanPath.lastIndexOf("/");
      if (idx > 0) {
        ensurePathNode(cleanPath.slice(0, idx)).files.push({ key, ...file });
      } else {
        root.files.push({ key, ...file });
      }
    }

    const flatRows = [];
    function walkNode(dirNode, depth) {
      const sortedDirs = Array.from(dirNode.subfolders.values()).sort((a, b) =>
        a.name.localeCompare(b.name)
      );
      for (const sub of sortedDirs) {
        const isCollapsed = Boolean(collapsedFolders[sub.fullPath]);
        flatRows.push({
          rowType: "folder",
          depth,
          fullPath: sub.fullPath,
          label: sub.name,
          collapsed: isCollapsed,
          childCount: sub.subfolders.size + sub.files.length
        });
        if (!isCollapsed) walkNode(sub, depth + 1);
      }

      const sortedFiles = [...dirNode.files].sort((a, b) =>
        String(a.path).localeCompare(String(b.path))
      );
      for (const file of sortedFiles) {
        flatRows.push({
          rowType: "file",
          depth,
          fullPath: normalizePath(file.path),
          label: normalizePath(file.path).split("/").pop(),
          file
        });
      }
    }

    walkNode(root, 0);
    return { flatRows, rootFiles: root.files };
  });

  function addSnapshot(description) {
    const nextId = (historyItems.value[0]?.id || 0) + 1;
    historyItems.value.unshift({
      id: nextId,
      title: `Snapshot #${nextId} — Just now`,
      description
    });
    historyItems.value = historyItems.value.slice(0, 20);
  }

  function hydrateWorkspace(data) {
    if (!data) return;
    projectName.value = data.projectName || projectName.value;
    projectSource.value = data.diskWorkspaceRoot || data.projectSource || projectSource.value;
    diskWorkspaceRoot.value = data.diskWorkspaceRoot || "";

    const nextFiles = data.files || {};
    files.value = nextFiles;
    folders.value = Array.isArray(data.folders) ? [...data.folders] : deriveFolders(nextFiles);

    const nextKeys = textFileKeys(nextFiles);
    const previousActive = activeFileKey.value;
    openTabKeys.value = nextKeys.length ? nextKeys : Object.keys(nextFiles).slice(0, 6);
    activeFileKey.value = nextFiles[previousActive]
      ? previousActive
      : openTabKeys.value[0] || Object.keys(nextFiles)[0] || null;

    if (data.setup) {
      setupState.execMode = data.setup.execMode || "JIT Fast";
      setupState.targetOs = data.setup.targetOs || "UBerryNix";
      setupState.packages = [...(data.setup.packages || [])];
    }
    if (Array.isArray(data.history)) historyItems.value = data.history;
    if (Array.isArray(data.savedProjects)) savedProjects.value = data.savedProjects;
  }

  async function loadFromServer() {
    try {
      const data = await apiClient.getWorkspace();
      hydrateWorkspace(data);
    } catch {
      // Keep local starter state when the UI server is offline.
    }
  }

  async function refreshWorkspace() {
    try {
      const data = await apiClient.getWorkspace();
      hydrateWorkspace(data);
      return { ok: true, workspace: data };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  function selectFile(key) {
    if (!files.value[key]) return;
    if (!openTabKeys.value.includes(key)) openTabKeys.value.push(key);
    activeFileKey.value = key;
    isExplorerDrawerOpen.value = false;
  }

  function closeTab(key) {
    if (openTabKeys.value.length <= 1) return;
    const idx = openTabKeys.value.indexOf(key);
    if (idx === -1) return;
    openTabKeys.value.splice(idx, 1);
    if (activeFileKey.value === key) {
      const fallbackIdx = Math.max(0, idx - 1);
      activeFileKey.value = openTabKeys.value[fallbackIdx];
    }
  }

  function readingSafeFile() {
    const file = activeFile.value;
    if (!file) return null;
    return { key: activeFileKey.value, file };
  }

  async function saveActiveFile() {
    const active = readingSafeFile();
    if (!active) return false;
    clearTimeout(syncTimer);
    syncTimer = null;
    isSaving.value = true;
    try {
      await apiClient.saveFileContent(active.key, active.file.content);
      lastSavedAt.value = new Date().toLocaleTimeString();
      return true;
    } catch {
      return false;
    } finally {
      isSaving.value = false;
    }
  }

  function updateActiveContent(nextContent) {
    const key = activeFileKey.value;
    if (!files.value[key]) return;
    files.value[key].content = nextContent;

    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      apiClient.saveFileContent(key, nextContent).catch(() => {});
    }, 350);
  }

  function updateCursor(line, col) {
    cursorLine.value = line;
    cursorCol.value = col;
  }

  async function createNewFile(rawName) {
    const cleanPath = normalizePath(rawName);
    if (!cleanPath) return false;

    addSnapshot(`Created file ${cleanPath}.`);
    react("New File!", cleanPath);
    try {
      const created = await apiClient.createWorkspaceFile(cleanPath);
      await refreshWorkspace();
      const key = created?.key || cleanPath;
      selectFile(key);
      return true;
    } catch {
      const key = cleanPath;
      const ext = key.includes(".") ? key.split(".").pop().toUpperCase() : "TEXT";
      files.value[key] = {
        path: cleanPath,
        lang: ext || "TEXT",
        badge: ext.slice(0, 4) || "FILE",
        content: `// New file: ${cleanPath}\n`
      };
      const idx = cleanPath.lastIndexOf("/");
      if (idx > 0) {
        const folder = cleanPath.slice(0, idx);
        if (!folders.value.includes(folder)) folders.value.push(folder);
      }
      selectFile(key);
      return true;
    }
  }

  async function createNewFolder(rawPath) {
    const cleanPath = normalizePath(rawPath);
    if (!cleanPath) return false;
    try {
      await apiClient.createWorkspaceFolder(cleanPath);
      await refreshWorkspace();
      addSnapshot(`Created folder ${cleanPath}.`);
      collapseFolder(cleanPath, false);
      react("Folder!", cleanPath);
      return true;
    } catch {
      return false;
    }
  }

  async function renameWorkspacePath(key, newPath) {
    const cleanPath = normalizePath(newPath);
    if (!key || !cleanPath || key === cleanPath) return false;
    try {
      await apiClient.renameWorkspacePath(key, cleanPath);
      openTabKeys.value = openTabKeys.value.map((item) => (item === key ? cleanPath : item));
      if (activeFileKey.value === key) activeFileKey.value = cleanPath;
      await refreshWorkspace();
      addSnapshot(`Renamed ${key} → ${cleanPath}.`);
      react("Renamed!", cleanPath);
      return true;
    } catch {
      return false;
    }
  }

  async function deleteWorkspacePath(key) {
    if (!key) return false;
    try {
      await apiClient.deleteWorkspacePath(key);
      openTabKeys.value = openTabKeys.value.filter((item) => item !== key);
      if (activeFileKey.value === key) activeFileKey.value = openTabKeys.value[0] || null;
      await refreshWorkspace();
      addSnapshot(`Removed ${key}.`);
      react("Deleted!", key);
      return true;
    } catch {
      return false;
    }
  }

  async function openFolder(folderPath) {
    try {
      const res = await apiClient.openWorkspaceFolder(folderPath);
      if (res?.workspace) {
        hydrateWorkspace(res.workspace);
        isExplorerDrawerOpen.value = false;
        addSnapshot(`Opened folder ${folderPath}.`);
        react("Opened!", res.workspace.projectName || "Folder");
        return { ok: true, workspace: res.workspace };
      }
      return { ok: false, error: res?.error || "Failed to open folder" };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  async function applyMochiSetup({ execMode, targetOs, packages }) {
    setupState.execMode = execMode;
    setupState.targetOs = targetOs;
    setupState.packages = [...packages];

    if (files.value["berry.json"]) {
      const next = JSON.stringify(
        {
          name: projectName.value,
          entry: "src/main.js",
          mode: setupState.execMode,
          target: setupState.targetOs,
          renderer: "crystallium-bcf",
          packages: setupState.packages
        },
        null,
        2
      );
      files.value["berry.json"].content = next;
      apiClient.saveFileContent("berry.json", next).catch(() => {});
    }

    addSnapshot(`Updated Mochi Setup (${execMode} · ${targetOs}).`);
    react("Saved! ★", targetOs);
    apiClient.applyWorkspaceSetup({ execMode, targetOs, packages }).catch(() => {});
  }

  async function createNewProject({ name, starterKit, initGit = true }) {
    const cleanName = String(name || "").trim() || "berry-app";
    addSnapshot(`Creating project "${cleanName}" (${starterKit}).`);
    try {
      const state = await apiClient.createWorkspaceProject({
        projectName: cleanName,
        starterKit,
        initGit: Boolean(initGit)
      });
      hydrateWorkspace(state);
      react("Ready!", "Yay! ♪");
      return true;
    } catch {
      projectName.value = cleanName;
      files.value = createStarterFiles(cleanName, starterKit, setupState);
      folders.value = deriveFolders(files.value);
      openTabKeys.value = textFileKeys(files.value);
      activeFileKey.value = openTabKeys.value[0] || null;
      isExplorerDrawerOpen.value = false;
      react("Ready!", "Yay! ♪");
      return false;
    }
  }

  function toggleFolder(fullPath) {
    const next = !collapsedFolders[fullPath];
    collapsedFolders[fullPath] = next;
    return next;
  }

  function collapseFolder(fullPath, collapsed = true) {
    collapsedFolders[normalizePath(fullPath)] = collapsed;
  }

  function toggleExplorerDrawer() {
    isExplorerDrawerOpen.value = !isExplorerDrawerOpen.value;
  }

  function closeExplorerDrawer() {
    isExplorerDrawerOpen.value = false;
  }

  return {
    projectName,
    projectSource,
    setupState,
    files,
    folders,
    treeGroups,
    quickOpenFiles,
    openTabs,
    activeFileKey,
    activeFile,
    breadcrumbSegments,
    historyItems,
    savedProjects,
    diskWorkspaceRoot,
    editorFontSize,
    isExplorerDrawerOpen,
    cursorLine,
    cursorCol,
    isSaving,
    lastSavedAt,
    loadFromServer,
    refreshWorkspace,
    hydrateWorkspace,
    selectFile,
    closeTab,
    saveActiveFile,
    updateActiveContent,
    updateCursor,
    createNewFile,
    createNewFolder,
    renameWorkspacePath,
    deleteWorkspacePath,
    openFolder,
    applyMochiSetup,
    createNewProject,
    toggleFolder,
    collapseFolder,
    toggleExplorerDrawer,
    closeExplorerDrawer
  };
}
