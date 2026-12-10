window.__MBB.define("components/modals/SettingsModal", (require, _exports, module) => {
  const {
    FONT_SIZE_OPTIONS,
    MASCOT_MOOD_OPTIONS
  } = require("constants/ideDefaults");
  const BaseModal = require("components/modals/BaseModal");
  const extraKeys = require("services/mobileExtraKeys");
  const { defineComponent, ref, onBeforeUnmount } = window.Vue;

  const EXTRA_KEYS_OPTIONS = [
    { value: "auto", label: "📱 Auto (HP & tablet)" },
    { value: "always", label: "⌨️ Selalu tampil" },
    { value: "off", label: "🚫 Mati" }
  ];

  module.exports = defineComponent({
    name: "SettingsModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      fontSize: { type: String, required: true },
      mascotMood: { type: String, required: true },
      availableThemes: { type: Array, default: () => [] },
      activeTheme: { type: Object, default: null },
      panelStyleOverride: { type: String, default: "auto" },
      extBusy: { type: Boolean, default: false },
      extMessage: { type: String, default: "" },
      extError: { type: String, default: "" }
    },
    emits: [
      "close",
      "update:fontSize",
      "update:mascotMood",
      "apply-theme",
      "set-panel-style",
      "upload-theme-zip",
      "delete-theme",
      "export-theme-zip"
    ],
    setup(_props, { emit }) {
      const zipInputRef = ref(null);
      const extraKeysMode = ref(extraKeys.getMode());
      const stopWatchingMode = extraKeys.onModeChange((m) => { extraKeysMode.value = m; });
      onBeforeUnmount(stopWatchingMode);

      function setExtraKeysMode(m) {
        extraKeys.setMode(m);
      }

      function triggerZipImport() {
        zipInputRef.value?.click();
      }

      function onZipSelected(event) {
        const file = event.target?.files?.[0];
        if (file) {
          emit("upload-theme-zip", file);
        }
        if (event.target) event.target.value = "";
      }

      return {
        FONT_SIZE_OPTIONS,
        MASCOT_MOOD_OPTIONS,
        EXTRA_KEYS_OPTIONS,
        extraKeysMode,
        setExtraKeysMode,
        zipInputRef,
        triggerZipImport,
        onZipSelected
      };
    },
    template: `
      <BaseModal :open="open" title="⚙️ Settings & Theme Studio (.zip)" @close="$emit('close')">
        <input
          ref="zipInputRef"
          type="file"
          accept=".zip,.vsix,.json"
          style="display:none"
          @change="onZipSelected"
        />

        <div class="setup-section">
          <span class="setup-label">Theme Studio (.zip / .json — Dedicated Theme Installer)</span>
          <div class="chip-row">
            <span
              v-for="th in availableThemes"
              :key="th.id"
              class="theme-chip-wrap"
            >
              <button
                type="button"
                class="choice-chip"
                :class="{ selected: activeTheme && activeTheme.id === th.id }"
                @click="$emit('apply-theme', th)"
              >{{ th.uiTheme === 'vs-dark' ? '🌑' : th.id === 'y2k-pastel-default' ? '🎀' : '☀️' }} {{ th.label }}</button>
              <button
                v-if="!th.builtin && th.dirName"
                type="button"
                class="mini-icon-btn"
                title="Remove Custom Theme"
                @click="$emit('delete-theme', th.dirName)"
              >×</button>
            </span>
          </div>
          <div class="chip-row" style="margin-top:6px">
            <button
              type="button"
              class="tool-pill pill-new"
              :disabled="extBusy"
              @click="triggerZipImport"
            >📦 Import Theme (.zip / .vsix / .json)</button>
            <button
              type="button"
              class="tool-pill pill-load"
              :disabled="extBusy"
              @click="$emit('export-theme-zip', activeTheme?.extId || '')"
            >⬇️ Export Active Theme (.zip)</button>
          </div>
          <div v-if="extError" class="search-error-banner" style="margin-top:6px">{{ extError }}</div>
          <div v-if="extMessage" class="search-status-banner" style="margin-top:6px">{{ extMessage }}</div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Workbench Panel Style</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'auto' }"
              @click="$emit('set-panel-style', 'auto')"
            >✨ Auto (Follow Theme)</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'vscode-100' }"
              @click="$emit('set-panel-style', 'vscode-100')"
            >📐 100% VS Code Flat Panels</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'y2k-pastel' }"
              @click="$emit('set-panel-style', 'y2k-pastel')"
            >🍓 Y2K Pastel Scrapbook</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Editor Font Size</span>
          <div class="chip-row">
            <button
              v-for="opt in FONT_SIZE_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: fontSize === opt.value }"
              @click="$emit('update:fontSize', opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Polaroid Mascot Expression Style</span>
          <div class="chip-row">
            <button
              v-for="opt in MASCOT_MOOD_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: mascotMood === opt.value }"
              @click="$emit('update:mascotMood', opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Mobile Extra Keys (ESC · FN F1–F12 · CTRL · ALT · SHIFT · ⇥ · arrows)</span>
          <div class="chip-row">
            <button
              v-for="opt in EXTRA_KEYS_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: extraKeysMode === opt.value }"
              @click="setExtraKeysMode(opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-settings" @click="$emit('close')">Done</button>
        </template>
      </BaseModal>
    `
  });
});
