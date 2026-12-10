window.__MBB.define("components/workbench/SpiralSpine", (_require, _exports, module) => {
  const { defineComponent, onBeforeUnmount, onMounted, ref } = window.Vue;

  module.exports = defineComponent({
    name: "SpiralSpine",
    setup() {
      const spineRef = ref(null);
      const ringCount = ref(6);
      let observer = null;

      function updateRingCount(height) {
        if (!height || height < 90) {
          ringCount.value = 0;
          return;
        }
        ringCount.value = Math.max(2, Math.floor(height / 54));
      }

      onMounted(() => {
        const el = spineRef.value;
        if (!el) return;
        updateRingCount(el.clientHeight);
        if (typeof ResizeObserver === "function") {
          observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
              updateRingCount(entry.contentRect.height);
            }
          });
          observer.observe(el);
        }
      });

      onBeforeUnmount(() => {
        if (observer) {
          observer.disconnect();
          observer = null;
        }
      });

      return { spineRef, ringCount };
    },
    template: `
      <div ref="spineRef" class="spiral-spine" aria-hidden="true">
        <span v-for="ring in ringCount" :key="ring" class="spiral-ring"></span>
      </div>
    `
  });
});
