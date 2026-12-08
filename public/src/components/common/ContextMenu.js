window.__MBB.define("components/common/ContextMenu", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "ContextMenu",
    props: {
      open: { type: Boolean, default: false },
      x: { type: Number, default: 0 },
      y: { type: Number, default: 0 },
      items: { type: Array, default: () => [] }
    },
    emits: ["close"],
    setup(_props, { emit }) {
      function handleSelect(item) {
        if (item.disabled) return;
        emit("close");
        if (typeof item.action === "function") {
          item.action();
        }
      }
      return { handleSelect };
    },
    template: `
      <div
        v-if="open"
        class="pastel-popup-menu"
        role="menu"
        :style="{ left: x + 'px', top: y + 'px' }"
        @click.stop
        @contextmenu.prevent
      >
        <template v-for="(item, idx) in items" :key="idx">
          <div v-if="item.divider" class="popup-divider"></div>
          <button
            v-else
            type="button"
            role="menuitem"
            class="popup-item"
            :class="{ danger: item.danger }"
            :disabled="Boolean(item.disabled)"
            @click="handleSelect(item)"
          >
            <span class="popup-item-left">
              <span v-if="item.icon">{{ item.icon }}</span>
              <span>{{ item.label }}</span>
            </span>
            <span v-if="item.shortcut" class="popup-shortcut">{{ item.shortcut }}</span>
          </button>
        </template>
      </div>
    `
  });
});
