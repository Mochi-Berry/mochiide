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

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) {
            projectName.value = "berry-pastel-app";
            initGit.value = false;
          }
        }
      );

      function submit() {
        emit("create", {
          name: projectName.value.trim() || "berry-pastel-app",
          starterKit: starterKit.value,
          initGit: initGit.value
        });
        emit("close");
      }

      return { STARTER_KIT_OPTIONS, projectName, starterKit, initGit, submit };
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
