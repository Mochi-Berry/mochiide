window.__MBB.define("components/modals/RenameModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "RenameModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      targetFile: { type: Object, default: null }
    },
    emits: ["close", "rename"],
    setup(props, { emit }) {
      const nextPath = ref("");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen && props.targetFile) {
            nextPath.value = props.targetFile.path || "";
          }
        }
      );

      function submit() {
        if (!props.targetFile || !nextPath.value.trim()) return;
        emit("rename", {
          key: props.targetFile.key,
          newPath: nextPath.value.trim()
        });
        emit("close");
      }

      return { nextPath, submit };
    },
    template: `
      <BaseModal :open="open" title="✏️ Rename File" @close="$emit('close')">
        <label class="setup-label" for="renameFileInput">New File Path</label>
        <input
          id="renameFileInput"
          v-model="nextPath"
          type="text"
          class="pastel-input"
          @keydown.enter="submit"
        />
        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-settings" @click="submit">✓ Save Name</button>
        </template>
      </BaseModal>
    `
  });
});
