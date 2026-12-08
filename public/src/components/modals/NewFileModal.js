window.__MBB.define("components/modals/NewFileModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "NewFileModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      initialPrefix: { type: String, default: "" }
    },
    emits: ["close", "create"],
    setup(props, { emit }) {
      const fileName = ref("");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) {
            fileName.value = props.initialPrefix || "";
          }
        }
      );

      function submit() {
        if (!fileName.value.trim()) return;
        emit("create", fileName.value.trim());
        emit("close");
      }

      return { fileName, submit };
    },
    template: `
      <BaseModal :open="open" title="📄 New File in Workspace" @close="$emit('close')">
        <label class="setup-label" for="newFileInput">
          New File Name (e.g. src/helper.js or native/mod.c)
        </label>
        <input
          id="newFileInput"
          v-model="fileName"
          type="text"
          class="pastel-input"
          placeholder="src/kawaii.js"
          @keydown.enter="submit"
        />
        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-newfile" @click="submit">+ Create File</button>
        </template>
      </BaseModal>
    `
  });
});
