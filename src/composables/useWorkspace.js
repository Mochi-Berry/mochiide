import { computed, reactive, ref } from "vue";
import {
  INITIAL_HISTORY,
  createStarterFiles
} from "@/constants/ideDefaults";
import { apiClient } from "@/services/apiClient";
import { useMascots } from "./useMascots.js";

const initialSetup = {
  execMode: "JIT Fast",
  targetOs: "UBerryNix",
  packages: ["berry:ui", "mochi:fs"]
};

const projectName = ref("mochiberry-app");
const setupState = reactive({
  execMode: initialSetup.execMode,
  targetOs: initialSetup.targetOs,
  packages: [...initialSetup.packages]
});
const files = ref(createStarterFiles("mochiberry-app", "Vue + Crystallium UI", initialSetup));
const openTabKeys = ref(Object.keys(files.value));
const activeFileKey = ref("main.js");
const historyItems = ref([...INITIAL_HISTORY]);

const editorFontSize = ref("13.5px");
const isExplorerDrawerOpen = ref(false);
const cursorLine = ref(1);
const cursorCol = ref(1);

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
    return [projectName.value, ...file.path.split("/")];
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

  async function loadFromServer() {
    try {
      const data = await apiClient.getWorkspace();
      if (data?.files && Object.keys(data.files).length > 0) {
        projectName.value = data.projectName || "mochiberry-app";
        files.value = data.files;
        openTabKeys.value = Object.keys(data.files);
        activeFileKey.value = openTabKeys.value[0];
        if (data.setup) {
          setupState.execMode = data.setup.execMode || "JIT Fast";
          setupState.targetOs = data.setup.targetOs || "UBerryNix";
          setupState.packages = [...(data.setup.packages || [])];
        }
        if (Array.isArray(data.history)) {
          historyItems.value = data.history;
        }
      }
    } catch {
      // Graceful fallback to local starter state when backend is offline
    }
  }

  function selectFile(key) {
    if (!files.value[key]) return;
    if (!openTabKeys.value.includes(key)) {
      openTabKeys.value.push(key);
    }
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
    const cleanPath = String(rawName || "").trim();
    if (!cleanPath) return false;

    const key = cleanPath.split("/").pop();
    const ext = key.includes(".") ? key.split(".").pop().toUpperCase() : "TEXT";

    files.value[key] = {
      path: cleanPath,
      lang: ext || "TEXT",
      badge: ext.slice(0, 4) || "FILE",
      content: `// New file: ${cleanPath}\n`
    };

    if (!openTabKeys.value.includes(key)) {
      openTabKeys.value.push(key);
    }
    activeFileKey.value = key;
    isExplorerDrawerOpen.value = false;
    addSnapshot(`Created file ${cleanPath}.`);
    react("New File!", key);

    apiClient.createWorkspaceFile(cleanPath).catch(() => {});
    return true;
  }

  async function applyMochiSetup({ execMode, targetOs, packages }) {
    setupState.execMode = execMode;
    setupState.targetOs = targetOs;
    setupState.packages = [...packages];

    if (files.value["berry.json"]) {
      files.value["berry.json"].content = JSON.stringify(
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
    }

    addSnapshot(`Updated Mochi Setup (${execMode} · ${targetOs}).`);
    react("Saved! ★", targetOs);

    apiClient.applyWorkspaceSetup({ execMode, targetOs, packages }).catch(() => {});
  }

  async function createNewProject({ name, starterKit }) {
    const cleanName = String(name || "").trim() || "berry-app";
    projectName.value = cleanName;
    files.value = createStarterFiles(cleanName, starterKit, setupState);
    openTabKeys.value = Object.keys(files.value);
    activeFileKey.value = openTabKeys.value[0];
    isExplorerDrawerOpen.value = false;

    addSnapshot(`Created project "${cleanName}" (${starterKit}).`);
    react("Ready!", "Yay! ♪");

    apiClient
      .createWorkspaceProject({ projectName: cleanName, starterKit })
      .catch(() => {});
  }

  function toggleExplorerDrawer() {
    isExplorerDrawerOpen.value = !isExplorerDrawerOpen.value;
  }

  function closeExplorerDrawer() {
    isExplorerDrawerOpen.value = false;
  }

  return {
    projectName,
    setupState,
    files,
    openTabs,
    activeFileKey,
    activeFile,
    breadcrumbSegments,
    historyItems,
    editorFontSize,
    isExplorerDrawerOpen,
    cursorLine,
    cursorCol,
    loadFromServer,
    selectFile,
    closeTab,
    updateActiveContent,
    updateCursor,
    createNewFile,
    applyMochiSetup,
    createNewProject,
    toggleExplorerDrawer,
    closeExplorerDrawer
  };
}
