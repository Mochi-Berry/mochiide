window.__MBB.define("components/modals/GitCloneModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "GitCloneModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "clone"],
    setup(props, { emit }) {
      const repoUrl = ref("https://github.com/Archana-Berry-Studio/libmochiberry.git");
      const branch = ref("main");

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen && !repoUrl.value) {
            repoUrl.value = "https://github.com/Archana-Berry-Studio/libmochiberry.git";
          }
        }
      );

      function submit() {
        if (!repoUrl.value.trim()) return;
        emit("clone", {
          repoUrl: repoUrl.value.trim(),
          branch: branch.value.trim() || "main"
        });
        emit("close");
      }

      return { repoUrl, branch, submit };
    },
    template: `
      <BaseModal :open="open" title="🔗 Clone Git Repository into Workspace" @close="$emit('close')">
        <div>
          <label class="setup-label" for="gitRepoUrlInput">Repository URL</label>
          <input
            id="gitRepoUrlInput"
            v-model="repoUrl"
            type="text"
            class="pastel-input"
            placeholder="https://github.com/org/repo.git"
            @keydown.enter="submit"
          />
        </div>

        <div>
          <label class="setup-label" for="gitBranchInput">Branch (optional)</label>
          <input
            id="gitBranchInput"
            v-model="branch"
            type="text"
            class="pastel-input"
            placeholder="main"
            @keydown.enter="submit"
          />
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-setup" @click="submit">🔗 Clone Repository</button>
        </template>
      </BaseModal>
    `
  });
});
