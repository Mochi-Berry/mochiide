window.__MBB.define("components/modals/NewProjectModal", (require, _exports, module) => {
  const { STARTER_KIT_OPTIONS } = require("constants/ideDefaults");
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "NewProjectModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "create", "load-folder"],
    setup(props, { emit }) {
      const projectName = ref("berry-pastel-app");
      const starterKit = ref("Zero Template (Empty)");
      const initGit = ref(false); // git only when the user asks for it
      /* Android (project sandbox): where the project lives, and an optional password */
      const storages = ref([]);
      const storage = ref("internal");
      const password = ref("");
      const password2 = ref("");
      const pwError = ref("");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) {
            projectName.value = "berry-pastel-app";
            initGit.value = false;
            password.value = "";
            password2.value = "";
            pwError.value = "";
            const { apiClient } = require("services/apiClient");
            apiClient.manageProjects().then((r) => {
              storages.value = Array.isArray(r && r.storages) ? r.storages : [];
              if (!storages.value.includes(storage.value)) storage.value = storages.value[0] || "";
            }).catch(() => { storages.value = []; });
          }
        }
      );

      function submit() {
        if (password.value && password.value !== password2.value) {
          pwError.value = "The passwords do not match.";
          return;
        }
        emit("create", {
          name: projectName.value.trim() || "berry-pastel-app",
          starterKit: starterKit.value,
          initGit: initGit.value,
          storage: storages.value.length ? storage.value : "",
          password: password.value
        });
        emit("close");
      }

      return { STARTER_KIT_OPTIONS, projectName, starterKit, initGit, storages, storage, password, password2, pwError, submit };
    },
    template: `
      <BaseModal :open="open" title="📁 New Project Template (Zero-CLI)" @close="$emit('close')">
        <div class="setup-section" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <span class="setup-label" style="margin:0">Already have a project on disk?</span>
          <button type="button" class="tool-pill" @click="$emit('load-folder')">📂 Load Folder from Disk…</button>
        </div>
        <div>
          <label class="setup-label" for="newProjectInput">Project Name</label>
          <input
            id="newProjectInput"
            v-model="projectName"
            type="text"
            class="pastel-input"
            placeholder="berry-pastel-app"
            @keydown.enter="submit"
          />
        </div>

        <div class="setup-section">
          <span class="setup-label">Choose Starter Kit</span>
          <div class="chip-row">
            <button
              v-for="kit in STARTER_KIT_OPTIONS"
              :key="kit.value"
              type="button"
              class="choice-chip"
              :class="{ selected: starterKit === kit.value }"
              @click="starterKit = kit.value"
            >{{ kit.label }}</button>
          </div>
          <p v-if="starterKit === 'Zero Template (Empty)'" class="launcher-desc" style="margin-top:6px;margin-bottom:0">
            Creates an empty workspace folder with no starter files and an isolated empty Git state (ready for remote pull).
          </p>
        </div>

        <div v-if="storages.length > 1" class="setup-section">
          <span class="setup-label">Storage</span>
          <div class="mbb-storage-choice">
            <button type="button" class="mbb-storage-card" :class="{ selected: storage === 'internal' }" @click="storage = 'internal'">
              <b>📦 Internal</b>
              <span class="mbb-pro">+ Full Linux: runs ELF programs, native and low-level projects</span>
              <span class="mbb-pro">+ Hidden from other apps and from other projects' terminals</span>
              <span class="mbb-con">− Files are moved in and out with DocumentsUI or a file manager such as X-plore (Mochi IDE storage)</span>
            </button>
            <button type="button" class="mbb-storage-card" :class="{ selected: storage === 'sdcard' }" @click="storage = 'sdcard'">
              <b>📱 User-friendly internal (/sdcard)</b>
              <span class="mbb-pro">+ Any file manager opens it (/sdcard/mochiide)</span>
              <span class="mbb-con">− Shared storage cannot run ELF programs: no native or low-level projects</span>
              <span class="mbb-con">− /home/&lt;project&gt; is only a link to /sdcard</span>
            </button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Password (optional)</span>
          <div class="mbb-pw-row">
            <input v-model="password" type="password" class="pastel-input" autocomplete="new-password" placeholder="No password" aria-label="Project password" />
            <input v-if="password" v-model="password2" type="password" class="pastel-input" autocomplete="new-password" placeholder="Repeat password" aria-label="Repeat password" @keydown.enter="submit" />
          </div>
          <p class="launcher-desc" style="margin:6px 0 0">Opening the project asks for it once; its terminals do not ask again.</p>
          <p v-if="pwError" class="mbb-pw-error">{{ pwError }}</p>
        </div>

        <div class="setup-section">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px">
            <input v-model="initGit" type="checkbox" />
            <span>Initialize clean empty Git repository (0 commits, 0 remotes, isolated from IDE repo)</span>
          </label>
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill" @click="$emit('load-folder')">📂 Load Folder…</button>
          <button type="button" class="tool-pill pill-newproj" @click="submit">✨ Create Project</button>
        </template>
      </BaseModal>
    `
  });
});
