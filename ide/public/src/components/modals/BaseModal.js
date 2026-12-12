window.__MBB.define("components/modals/BaseModal", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "BaseModal",
    props: {
      open: { type: Boolean, default: false },
      title: { type: String, required: true },
      modalClass: { type: String, default: "" }
    },
    emits: ["close"],
    template: `
      <div
        v-if="open"
        class="modal-backdrop"
        role="dialog"
        aria-modal="true"
        @click.self="$emit('close')"
      >
        <div class="pastel-modal" :class="modalClass">
          <div class="modal-head">
            <span>{{ title }}</span>
            <button type="button" class="win-btn close" aria-label="Close" @click="$emit('close')">×</button>
          </div>
          <div class="modal-body">
            <slot />
          </div>
          <div v-if="$slots.footer" class="modal-foot">
            <slot name="footer" />
          </div>
        </div>
      </div>
    `
  });
});
