<template>
  <div class="sky-stars"></div>
  <div class="city-pastel"></div>

  <div
    class="mbb-window"
    :class="{ maximized: isMaximized, minimized: isMinimized }"
  >
    <TitleBar
      @minimize="toggleMinimize"
      @maximize="toggleMaximize"
      @reset="resetWindow"
    />

    <template v-if="!isMinimized">
      <ActionToolbar
        :is-running="isRunning"
        @toggle-drawer="toggleExplorerDrawer"
        @open-modal="openModal"
        @run-app="handleRunApp"
        @load-folder="handleOpenFolderPicker"
      />

      <div class="vscode-workbench">
        <ActivityBar
          :active-modal="activeModal"
          :active-view="activeView"
          @focus-explorer="handleFocusExplorer"
          @open-modal="openModal"
          @open-view="handleOpenView"
        />

        <NotebookSpread
          :project-name="projectName"
          :project-source="projectSource"
          :disk-root="diskWorkspaceRoot"
          :setup-state="setupState"
          :tree-groups="treeGroups"
          :open-tabs="openTabs"
          :active-file-key="activeFileKey"
          :active-file="activeFile"
          :breadcrumb-segments="breadcrumbSegments"
          :editor-font-size="editorFontSize"
          :is-drawer-open="isExplorerDrawerOpen"
          :active-view="activeView"
          :git="git"
          :git-status-map="gitStatusMap"
          :bubble-berry="bubbleBerry"
          :bubble-chan="bubbleChan"
          :custom-images="customImages"
          @select-file="handleSelectFile"
          @close-tab="closeTab"
          @update-content="updateActiveContent"
          @cursor-change="handleCursorChange"
          @open-modal="openModal"
          @pick-mascot="handlePickMascot"
          @toggle-folder="toggleFolder"
          @rename-path="handleRenamePath"
          @delete-path="handleDeletePath"
          @refresh-workspace="refreshWorkspace"
          @refresh-git="handleRefreshGit"
          @open-remote="handleOpenRemote"
          @load-folder="handleOpenFolderPicker"
        />
      </div>

      <StatusBar
        :setup-state="setupState"
        :engine-status="engineStatus"
        :cursor-line="cursorLine"
        :cursor-col="cursorCol"
        :lang="activeFile?.lang || 'MBJS'"
        :git="git"
        @open-modal="openModal"
        @open-remote="handleOpenRemote"
      />
    </template>

    <MochiSetupModal
      :open="isModalOpen('mochiSetup')"
      :setup-state="setupState"
      @close="closeModal"
      @apply="applyMochiSetup"
    />

    <NewFileModal
      :open="isModalOpen('newFile')"
      @close="closeModal"
      @create="createNewFile"
    />

    <NewFolderModal
      :open="isModalOpen('newFolder')"
      @close="closeModal"
      @create="createNewFolder"
    />

    <NewProjectModal
      :open="isModalOpen('newProject')"
      @close="closeModal"
      @create="createNewProject"
      @load-folder="handleOpenFolderPicker"
    />

    <FolderPickerModal
      :open="isModalOpen('folderPicker')"
      :start-path="folderPickerStart"
      @close="closeModal"
      @select="handleOpenFolder"
    />

    <QuickOpenModal
      :open="isModalOpen('quickOpen')"
      :files="quickOpenFiles"
      @close="closeModal"
      @select="handleQuickOpen"
    />

    <ShortcutsModal
      :open="isModalOpen('shortcuts')"
      @close="closeModal"
    />

    <HistoryModal
      :open="isModalOpen('history')"
      :history-items="historyItems"
      @close="closeModal"
    />

    <SettingsModal
      :open="isModalOpen('settings')"
      :font-size="editorFontSize"
      :mascot-mood="mascotMood"
      @close="closeModal"
      @update:font-size="editorFontSize = $event"
      @update:mascot-mood="setMood"
    />

    <RunOutputModal
      :open="isModalOpen('runOutput')"
      :engine-status="engineStatus"
      :last-run-result="lastRunResult"
      :is-running="isRunning"
      @close="closeModal"
      @run-sample="runSampleSnippet(setupState)"
    />

    <GitRemoteModal
      :open="isModalOpen('gitRemote')"
      :git="git"
      :projects-root="projectsRoot"
      @close="closeModal"
      @workspace-opened="handleWorkspaceOpened"
    />
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";
import TitleBar from "@/components/layout/TitleBar.vue";
import ActionToolbar from "@/components/layout/ActionToolbar.vue";
import ActivityBar from "@/components/layout/ActivityBar.vue";
import StatusBar from "@/components/layout/StatusBar.vue";
import NotebookSpread from "@/components/workbench/NotebookSpread.vue";
import MochiSetupModal from "@/components/modals/MochiSetupModal.vue";
import NewFileModal from "@/components/modals/NewFileModal.vue";
import NewFolderModal from "@/components/modals/NewFolderModal.vue";
import NewProjectModal from "@/components/modals/NewProjectModal.vue";
import FolderPickerModal from "@/components/modals/FolderPickerModal.vue";
import QuickOpenModal from "@/components/modals/QuickOpenModal.vue";
import ShortcutsModal from "@/components/modals/ShortcutsModal.vue";
import HistoryModal from "@/components/modals/HistoryModal.vue";
import SettingsModal from "@/components/modals/SettingsModal.vue";
import RunOutputModal from "@/components/modals/RunOutputModal.vue";
import GitRemoteModal from "@/components/modals/GitRemoteModal.vue";
import { useWorkspace } from "@/composables/useWorkspace";
import { useMochiEngine } from "@/composables/useMochiEngine";
import { useMascots } from "@/composables/useMascots";
import { useModals } from "@/composables/useModals";
import { useGit } from "@/composables/useGit";
import { apiClient } from "@/services/apiClient";

