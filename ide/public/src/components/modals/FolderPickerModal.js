window.__MBB.define("components/modals/FolderPickerModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;
  const { apiClient } = require("services/apiClient");

  module.exports = defineComponent({
    name: "FolderPickerModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "open"],
    setup(props, { emit }) {
      const currentPath = ref("");
      const pathInput = ref("");
      const dirs = ref([]);
      const hasGit = ref(false);
      const parentPath = ref("");
      const loading = ref(false);
      const error = ref("");

      async function load(path) {
        loading.value = true;
        error.value = "";
        try {
          const data = await apiClient.browseDiskFolders(path);
          if (data && data.ok === false) {
            error.value = data.error || "Cannot read this folder.";
            loading.value = false;
            return;
          }
          currentPath.value = data.path || "";
          pathInput.value = currentPath.value;
          parentPath.value = data.parent || "";
          hasGit.value = Boolean(data.hasGit);
          dirs.value = Array.isArray(data.dirs) ? data.dirs : [];
        } catch (err) {
          error.value = String(err && err.message ? err.message : "Cannot read this folder.");
        } finally {
          loading.value = false;
        }
      }

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) load("");
        }
      );

      function goUp() {
        if (parentPath.value) load(parentPath.value);
      }

      function goTo(dir) {
        load(dir.path);
      }

      function goToInput() {
        const p = pathInput.value.trim();
        if (p) load(p);
      }

      function openHere() {
        if (!currentPath.value) return;
        emit("open", currentPath.value);
      }

      return {
        currentPath,
        pathInput,
        dirs,
        hasGit,
        parentPath,
        loading,
        error,
        load,
        goUp,
        goTo,
        goToInput,
        openHere
      };
    },
    template: `
      <BaseModal :open="open" title="📂 Load Folder from Disk" @close="$emit('close')">
        <div>
          <label class="setup-label" for="folderPathInput">Folder Path</label>
          <div style="display:flex;gap:6px">
            <input
              id="folderPathInput"
              v-model="pathInput"
              type="text"
              class="pastel-input"
              placeholder="E:/mochiide/ide/repos/Hello-World"
              @keydown.enter="goToInput"
            />
            <button type="button" class="tool-pill" :disabled="!pathInput.trim()" @click="goToInput">Go</button>
          </div>
          <div class="folder-breadcrumb" style="margin-top:8px;font-size:12px;color:#8a8a9a">
            <span>Current: {{ currentPath || '—' }}</span>
            <span v-if="hasGit" class="pill-setup" style="margin-left:6px;padding:1px 6px;border-radius:4px">git</span>
          </div>
          <div class="search-section" style="margin-top:10px">
            <div class="search-section-title">SUBFOLDERS ({{ dirs.length }})</div>
            <div style="display:flex;gap:6px;margin-top:6px">
              <button type="button" class="tool-pill" :disabled="!parentPath" @click="goUp">⬆ Up</button>
              <span style="align-self:center;font-size:12px;color:#8a8a9a">Double-click a folder to enter</span>
            </div>
            <div class="folder-list" style="margin-top:8px;max-height:260px;overflow:auto">
              <p v-if="loading" style="color:#8a8a9a;font-size:12px">Loading folders…</p>
              <p v-else-if="!dirs.length" style="color:#8a8a9a;font-size:12px">No subfolders here.</p>
              <button
                v-for="dir in dirs"
                :key="dir.path"
                type="button"
                class="folder-row"
                style="display:flex;align-items:center;gap:6px;width:100%;text-align:left;padding:5px 8px;border:0;background:transparent;cursor:pointer;border-radius:4px"
                @dblclick="goTo(dir)"
                @click="goTo(dir)"
              >
                <span>📁</span>
                <span style="flex:1">{{ dir.name }}</span>
                <span v-if="dir.hasGit" class="pill-setup" style="padding:1px 6px;border-radius:4px;font-size:10px">git</span>
              </button>
            </div>
          </div>
          <p v-if="error" style="margin-top:10px;color:#c0392b;font-size:12px;white-space:pre-wrap">⚠️ {{ error }}</p>
        </div>
        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-setup" :disabled="!currentPath" @click="openHere">📂 Open This Folder</button>
        </template>
      </BaseModal>
    `
  });
});
