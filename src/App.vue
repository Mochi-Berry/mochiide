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
      />

      <div class="vscode-workbench">
        <ActivityBar
          :active-modal="activeModal"
          @focus-explorer="handleFocusExplorer"
          @open-modal="openModal"
        />

        <NotebookSpread
          :project-name="projectName"
          :setup-state="setupState"
          :files="files"
          :open-tabs="openTabs"
          :active-file-key="activeFileKey"
          :active-file="activeFile"
          :breadcrumb-segments="breadcrumbSegments"
          :editor-font-size="editorFontSize"
          :is-drawer-open="isExplorerDrawerOpen"
          :bubble-berry="bubbleBerry"
          :bubble-chan="bubbleChan"
          :custom-images="customImages"
          @select-file="selectFile"
          @close-tab="closeTab"
          @update-content="updateActiveContent"
          @cursor-change="handleCursorChange"
          @open-modal="openModal"
          @pick-mascot="handlePickMascot"
        />
      </div>

      <StatusBar
        :setup-state="setupState"
        :engine-status="engineStatus"
        :cursor-line="cursorLine"
        :cursor-col="cursorCol"
        :lang="activeFile?.lang || 'MBJS'"
        @open-modal="openModal"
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

    <NewProjectModal
      :open="isModalOpen('newProject')"
      @close="closeModal"
      @create="createNewProject"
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
import NewProjectModal from "@/components/modals/NewProjectModal.vue";
import HistoryModal from "@/components/modals/HistoryModal.vue";
import SettingsModal from "@/components/modals/SettingsModal.vue";
import RunOutputModal from "@/components/modals/RunOutputModal.vue";
import { useWorkspace } from "@/composables/useWorkspace";
import { useMochiEngine } from "@/composables/useMochiEngine";
import { useMascots } from "@/composables/useMascots";
import { useModals } from "@/composables/useModals";

const isMaximized = ref(false);
const isMinimized = ref(false);

const {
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
} = useWorkspace();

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
  toggleExplorerDrawer();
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

function handleKeyDown(event) {
  if (event.key === "Escape" && activeModal.value) {
    closeModal();
  }
}

onMounted(() => {
  window.addEventListener("keydown", handleKeyDown);
  loadFromServer();
  refreshEngineStatus();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleKeyDown);
});
</script>
