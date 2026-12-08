window.__MBB.define("components/terminal/TerminalPanel", (_require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } = window.Vue;

  module.exports = defineComponent({
    name: "TerminalPanel",
    props: {
      open: { type: Boolean, default: true },
      maximized: { type: Boolean, default: false },
      height: { type: Number, default: 185 },
      terminals: { type: Array, required: true },
      shellProfiles: { type: Array, default: () => [] },
      activeTerminalId: { type: String, default: null },
      activeTerminal: { type: Object, default: null },
      projectName: { type: String, default: "mochiberry-app" }
    },
    emits: [
      "resize",
      "close-panel",
      "toggle-maximize",
      "create-tab",
      "select-tab",
      "close-tab",
      "toggle-mode",
      "switch-mode",
      "refresh-profiles",
      "clear-tab",
      "submit-command",
      "recall-history",
      "terminal-context",
      "pty-data",
      "pty-resize",
      "open-mbjs-launcher"
    ],
    setup(props, { emit }) {
      const panelRef = ref(null);
      const logRef = ref(null);
      const inputRef = ref(null);
      const ptyLogRef = ref(null);
      const ptyInputRef = ref(null);
      const probeRef = ref(null);
      const addMenuRef = ref(null);
      const modeMenuRef = ref(null);
      const isResizing = ref(false);
      const isTerminalDropOver = ref(false);
      const ptyFocused = ref(false);
      const isComposing = ref(false);
      const addMenuOpen = ref(false);
      const modeMenuOpen = ref(false);
      let resizeObserver = null;

      function isPtyTab(tab = props.activeTerminal) {
        return Boolean(tab && tab.shellMode !== "mochicode");
      }

      const activeShellLabel = computed(() => {
        const tab = props.activeTerminal;
        if (!tab) return "mbjs.exe";
        if (tab.shellLabel) return tab.shellLabel;
        const found = (props.shellProfiles || []).find((p) => p.id === tab.shellMode);
        if (found) return found.label;
        return tab.shellMode === "mbjs" ? "mbjs.exe" : tab.shellMode;
      });

      function tabIcon(tab) {
        const found = (props.shellProfiles || []).find((p) => p.id === tab.shellMode);
        return found?.icon || (tab.shellMode === "mochicode" ? "🍓" : "⚡");
      }

      function startResize(event) {
        event.preventDefault();
        const panelEl = panelRef.value;
        const containerHeight = panelEl?.parentElement?.clientHeight || window.innerHeight;
        const startY = event.clientY;
        const startHeight = props.maximized
          ? containerHeight
          : (panelEl?.offsetHeight || props.height);
        isResizing.value = true;

        function onMove(moveEvent) {
          const liveContainerHeight =
            panelEl?.parentElement?.clientHeight || containerHeight;
          const delta = startY - moveEvent.clientY;
          emit("resize", startHeight + delta, liveContainerHeight);
        }

        function onUp() {
          isResizing.value = false;
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        }

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      }

      function focusInput() {
        if (document.querySelector(".modal-backdrop")) return;
        if (isPtyTab()) {
          ptyInputRef.value?.focus({ preventScroll: true });
        } else {
          inputRef.value?.focus({ preventScroll: true });
        }
      }

      function handlePtyClick() {
        const sel = window.getSelection ? window.getSelection().toString() : "";
        if (sel) return;
        focusInput();
      }

      function measureAndEmitPtySize() {
        if (!isPtyTab()) return;
        const viewport = ptyLogRef.value;
        const probe = probeRef.value;
        if (!viewport || !probe || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
          return;
        }
        const rect = probe.getBoundingClientRect();
        const charW = rect.width > 2 ? rect.width : 7.5;
        const lineH = rect.height > 6 ? rect.height : 18.75;
        const cols = Math.max(24, Math.floor((viewport.clientWidth - 20) / charW));
        const rows = Math.max(6, Math.floor((viewport.clientHeight - 16) / lineH));
        emit("pty-resize", props.activeTerminal.id, cols, rows);
      }

      function onPtyTextInput(event) {
        if (isComposing.value) return;
        const tab = props.activeTerminal;
        const val = event?.target?.value || "";
        if (event?.target) event.target.value = "";
        if (!isPtyTab(tab) || !val) return;
        emit("pty-data", tab.id, val.replace(/\r?\n/g, "\r"));
      }

      function onPtyCompositionEnd(event) {
        isComposing.value = false;
        onPtyTextInput(event);
      }

      function onPtyKeydown(event) {
        const tab = props.activeTerminal;
        if (!isPtyTab(tab)) return;

        if ((event.ctrlKey || event.metaKey) && (event.key === "c" || event.key === "C")) {
          const sel = window.getSelection ? window.getSelection().toString() : "";
          if (sel) {
            return; // allow native browser copy when text is selected
          }
          event.preventDefault();
          emit("pty-data", tab.id, "\x03");
          return;
        }

        if ((event.ctrlKey || event.metaKey) && (event.key === "d" || event.key === "D")) {
          event.preventDefault();
          emit("pty-data", tab.id, "\x04\r");
          return;
        }

        if ((event.ctrlKey || event.metaKey) && (event.key === "l" || event.key === "L")) {
          event.preventDefault();
          emit("clear-tab");
          return;
        }

        const keyMap = {
          Enter: "\r",
          Backspace: "\x08",
          Tab: "\t",
          Escape: "\x1b",
          ArrowUp: "\x1b[A",
          ArrowDown: "\x1b[B",
          ArrowRight: "\x1b[C",
          ArrowLeft: "\x1b[D",
          Home: "\x1b[H",
          End: "\x1b[F",
          Delete: "\x1b[3~"
        };
        if (keyMap[event.key]) {
          event.preventDefault();
          emit("pty-data", tab.id, keyMap[event.key]);
        }
      }

      function onPtyPaste(event) {
        const tab = props.activeTerminal;
        if (!isPtyTab(tab)) return;
        const text = event.clipboardData?.getData("text/plain") || "";
        if (!text) return;
        event.preventDefault();
        if (ptyInputRef.value) ptyInputRef.value.value = "";
        emit("pty-data", tab.id, text.replace(/\r?\n/g, "\r"));
      }

      function formatShellPath(raw) {
        const clean = String(raw || "").trim();
        if (!clean) return "";
        return /\s/.test(clean) ? `"${clean}"` : clean;
      }

      function onTerminalDragOver(event) {
        isTerminalDropOver.value = true;
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }

      function onTerminalDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          isTerminalDropOver.value = false;
        }
      }

      function onTerminalDrop(event) {
        isTerminalDropOver.value = false;
        const tab = props.activeTerminal;
        const dt = event.dataTransfer;
        if (!tab || !dt) return;

        const paths = [];
        const mbbRaw = dt.getData("application/x-mbb-entry");
        if (mbbRaw) {
          try {
            const parsed = JSON.parse(mbbRaw);
            const list = Array.isArray(parsed.items) && parsed.items.length ? parsed.items : [parsed];
            for (const entry of list) {
              if (entry.diskPath || entry.path) {
                paths.push(entry.diskPath || entry.path);
              }
            }
          } catch {
            /* ignore */
          }
        }

        if (!paths.length) {
          const uriList = dt.getData("text/uri-list");
          if (uriList) {
            for (const line of uriList.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith("#")) continue;
              if (trimmed.toLowerCase().startsWith("file://")) {
                const decoded = decodeURIComponent(trimmed.replace(/^file:\/\/\/?/i, ""));
                paths.push(decoded);
              } else {
                paths.push(trimmed);
              }
            }
          }
        }

        if (!paths.length && dt.files && dt.files.length) {
          const safeProj = String(props.projectName || "mochiberry-app").replace(/[^A-Za-z0-9._-]/g, "_");
          for (const f of Array.from(dt.files)) {
            if (f.path) {
              paths.push(String(f.path).replace(/\\/g, "/"));
            } else {
              paths.push(`E:/mochiide/projects/${safeProj}/${f.name}`);
            }
          }
        }

        if (!paths.length) {
          const plain = dt.getData("text/plain");
          if (plain) paths.push(plain.trim());
        }

        const textOut = paths.map(formatShellPath).filter(Boolean).join(" ");
        if (!textOut) return;

        if (isPtyTab(tab)) {
          emit("pty-data", tab.id, `${textOut} `);
          nextTick(() => focusInput());
          return;
        }

        const inputEl = inputRef.value;
        const current = String(tab.input || "");
        if (inputEl && typeof inputEl.selectionStart === "number") {
          const start = inputEl.selectionStart;
          const end = inputEl.selectionEnd;
          tab.input = current.slice(0, start) + textOut + current.slice(end);
          nextTick(() => {
            inputEl.focus();
            inputEl.selectionStart = inputEl.selectionEnd = start + textOut.length;
          });
        } else {
          tab.input = current ? `${current} ${textOut}` : textOut;
          nextTick(() => focusInput());
        }
      }

      function segmentStyle(seg) {
        const st = {};
        if (seg.fg) st.color = seg.fg;
        if (seg.bg) st.backgroundColor = seg.bg;
        if (seg.bold) st.fontWeight = "800";
        return st;
      }

      function scrollToBottom() {
        nextTick(() => {
          if (logRef.value) {
            logRef.value.scrollTop = logRef.value.scrollHeight;
          }
          if (ptyLogRef.value) {
            ptyLogRef.value.scrollTop = ptyLogRef.value.scrollHeight;
          }
        });
      }

      function attachResizeObserver() {
        if (resizeObserver) resizeObserver.disconnect();
        if (typeof ResizeObserver === "function" && ptyLogRef.value) {
          resizeObserver = new ResizeObserver(() => {
            measureAndEmitPtySize();
          });
          resizeObserver.observe(ptyLogRef.value);
          nextTick(() => measureAndEmitPtySize());
        }
      }

      function toggleAddMenu() {
        modeMenuOpen.value = false;
        addMenuOpen.value = !addMenuOpen.value;
        if (addMenuOpen.value) emit("refresh-profiles");
      }

      function toggleModeMenu() {
        addMenuOpen.value = false;
        modeMenuOpen.value = !modeMenuOpen.value;
        if (modeMenuOpen.value) emit("refresh-profiles");
      }

      function pickNewProfile(profile) {
        if (!profile || !profile.supported) return;
        addMenuOpen.value = false;
        emit("create-tab", profile.id);
      }

      function pickSwitchMode(profile) {
        if (!profile || !profile.supported || !props.activeTerminal) return;
        modeMenuOpen.value = false;
        emit("switch-mode", { id: props.activeTerminal.id, shell: profile.id });
      }

      function openMbjsOptionsFor(targetTabId) {
        addMenuOpen.value = false;
        modeMenuOpen.value = false;
        emit("open-mbjs-launcher", targetTabId);
      }

      function handleOutsideMenus(event) {
        if (addMenuOpen.value && addMenuRef.value && !addMenuRef.value.contains(event.target)) {
          addMenuOpen.value = false;
        }
        if (modeMenuOpen.value && modeMenuRef.value && !modeMenuRef.value.contains(event.target)) {
          modeMenuOpen.value = false;
        }
      }

      onMounted(() => {
        document.addEventListener("mousedown", handleOutsideMenus);
        attachResizeObserver();
        nextTick(() => {
          if (props.open) focusInput();
        });
      });

      onBeforeUnmount(() => {
        document.removeEventListener("mousedown", handleOutsideMenus);
        if (resizeObserver) resizeObserver.disconnect();
      });

      watch(
        () => props.activeTerminal?.lines?.length,
        () => scrollToBottom()
      );

      watch(
        () => props.activeTerminal?.ptyVersion,
        () => scrollToBottom()
      );

      watch(
        () => [props.activeTerminalId, props.activeTerminal?.shellMode, props.activeTerminal?.ptyAlive, props.open],
        () => {
          scrollToBottom();
          nextTick(() => {
            attachResizeObserver();
            if (props.open) focusInput();
          });
        }
      );

      return {
        panelRef,
        logRef,
        inputRef,
        ptyLogRef,
        ptyInputRef,
        probeRef,
        addMenuRef,
        modeMenuRef,
        isResizing,
        isTerminalDropOver,
        ptyFocused,
        isComposing,
        addMenuOpen,
        modeMenuOpen,
        isPtyTab,
        activeShellLabel,
        tabIcon,
        toggleAddMenu,
        toggleModeMenu,
        pickNewProfile,
        pickSwitchMode,
        openMbjsOptionsFor,
        startResize,
        focusInput,
        handlePtyClick,
        onPtyTextInput,
        onPtyCompositionEnd,
        onPtyKeydown,
        onPtyPaste,
        onTerminalDragOver,
        onTerminalDragLeave,
        onTerminalDrop,
        segmentStyle
      };
    },
    template: `
      <section
        v-if="open"
        ref="panelRef"
        class="terminal-panel"
        :class="{ maximized, resizing: isResizing, 'drop-active': isTerminalDropOver }"
        :style="maximized ? {} : { height: height + 'px' }"
        aria-label="Integrated Terminal"
        @contextmenu.prevent="$emit('terminal-context', $event)"
        @dragover.prevent="onTerminalDragOver"
        @dragleave="onTerminalDragLeave"
        @drop.prevent="onTerminalDrop"
      >
        <div
          class="terminal-outline-resizer"
          title="Drag top outline up or down to resize terminal"
          @pointerdown="startResize"
          @dblclick="$emit('toggle-maximize')"
        ></div>

        <div class="terminal-panel-inner">
          <div class="terminal-header">
            <div class="terminal-tabs-area">
              <span class="terminal-heading">TERMINAL</span>

              <div class="terminal-tabs" role="tablist">
                <div
                  v-for="tab in terminals"
                  :key="tab.id"
                  class="term-tab"
                  :class="{ active: tab.id === activeTerminalId }"
                  role="tab"
                  :aria-selected="tab.id === activeTerminalId"
                  @click="$emit('select-tab', tab.id)"
                >
                  <span>{{ tabIcon(tab) }} {{ tab.title }}</span>
                  <button
                    type="button"
                    class="tab-close"
                    title="Close terminal tab"
                    @click.stop="$emit('close-tab', tab.id)"
                  >×</button>
                </div>
              </div>

              <div ref="addMenuRef" class="term-menu-wrap">
                <div class="term-plus-split">
                  <button
                    type="button"
                    class="mini-icon-btn term-plus-btn"
                    :title="'New Terminal (' + activeShellLabel + ')'"
                    @click="$emit('create-tab', activeTerminal?.shellMode || 'mbjs')"
                  >+</button>
                  <button
                    type="button"
                    class="mini-icon-btn term-caret-btn"
                    title="Select Terminal Shell Profile (mbjs.exe, powershell, cmd, bash, sh, git-bash)"
                    @click="toggleAddMenu"
                  >▾</button>
                </div>

                <div v-if="addMenuOpen" class="term-profile-popover" @click.stop>
                  <div class="term-popover-title">New Terminal Profile</div>
                  <button
                    v-for="prof in shellProfiles"
                    :key="prof.id"
                    type="button"
                    class="term-profile-row"
                    :class="{ disabled: !prof.supported, active: activeTerminal?.shellMode === prof.id }"
                    :disabled="!prof.supported"
                    :title="prof.supported ? prof.executable : prof.reason"
                    @click="pickNewProfile(prof)"
                  >
                    <span class="term-prof-left">
                      <span>{{ prof.icon }}</span>
                      <strong>{{ prof.label }}</strong>
                      <span class="term-prof-sub">{{ prof.title }}</span>
                    </span>
                    <span class="term-prof-badge" :class="prof.supported ? 'ok' : 'no'">
                      {{ prof.supported ? '✓ Ready' : '✕ Missing' }}
                    </span>
                  </button>
                  <div class="popup-divider"></div>
                  <button
                    type="button"
                    class="term-profile-row"
                    @click="openMbjsOptionsFor(null)"
                  >
                    <span class="term-prof-left">
                      <span>⚙</span>
                      <strong>mbjs.exe CLI Flags...</strong>
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div class="terminal-actions">
              <div v-if="activeTerminal" ref="modeMenuRef" class="term-menu-wrap">
                <button
                  type="button"
                  class="mini-icon-btn"
                  title="Switch active shell mode (auto-detected OS profiles)"
                  @click="toggleModeMenu"
                >Mode: {{ activeShellLabel }} ▾</button>

                <div v-if="modeMenuOpen" class="term-profile-popover right" @click.stop>
                  <div class="term-popover-title">Switch Active Shell</div>
                  <button
                    v-for="prof in shellProfiles"
                    :key="'sw:' + prof.id"
                    type="button"
                    class="term-profile-row"
                    :class="{ disabled: !prof.supported, active: activeTerminal.shellMode === prof.id }"
                    :disabled="!prof.supported"
                    :title="prof.supported ? prof.executable : prof.reason"
                    @click="pickSwitchMode(prof)"
                  >
                    <span class="term-prof-left">
                      <span>{{ prof.icon }}</span>
                      <strong>{{ prof.label }}</strong>
                    </span>
                    <span class="term-prof-badge" :class="prof.supported ? 'ok' : 'no'">
                      {{ activeTerminal.shellMode === prof.id ? '● Active' : prof.supported ? '✓' : 'N/A' }}
                    </span>
                  </button>
                  <div class="popup-divider"></div>
                  <button
                    type="button"
                    class="term-profile-row"
                    @click="openMbjsOptionsFor(activeTerminal.id)"
                  >
                    <span class="term-prof-left">
                      <span>⚙</span>
                      <strong>mbjs.exe CLI Flags...</strong>
                    </span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Clear terminal output"
                @click="$emit('clear-tab')"
              >🧹</button>
              <button
                type="button"
                class="mini-icon-btn"
                :title="maximized ? 'Restore terminal size' : 'Maximize terminal panel'"
                @click="$emit('toggle-maximize')"
              >{{ maximized ? "⤡" : "⤢" }}</button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Hide terminal panel"
                @click="$emit('close-panel')"
              >×</button>
            </div>
          </div>

          <div
            v-if="isPtyTab(activeTerminal)"
            ref="ptyLogRef"
            class="terminal-body pty-viewport"
            :class="{ focused: ptyFocused }"
            @click="handlePtyClick"
          >
            <span ref="probeRef" class="pty-measure-probe" aria-hidden="true">W</span>
            <textarea
              ref="ptyInputRef"
              class="pty-hidden-input"
              aria-label="MochiBerry PTY Keyboard Input"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              @focus="ptyFocused = true"
              @blur="ptyFocused = false"
              @compositionstart="isComposing = true"
              @compositionend="onPtyCompositionEnd"
              @input="onPtyTextInput"
              @keydown="onPtyKeydown"
              @paste="onPtyPaste"
            ></textarea>

            <div
              v-for="row in activeTerminal.ptyRows"
              :key="row.key"
              class="pty-row"
            >
              <span
                v-for="(seg, idx) in row.segments"
                :key="idx"
                :class="{ 'pty-cursor': seg.cursor }"
                :style="segmentStyle(seg)"
              >{{ seg.text }}</span>
            </div>
          </div>

          <div
            v-else-if="activeTerminal"
            ref="logRef"
            class="terminal-body"
            @click="focusInput"
          >
            <div
              v-for="line in activeTerminal.lines"
              :key="line.id"
              class="term-line"
              :class="'term-' + line.type"
            >{{ line.text }}</div>

            <form class="term-input-row" @submit.prevent="$emit('submit-command')">
              <span class="term-prompt-label">mochicode ></span>
              <input
                ref="inputRef"
                v-model="activeTerminal.input"
                type="text"
                class="term-input"
                :disabled="activeTerminal.busy"
                :placeholder="activeTerminal.busy ? 'Running...' : 'Enter mochicode command (e.g. mochi.help(), mochi.newfile())...'"
                autocomplete="off"
                spellcheck="false"
                @keydown.up.prevent="$emit('recall-history', -1)"
                @keydown.down.prevent="$emit('recall-history', 1)"
              />
            </form>
          </div>
        </div>
      </section>
    `
  });
});
