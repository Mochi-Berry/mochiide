window.__MBB.define("components/layout/ActionToolbar", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, reactive, ref } = window.Vue;

  const MENU_DEFINITIONS = {
    File: [
      { id: "newFile", icon: "📄", label: "New File...", shortcut: "Ctrl+N" },
      { id: "newFolder", icon: "📁", label: "New Folder..." },
      { divider: true },
      { id: "save", icon: "💾", label: "Save", shortcut: "Ctrl+S" },
      { id: "saveAs", icon: "📤", label: "Save As...", shortcut: "Ctrl+Shift+S" },
      { id: "saveAll", icon: "🗃️", label: "Save All" },
      { id: "toggleAutoSave", icon: "⏱️", label: "Auto Save", flag: "autoSave" },
      { divider: true },
      { id: "newProject", icon: "✨", label: "New Project..." },
      { id: "loadProject", icon: "📂", label: "Load Project..." },
      { id: "gitClone", icon: "🔗", label: "Git Clone URL..." },
      { divider: true },
      { id: "mochiSetup", icon: "🎀", label: "Mochi Setup (berry.json)" },
      { divider: true },
      { id: "closeTab", icon: "×", label: "Close Editor", shortcut: "Ctrl+W" },
      { id: "closeAllTabs", icon: "🗂️", label: "Close All Editors" },
      { id: "returnMain", icon: "🏠", label: "Return Main (Exit Project)", danger: true }
    ],
    Edit: [
      { id: "undo", icon: "↩️", label: "Undo", shortcut: "Ctrl+Z" },
      { id: "redo", icon: "↪️", label: "Redo", shortcut: "Ctrl+Y" },
      { divider: true },
      { id: "cut", icon: "✂️", label: "Cut", shortcut: "Ctrl+X" },
      { id: "copy", icon: "📋", label: "Copy", shortcut: "Ctrl+C" },
      { id: "paste", icon: "📌", label: "Paste", shortcut: "Ctrl+V" },
      { divider: true },
      { id: "selectAll", icon: "▣", label: "Select All", shortcut: "Ctrl+A" }
    ],
    View: [
      { id: "colorTheme", icon: "🎨", label: "Color Theme…", shortcut: "Ctrl+K Ctrl+T" },
      { divider: true },
      { id: "toggleExplorer", icon: "📂", label: "Toggle Explorer Drawer" },
      { id: "toggleStatusBar", icon: "📊", label: "Toggle Status Bar" },
      { id: "collapseFolders", icon: "📦", label: "Collapse All Folders" },
      { id: "toggleEditorMenuButton", icon: "☰", label: "Show Menu Button on Editor", flag: "editorMenuButton" },
      { divider: true },
      { id: "fontSmall", icon: "🔍", label: "Font Size: Small (12px)" },
      { id: "fontNormal", icon: "🔍", label: "Font Size: Normal (13.5px)" },
      { id: "fontLarge", icon: "🔍", label: "Font Size: Large (16px)" },
      { divider: true },
      { id: "zoomOut", icon: "➖", label: "Zoom Out (Chrome)", shortcut: "Ctrl+-" },
      { id: "zoomIn", icon: "➕", label: "Zoom In (Chrome)", shortcut: "Ctrl++" },
      { id: "zoomReset", icon: "🎯", label: "Reset Zoom (100%)", shortcut: "Ctrl+0" },
      { divider: true },
      { id: "history", icon: "🕒", label: "Show Snapshot History" },
      { id: "settings", icon: "⚙️", label: "Settings" }
    ],
    Terminal: [
      { id: "newTerminal", icon: "🍓", label: "New MochiCode Terminal (mochicode)" },
      { id: "newMbjsTerminal", icon: "⚡", label: "New MochiBerry Shell (mbjs)" },
      { id: "toggleTerminal", icon: "🪟", label: "Toggle Terminal Panel", shortcut: "Ctrl+`" },
      { divider: true },
      { id: "runApp", icon: "▶", label: "Run Active Script (mbjs.exe)" },
      { id: "runSample", icon: "🍓", label: "Run MochiBerry Check" },
      { id: "openRunOutput", icon: "⚡", label: "Open Run Summary Modal" },
      { divider: true },
      { id: "clearTerminal", icon: "🧹", label: "Clear Active Terminal" }
    ],
    Go: [
      { id: "nextTab", icon: "→", label: "Next Editor Tab", shortcut: "Ctrl+Tab" },
      { id: "prevTab", icon: "←", label: "Previous Editor Tab" },
      { divider: true },
      { id: "focusEditor", icon: "⌨️", label: "Focus Code Editor" },
      { id: "returnMain", icon: "🏠", label: "Go to Main Welcome" }
    ],
    Run: [
      { id: "runApp", icon: "▶", label: "Start Execution (mbjs.exe)", shortcut: "F5" },
      { id: "runSample", icon: "🍓", label: "Run Sample Benchmark" },
      { divider: true },
      { id: "mochiSetup", icon: "🎀", label: "Configure Runtime & Target..." }
    ]
  };

  const VS_CODE_MENUS = [
    { name: "File", icon: "📄", pillClass: "pill-menu-file" },
    { name: "Edit", icon: "✏️", pillClass: "pill-menu-edit" },
    { name: "View", icon: "👁️", pillClass: "pill-menu-view" },
    { name: "Terminal", icon: "💻", pillClass: "pill-menu-terminal" },
    { name: "Go", icon: "🧭", pillClass: "pill-menu-go" },
    { name: "Run", icon: "⚡", pillClass: "pill-menu-run" }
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
          >‹</button>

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
            >
              {{ menu.icon }} {{ menu.name }}
            </button>
          </div>

          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll left menu bar right"
            @click="scrollPane('left', 140)"
          >›</button>
        </div>

        <div class="toolbar-divider" aria-hidden="true"></div>

        <div class="toolbar-pane">
          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll right actions left"
            @click="scrollPane('right', -140)"
          >‹</button>

          <div
            ref="rightScrollRef"
            class="toolbar-half toolbar-half-right"
            @wheel.prevent="onWheelScroll('right', $event)"
          >
            <button type="button" class="tool-pill drawer-toggle-btn" @click="$emit('toggle-drawer')">
              📂 Explorer
            </button>
            <button type="button" class="tool-pill pill-setup" @click="$emit('open-modal', 'mochiSetup')">
              🎀 Mochi Setup
            </button>
            <button type="button" class="tool-pill pill-newproj" @click="$emit('open-modal', 'newProject')">
              📁 New Project
            </button>
            <button type="button" class="tool-pill pill-loadproj" @click="$emit('open-modal', 'loadProject')">
              📂 Load Project
            </button>
            <button type="button" class="tool-pill pill-clone" @click="$emit('open-modal', 'gitClone')">
              🔗 Git Clone
            </button>
            <button type="button" class="tool-pill pill-return" @click="$emit('return-main')">
              🏠 Return Main
            </button>
            <button type="button" class="tool-pill pill-newfile" @click="$emit('open-modal', 'newFile')">
              📄 New File
            </button>
            <button type="button" class="tool-pill pill-newfolder" @click="$emit('open-modal', 'newFolder')">
              📁 New Folder
            </button>
            <button type="button" class="tool-pill pill-history" @click="$emit('open-modal', 'history')">
              🕒 History
            </button>
            <button type="button" class="tool-pill pill-settings" @click="$emit('open-modal', 'settings')">
              ⚙️ Settings
            </button>
            <button
              type="button"
              class="tool-pill pill-zoom"
              title="Zoom Out (Ctrl+- in Chrome)"
              @click="$emit('zoom', 'out')"
            >
              ➖ Zoom Out
            </button>
            <button
              type="button"
              class="tool-pill pill-zoom"
              title="Zoom In (Ctrl++ in Chrome)"
              @click="$emit('zoom', 'in')"
            >
              ➕ Zoom In
            </button>
            <button type="button" class="tool-pill pill-menu-terminal" @click="$emit('menu-command', 'toggleTerminal')">
              💻 Terminal
            </button>
            <button type="button" class="tool-pill pill-run" :disabled="isRunning" @click="$emit('run-app')">
              {{ isRunning ? "⏳ Running..." : "▶ Run App" }}
            </button>
          </div>

          <button
            type="button"
            class="toolbar-scroll-btn"
            title="Scroll right actions right"
            @click="scrollPane('right', 140)"
          >›</button>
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
                <span v-if="item.icon">{{ item.icon }}</span>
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