const isMaximized = ref(false);
const isMinimized = ref(false);
const folderPickerStart = ref("");
const activeView = ref("explorer");
const projectsRoot = ref("");

const {
  projectName,
  projectSource,
  diskWorkspaceRoot,
  setupState,
  files,
  treeGroups,
  quickOpenFiles,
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
  refreshWorkspace,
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
  toggleExplorerDrawer,
  closeExplorerDrawer
} = useWorkspace();

const git = useGit(diskWorkspaceRoot);
const gitStatusMap = git.statusMap;

const {
  engineStatus,
  isRunning,
  lastRunResult,
  refreshEngineStatus,
  runActiveFile,
  runSampleSnippet
} = useMochiEngine();

const {
  bubbleBerry,
  bubbleChan,
  mascotMood,
  customImages,
  setMood,
  setCustomImage
} = useMascots();

const { activeModal, openModal, closeModal, isModalOpen } = useModals();

function toggleMinimize() {
  isMinimized.value = !isMinimized.value;
}

function toggleMaximize() {
  isMinimized.value = false;
  isMaximized.value = !isMaximized.value;
}

function resetWindow() {
  isMinimized.value = false;
  isMaximized.value = false;
  closeModal();
  closeExplorerDrawer();
}

function handleFocusExplorer() {
  closeModal();
  activeView.value = "explorer";
  if (!isExplorerDrawerOpen.value) toggleExplorerDrawer();
}

function handleOpenView(view) {
  closeModal();
  if (view === "scm") {
    activeView.value = activeView.value === "scm" ? "explorer" : "scm";
  } else {
    activeView.value = view;
  }
  if (!isExplorerDrawerOpen.value) toggleExplorerDrawer();
}

function handleOpenRemote() {
  activeView.value = "explorer";
  openModal("gitRemote");
}

function handleRefreshGit() {
  git.refresh();
}

async function handleWorkspaceOpened() {
  await refreshWorkspace();
  git.refresh();
  closeModal();
  activeView.value = "explorer";
}

function handleCursorChange({ line, col }) {
  updateCursor(line, col);
}

function handlePickMascot({ slot, file }) {
  setCustomImage(slot, file);
}

function handleRunApp() {
  runActiveFile({
    activeFile: activeFile.value,
    files: files.value,
    setupState
  });
}

function handleSelectFile(key) {
  selectFile(key);
}

function handleOpenFolderPicker() {
  folderPickerStart.value = "";
  openModal("folderPicker");
}

async function handleOpenFolder(folderPath) {
  const result = await openFolder(folderPath);
  if (!result.ok) {
    window.alert(`Could not open folder:\n${result.error || folderPath}`);
    return;
  }
  closeModal();
}

function handleQuickOpen(key) {
  selectFile(key);
  closeModal();
}

async function handleRenamePath({ key, path }) {
  const nextPath = window.prompt(`Rename:\n${path}\n\nNew relative path:`, path);
  if (!nextPath || nextPath === path) return;
  const ok = await renameWorkspacePath(key, nextPath);
  if (!ok) window.alert(`Could not rename ${path}.`);
}

async function handleDeletePath({ key, path }) {
  const confirmed = window.confirm(
    `Delete "${path}" from disk?\n\nThis cannot be undone.`
  );
  if (!confirmed) return;
  const ok = await deleteWorkspacePath(key || path);
  if (!ok) window.alert(`Could not delete ${path}.`);
}

function handleKeyDown(event) {
  if (event.key === "Escape") {
    if (activeModal.value) {
      closeModal();
      return;
    }
    if (isExplorerDrawerOpen.value) {
      closeExplorerDrawer();
      return;
    }
  }

  if (event.key === "F1") {
    event.preventDefault();
    openModal("shortcuts");
    return;
  }

  const ctrlOrMeta = event.ctrlKey || event.metaKey;
  if (!ctrlOrMeta) return;
  const key = event.key.toLowerCase();

  if (key === "s") {
    event.preventDefault();
    saveActiveFile();
  } else if (key === "n") {
    event.preventDefault();
    openModal(event.shiftKey ? "newProject" : "newFile");
  } else if (key === "o") {
    event.preventDefault();
    handleOpenFolderPicker();
  } else if (key === "p") {
    event.preventDefault();
    openModal("quickOpen");
  } else if (key === "b") {
    event.preventDefault();
    toggleExplorerDrawer();
  } else if (key === "g" && event.shiftKey) {
    event.preventDefault();
    handleOpenView("scm");
  } else if (key === "e" && event.shiftKey) {
    event.preventDefault();
    handleFocusExplorer();
  } else if (key === "r" && event.shiftKey) {
    event.preventDefault();
    refreshWorkspace();
  } else if (key === "w") {
    event.preventDefault();
    if (activeFileKey.value) closeTab(activeFileKey.value);
  }
}

onMounted(async () => {
  window.addEventListener("keydown", handleKeyDown);
  await loadFromServer();
  refreshEngineStatus();
  git.refresh();
  try {
    const data = await apiClient.remoteList();
    projectsRoot.value = data?.projectsRoot || "";
  } catch {
    /* ignore */
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleKeyDown);
  saveActiveFile();
});
</script>
