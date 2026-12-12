window.__MBB.define("components/common/ContextMenu", (_require, _exports, module) => {
  const { defineComponent, nextTick, onBeforeUnmount, reactive, ref, watch } = window.Vue;

  const MARGIN = 8;

  /* Visible box the menu must stay inside: the viewport above the soft keyboard
   * (visualViewport), the Mochi IDE window (.mbb-window) and above the extra keys bar. */
  function visibleBounds() {
    const vv = window.visualViewport;
    const b = vv
      ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height }
      : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const win = document.querySelector(".mbb-window");
    if (win) {
      const r = win.getBoundingClientRect();
      if (r.width > 120 && r.height > 120) {
        b.left = Math.max(b.left, r.left);
        b.top = Math.max(b.top, r.top);
        b.right = Math.min(b.right, r.right);
        b.bottom = Math.min(b.bottom, r.bottom);
      }
    }
    const bar = document.querySelector(".mbb-xkeys");
    if (bar && document.documentElement.classList.contains("mbb-xkeys-on")) {
      const r = bar.getBoundingClientRect();
      if (r.height > 0 && r.top > b.top + 120) b.bottom = Math.min(b.bottom, r.top);
    }
    return b;
  }

  module.exports = defineComponent({
    name: "ContextMenu",
    props: {
      open: { type: Boolean, default: false },
      x: { type: Number, default: 0 },
      y: { type: Number, default: 0 },
      items: { type: Array, default: () => [] },
      avoid: { type: Object, default: null },
      seq: { type: Number, default: 0 }
    },
    emits: ["close"],
    setup(props, { emit }) {
      const menuRef = ref(null);
      const pos = reactive({ left: 0, top: 0, maxHeight: 0, ready: false });

      /*
       * Smart collision: measure the rendered menu, then
       *   x: right of the pointer -> flipped to its left -> shifted inside;
       *   y: below the pointer -> flipped above -> shifted inside -> capped + scrollable;
       *   with `avoid` (terminal selection): above the block, else below it, else the bigger side.
       */
      async function place() {
        pos.ready = false;
        pos.left = props.x;
        pos.top = props.y;
        pos.maxHeight = 0;
        await nextTick();
        const el = menuRef.value;
        if (!el || !props.open) return;
        const b = visibleBounds();
        const availH = Math.max(120, b.bottom - b.top - MARGIN * 2);
        el.style.maxHeight = `${availH}px`;
        el.scrollTop = 0;
        const r = el.getBoundingClientRect();
        // a transformed ancestor makes `fixed` relative to it: keep the measured offset
        const dx = r.left - props.x;
        const dy = r.top - props.y;
        const w = r.width;
        const h = Math.min(el.scrollHeight + 2, availH);

        let left = props.x;
        if (left + w > b.right - MARGIN) left = props.x - w;
        if (left < b.left + MARGIN) left = Math.max(b.left + MARGIN, b.right - MARGIN - w);
        left = Math.max(b.left + MARGIN, Math.min(left, b.right - MARGIN - w));

        const minTop = b.top + MARGIN;
        const maxBottom = b.bottom - MARGIN;
        let top;
        let maxHeight = availH;
        const a = props.avoid;
        if (a) {
          const spaceAbove = a.top - MARGIN - minTop;
          const spaceBelow = maxBottom - (a.bottom + MARGIN);
          if (h <= spaceAbove) top = a.top - MARGIN - h;
          else if (h <= spaceBelow) top = a.bottom + MARGIN;
          else if (spaceAbove >= spaceBelow) { maxHeight = Math.max(120, spaceAbove); top = a.top - MARGIN - Math.min(h, maxHeight); }
          else { maxHeight = Math.max(120, spaceBelow); top = a.bottom + MARGIN; }
        } else if (props.y + h <= maxBottom) {
          top = props.y;
        } else if (props.y - h >= minTop) {
          top = props.y - h;
        } else {
          top = Math.max(minTop, maxBottom - h); // taller than both sides: shift, cap, scroll
        }
        top = Math.max(minTop, Math.min(top, maxBottom - Math.min(h, maxHeight)));

        pos.left = Math.round(left - dx);
        pos.top = Math.round(top - dy);
        pos.maxHeight = Math.round(Math.min(maxHeight, maxBottom - top));
        pos.ready = true;
      }

      watch(() => [props.open, props.seq, props.x, props.y], () => { if (props.open) place(); }, { immediate: true });

      const onViewportChange = () => { if (props.open) place(); };
      window.addEventListener("resize", onViewportChange);
      if (window.visualViewport) window.visualViewport.addEventListener("resize", onViewportChange);
      onBeforeUnmount(() => {
        window.removeEventListener("resize", onViewportChange);
        if (window.visualViewport) window.visualViewport.removeEventListener("resize", onViewportChange);
      });

      function handleSelect(item) {
        try { _require("services/ideTrace").trace("MENU.select", { label: item.label, disabled: item.disabled ? "yes" : undefined }); } catch { /* no trace */ }
        if (item.disabled) return;
        emit("close");
        if (typeof item.action === "function") {
          item.action();
        }
      }
      return { handleSelect, menuRef, pos };
    },
    template: `
      <div
        v-if="open"
        ref="menuRef"
        class="pastel-popup-menu"
        role="menu"
        :style="{
          left: pos.left + 'px',
          top: pos.top + 'px',
          maxHeight: pos.maxHeight ? pos.maxHeight + 'px' : null,
          visibility: pos.ready ? 'visible' : 'hidden'
        }"
        @click.stop
        @contextmenu.prevent
        @touchmove.stop
        @wheel.stop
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
              <span v-if="item.icon" class="popup-ctx-icon" aria-hidden="true">{{ item.icon }}</span>
              <span>{{ item.label }}</span>
            </span>
            <span v-if="item.shortcut" class="popup-shortcut">{{ item.shortcut }}</span>
          </button>
        </template>
      </div>
    `
  });
});
