window.__MBB.define("components/modals/QrCodeModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, computed, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "QrCodeModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      title: { type: String, default: "Scan to connect" },
      urls: { type: Array, default: () => [] },
      note: { type: String, default: "" }
    },
    emits: ["close"],
    setup(props) {
      const activeIndex = ref(0);
      const svg = ref("");
      const error = ref("");

      const active = computed(() => props.urls[activeIndex.value] || props.urls[0] || null);

      function render() {
        error.value = "";
        svg.value = "";
        const target = active.value;
        if (!target || !target.url) {
          error.value = "No reachable address yet — connect this machine to Wi-Fi or turn the hotspot on.";
          return;
        }
        const qrcode = window.qrcode;
        if (typeof qrcode !== "function") {
          error.value = "QR encoder failed to load (public/vendor/qrcode.js). Copy the address instead.";
          return;
        }
        try {
          const qr = qrcode(0, "M");
          qr.addData(String(target.url));
          qr.make();
          svg.value = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
        } catch (err) {
          error.value = String(err && err.message ? err.message : err);
        }
      }

      watch(() => [props.open, props.urls, activeIndex.value], () => {
        if (props.open) render();
      }, { deep: true });

      function copy() {
        const target = active.value;
        if (target && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(target.url).catch(() => {});
        }
      }

      function pick(i) {
        activeIndex.value = i;
        render();
      }

      return { activeIndex, active, svg, error, copy, pick };
    },
    template: `
      <BaseModal :open="open" :title="title" @close="$emit('close')">
        <div class="qr-window">
          <div v-if="urls.length > 1" class="chip-row">
            <button
              v-for="(u, i) in urls"
              :key="u.url"
              type="button"
              class="choice-chip"
              :class="{ selected: activeIndex === i }"
              @click="pick(i)"
            >{{ u.kind === 'hotspot' ? '📶 Hotspot' : '🌐 LAN' }} · {{ u.address }}</button>
          </div>

          <div v-if="svg" class="qr-frame" v-html="svg"></div>
          <p v-if="error" class="launcher-desc">{{ error }}</p>

          <div v-if="active" class="qr-address">
            <code>{{ active.url }}</code>
            <button type="button" class="mini-icon-btn" title="Copy address" @click="copy">⧉</button>
          </div>

          <p v-if="note" class="launcher-desc">{{ note }}</p>
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
