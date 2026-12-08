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
    emits: ["close", "create"],
    setup(props, { emit }) {
      const projectName = ref("berry-pastel-app");
      const starterKit = ref("Vue + Crystallium UI");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) projectName.value = "berry-pastel-app";
        }
      );

      function submit() {
        emit("create", {
          name: projectName.value.trim() || "berry-pastel-app",
          starterKit: starterKit.value
        });
        emit("close");
      }

      return { STARTER_KIT_OPTIONS, projectName, starterKit, submit };
    },
    template: `
      <BaseModal :open="open" title="📁 New Project Template (Zero-CLI)" @close="$emit('close')">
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
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-newproj" @click="submit">✨ Create Project</button>
        </template>
      </BaseModal>
    `
  });
});
