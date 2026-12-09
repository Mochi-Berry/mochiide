window.__MBB.define("components/terminal/TerminalPanel", (_require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { ptySinks } = _require("composables/useTerminal");
  const { SELECT_HOLD_MS, HOLD_MOVE_TOLERANCE } = _require("services/touchTiming");

  /* Terminal rendering follows VSCode: one xterm.js instance per terminal tab,
   * fed with the raw ConPTY byte stream. xterm handles alternate screen,
   * scroll regions, 256/true colour, bracketed paste and mouse reporting, so
   * full-screen TUIs (opencode, vim, htop...) and clicks inside them work. */
  function xtermTheme() {
    const dark = document.body.classList.contains("theme-vscode-100");
    if (dark) {
      return {
        background: "#181818", foreground: "#cccccc", cursor: "#aeafad",
        selectionBackground: "#264f78"
      };
    }
    return {
      background: "#fffdfe", foreground: "#2d1e38", cursor: "#ff5ca8", cursorAccent: "#ffffff",
      selectionBackground: "rgba(255, 92, 168, 0.28)",
      black: "#2d1e38", red: "#cf222e", green: "#1a7f37", yellow: "#9a6700",
      blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
      brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#116329", brightYellow: "#7d4e00",
      brightBlue: "#218bff", brightMagenta: "#a475f9", brightCyan: "#3192aa", brightWhite: "#8c959f"
    };
  }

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

      /* ---- xterm.js instances (one per PTY tab) ---- */
      const useXterm = typeof window.Terminal === "function";
      const xterms = new Map();
      const hostRefCallbacks = new Map();
      const ptyTabs = computed(() => (props.terminals || []).filter((t) => isPtyTab(t)));

      function copySelection(term) {
        const text = term.getSelection();
        if (text && navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {});
        term.clearSelection();
      }

      function mountXterm(tab, el) {
        const existing = xterms.get(tab.id);
        if (existing && existing.el === el) return;
        if (existing) disposeXterm(tab.id);

        const term = new window.Terminal({
          fontFamily: 'Consolas, "Cascadia Mono", "JetBrains Mono", Menlo, monospace',
          fontSize: 13,
          lineHeight: 1.15,
          cursorBlink: true,
          scrollback: 5000,
          allowProposedApi: true,
          macOptionIsMeta: true,
          theme: xtermTheme(),
          // Same hint VSCode passes so xterm applies ConPTY reflow heuristics.
          windowsPty: { backend: "conpty", buildNumber: 19045 }
        });
        const FitCtor = window.FitAddon && window.FitAddon.FitAddon;
        const fit = FitCtor ? new FitCtor() : null;
        if (fit) term.loadAddon(fit);
        term.open(el);
        if (tab._raw) term.write(tab._raw);

        const sink = { write: (d) => term.write(d), reset: () => term.reset() };
        ptySinks.attach(tab.id, sink);

        term.onData((d) => emit("pty-data", tab.id, d));
        term.onBinary((d) => emit("pty-data", tab.id, d));
        term.onFocus && term.onFocus(() => { ptyFocused.value = true; });
        term.onBlur && term.onBlur(() => { ptyFocused.value = false; });

        // VSCode keybindings: Ctrl+C copies when there is a selection (else ^C
        // goes to the shell), Ctrl+Shift+C always copies, Ctrl+V / Ctrl+Shift+V
        // paste through the browser's paste event (xterm turns it into input).
        term.attachCustomKeyEventHandler((ev) => {
          if (ev.type !== "keydown") return true;
          const mod = ev.ctrlKey || ev.metaKey;
          const k = String(ev.key || "").toLowerCase();
          if (mod && k === "c" && (ev.shiftKey || term.hasSelection())) {
            copySelection(term);
            ev.preventDefault();
            return false;
          }
          if (mod && k === "v") return false;
          return true;
        });

        attachTouchMouse(term, el);

        const entry = { term, fit, el, sink, ro: null, lastCols: 0, lastRows: 0 };
        entry.fitNow = () => {
          if (!fit || !el.isConnected || el.clientWidth < 20 || el.clientHeight < 20) return;
          try { fit.fit(); } catch { return; }
          if (term.cols !== entry.lastCols || term.rows !== entry.lastRows) {
            entry.lastCols = term.cols;
            entry.lastRows = term.rows;
            emit("pty-resize", tab.id, term.cols, term.rows);
          }
        };
        if (typeof ResizeObserver === "function") {
          entry.ro = new ResizeObserver(() => requestAnimationFrame(entry.fitNow));
          entry.ro.observe(el);
        }
        requestAnimationFrame(entry.fitNow);
        xterms.set(tab.id, entry);
      }

      /* Touch -> mouse bridge. xterm.js only listens to mouse/wheel events, so on
       * phones a TUI that enabled mouse tracking never sees taps. Translate:
       *   tap            -> left click (mousedown + mouseup)
       *   drag           -> mousemove with the button held ("drag"/"any" modes)
       *   vertical swipe -> wheel steps (scrolls lists inside the TUI)
       * Without mouse tracking a tap just focuses the terminal (soft keyboard)
       * and swipes keep scrolling the scrollback natively. */
      function attachTouchMouse(term, el) {
        let start = null;
        let last = null;
        let mode = "none"; // "tap" | "drag" | "wheel" | "select"
        let selectTimer = 0;
        const clearSelectTimer = () => { clearTimeout(selectTimer); selectTimer = 0; };
        const tracking = () => term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== "none";
        const screen = () => el.querySelector(".xterm-screen") || el;

        function fire(type, t, extra = {}) {
          const init = {
            bubbles: true, cancelable: true, view: window,
            clientX: t.clientX, clientY: t.clientY, screenX: t.screenX, screenY: t.screenY,
            button: 0, buttons: type === "mouseup" ? 0 : 1, detail: 1, ...extra
          };
          // xterm attaches mousedown to the screen and mousemove/up to document.
          const target = type === "mousedown" ? screen() : (type === "mouseup" || type === "mousemove" ? document : screen());
          target.dispatchEvent(new MouseEvent(type, init));
        }

        el.addEventListener("touchstart", (ev) => {
          if (ev.touches.length !== 1) { start = null; return; }
          const t = ev.touches[0];
          start = { x: t.clientX, y: t.clientY, time: Date.now(), t };
          last = start;
          mode = "tap";
          if (tracking()) ev.preventDefault(); // keep the TUI in control, no page scroll
          // Finger held still for 0.5 s -> drag selects text (xterm selection; Shift forces
          // selection even while a TUI has mouse tracking on). The mouse selects without delay.
          clearSelectTimer();
          selectTimer = setTimeout(() => {
            selectTimer = 0;
            if (!start || mode !== "tap") return;
            mode = "select";
            if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_e) { /* not allowed */ } }
            fire("mousedown", start.t, { shiftKey: tracking() });
          }, SELECT_HOLD_MS);
        }, { passive: false });

        el.addEventListener("touchmove", (ev) => {
          if (!start || ev.touches.length !== 1) return;
          const t = ev.touches[0];
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (mode === "select") {
            ev.preventDefault(); // no scrolling while selecting
            fire("mousemove", t, { shiftKey: tracking() });
            last = { x: t.clientX, y: t.clientY, t };
            return;
          }
          if (Math.hypot(dx, dy) > HOLD_MOVE_TOLERANCE) clearSelectTimer(); // a swipe, not a hold
          if (!tracking()) return; // native scrollback scrolling
          ev.preventDefault();
          const mm = term.modes.mouseTrackingMode;
          if (mode === "tap" && Math.hypot(dx, dy) > 10) {
            if ((mm === "drag" || mm === "any") && Math.abs(dx) > Math.abs(dy)) {
              mode = "drag";
              fire("mousedown", start.t);
            } else {
              mode = "wheel";
            }
          }
          if (mode === "drag") {
            fire("mousemove", t);
          } else if (mode === "wheel") {
            const lineH = Math.max(8, el.clientHeight / Math.max(1, term.rows));
            const steps = Math.trunc((last.y - t.clientY) / lineH);
            if (steps !== 0) {
              for (let i = 0; i < Math.abs(steps); i += 1) {
                screen().dispatchEvent(new WheelEvent("wheel", {
                  bubbles: true, cancelable: true, clientX: t.clientX, clientY: t.clientY,
                  deltaY: steps > 0 ? 40 : -40, deltaMode: 0
                }));
              }
              last = { x: t.clientX, y: t.clientY, t };
            }
          }
        }, { passive: false });

        el.addEventListener("touchend", (ev) => {
          clearSelectTimer();
          if (!start) return;
          const t = (ev.changedTouches && ev.changedTouches[0]) || start.t;
          if (mode === "select") {
            ev.preventDefault();
            fire("mouseup", t, { shiftKey: tracking() }); // the selection stays for copy / the menu
            start = null;
            mode = "none";
            return;
          }
          if (tracking()) {
            ev.preventDefault();
            if (mode === "tap") {
              fire("mousedown", start.t);
              fire("mouseup", start.t);
            } else if (mode === "drag") {
              fire("mouseup", t);
            }
          }
          if (mode === "tap") term.focus();
          start = null;
          mode = "none";
        }, { passive: false });

        el.addEventListener("touchcancel", () => {
          clearSelectTimer();
          if ((mode === "drag" || mode === "select") && last) fire("mouseup", last.t);
          start = null;
          mode = "none";
        });
      }

      function disposeXterm(tabId) {
        const entry = xterms.get(tabId);
        if (!entry) return;
        ptySinks.detach(tabId, entry.sink);
        if (entry.ro) entry.ro.disconnect();
        try { entry.term.dispose(); } catch { /* ignore */ }
        xterms.delete(tabId);
      }

      // Stable ref callback per tab: an inline :ref function would be a new
      // function every render, making Vue unmount/remount the terminal.
      function hostRefFor(tab) {
        let cb = hostRefCallbacks.get(tab.id);
        if (!cb) {
          cb = (el) => {
            if (el) mountXterm(tab, el);
            else disposeXterm(tab.id);
          };
          hostRefCallbacks.set(tab.id, cb);
        }
        return cb;
      }

      watch(
        () => (props.terminals || []).map((t) => t.id).join("|"),
        () => {
          const alive = new Set((props.terminals || []).map((t) => t.id));
          for (const id of Array.from(xterms.keys())) if (!alive.has(id)) disposeXterm(id);
          for (const id of Array.from(hostRefCallbacks.keys())) if (!alive.has(id)) hostRefCallbacks.delete(id);
        }
      );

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
        if (useXterm && isPtyTab()) {
          const entry = xterms.get(props.activeTerminalId);
          if (entry) {
            entry.fitNow();
            entry.term.focus();
          }
          return;
        }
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

      /* Popovers float above the terminal header (fixed-positioned, opening
       * upward like VSCode) instead of being laid out inline, which pushed the
       * header and buttons down. */
      const popoverStyle = ref({});
      function computePopoverStyle(anchorEl, alignRight) {
        const rect = anchorEl?.getBoundingClientRect?.();
        if (!rect) return {};
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const width = Math.min(300, vw - 16);
        const spaceAbove = rect.top - 8;
        const spaceBelow = vh - rect.bottom - 8;
        const openUp = spaceAbove >= 160 || spaceAbove >= spaceBelow;
        let left = alignRight ? rect.right - width : rect.left;
        left = Math.max(8, Math.min(left, vw - width - 8));
        const style = {
          position: "fixed",
          left: left + "px",
          width: width + "px",
          maxHeight: Math.max(120, openUp ? spaceAbove : spaceBelow) + "px"
        };
        if (openUp) style.bottom = (vh - rect.top + 4) + "px";
        else style.top = (rect.bottom + 4) + "px";
        return style;
      }

      function toggleAddMenu() {
        modeMenuOpen.value = false;
        addMenuOpen.value = !addMenuOpen.value;
        if (addMenuOpen.value) {
          popoverStyle.value = computePopoverStyle(addMenuRef.value, false);
          emit("refresh-profiles");
        }
      }

      function toggleModeMenu() {
        addMenuOpen.value = false;
        modeMenuOpen.value = !modeMenuOpen.value;
        if (modeMenuOpen.value) {
          popoverStyle.value = computePopoverStyle(modeMenuRef.value, true);
          emit("refresh-profiles");
        }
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
        for (const id of Array.from(xterms.keys())) disposeXterm(id);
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
        popoverStyle,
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
        segmentStyle,
        useXterm,
        ptyTabs,
        hostRefFor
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

                <div v-if="addMenuOpen" class="term-profile-popover" :style="popoverStyle" @click.stop>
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

                <div v-if="modeMenuOpen" class="term-profile-popover right" :style="popoverStyle" @click.stop>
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
            v-if="isPtyTab(activeTerminal) && useXterm"
            class="terminal-body xterm-wrap"
            :class="{ focused: ptyFocused }"
          >
            <div
              v-for="tab in ptyTabs"
              v-show="tab.id === activeTerminalId"
              :key="tab.id"
              :ref="hostRefFor(tab)"
              class="xterm-host"
            ></div>
          </div>

          <div
            v-else-if="isPtyTab(activeTerminal)"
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
