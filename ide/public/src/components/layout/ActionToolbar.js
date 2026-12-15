window.__MBB.define("components/layout/ActionToolbar", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, reactive, ref } = window.Vue;

  const MENU_DEFINITIONS = {
    File: [
      { id: "newFile", emoji: "📄", icon: "new-file", label: "New File...", shortcut: "Ctrl+N" },
      { id: "newFolder", emoji: "📁", icon: "new-folder", label: "New Folder..." },
      { divider: true },
      { id: "save", emoji: "", icon: "save", label: "Save", shortcut: "Ctrl+S" },
      { id: "saveAs", emoji: "", icon: "save-as", label: "Save As...", shortcut: "Ctrl+Shift+S" },
      { id: "saveAll", emoji: "", icon: "save-all", label: "Save All" },
      { id: "toggleAutoSave", emoji: "", icon: "sync", label: "Auto Save", flag: "autoSave" },
      { divider: true },
      { id: "newProject", emoji: "✨", icon: "add", label: "New Project..." },
      { id: "loadProject", emoji: "📂", icon: "folder-opened", label: "Load Project..." },
      { id: "gitClone", emoji: "🔗", icon: "repo-clone", label: "Git Clone URL..." },
      { divider: true },
      { id: "mochiSetup", emoji: "🎀", icon: "settings", label: "Mochi Setup (berry.json)" },
      { divider: true },
      { id: "closeTab", emoji: "×", icon: "close", label: "Close Editor", shortcut: "Ctrl+W" },
      { id: "closeAllTabs", emoji: "🗂️", icon: "close-all", label: "Close All Editors" },
      { id: "returnMain", emoji: "🏠", icon: "home", label: "Return Main (Exit Project)", danger: true }
    ],
    Edit: [
      { id: "undo", emoji: "↩️", icon: "discard", label: "Undo", shortcut: "Ctrl+Z" },
      { id: "redo", emoji: "↪️", icon: "redo", label: "Redo", shortcut: "Ctrl+Y" },
      { divider: true },
      { id: "cut", emoji: "✂️", icon: "", label: "Cut", shortcut: "Ctrl+X" },
      { id: "copy", emoji: "📋", icon: "copy", label: "Copy", shortcut: "Ctrl+C" },
      { id: "paste", emoji: "📌", icon: "clippy", label: "Paste", shortcut: "Ctrl+V" },
      { divider: true },
      { id: "selectAll", emoji: "▣", icon: "list-selection", label: "Select All", shortcut: "Ctrl+A" }
    ],
    View: [
      { id: "colorTheme", emoji: "", icon: "color-mode", label: "Color Theme…", shortcut: "Ctrl+K Ctrl+T" },
      { id: "toggleTransparentBackground", emoji: "", icon: "window", label: "Make to transparent background" },
      { id: "resetWindowPosition", emoji: "", icon: "screen-normal", label: "Reset Window Size and Position" },
      { divider: true },
      { id: "toggleExplorer", emoji: "📂", icon: "files", label: "Toggle Explorer Drawer" },
      { id: "toggleStatusBar", emoji: "📊", icon: "layout-statusbar", label: "Toggle Status Bar" },
      { id: "collapseFolders", emoji: "📦", icon: "collapse-all", label: "Collapse All Folders" },
      { id: "toggleEditorMenuButton", emoji: "", icon: "menu", label: "Show Menu Button on Editor", flag: "editorMenuButton" },
      { divider: true },
      { id: "fontSmall", emoji: "🔍", icon: "text-size", label: "Font Size: Small (12px)" },
      { id: "fontNormal", emoji: "🔍", icon: "text-size", label: "Font Size: Normal (13.5px)" },
      { id: "fontLarge", emoji: "🔍", icon: "text-size", label: "Font Size: Large (16px)" },
      { divider: true },
      { id: "zoomOut", emoji: "➖", icon: "zoom-out", label: "Zoom Out (Chrome)", shortcut: "Ctrl+-" },
      { id: "zoomIn", emoji: "➕", icon: "zoom-in", label: "Zoom In (Chrome)", shortcut: "Ctrl++" },
      { id: "zoomReset", emoji: "🎯", icon: "screen-normal", label: "Reset Zoom (100%)", shortcut: "Ctrl+0" },
      { divider: true },
      { id: "history", emoji: "🕒", icon: "history", label: "Show Snapshot History" },
      { id: "settings", emoji: "⚙️", icon: "settings-gear", label: "Settings" }
    ],
    Terminal: [
      { id: "newTerminal", emoji: "🍓", icon: "terminal", label: "New MochiCode Terminal (mochicode)" },
      { id: "newMbjsTerminal", emoji: "⚡", icon: "terminal-bash", label: "New MochiBerry Shell (mbjs)" },
      { id: "toggleTerminal", emoji: "🪟", icon: "terminal", label: "Toggle Terminal Panel", shortcut: "Ctrl+`" },
      { divider: true },
      { id: "runApp", emoji: "▶", icon: "play", label: "Run Active Script (mbjs.exe)" },
      { id: "runSample", emoji: "🍓", icon: "beaker", label: "Run MochiBerry Check" },
      { id: "openRunOutput", emoji: "⚡", icon: "output", label: "Open Run Summary Modal" },
      { divider: true },
      { id: "clearTerminal", emoji: "🧹", icon: "clear-all", label: "Clear Active Terminal" }
    ],
    Go: [
      { id: "nextTab", emoji: "→", icon: "arrow-right", label: "Next Editor Tab", shortcut: "Ctrl+Tab" },
      { id: "prevTab", emoji: "←", icon: "arrow-left", label: "Previous Editor Tab" },
      { divider: true },
      { id: "focusEditor", emoji: "⌨️", icon: "code", label: "Focus Code Editor" },
      { id: "returnMain", emoji: "🏠", icon: "home", label: "Go to Main Welcome" }
    ],
    Run: [
      { id: "runApp", emoji: "▶", icon: "play", label: "Start Execution (mbjs.exe)", shortcut: "F5" },
      { id: "runSample", emoji: "🍓", icon: "beaker", label: "Run Sample Benchmark" },
      { divider: true },
      { id: "mochiSetup", emoji: "🎀", icon: "settings", label: "Configure Runtime & Target..." }
    ]
  };

  const VS_CODE_MENUS = [
    { name: "File", emoji: "📄", pillClass: "pill-menu-file" },
    { name: "Edit", emoji: "✏️", pillClass: "pill-menu-edit" },
    { name: "View", emoji: "👁️", pillClass: "pill-menu-view" },
    { name: "Terminal", emoji: "💻", pillClass: "pill-menu-terminal" },
    { name: "Go", emoji: "🧭", pillClass: "pill-menu-go" },
    { name: "Run", emoji: "⚡", pillClass: "pill-menu-run" }
  ];

  /* right toolbar: label is also the alt text (title / aria-label) of the icon button */
  const RIGHT_ACTIONS = [
    { label: "Explorer", emoji: "📂", icon: "files", pill: "drawer-toggle-btn", emit: ["toggle-drawer"] },
    { label: "Mochi Setup", emoji: "🎀", icon: "settings", pill: "pill-setup", emit: ["open-modal", "mochiSetup"] },
    { label: "New Project", emoji: "📁", icon: "add", pill: "pill-newproj", emit: ["open-modal", "newProject"] },
    { label: "Load Project", emoji: "📂", icon: "folder-opened", pill: "pill-loadproj", emit: ["open-modal", "loadProject"] },
    { label: "Git Clone", emoji: "🔗", icon: "repo-clone", pill: "pill-clone", emit: ["open-modal", "gitClone"] },
    { label: "Return Main", emoji: "🏠", icon: "home", pill: "pill-return", emit: ["return-main"] },
    { label: "New File", emoji: "📄", icon: "new-file", pill: "pill-newfile", emit: ["open-modal", "newFile"] },
    { label: "New Folder", emoji: "📁", icon: "new-folder", pill: "pill-newfolder", emit: ["open-modal", "newFolder"] },
    { label: "History", emoji: "🕒", icon: "history", pill: "pill-history", emit: ["open-modal", "history"] },
    { label: "Settings", emoji: "⚙️", icon: "settings-gear", pill: "pill-settings", emit: ["open-modal", "settings"] },
    { label: "Zoom Out", emoji: "➖", icon: "zoom-out", pill: "pill-zoom", emit: ["zoom", "out"], hint: "Zoom Out (Ctrl+- in Chrome)" },
    { label: "Zoom In", emoji: "➕", icon: "zoom-in", pill: "pill-zoom", emit: ["zoom", "in"], hint: "Zoom In (Ctrl++ in Chrome)" },
    { label: "Terminal", emoji: "💻", icon: "terminal", pill: "pill-menu-terminal", emit: ["menu-command", "toggleTerminal"] },
  ];


  module.exports = defineComponent({
    name: "ActionToolbar",
    props: {
      isRunning: { type: Boolean, default: false }
    },
    emits: [
      "toggle-drawer",
      "open-modal",
      "run-app",
      "return-main",
      "menu-command",
      "zoom"
    ],
    setup(_props, { emit }) {
      const leftScrollRef = ref(null);
      const rightScrollRef = ref(null);
      const openMenuName = ref(null);
      const dropdownPos = reactive({ x: 12, y: 70 });

      const activeItems = computed(() =>
        openMenuName.value ? MENU_DEFINITIONS[openMenuName.value] || [] : []
      );

      function positionMenu(targetEl) {
        if (!targetEl) return;
        const rect = targetEl.getBoundingClientRect();
        dropdownPos.x = Math.min(rect.left, Math.max(8, window.innerWidth - 250));
        dropdownPos.y = rect.bottom + 4;
      }

      function toggleMenu(name, event) {
        if (openMenuName.value === name) {
          openMenuName.value = null;
          return;
        }
        positionMenu(event.currentTarget);
        openMenuName.value = name;
      }

      function hoverMenu(name, event) {
        if (!openMenuName.value || openMenuName.value === name) return;
        positionMenu(event.currentTarget);
        openMenuName.value = name;
      }

      function selectCommand(cmdId) {
        openMenuName.value = null;
        emit("menu-command", cmdId);
      }

      function scrollPane(side, delta) {
        const el = side === "left" ? leftScrollRef.value : rightScrollRef.value;
        if (el) el.scrollLeft += delta;
      }

      function onWheelScroll(side, event) {
        const el = side === "left" ? leftScrollRef.value : rightScrollRef.value;
        if (!el) return;
        const amount = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        el.scrollLeft += amount;
      }

      function closeDropdown() {
        openMenuName.value = null;
      }

      onMounted(() => {
        window.addEventListener("click", closeDropdown);
      });

      onBeforeUnmount(() => {
        window.removeEventListener("click", closeDropdown);
      });

      return {
        featureFlags: _require("services/featureFlags").flags,
        RIGHT_ACTIONS,
        runAction: (a) => emit(...a.emit),
        leftScrollRef,
        rightScrollRef,
        VS_CODE_MENUS,
        openMenuName,
        dropdownPos,
        activeItems,
        toggleMenu,
        hoverMenu,
        selectCommand,
        scrollPane,
        onWheelScroll
      };
    },
    template: `
      <nav class="mbb-toolbar" aria-label="Workspace Split Toolbar">
        <div class="toolbar-pane" @click.stop>
          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll left menu bar left"
            @click="scrollPane('left', -140)"
          ><span class="ico-emoji" aria-hidden="true">‹</span><i class="ico-code codicon codicon-chevron-left" aria-hidden="true"></i></button>

          <div
            ref="leftScrollRef"
            class="toolbar-half toolbar-half-left"
            @wheel.prevent="onWheelScroll('left', $event)"
          >
            <button
              v-for="menu in VS_CODE_MENUS"
              :key="menu.name"
              type="button"
              class="tool-pill"
              :class="[menu.pillClass, { 'menu-active': openMenuName === menu.name }]"
              @click="toggleMenu(menu.name, $event)"
              @mouseenter="hoverMenu(menu.name, $event)"
              :title="menu.name"
              :aria-label="menu.name"
            ><span class="ico-emoji" aria-hidden="true">{{ menu.emoji }}</span><span class="ico-label">{{ menu.name }}</span></button>
          </div>

          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll left menu bar right"
            @click="scrollPane('left', 140)"
          ><span class="ico-emoji" aria-hidden="true">›</span><i class="ico-code codicon codicon-chevron-right" aria-hidden="true"></i></button>
        </div>

        <div class="toolbar-divider" aria-hidden="true"></div>

        <div class="toolbar-pane">
          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll right actions left"
            @click="scrollPane('right', -140)"
          ><span class="ico-emoji" aria-hidden="true">‹</span><i class="ico-code codicon codicon-chevron-left" aria-hidden="true"></i></button>

          <div
            ref="rightScrollRef"
            class="toolbar-half toolbar-half-right"
            @wheel.prevent="onWheelScroll('right', $event)"
          >
            <button
              v-for="a in RIGHT_ACTIONS"
              :key="a.label"
              type="button"
              class="tool-pill tool-action"
              :class="a.pill"
              :title="a.hint || a.label"
              :aria-label="a.label"
              @click="runAction(a)"
            >
              <span class="ico-emoji" aria-hidden="true">{{ a.emoji }}</span><i class="ico-code codicon" :class="'codicon-' + a.icon" aria-hidden="true"></i>
              <span class="ico-label">{{ a.label }}</span>
            </button>
            <button type="button" class="tool-pill tool-action pill-run" :disabled="isRunning" title="Run App" aria-label="Run App" @click="$emit('run-app')">
              <span class="ico-emoji" aria-hidden="true">{{ isRunning ? "⏳" : "▶" }}</span><i class="ico-code codicon" :class="isRunning ? 'codicon-loading codicon-modifier-spin' : 'codicon-play'" aria-hidden="true"></i>
              <span class="ico-label">{{ isRunning ? "Running..." : "Run App" }}</span>
            </button>
          </div>

          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll right actions right"
            @click="scrollPane('right', 140)"
          ><span class="ico-emoji" aria-hidden="true">›</span><i class="ico-code codicon codicon-chevron-right" aria-hidden="true"></i></button>
        </div>

        <div
          v-if="openMenuName"
          class="pastel-popup-menu"
          role="menu"
          :style="{ left: dropdownPos.x + 'px', top: dropdownPos.y + 'px' }"
          @click.stop
        >
          <template v-for="(item, idx) in activeItems" :key="idx">
            <div v-if="item.divider" class="popup-divider"></div>
            <button
              v-else
              type="button"
              role="menuitem"
              class="popup-item"
              :class="{ danger: item.danger }"
              @click="selectCommand(item.id)"
            >
              <span class="popup-item-left">
                <span class="popup-item-icon ico-emoji" aria-hidden="true">{{ item.emoji }}</span><i class="popup-item-icon ico-code codicon" :class="item.icon ? 'codicon-' + item.icon : ''" aria-hidden="true"></i>
                <span>{{ item.label }}</span>
              </span>
              <span v-if="item.flag" class="popup-shortcut">{{ featureFlags[item.flag] ? "✓ On" : "Off" }}</span>
              <span v-else-if="item.shortcut" class="popup-shortcut">{{ item.shortcut }}</span>
            </button>
          </template>
        </div>
      </nav>
    `
  });
});
