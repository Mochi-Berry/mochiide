window.__MBB.define("components/modals/NewFolderModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "NewFolderModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "create"],
    setup(props, { emit }) {
      const folderPath = ref("");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) folderPath.value = "";
        }
      );

      function submit() {
        if (!folderPath.value.trim()) return;
        emit("create", folderPath.value.trim());
        emit("close");
      }

      return { folderPath, submit };
    },
    template: `
      <BaseModal :open="open" title="📁 New Folder in Workspace" @close="$emit('close')">
        <label class="setup-label" for="newFolderInput">
          Folder Path (e.g. src/components or utils)
        </label>
        <input
          id="newFolderInput"
          v-model="folderPath"
          type="text"
          class="pastel-input"
          placeholder="src/components"
          @keydown.enter="submit"
        />
        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-newproj" @click="submit">+ Create Folder</button>
        </template>
      </BaseModal>
    `
  });
});
