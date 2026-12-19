window.__MBB.define("components/layout/TitleBar", (_require, _exports, module) => {
  const { defineComponent, ref, onMounted, onBeforeUnmount } = window.Vue;
  const extraKeys = _require("services/mobileExtraKeys");

  module.exports = defineComponent({
    name: "TitleBar",
    props: {
      primarySidebarVisible: { type: Boolean, default: true },
      bottomPanelVisible: { type: Boolean, default: false },
      rightPanelVisible: { type: Boolean, default: false },
      statusBarVisible: { type: Boolean, default: true },
      maximized: { type: Boolean, default: false },
      unsavedCount: { type: Number, default: 0 },
      hasActiveFile: { type: Boolean, default: false }
    },
    emits: [
      "save",
      "save-as",
      "toggle-auto-save",
      "minimize",
      "maximize",
      "reset",
      "close-window",
      "toggle-primary-sidebar",
      "toggle-panel",
      "toggle-right-panel",
      "toggle-status-bar",
      "reset-layout",
      "open-palette"
    ],
    setup(_props, { emit }) {
      const customizeOpen = ref(false);
      const wrapRef = ref(null);
      // ⌨ toggle: pins the mobile extra keys (and the phone keyboard) until tapped again
      const xkeysPinned = ref(extraKeys.isPinned());
      const xkeysMode = ref(extraKeys.getMode());
      const offPin = extraKeys.onPinnedChange((v) => { xkeysPinned.value = v; });
      const offMode = extraKeys.onModeChange((v) => { xkeysMode.value = v; });
      // Auto Save switch + Save / Save As (VS Code File menu, also Ctrl+S / Ctrl+Shift+S)
      const featureFlags = _require("services/featureFlags").flags;
      const saveAsTitle = _require("services/fileSave").hasAndroidSaveAs()
        ? "Save As… — pick a location in Files (DocumentsUI)"
        : "Save As… — save a copy of the file elsewhere";

      function toggleExtraKeys() {
        extraKeys.togglePinned();
      }

      function toggleCustomize() {
        customizeOpen.value = !customizeOpen.value;
      }

      function closeCustomize() {
        customizeOpen.value = false;
      }

      function runLayoutAction(eventName) {
        emit(eventName);
      }

      function handleDocPointerDown(e) {
        if (!customizeOpen.value) return;
        if (wrapRef.value && !wrapRef.value.contains(e.target)) {
          customizeOpen.value = false;
        }
      }

      function handleDocKeyDown(e) {
        if (e.key === "Escape" && customizeOpen.value) {
          customizeOpen.value = false;
        }
      }

      onMounted(() => {
        document.addEventListener("pointerdown", handleDocPointerDown);
        document.addEventListener("keydown", handleDocKeyDown);
      });

      onBeforeUnmount(() => {
        document.removeEventListener("pointerdown", handleDocPointerDown);
        document.removeEventListener("keydown", handleDocKeyDown);
        offPin();
        offMode();
      });

      return {
        customizeOpen,
        wrapRef,
        toggleCustomize,
        closeCustomize,
        xkeysPinned,
        xkeysMode,
        featureFlags,
        saveAsTitle,
        toggleExtraKeys,
        runLayoutAction
      };
    },
    template: `
      <header class="mbb-titlebar">
        <div class="title-text">
          <span class="title-deco" aria-hidden="true">· · ✧ ☆ </span>WELCOME TO MBBIDE — MOCHIBERRY BUNDLE IDE<span class="title-deco" aria-hidden="true"> ★ ☆ ✧ · ·</span>
        </div>
        <div ref="wrapRef" class="titlebar-layout-controls" role="toolbar" aria-label="Layout Controls">
          <button
            type="button"
            class="layout-btn xkeys-toggle"
            :class="{ active: xkeysPinned }"
            :title="xkeysPinned ? 'Sembunyikan keyboard tambahan' : 'Tampilkan keyboard tambahan permanen (ESC · CTRL · ALT · F1–F12)'"
            :aria-pressed="xkeysPinned ? 'true' : 'false'"
            @pointerdown.prevent
            @mousedown.prevent
            @click="toggleExtraKeys"
          >
            <svg class="titlebar-layout-vector ico-emoji" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="3" width="13" height="10" rx="1" stroke="currentColor" stroke-width="1.6"/>
              <path d="M4 6h1m2 0h1m2 0h1m-7 2h1m2 0h1m2 0h1m-6 2h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="square"/>
            </svg>
            <i class="ico-code codicon codicon-keyboard" aria-hidden="true"></i>
          </button>
          <button
            v-if="!featureFlags.autoSave && unsavedCount"
            type="button"
            class="layout-btn save-btn"
            :title="'Save (Ctrl+S) — ' + unsavedCount + ' unsaved file(s)'"
            @pointerdown.prevent
            @mousedown.prevent
            @click="$emit('save')"
          ><span class="ico-emoji" aria-hidden="true">💾</span><i class="ico-code codicon codicon-save" aria-hidden="true"></i><span class="save-count">{{ unsavedCount }}</span></button>
          <button
            v-if="hasActiveFile"
            type="button"
            class="layout-btn"
            :title="saveAsTitle"
            @pointerdown.prevent
            @mousedown.prevent
            @click="$emit('save-as')"
          ><span class="ico-emoji" aria-hidden="true">📤</span><i class="ico-code codicon codicon-save-as" aria-hidden="true"></i></button>
          <button
            type="button"
            role="switch"
            class="autosave-switch"
            :class="{ on: featureFlags.autoSave }"
            :aria-checked="featureFlags.autoSave ? 'true' : 'false'"
            :title="featureFlags.autoSave ? 'Auto Save on — files are saved as you type' : 'Auto Save off — save with Ctrl+S'"
            @pointerdown.prevent
            @mousedown.prevent
            @click="$emit('toggle-auto-save')"
          >
            <span class="autosave-label">Auto Save</span>
            <span class="autosave-track"><span class="autosave-knob"></span></span>
          </button>
          <div class="layout-customize-wrap">
            <button
              type="button"
              class="layout-btn"
              :class="{ active: customizeOpen }"
              title="Customize Layout..."
              aria-haspopup="menu"
              :aria-expanded="customizeOpen ? 'true' : 'false'"
              @click.stop="toggleCustomize"
            >
              <span class="layout-ic customize ico-emoji">
                <i class="lic-bar"></i>
                <i class="lic-pane"></i>
              </span>
              <i class="ico-code codicon codicon-layout" aria-hidden="true"></i>
            </button>

            <div v-if="customizeOpen" class="titlebar-customize-popover" role="menu" @click.stop>
              <div class="tcp-header">
                <span class="tcp-title">Customize Layout</span>
                <button
                  type="button"
                  class="tcp-reset-ic"
                  title="Reset Layout"
                  @click="runLayoutAction('reset-layout'); closeCustomize()"
                ><span class="ico-emoji" aria-hidden="true">↺</span><i class="ico-code codicon codicon-history" aria-hidden="true"></i></button>
              </div>
              <button type="button" class="tcp-item" role="menuitemcheckbox" :aria-checked="primarySidebarVisible" @click="runLayoutAction('toggle-primary-sidebar')">
                <span class="tcp-check ico-emoji" aria-hidden="true">{{ primarySidebarVisible ? "✓" : "" }}</span>
                <i v-if="primarySidebarVisible" class="tcp-check ico-code codicon codicon-check" aria-hidden="true"></i>
                <span class="tcp-label">Primary Side Bar</span>
                <span class="tcp-shortcut">Ctrl+B</span>
              </button>
              <button type="button" class="tcp-item" role="menuitemcheckbox" :aria-checked="bottomPanelVisible" @click="runLayoutAction('toggle-panel')">
                <span class="tcp-check ico-emoji" aria-hidden="true">{{ bottomPanelVisible ? "✓" : "" }}</span>
                <i v-if="bottomPanelVisible" class="tcp-check ico-code codicon codicon-check" aria-hidden="true"></i>
                <span class="tcp-label">Panel</span>
                <span class="tcp-shortcut">Ctrl+J</span>
              </button>
              <button type="button" class="tcp-item" role="menuitemcheckbox" :aria-checked="rightPanelVisible" @click="runLayoutAction('toggle-right-panel')">
                <span class="tcp-check ico-emoji" aria-hidden="true">{{ rightPanelVisible ? "✓" : "" }}</span>
                <i v-if="rightPanelVisible" class="tcp-check ico-code codicon codicon-check" aria-hidden="true"></i>
                <span class="tcp-label">Secondary Side Bar (Agent)</span>
                <span class="tcp-shortcut">Ctrl+Alt+B</span>
              </button>
              <button type="button" class="tcp-item" role="menuitemcheckbox" :aria-checked="statusBarVisible" @click="runLayoutAction('toggle-status-bar')">
                <span class="tcp-check ico-emoji" aria-hidden="true">{{ statusBarVisible ? "✓" : "" }}</span>
                <i v-if="statusBarVisible" class="tcp-check ico-code codicon codicon-check" aria-hidden="true"></i>
                <span class="tcp-label">Status Bar</span>
                <span class="tcp-shortcut"></span>
              </button>
              <div class="tcp-sep"></div>
              <button type="button" class="tcp-item" role="menuitem" @click="runLayoutAction('reset-layout'); closeCustomize()">
                <span class="tcp-check ico-emoji" aria-hidden="true">↺</span>
                <i class="tcp-check ico-code codicon codicon-history" aria-hidden="true"></i>
                <span class="tcp-label">Reset Layout</span>
                <span class="tcp-shortcut"></span>
              </button>
            </div>
          </div>

          <button
            type="button"
            class="layout-btn"
            :class="{ active: primarySidebarVisible }"
            title="Toggle Primary Side Bar (Ctrl+B)"
            @click="$emit('toggle-primary-sidebar')"
          >
            <span class="layout-ic left ico-emoji"></span>
            <i :class="['ico-code', 'codicon', primarySidebarVisible ? 'codicon-layout-sidebar-left' : 'codicon-layout-sidebar-left-off']" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="layout-btn"
            :class="{ active: bottomPanelVisible }"
            title="Toggle Panel (Ctrl+J)"
            @click="$emit('toggle-panel')"
          >
            <span class="layout-ic bottom ico-emoji"></span>
            <i :class="['ico-code', 'codicon', bottomPanelVisible ? 'codicon-layout-panel' : 'codicon-layout-panel-off']" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="layout-btn"
            :class="{ active: rightPanelVisible }"
            title="Toggle Agent / Secondary Side Bar (Ctrl+Alt+B)"
            @click="$emit('toggle-right-panel')"
          >
            <span class="layout-ic right ico-emoji"></span>
            <i :class="['ico-code', 'codicon', rightPanelVisible ? 'codicon-layout-sidebar-right' : 'codicon-layout-sidebar-right-off']" aria-hidden="true"></i>
          </button>
        </div>

        <span class="titlebar-controls-divider" aria-hidden="true"></span>

        <div class="win-controls">
          <button type="button" class="win-btn search" title="Search files &amp; commands (F1 / Ctrl+P)" aria-label="Search files and commands" @click="$emit('open-palette')">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="2"/>
              <path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </button>
          <button type="button" class="win-btn" title="Minimize" aria-label="Minimize" @click="$emit('minimize')">
            <svg class="win-control-vector ico-emoji" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 11.5h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="square"/>
            </svg>
            <i class="codicon codicon-chrome-minimize ico-code" aria-hidden="true"></i>
          </button>
          <button
            type="button"
            class="win-btn"
            :class="{ restore: maximized }"
            :title="maximized ? 'Restore' : 'Maximize'"
            :aria-label="maximized ? 'Restore' : 'Maximize'"
            @click="$emit('maximize')"
          >
            <svg v-if="maximized" class="win-control-vector ico-emoji" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5.5 2.5h8v8M10.5 5.5h-8v8h8z" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"/>
            </svg>
            <svg v-else class="win-control-vector ico-emoji" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3.5 3.5h9v9h-9z" stroke="currentColor" stroke-width="2" stroke-linejoin="miter"/>
            </svg>
            <i :class="['codicon', maximized ? 'codicon-chrome-restore' : 'codicon-chrome-maximize', 'ico-code']" aria-hidden="true"></i>
          </button>
          <button type="button" class="win-btn close" title="Close" aria-label="Close" @click="$emit('close-window')">
            <svg class="win-control-vector ico-emoji" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
            </svg>
            <i class="codicon codicon-chrome-close ico-code" aria-hidden="true"></i>
          </button>
        </div>
      </header>
    `
  });
});
