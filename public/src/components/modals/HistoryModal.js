window.__MBB.define("components/modals/HistoryModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "HistoryModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      historyItems: { type: Array, required: true }
    },
    emits: ["close"],
    template: `
      <BaseModal :open="open" title="🕒 Local File History (Auto-Snapshot)" @close="$emit('close')">
        <div v-for="item in historyItems" :key="item.id" class="setup-section">
          <strong>{{ item.title }}</strong>
          <p class="history-desc">{{ item.description }}</p>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-history" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
