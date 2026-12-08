window.__MBB.define("components/workbench/MascotPolaroids", (_require, _exports, module) => {
  const { defineComponent, ref } = window.Vue;

  module.exports = defineComponent({
    name: "MascotPolaroids",
    props: {
      bubbleBerry: { type: String, required: true },
      bubbleChan: { type: String, required: true },
      customImages: { type: Object, required: true }
    },
    emits: ["pick-mascot"],
    setup(_props, { emit }) {
      const fileInputRef = ref(null);
      const pendingSlot = ref(null);

      function triggerPicker(slot) {
        pendingSlot.value = slot;
        fileInputRef.value?.click();
      }

      function onFileSelected(event) {
        const file = event.target.files?.[0];
        if (file && pendingSlot.value) {
          emit("pick-mascot", { slot: pendingSlot.value, file });
        }
        event.target.value = "";
      }

      return { fileInputRef, triggerPicker, onFileSelected };
    },
    template: `
      <div class="polaroid-box" title="Click a photo card to replace the mascot PNG image">
        <div class="polaroid-card polaroid-berry" @click="triggerPicker('berry')">
          <span class="washi-tape tape-pink"></span>
          <span class="speech-bubble">{{ bubbleBerry }}</span>
          <div class="photo-frame">
            <img v-if="customImages.berry" :src="customImages.berry" alt="Mochi Berry Mascot" />
            <svg v-else viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
              <ellipse cx="24" cy="68" rx="14" ry="24" fill="#ffadd2" stroke="#4b3652" stroke-width="3.2" />
              <ellipse cx="96" cy="68" rx="14" ry="24" fill="#ffadd2" stroke="#4b3652" stroke-width="3.2" />
              <circle cx="31" cy="45" r="6" fill="#a8e2ff" stroke="#4b3652" stroke-width="2.4" />
              <circle cx="89" cy="45" r="6" fill="#a8e2ff" stroke="#4b3652" stroke-width="2.4" />
              <path d="M36 116 C38 94, 82 94, 84 116 Z" fill="#ffffff" stroke="#4b3652" stroke-width="3.2" />
              <path d="M48 96 L60 108 L72 96" fill="#ffd9ec" stroke="#4b3652" stroke-width="2.4" />
              <circle cx="60" cy="105" r="4" fill="#ff8ec3" stroke="#4b3652" stroke-width="2" />
              <rect x="33" y="34" width="54" height="54" rx="25" fill="#ffede3" stroke="#4b3652" stroke-width="3.2" />
              <path d="M31 56 C30 24, 90 24, 89 56 C82 44, 73 43, 66 53 C61 42, 54 42, 49 53 C42 43, 35 45, 31 56 Z" fill="#ffadd2" stroke="#4b3652" stroke-width="3.2" />
              <ellipse cx="46" cy="65" rx="6.2" ry="7.8" fill="#3a4c7a" />
              <ellipse cx="74" cy="65" rx="6.2" ry="7.8" fill="#3a4c7a" />
              <circle cx="44" cy="62" r="2.4" fill="#ffffff" />
              <circle cx="72" cy="62" r="2.4" fill="#ffffff" />
              <circle cx="48" cy="68" r="1.3" fill="#9ee0ff" />
              <circle cx="76" cy="68" r="1.3" fill="#9ee0ff" />
              <ellipse cx="39" cy="74" rx="4.5" ry="2.4" fill="#ffa3c4" opacity="0.75" />
              <ellipse cx="81" cy="74" rx="4.5" ry="2.4" fill="#ffa3c4" opacity="0.75" />
              <path d="M56 76 Q60 80 64 76" fill="none" stroke="#4b3652" stroke-width="2.4" stroke-linecap="round" />
            </svg>
          </div>
          <div class="polaroid-label">Mochi Berry ★</div>
        </div>

        <div class="polaroid-card polaroid-chan" @click="triggerPicker('chan')">
          <span class="washi-tape tape-blue"></span>
          <span class="speech-bubble">{{ bubbleChan }}</span>
          <div class="photo-frame">
            <img v-if="customImages.chan" :src="customImages.chan" alt="Mochi Chan Mascot" />
            <svg v-else viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
              <path d="M27 64 C25 26, 95 26, 93 64 C95 82, 85 88, 78 85 L42 85 C35 88, 25 82, 27 64 Z" fill="#ffe794" stroke="#4b3652" stroke-width="3.2" />
              <path d="M36 116 C38 94, 82 94, 84 116 Z" fill="#d4f0ff" stroke="#4b3652" stroke-width="3.2" />
              <path d="M49 96 L60 107 L71 96" fill="#ffffff" stroke="#4b3652" stroke-width="2.4" />
              <rect x="34" y="36" width="52" height="52" rx="24" fill="#ffede3" stroke="#4b3652" stroke-width="3.2" />
              <path d="M32 56 C34 26, 86 26, 88 56 C78 46, 68 48, 60 54 C52 48, 42 46, 32 56 Z" fill="#ffe794" stroke="#4b3652" stroke-width="3.2" />
              <polygon points="82,42 84,46 88,46 85,49 86,53 82,50 78,53 79,49 76,46 80,46" fill="#ff94c8" stroke="#4b3652" stroke-width="1.5" />
              <ellipse cx="47" cy="66" rx="5.8" ry="7.4" fill="#33628f" />
              <ellipse cx="73" cy="66" rx="5.8" ry="7.4" fill="#33628f" />
              <circle cx="45" cy="63" r="2.3" fill="#ffffff" />
              <circle cx="71" cy="63" r="2.3" fill="#ffffff" />
              <ellipse cx="40" cy="75" rx="4.5" ry="2.4" fill="#ffa3c4" opacity="0.75" />
              <ellipse cx="80" cy="75" rx="4.5" ry="2.4" fill="#ffa3c4" opacity="0.75" />
              <circle cx="60" cy="77" r="2.6" fill="#ff8ec3" stroke="#4b3652" stroke-width="1.8" />
            </svg>
          </div>
          <div class="polaroid-label">Mochi Chan ♪</div>
        </div>

        <input ref="fileInputRef" type="file" accept="image/*" hidden @change="onFileSelected" />
      </div>
    `
  });
});
