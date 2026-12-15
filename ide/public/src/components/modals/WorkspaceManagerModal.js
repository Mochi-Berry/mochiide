window.__MBB.define("components/modals/WorkspaceManagerModal", (require, _exports, module) => {
  /*
   * Workspace Manager (Kelola Workspace): every saved project with its storage (Internal / sdcard),
   * its lock, and the only way to delete a project. Terminals cannot reach other projects
   * (src/server/projectSandbox.js), so removing one happens here, after a confirmation.
   */
  const BaseModal = require("components/modals/BaseModal");
  const { apiClient } = require("services/apiClient");
  const projectLock = require("services/projectLock");
  const { formatRelativeTime } = require("composables/useWorkspace");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "WorkspaceManagerModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "load", "open-new", "changed"],
    setup(props, { emit }) {
      const projects = ref([]);
      const sandbox = ref(false);
      const busy = ref(false);
      const message = ref("");
      const pwFor = ref("");      // project whose password form is open
      const pwOld = ref("");
      const pwNew = ref("");
      const confirmFor = ref(""); // project whose delete confirmation is open
      const deleteFiles = ref(true);

      async function refresh() {
        try {
          const r = await apiClient.manageProjects();
          projects.value = Array.isArray(r.projects) ? r.projects : [];
          sandbox.value = Boolean(r.sandbox);
        } catch (err) {
          message.value = String(err && err.message ? err.message : err);
        }
      }
      watch(() => props.open, (o) => {
        if (!o) return;
        message.value = ""; pwFor.value = ""; confirmFor.value = "";
        refresh();
      }, { immediate: true });

      function openPassword(p) { pwFor.value = p.name; pwOld.value = ""; pwNew.value = ""; confirmFor.value = ""; }
      async function savePassword(p, remove = false) {
        busy.value = true; message.value = "";
        try {
          await apiClient.setProjectPassword(p.name, remove ? "" : pwNew.value, pwOld.value);
          message.value = remove ? "Password removed." : "Password saved.";
          pwFor.value = "";
          await refresh();
        } catch (err) {
          message.value = err && err.code === "WRONG_PASSWORD" ? "Wrong password." : String(err && err.message ? err.message : err);
        } finally { busy.value = false; }
      }
      function askDelete(p) { confirmFor.value = p.name; deleteFiles.value = true; pwFor.value = ""; }
      async function doDelete(p) {
        busy.value = true; message.value = "";
        try {
          const r = await projectLock.withUnlock(p.name, (password) => apiClient.deleteProject(p.name, { deleteFiles: deleteFiles.value, password }));
          message.value = deleteFiles.value ? "Project deleted." : "Project removed from the list.";
          confirmFor.value = "";
          emit("changed", r && r.workspace ? r.workspace : null);
          await refresh();
        } catch (err) {
          if (!err || err.code !== "CANCELLED") message.value = String(err && err.message ? err.message : err);
        } finally { busy.value = false; }
      }
      function openProject(p) { emit("close"); emit("load", p.name); }

      return { projects, sandbox, busy, message, pwFor, pwOld, pwNew, confirmFor, deleteFiles, openPassword, savePassword, askDelete, doDelete, openProject, formatRelativeTime };
    },
    template: `
      <BaseModal :open="open" title="🗂 Workspace Manager" @close="$emit('close')">
        <p class="launcher-desc" style="margin-top:0">
          <span>Projects are deleted only here: terminals cannot reach the projects that are not open.</span>
          <template v-if="sandbox"> <span>The open project is /home/&lt;project&gt; in the terminal.</span></template>
        </p>
        <div class="mbb-wsm-list">
          <div v-for="p in projects" :key="p.name" class="mbb-wsm-item" :class="{ open: p.open }">
            <div class="mbb-wsm-head">
              <span class="mbb-wsm-name" data-i18n-skip>{{ p.locked ? '🔒' : '📁' }} {{ p.name }}</span>
              <span v-if="p.storage === 'internal'" class="mbb-wsm-tag">Internal</span>
              <span v-else-if="p.storage === 'sdcard'" class="mbb-wsm-tag">/sdcard</span>
              <span v-if="p.open" class="mbb-wsm-tag on">Open</span>
              <span class="recent-time">{{ formatRelativeTime(p.lastOpenedAt) }}</span>
            </div>
            <div class="mbb-wsm-actions">
              <button type="button" class="tool-pill" :disabled="busy" @click="openProject(p)">Open</button>
              <button type="button" class="tool-pill" :disabled="busy" @click="openPassword(p)">{{ p.locked ? 'Change Password' : 'Set Password' }}</button>
              <button type="button" class="tool-pill mbb-wsm-danger" :disabled="busy" @click="askDelete(p)">Delete</button>
            </div>
            <div v-if="pwFor === p.name" class="mbb-wsm-form">
              <input v-if="p.locked" v-model="pwOld" type="password" class="pastel-input" autocomplete="current-password" placeholder="Current password" aria-label="Current password" />
              <input v-model="pwNew" type="password" class="pastel-input" autocomplete="new-password" placeholder="New password" aria-label="New password" />
              <div class="mbb-wsm-actions">
                <button type="button" class="tool-pill pill-newproj" :disabled="busy || !pwNew" @click="savePassword(p)">Save</button>
                <button v-if="p.locked" type="button" class="tool-pill" :disabled="busy" @click="savePassword(p, true)">Remove Password</button>
                <button type="button" class="tool-pill" @click="pwFor = ''">Cancel</button>
              </div>
            </div>
            <div v-if="confirmFor === p.name" class="mbb-wsm-form mbb-wsm-confirm">
              <p><b>Delete this project?</b></p>
              <label style="display:flex;align-items:center;gap:8px;font-size:12px">
                <input v-model="deleteFiles" type="checkbox" />
                <span>Also delete its folder and every file in it (cannot be undone)</span>
              </label>
              <div class="mbb-wsm-actions">
                <button type="button" class="tool-pill mbb-wsm-danger" :disabled="busy" @click="doDelete(p)">Delete</button>
                <button type="button" class="tool-pill" @click="confirmFor = ''">Cancel</button>
              </div>
            </div>
          </div>
          <p v-if="!projects.length" class="launcher-desc">No saved projects yet.</p>
        </div>
        <p v-if="message" class="mbb-debug-note">{{ message }}</p>
        <template #footer>
          <button type="button" class="tool-pill pill-newproj" @click="$emit('close'); $emit('open-new')">✨ New Project</button>
          <button type="button" class="tool-pill" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
