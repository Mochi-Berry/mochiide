window.__MBB.define("components/terminal/TerminalPanel", (_require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { ptySinks } = _require("composables/useTerminal");
  const PanelViews = _require("components/terminal/PanelViews");
  /* VS Code bottom panel views; TERMINAL is this component's own view */
  const PANEL_TABS = [
    { id: "problems", label: "PROBLEMS", icon: "⚠️", codicon: "warning" },
    { id: "mochi", label: "MOCHI", icon: "🍡", codicon: "output" },
    { id: "ide", label: "IDE", icon: "🧭", codicon: "debug-console" },
    { id: "debug", label: "DEBUG CONSOLE", icon: "🐞", codicon: "debug" },
    { id: "terminal", label: "TERMINAL", icon: "💻", codicon: "terminal" },
    { id: "ports", label: "PORTS", icon: "🔌", codicon: "plug" },
    { id: "query", label: "QUERY RESULTS", icon: "🗃️", codicon: "database" },
    { id: "comments", label: "COMMENTS", icon: "💬", codicon: "comment-discussion" }
  ];
  const { SELECT_HOLD_MS, HOLD_MOVE_TOLERANCE, cancelHoldMenu } = _require("services/touchTiming");

  /* Terminal rendering follows VSCode: one xterm.js instance per terminal tab,
   * fed with the raw ConPTY byte stream. xterm handles alternate screen,
   * scroll regions, 256/true colour, bracketed paste and mouse reporting, so
   * full-screen TUIs (opencode, vim, htop...) and clicks inside them work. */
  /* xterm colors follow the active theme: the background is the terminal panel's own surface
   * (one color from frame to text area), the ANSI palette is the theme's terminal.ansi* when it
   * has one, otherwise VS Code's default dark or light palette by the surface brightness. */
  const ANSI_DARK = {
    black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510", blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5",
    brightBlack: "#666666", brightRed: "#f14c4c", brightGreen: "#23d18b", brightYellow: "#f5f543", brightBlue: "#3b8eea", brightMagenta: "#d670d6", brightCyan: "#29b8db", brightWhite: "#e5e5e5"
  };
  const ANSI_LIGHT = {
    black: "#2d1e38", red: "#cf222e", green: "#1a7f37", yellow: "#9a6700", blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
    brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#116329", brightYellow: "#7d4e00", brightBlue: "#218bff", brightMagenta: "#a475f9", brightCyan: "#3192aa", brightWhite: "#8c959f"
  };
  function parseRgb(s) {
    const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/.exec(s || "");
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
    const h = /^#([0-9a-f]{3,8})$/i.exec(String(s || "").trim());
    if (!h) return null;
    let x = h[1];
    if (x.length <= 4) x = x.split("").map((ch) => ch + ch).join("");
    return { r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4, 6), 16), a: x.length >= 8 ? parseInt(x.slice(6, 8), 16) / 255 : 1 };
  }
  /** the first opaque background from el upwards */
  function surfaceOf(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = parseRgb(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0.5) return c;
    }
    return { r: 255, g: 253, b: 254, a: 1 };
  }
  function xtermTheme(el) {
    const css = getComputedStyle(document.documentElement);
    const v = (name) => css.getPropertyValue(name).trim();
    const panel = (el && el.closest(".terminal-panel")) || document.querySelector(".terminal-panel");
    const bg = surfaceOf(panel || document.body);
    const hex = "#" + [bg.r, bg.g, bg.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");
    const dark = (0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b) / 255 < 0.5;
    const base = dark ? ANSI_DARK : ANSI_LIGHT;
    const ansi = {};
    for (const k of Object.keys(base)) ansi[k] = v("--theme-term-ansi-" + k.toLowerCase()) || base[k];
    const fg = v("--theme-terminal-fg") || (panel ? getComputedStyle(panel).color : "") || (dark ? "#cccccc" : "#2d1e38");
    return {
      ...ansi,
      background: hex,
      foreground: fg,
      cursor: v("--theme-term-cursor") || (dark ? "#aeafad" : "#ff5ca8"),
      cursorAccent: hex,
      selectionBackground: v("--theme-term-selection") || (dark ? "rgba(38, 79, 120, 0.85)" : "rgba(255, 92, 168, 0.28)")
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
      projectName: { type: String, default: "mochiberry-app" },
      lastRunResult: { type: Object, default: null },
      setupState: { type: Object, default: () => ({}) }
    },
    components: { PanelViews },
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
      const panelTab = ref(PANEL_TABS.some((t) => t.id === localStorage.getItem("mbbide_panel_tab")) ? localStorage.getItem("mbbide_panel_tab") : "terminal");
      function selectPanelTab(id) {
        panelTab.value = id;
        try { localStorage.setItem("mbbide_panel_tab", id); } catch (_e) { /* private mode */ }
        // xterm measures its box: refit once the terminal view is visible again
        if (id === "terminal") nextTick(() => window.dispatchEvent(new Event("resize")));
        viewsMenuOpen.value = false;
        nextTick(() => {
          relayoutTabs();
          const el = tabsRef.value && tabsRef.value.querySelector(".panel-tab.active");
          if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "nearest" });
        });
      }

      /* panel view tabs that do not fit: < > arrows; really narrow: only the active view + a
       * "…" menu with every view (VS Code's overflow) */
      const headerRef = ref(null);
      const tabsWrapRef = ref(null);
      const tabsRef = ref(null);
      const tabsMode = ref("fit");
      const tabsCanLeft = ref(false);
      const tabsCanRight = ref(false);
      const viewsMenuOpen = ref(false);
      const viewsMenuStyle = ref({});
      const NARROW_TABS_PX = 150;
      let tabsBusy = false;
      let tabsRo = null;
      let tabsLastW = -1;
      function updateTabArrows() {
        const t = tabsRef.value;
        if (!t) return;
        tabsCanLeft.value = t.scrollLeft > 2;
        tabsCanRight.value = t.scrollLeft + t.clientWidth < t.scrollWidth - 2;
      }
      // the tab the strip was last scrolled to: the strip only jumps to the active tab when the
      // active tab changed, never while the user is swiping it (that pulled it back on phones)
      let tabsRevealedFor = "";
      async function relayoutTabs() {
        if (tabsBusy) return;
        tabsBusy = true;
        try {
          const t0 = tabsRef.value;
          const keepLeft = t0 ? t0.scrollLeft : 0;
          const wasMode = tabsMode.value;
          // "menu" hides the other tabs, so their width can only be measured in "fit"; in
          // "scroll" the strip's scrollWidth already is the full width: no flip, no jump
          if (wasMode === "menu") { tabsMode.value = "fit"; await nextTick(); }
          const t = tabsRef.value;
          const wrap = tabsWrapRef.value;
          if (!t || !wrap) return;
          const navs = wasMode === "scroll" ? Array.from(wrap.querySelectorAll(".panel-tabs-nav")).reduce((n, b) => n + b.offsetWidth + 2, 0) : 0;
          let next;
          if (t.scrollWidth <= t.clientWidth + navs + 1) next = "fit";
          else next = wrap.clientWidth >= NARROW_TABS_PX ? "scroll" : "menu";
          if (next !== tabsMode.value) { tabsMode.value = next; await nextTick(); }
          if (next === "fit") viewsMenuOpen.value = false;
          const tr = tabsRef.value;
          if (!tr) return;
          if (next === "scroll" && wasMode === "scroll") tr.scrollLeft = keepLeft;
          const el = tr.querySelector(".panel-tab.active");
          if (next === "scroll" && el && tabsRevealedFor !== panelTab.value) {
            if (el.offsetLeft < tr.scrollLeft || el.offsetLeft + el.offsetWidth > tr.scrollLeft + tr.clientWidth) tr.scrollLeft = Math.max(0, el.offsetLeft - 24);
          }
          tabsRevealedFor = panelTab.value;
          updateTabArrows();
        } finally {
          tabsBusy = false;
        }
      }
      function scrollTabs(dir) {
        const t = tabsRef.value;
        if (!t) return;
        t.scrollBy({ left: dir * Math.max(60, t.clientWidth * 0.7), behavior: "smooth" });
        window.setTimeout(updateTabArrows, 350);
      }
      function toggleViewsMenu(e) {
        viewsMenuOpen.value = !viewsMenuOpen.value;
        if (!viewsMenuOpen.value) return;
        const r = e.currentTarget.getBoundingClientRect();
        const width = Math.min(240, window.innerWidth - 8);
        const left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4));
        const below = window.innerHeight - r.bottom;
        viewsMenuStyle.value = below > 220
          ? { left: left + "px", top: r.bottom + 2 + "px", width: width + "px" }
          : { left: left + "px", bottom: window.innerHeight - r.top + 2 + "px", width: width + "px" };
      }
      function onViewsMenuDown(e) {
        if (!viewsMenuOpen.value) return;
        const t = e.target;
        if (t && t.closest && (t.closest(".panel-views-menu") || t.closest(".panel-tabs-more"))) return;
        viewsMenuOpen.value = false;
      }
      function attachTabsObserver() {
        if (tabsRo) tabsRo.disconnect();
        tabsLastW = -1;
        if (typeof ResizeObserver !== "function" || !headerRef.value) return;
        // the header width AND its neighbours (terminal tabs, actions, Mode button) decide the room
        // for the view tabs; the view tabs' own box is left out so a mode change cannot loop
        const others = () => [headerRef.value, ...headerRef.value.querySelectorAll(".terminal-tabs-area > :not(.panel-tabs-wrap), .terminal-header > :not(.terminal-tabs-area)")];
        tabsRo = new ResizeObserver(() => {
          const w = others().map((el) => Math.round(el.getBoundingClientRect().width)).join(",");
          if (w === tabsLastW) return;
          tabsLastW = w;
          scheduleRelayout();
        });
        for (const el of others()) tabsRo.observe(el);
      }
      let relayoutTimer = 0;
      function scheduleRelayout(ms = 60) {
        window.clearTimeout(relayoutTimer);
        relayoutTimer = window.setTimeout(relayoutTabs, ms);
      }
      const onPanelView = (e) => { const id = e && e.detail; if (PANEL_TABS.some((t) => t.id === id)) selectPanelTab(id); };
      window.addEventListener("mbbide:panel-view", onPanelView);
      window.addEventListener("pointerdown", onViewsMenuDown, true);
      let offLang = null;
      try { if (window.__MBB_I18N) offLang = window.__MBB_I18N.onChange(() => window.setTimeout(relayoutTabs, 50)); } catch (_e) { /* no i18n */ }
      onBeforeUnmount(() => {
        window.removeEventListener("mbbide:panel-view", onPanelView);
        window.removeEventListener("pointerdown", onViewsMenuDown, true);
        if (tabsRo) tabsRo.disconnect();
        if (offLang) offLang();
      });
      watch(() => [props.open, props.terminals.length, panelTab.value], () => nextTick(() => { attachTabsObserver(); relayoutTabs(); }));
      onMounted(() => nextTick(() => { attachTabsObserver(); relayoutTabs(); }));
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
          fontFamily: '"Cascadia Mono", "Fira Code", "DejaVu Sans Mono", Consolas, monospace',
          fontSize: 13,
          lineHeight: 1,
          letterSpacing: 0,
          cursorBlink: true,
          scrollback: 5000,
          allowProposedApi: true,
          macOptionIsMeta: true,
          theme: xtermTheme(el),
          // Same hint VSCode passes so xterm applies ConPTY reflow heuristics.
          windowsPty: { backend: "conpty", buildNumber: 19045 }
        });
        const FitCtor = window.FitAddon && window.FitAddon.FitAddon;
        const fit = FitCtor ? new FitCtor() : null;
        if (fit) term.loadAddon(fit);
        term.open(el);
        // services/mobileExtraKeys sends ESC / arrows / F-keys / CTRL combos through term.input
        el.__mbbXterm = term;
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

      /* Finger input on the terminal (same feel as the editor panel):
       *   tap              -> focus (soft keyboard); in a TUI with mouse tracking, a click
       *   swipe            -> scrolls the scrollback (term.scrollLines, with momentum); on the
       *                       alternate screen (less, man, vim) without mouse tracking -> ↑/↓;
       *                       in a TUI with mouse tracking -> wheel / drag as before
       *   hold 0.5 s       -> selects the word under the finger; keep dragging to extend
       *                       (auto-scrolls at the top/bottom edge), release -> Copy / Paste /
       *                       All pill. Hold still to 1.2 s -> the terminal context menu.
       * Selection uses xterm's API (term.select), not synthetic mouse events, so it works in
       * every mode. Touches that start on the scrollbar are left to the scrollbar. */
      function attachTouchMouse(term, el) {
        let start = null;
        let last = null;
        let mode = "none"; // "tap" | "scroll" | "drag" | "wheel" | "select"
        let selectTimer = 0;
        let anchor = null; // { col, row } absolute buffer cell where the selection started
        let scrollRest = 0; // sub-line finger distance not yet scrolled
        let velocity = 0; // lines per ms, for momentum
        let momentumRaf = 0;
        let edgeTimer = 0;
        const clearSelectTimer = () => { clearTimeout(selectTimer); selectTimer = 0; };
        const stopMomentum = () => { cancelAnimationFrame(momentumRaf); momentumRaf = 0; };
        const stopEdge = () => { clearInterval(edgeTimer); edgeTimer = 0; };
        const tracking = () => term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== "none";
        const screen = () => el.querySelector(".xterm-screen") || el;
        const onScrollbar = (target) => !!(target && target.closest && target.closest(".scrollbar, .slider"));

        /* The IDE fallback zoom sets CSS zoom on <body>, which scales getBoundingClientRect()
         * (visual px) but NOT xterm's internal cell metrics or CSS left/top (layout px). Every
         * coordinate crossing that boundary must be converted, or touches land off-target
         * (measured: col 5 -> col 8 @1.5x, col 4 @0.75x, col 11 @2x) and the pill/handles
         * overshoot by the zoom factor. */
        function zoomFactor() {
          let z = 1;
          try { z = parseFloat(window.getComputedStyle(document.body).zoom); } catch (_e) { /* no CSS zoom */ }
          return z > 0 ? z : 1;
        }

        function fire(type, t, extra = {}) {
          const z = zoomFactor();
          const init = {
            bubbles: true, cancelable: true, view: window,
            // xterm converts these with its layout (unscaled) cell width, so hand it
            // layout-space coords even though the touch reports visual-space ones.
            clientX: t.clientX / z, clientY: t.clientY / z,
            screenX: t.screenX, screenY: t.screenY,
            button: 0, buttons: type === "mouseup" ? 0 : 1, detail: 1, ...extra
          };
          // xterm attaches mousedown to the screen and mousemove/up to document.
          const target = type === "mousedown" ? screen() : (type === "mouseup" || type === "mousemove" ? document : screen());
          target.dispatchEvent(new MouseEvent(type, init));
        }

        function cellH() {
          const r = screen().getBoundingClientRect();
          return Math.max(6, r.height / Math.max(1, term.rows));
        }

        /* finger position -> absolute buffer cell (col, row), clamped to the screen */
        function cellAt(x, y) {
          const r = screen().getBoundingClientRect();
          const cw = r.width / Math.max(1, term.cols);
          const ch = r.height / Math.max(1, term.rows);
          const col = Math.min(term.cols - 1, Math.max(0, Math.floor((x - r.left) / cw)));
          const vrow = Math.min(term.rows - 1, Math.max(0, Math.floor((y - r.top) / ch)));
          return { col, row: term.buffer.active.viewportY + vrow };
        }

        const WORD = /[^\s"'`()[\]{}<>|;,]/;
        function wordAt(cell) {
          const line = term.buffer.active.getLine(cell.row);
          const text = line ? line.translateToString(false) : "";
          if (!WORD.test(text[cell.col] || " ")) return { start: cell.col, end: cell.col };
          let s = cell.col;
          let e = cell.col;
          while (s > 0 && WORD.test(text[s - 1])) s -= 1;
          while (e < text.length - 1 && WORD.test(text[e + 1])) e += 1;
          return { start: s, end: e };
        }

        /* select from the anchor word to the cell under the finger (either direction) */
        function selectTo(cell) {
          const cols = term.cols;
          const a = anchor;
          const aStart = a.row * cols + a.start;
          const aEnd = a.row * cols + a.end;
          const p = cell.row * cols + cell.col;
          const from = Math.min(aStart, p);
          const to = Math.max(aEnd, p);
          term.select(from % cols, Math.floor(from / cols), to - from + 1);
        }

        /* is the finger on the current selection? */
        function onSelection(x, y) {
          if (!term.hasSelection() || typeof term.getSelectionPosition !== "function") return false;
          const pos = term.getSelectionPosition();
          if (!pos) return false;
          const c = cellAt(x, y);
          const p = c.row * term.cols + c.col;
          const s = pos.start.y * term.cols + pos.start.x;
          const e = pos.end.y * term.cols + pos.end.x;
          return p >= Math.min(s, e) && p <= Math.max(s, e);
        }

        /* scroll by whole lines; the alternate screen has no scrollback -> arrow keys */
        function scrollBy(lines) {
          if (!lines) return;
          if (term.buffer.active.type === "alternate" && !tracking()) {
            const app = term.modes && term.modes.applicationCursorKeysMode;
            const key = lines > 0 ? (app ? "\x1bOB" : "\x1b[B") : (app ? "\x1bOA" : "\x1b[A");
            term.input(key.repeat(Math.min(Math.abs(lines), 20)), true);
            return;
          }
          term.scrollLines(lines);
        }

        function momentum() {
          stopMomentum();
          let v = velocity; // lines/ms
          let acc = 0;
          let prev = performance.now();
          const step = (now) => {
            const dt = Math.min(48, now - prev);
            prev = now;
            acc += v * dt;
            const whole = Math.trunc(acc);
            if (whole) { scrollBy(whole); acc -= whole; }
            v *= Math.pow(0.994, dt); // ~ friction
            if (Math.abs(v) > 0.002) momentumRaf = requestAnimationFrame(step);
            else momentumRaf = 0;
          };
          if (Math.abs(v) > 0.01) momentumRaf = requestAnimationFrame(step);
        }

        /* ---- Copy / Paste / All pill after a finger selection ---- */
        let pill = null;
        function hidePill() { if (pill) pill.style.display = "none"; }
        function showPill(x, y) {
          if (!pill) {
            pill = document.createElement("div");
            pill.className = "xterm-touch-pill";
            pill.innerHTML =
              '<button type="button" data-act="copy">📋 Salin</button>' +
              '<button type="button" data-act="paste">📥 Tempel</button>' +
              '<button type="button" data-act="all">⬚ Semua</button>' +
              '<button type="button" data-act="close" aria-label="Close">✕</button>';
            pill.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the keyboard
            pill.addEventListener("touchstart", (e) => e.stopPropagation(), { passive: true });
            pill.addEventListener("click", (e) => {
              const act = e.target.closest("button")?.dataset.act;
              if (act === "copy") { copySelection(term); hidePill(); }
              else if (act === "paste") {
                hidePill();
                if (navigator.clipboard?.readText) {
                  navigator.clipboard.readText().then((t) => { if (t) term.paste(t); }).catch(() => {});
                }
              } else if (act === "all") { term.selectAll(); }
              else if (act === "close") { term.clearSelection(); hidePill(); }
            });
            el.appendChild(pill);
          }
          const r = el.getBoundingClientRect();
          pill.style.display = "flex";
          const w = pill.offsetWidth || 240;
          const h = pill.offsetHeight || 34;
          const GAP = 8;
          // Like Termux: the menu floats ABOVE the selected block, never on it or on the
          // needles (they hang below the first / last line). No room above -> below the lower
          // needle. Falls back to the finger position without a selection.
          // Rects are visual px but style.left/top are layout px (scaled by body zoom), so
          // convert the visual positions into layout units or the pill drifts off-target.
          const z = zoomFactor();
          let cx = (x - r.left) / z;
          let top = (y - r.top) / z - h - 18;
          const pos = term.hasSelection() && term.getSelectionPosition();
          if (pos) {
            const sr = screen().getBoundingClientRect();
            const cw = sr.width / Math.max(1, term.cols);
            const ch = sr.height / Math.max(1, term.rows);
            const vy = term.buffer.active.viewportY;
            const firstRow = Math.max(0, pos.start.y - vy);
            const lastRow = Math.min(term.rows - 1, pos.end.y - vy - (pos.end.x === 0 && pos.end.y > pos.start.y ? 1 : 0));
            const offX = (sr.left - r.left) / z;
            const offY = (sr.top - r.top) / z;
            const x0 = pos.start.y === pos.end.y ? pos.start.x : 0;
            const x1 = pos.start.y === pos.end.y ? pos.end.x : term.cols;
            cx = offX + ((x0 + x1) / 2) * cw;
            const above = offY + firstRow * ch - h - GAP;
            const needle = 24; // needle height under the last line
            const below = offY + (lastRow + 1) * ch + needle + GAP;
            if (above >= 2) top = above;
            else if (below + h <= r.height / z - 2) top = below;
            else top = 2; // tall selection: stay at the top edge, clear of the lower needle
          }
          const left = Math.min(Math.max(4, cx - w / 2), Math.max(4, r.width / z - w - 4));
          pill.style.left = left + "px";
          pill.style.top = Math.max(2, top) + "px";
        }
        /* The IDE menu from a long press on the selection: tell useContextMenu where the block and
         * its needles are, so the menu opens above them instead of on top of them. Same event
         * object reaches App's @terminal-context handler. */
        el.addEventListener("contextmenu", (ev) => {
          if (!fingerSel || !term.hasSelection()) return;
          const pos = term.getSelectionPosition();
          if (!pos) return;
          const sr = screen().getBoundingClientRect();
          const ch = sr.height / Math.max(1, term.rows);
          const vy = term.buffer.active.viewportY;
          const firstRow = Math.max(0, pos.start.y - vy);
          const lastRow = Math.min(term.rows - 1, pos.end.y - vy - (pos.end.x === 0 && pos.end.y > pos.start.y ? 1 : 0));
          ev.__mbbAvoidRect = {
            top: sr.top + firstRow * ch,
            bottom: sr.top + (lastRow + 1) * ch + 24, // the needle under the last line
            left: sr.left,
            right: sr.right
          };
          hidePill(); // the menu replaces the pill
        }, true);

        /* ---- Termux-style selection handles (the two "needles") ---- */
        let fingerSel = false; // the selection was made with a finger: show the handles
        let dragging = null; // "start" | "end"
        function moveEdge(kind, cell) {
          const pos = term.getSelectionPosition();
          if (!pos) return;
          const cols = term.cols;
          let s = pos.start.y * cols + pos.start.x;
          let e = pos.end.y * cols + pos.end.x; // exclusive
          const p = cell.row * cols + cell.col;
          if (kind === "start") s = Math.min(p, e - 1);
          else e = Math.max(p + 1, s + 1);
          term.select(s % cols, Math.floor(s / cols), e - s);
        }
        function makeHandle(kind) {
          const h = document.createElement("div");
          h.className = "xterm-sel-handle " + kind;
          h.setAttribute("aria-hidden", "true");
          h.addEventListener("touchstart", (e) => {
            e.stopPropagation(); // not a terminal tap / scroll / hold
            cancelHoldMenu();
          }, { passive: true });
          h.addEventListener("pointerdown", (e) => {
            e.preventDefault();
            e.stopPropagation();
            dragging = kind;
            hidePill();
            try { h.setPointerCapture(e.pointerId); } catch (_e) { /* old engine */ }
          });
          h.addEventListener("pointermove", (e) => {
            if (dragging !== kind) return;
            e.preventDefault();
            cancelHoldMenu();
            const r = screen().getBoundingClientRect();
            const ch = cellH();
            // the finger sits under the needle: aim at the line just above it
            const y = e.clientY - ch * 1.2;
            if (y < r.top) term.scrollLines(-1);
            else if (y > r.bottom) term.scrollLines(1);
            moveEdge(kind, cellAt(e.clientX, y));
          });
          const release = (e) => {
            if (dragging !== kind) return;
            dragging = null;
            if (term.hasSelection()) showPill(e.clientX, e.clientY - cellH() * 2.5);
          };
          h.addEventListener("pointerup", release);
          h.addEventListener("pointercancel", release);
          h.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
          el.appendChild(h);
          return h;
        }
        const handleStart = makeHandle("start");
        const handleEnd = makeHandle("end");
        function placeHandle(h, col, vrow) {
          if (vrow < 0 || vrow >= term.rows) { h.style.display = "none"; return; }
          const sr = screen().getBoundingClientRect();
          const er = el.getBoundingClientRect();
          const cw = sr.width / Math.max(1, term.cols);
          const ch = sr.height / Math.max(1, term.rows);
          const z = zoomFactor();
          h.style.display = "block";
          // sr/er are visual px; style.left/top are layout px under body zoom.
          h.style.left = ((sr.left - er.left) / z + col * cw / z) + "px";
          h.style.top = ((sr.top - er.top) / z + (vrow + 1) * ch / z) + "px";
        }
        function positionHandles() {
          const pos = fingerSel && term.hasSelection() ? term.getSelectionPosition() : null;
          if (!pos) {
            handleStart.style.display = "none";
            handleEnd.style.display = "none";
            return;
          }
          const vy = term.buffer.active.viewportY;
          placeHandle(handleStart, pos.start.x, pos.start.y - vy);
          // the end is exclusive; at column 0 it belongs to the end of the previous line
          let ex = pos.end.x;
          let ey = pos.end.y;
          if (ex === 0 && ey > pos.start.y) { ey -= 1; ex = term.cols; }
          placeHandle(handleEnd, ex, ey - vy);
        }
        term.onSelectionChange(() => {
          if (!term.hasSelection()) {
            hidePill();
            fingerSel = false;
          }
          positionHandles();
        });
        term.onScroll(positionHandles);
        term.onRender(() => { if (fingerSel) positionHandles(); });

        el.addEventListener("touchstart", (ev) => {
          stopMomentum();
          if (ev.touches.length !== 1 || onScrollbar(ev.target) || (pill && pill.contains(ev.target))) {
            start = null;
            return;
          }
          const t = ev.touches[0];
          start = { x: t.clientX, y: t.clientY, time: Date.now(), t };
          last = { x: t.clientX, y: t.clientY, time: start.time, t };
          mode = "tap";
          scrollRest = 0;
          velocity = 0;
          if (tracking()) ev.preventDefault(); // keep the TUI in control, no page scroll
          clearSelectTimer();
          // Holding on the current selection is the "menu" gesture (touchTiming opens the
          // terminal menu at 1.2 s); anywhere else a hold starts a new selection.
          if (onSelection(t.clientX, t.clientY)) {
            mode = "menuhold";
            return;
          }
          selectTimer = setTimeout(() => {
            selectTimer = 0;
            if (!start || mode !== "tap") return;
            mode = "select";
            cancelHoldMenu(); // selecting, not asking for the menu
            if (navigator.vibrate) { try { navigator.vibrate(12); } catch (_e) { /* not allowed */ } }
            const cell = cellAt(start.x, start.y);
            const w = wordAt(cell);
            fingerSel = true;
            anchor = { row: cell.row, start: w.start, end: w.end };
            selectTo(cell);
            hidePill();
          }, SELECT_HOLD_MS);
        }, { passive: false });

        el.addEventListener("touchmove", (ev) => {
          if (!start || ev.touches.length !== 1) return;
          const t = ev.touches[0];
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;

          if (mode === "menuhold") {
            if (Math.hypot(dx, dy) <= HOLD_MOVE_TOLERANCE) return; // still holding on the block
            mode = "tap"; // moved off: it is a swipe after all
          }

          if (mode === "select") {
            ev.preventDefault(); // no scrolling while selecting
            selectTo(cellAt(t.clientX, t.clientY));
            // finger past the top / bottom edge: keep scrolling and extending
            const r = screen().getBoundingClientRect();
            const dir = t.clientY < r.top + 6 ? -1 : t.clientY > r.bottom - 6 ? 1 : 0;
            stopEdge();
            if (dir) {
              edgeTimer = setInterval(() => {
                term.scrollLines(dir);
                selectTo(cellAt(t.clientX, t.clientY));
              }, 90);
            }
            last = { x: t.clientX, y: t.clientY, time: Date.now(), t };
            return;
          }

          if (mode === "tap" && Math.hypot(dx, dy) <= HOLD_MOVE_TOLERANCE) return; // still a hold
          clearSelectTimer(); // a swipe, not a hold
          ev.preventDefault(); // the terminal owns the gesture (no page / panel scroll)

          if (tracking()) {
            const mm = term.modes.mouseTrackingMode;
            if (mode === "tap") {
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
              const steps = Math.trunc((last.y - t.clientY) / cellH());
              if (steps !== 0) {
                for (let i = 0; i < Math.abs(steps); i += 1) {
                  screen().dispatchEvent(new WheelEvent("wheel", {
                    bubbles: true, cancelable: true, clientX: t.clientX, clientY: t.clientY,
                    deltaY: steps > 0 ? 40 : -40, deltaMode: 0
                  }));
                }
                last = { x: t.clientX, y: t.clientY, time: Date.now(), t };
              }
            }
            return;
          }

          // plain terminal: finger scrolls the scrollback
          if (mode === "tap") {
            if (Math.abs(dx) > Math.abs(dy) * 1.5) { start = null; mode = "none"; return; } // sideways: ignore
            mode = "scroll";
          }
          const now = Date.now();
          const h = cellH();
          scrollRest += last.y - t.clientY;
          const lines = Math.trunc(scrollRest / h);
          if (lines) {
            scrollBy(lines);
            scrollRest -= lines * h;
          }
          const dt = Math.max(1, now - last.time);
          const inst = (last.y - t.clientY) / h / dt;
          velocity = velocity * 0.6 + inst * 0.4;
          last = { x: t.clientX, y: t.clientY, time: now, t };
        }, { passive: false });

        el.addEventListener("touchend", (ev) => {
          clearSelectTimer();
          stopEdge();
          if (!start) return;
          const t = (ev.changedTouches && ev.changedTouches[0]) || start.t;
          if (mode === "menuhold") {
            // a short tap on the selection drops it (like the editor); a long hold opened the menu
            if (Date.now() - start.time < SELECT_HOLD_MS) {
              term.clearSelection();
              hidePill();
              term.focus();
            }
            start = null;
            mode = "none";
            return;
          }
          if (mode === "select") {
            ev.preventDefault();
            if (term.hasSelection()) showPill(t.clientX, t.clientY);
            start = null;
            mode = "none";
            return;
          }
          if (mode === "scroll") {
            ev.preventDefault();
            if (Date.now() - last.time < 80) momentum();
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
          if (mode === "tap") {
            if (term.hasSelection()) term.clearSelection(); // a tap drops the selection, like the editor
            hidePill();
            term.focus();
          }
          start = null;
          mode = "none";
        }, { passive: false });

        el.addEventListener("touchcancel", () => {
          clearSelectTimer();
          stopEdge();
          if (mode === "drag" && last) fire("mouseup", last.t);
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
        if (entry.el && entry.el.__mbbXterm === entry.term) delete entry.el.__mbbXterm;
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
        if (!tab) return window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs";
        if (tab.shellLabel) return tab.shellLabel;
        const found = (props.shellProfiles || []).find((p) => p.id === tab.shellMode);
        if (found) return found.label;
        return tab.shellMode === "mbjs" ? (window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs") : tab.shellMode;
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

      // theme switch: repaint every terminal with the new colors (no reload)
      const onThemeApplied = () => requestAnimationFrame(() => {
        for (const entry of xterms.values()) {
          try { entry.term.options.theme = xtermTheme(entry.el || null); } catch { /* disposed */ }
        }
      });
      window.addEventListener("mbb-theme-applied", onThemeApplied);

      onBeforeUnmount(() => {
        window.removeEventListener("mbb-theme-applied", onThemeApplied);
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
        PANEL_TABS,
        panelTab,
        selectPanelTab,
        headerRef,
        tabsWrapRef,
        tabsRef,
        tabsMode,
        scheduleRelayout,
        tabsCanLeft,
        tabsCanRight,
        updateTabArrows,
        scrollTabs,
        viewsMenuOpen,
        viewsMenuStyle,
        toggleViewsMenu,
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
          <div ref="headerRef" class="terminal-header" @pointerleave="$event.pointerType === 'mouse' && scheduleRelayout(120)">
            <div class="terminal-tabs-area">
              <div ref="tabsWrapRef" class="panel-tabs-wrap" :class="'pt-mode-' + tabsMode">
              <button v-if="tabsMode === 'scroll'" type="button" class="panel-tabs-nav" :disabled="!tabsCanLeft" title="Scroll Left" aria-label="Scroll Left" @click="scrollTabs(-1)"><span class="ico-emoji" aria-hidden="true">‹</span><i class="ico-code codicon codicon-chevron-left" aria-hidden="true"></i></button>
              <div ref="tabsRef" class="panel-tabs" role="tablist" aria-label="Panel views" @scroll.passive="updateTabArrows">
                <button
                  v-for="pt in PANEL_TABS"
                  :key="pt.id"
                  type="button"
                  role="tab"
                  class="panel-tab"
                  :class="{ active: panelTab === pt.id, 'is-terminal': pt.id === 'terminal' }"
                  :aria-selected="panelTab === pt.id ? 'true' : 'false'"
                  :title="pt.label"
                  @click="selectPanelTab(pt.id)"
                ><span class="panel-tab-emoji ico-emoji" aria-hidden="true">{{ pt.icon }}</span><i class="panel-tab-codicon ico-code codicon" :class="'codicon-' + pt.codicon" aria-hidden="true"></i><span class="panel-tab-label">{{ pt.label }}</span><span v-if="pt.id === 'problems'" class="panel-tab-badge">0</span></button>
              </div>
              <button v-if="tabsMode === 'scroll'" type="button" class="panel-tabs-nav" :disabled="!tabsCanRight" title="Scroll Right" aria-label="Scroll Right" @click="scrollTabs(1)"><span class="ico-emoji" aria-hidden="true">›</span><i class="ico-code codicon codicon-chevron-right" aria-hidden="true"></i></button>
              <button v-if="tabsMode === 'menu'" type="button" class="panel-tabs-nav panel-tabs-more" :class="{ open: viewsMenuOpen }" title="Views" aria-label="Views" :aria-expanded="viewsMenuOpen ? 'true' : 'false'" @click="toggleViewsMenu"><span class="ico-emoji" aria-hidden="true">…</span><i class="ico-code codicon codicon-ellipsis" aria-hidden="true"></i></button>
              </div>
              <teleport to="body">
                <div v-if="viewsMenuOpen" class="panel-views-menu pastel-popup-menu" :style="viewsMenuStyle" role="menu" aria-label="Views">
                  <button
                    v-for="pt in PANEL_TABS"
                    :key="'menu:' + pt.id"
                    type="button"
                    role="menuitemradio"
                    class="panel-views-row"
                    :class="{ active: panelTab === pt.id }"
                    :aria-checked="panelTab === pt.id ? 'true' : 'false'"
                    @click="selectPanelTab(pt.id)"
                  >
                    <span class="panel-views-check" aria-hidden="true"><span class="ico-emoji">{{ panelTab === pt.id ? '✓' : '' }}</span><i v-if="panelTab === pt.id" class="ico-code codicon codicon-check"></i></span>
                    <span class="panel-views-ico" aria-hidden="true"><span class="ico-emoji">{{ pt.icon }}</span><i class="ico-code codicon" :class="'codicon-' + pt.codicon"></i></span>
                    <span class="panel-views-label">{{ pt.label }}</span>
                    <span v-if="pt.id === 'problems'" class="panel-tab-badge">0</span>
                  </button>
                </div>
              </teleport>

              <div v-show="panelTab === 'terminal'" class="terminal-tabs" role="tablist">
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

              <div v-show="panelTab === 'terminal'" ref="addMenuRef" class="term-menu-wrap">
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
                    title="Select Terminal Shell Profile (mbjs, powershell, cmd, bash, sh, git-bash)"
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
                      <strong>mbjs CLI Flags...</strong>
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div class="terminal-actions">
              <div v-if="activeTerminal" v-show="panelTab === 'terminal'" ref="modeMenuRef" class="term-menu-wrap">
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
                      <strong>mbjs CLI Flags...</strong>
                    </span>
                  </button>
                </div>
              </div>
              <button
                v-show="panelTab === 'terminal'"
                type="button"
                class="mini-icon-btn"
                title="Clear terminal output"
                @click="$emit('clear-tab')"
              ><span class="ico-emoji" aria-hidden="true">🧹</span><i class="ico-code codicon codicon-clear-all" aria-hidden="true"></i></button>
              <button
                type="button"
                class="mini-icon-btn"
                :title="maximized ? 'Restore terminal size' : 'Maximize terminal panel'"
                @click="$emit('toggle-maximize')"
              ><span class="ico-emoji" aria-hidden="true">{{ maximized ? "⤡" : "⤢" }}</span><i class="ico-code codicon" :class="maximized ? 'codicon-screen-normal' : 'codicon-screen-full'" aria-hidden="true"></i></button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Hide terminal panel"
                @click="$emit('close-panel')"
              ><span class="ico-emoji" aria-hidden="true">×</span><i class="ico-code codicon codicon-close" aria-hidden="true"></i></button>
            </div>
          </div>

          <PanelViews
            v-if="panelTab !== 'terminal'"
            class="terminal-body panel-views-body"
            :view="panelTab"
            :last-run-result="lastRunResult"
            :setup-state="setupState"
          />

          <div
            v-if="isPtyTab(activeTerminal) && useXterm"
            v-show="panelTab === 'terminal'"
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
            v-show="panelTab === 'terminal'"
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
            v-show="panelTab === 'terminal'"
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
