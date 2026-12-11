window.__MBB.define("services/touchTiming", (_require, exports) => {
  /**
   * Press-and-hold timings for finger (touch/pen) input. Mouse input never waits:
   * a mouse drag selects or moves immediately and the right button opens menus.
   *
   *   SELECT_HOLD_MS    0.5 s  hold before a drag selects text (editor, terminal)
   *   TAB_DRAG_HOLD_MS  0.6 s  hold before a tab/panel can be dragged (0.1 s after select)
   *   MENU_HOLD_MS      1.2 s  hold before the context menu opens
   */
  const SELECT_HOLD_MS = 500;
  const TAB_DRAG_HOLD_MS = 600;
  const MENU_HOLD_MS = 1200;
  /** Finger movement (px) that turns a hold into a scroll/swipe and cancels it. */
  const HOLD_MOVE_TOLERANCE = 10;

  /** true for finger/pen input, false for a mouse. */
  function isFingerPointer(event) {
    if (!event) return false;
    if (event.pointerType) return event.pointerType !== "mouse";
    return typeof TouchEvent !== "undefined" && event instanceof TouchEvent;
  }

  const FLAG = "__mochiHoldMenu";
  let lastTouchStart = 0;
  let lastTouchEnd = 0;
  let touchDown = false;
  let lastTouchPoint = null;
  let lastFinger = null; // last finger position + target, for the native "Menu" item
  let holdTimer = 0;

  /* Android app: a long press in a text field belongs to the system selection toolbar
   * (Copy / Paste / Select all + our "Menu" item, see MainActivity), never to a timer. */
  const nativeSelectionMenu = () => document.documentElement.classList.contains("mochi-android");

  /* Mobile isolation: on a phone / tablet, text surfaces (the code editor with its transparent
   * highlight layers, textareas, inputs, contenteditable) never get the IDE menu from a long
   * press or from the browser's own contextmenu. Dragging the system selection handles starts
   * on those layers -- not on the textarea -- and the browser keeps the touchmoves to itself,
   * so a timer there could never be cancelled. The menu comes from the selection toolbar's
   * "Menu" item instead. The terminal (xterm) has its own touch handling and is not included. */
  const TEXT_SURFACE = "textarea, input, [contenteditable=''], [contenteditable='true'], .code-workspace, .monaco-editor, .cm-editor";
  function isMobileDevice() {
    if (nativeSelectionMenu()) return true;
    const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
    return mm("(pointer: coarse)") && !mm("(any-pointer: fine)");
  }
  /* Zones: elements marked data-mbb-zone="editor" (components/workbench/CodeEditor) are fenced
   * off on mobile: their menu opens only from the selection toolbar's "Menu" item or the
   * editor's own ☰ button, never from a hold timer or the browser's contextmenu. */
  const zoneOf = (el) => {
    const z = el && el.nodeType === 1 && el.closest ? el.closest("[data-mbb-zone]") : null;
    return z ? z.getAttribute("data-mbb-zone") : "";
  };
  /* A real mouse right-click always sends pointerdown(pointerType "mouse", button 2) just
   * before its contextmenu; Android's selection handles / long press never do. */
  let lastMouseRight = 0;
  const realMouseContext = () => Date.now() - lastMouseRight < 1500;
  const traceFn = () => {
    try { return _require("services/ideTrace").trace; } catch (_e) { return () => {}; }
  };
  const describeEl = (el) => {
    try { return _require("services/ideTrace").describe(el); } catch (_e) { return String(el && el.tagName); }
  };
  /** Dispatch the IDE context menu; source = "hold" | "toolbar" | "button". */
  function openMenuAt(target, p, source) {
    const menu = new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, view: window, button: 2, buttons: 0,
      clientX: p.x, clientY: p.y, screenX: p.sx !== undefined ? p.sx : p.x, screenY: p.sy !== undefined ? p.sy : p.y
    });
    menu[FLAG] = source;
    traceFn()("menu.dispatch", { source, zone: zoneOf(target) || undefined, target: describeEl(target), at: `${Math.round(p.x)},${Math.round(p.y)}` });
    target.dispatchEvent(menu);
  }

  function inTextSurface(el) {
    if (!el || el.nodeType !== 1 || !el.closest) return false;
    if (el.closest(".xterm")) return false;
    const s = el.closest(TEXT_SURFACE);
    if (!s) return false;
    if (s.tagName === "INPUT" && NON_TEXT_INPUTS.test(s.type || "")) return false;
    return true;
  }

  /**
   * Global long-press context menu for touch: the browser's own long-press menu fires
   * at ~0.5 s (together with text selection). That early event is kept away from the
   * IDE's @contextmenu handlers -- the native selection still happens -- and at 1.2 s a
   * contextmenu event is dispatched on the pressed element instead. Mouse right-clicks
   * pass through untouched.
   */
  function installTouchMenuTiming(root = window) {
    if (root.__mochiTouchTiming) return;
    root.__mochiTouchTiming = true;
    if (isMobileDevice()) root.document.documentElement.classList.add("mbb-mobile");
    root.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button === 2) lastMouseRight = Date.now();
    }, { capture: true, passive: true });

    const cancel = () => { window.clearTimeout(holdTimer); holdTimer = 0; lastTouchPoint = null; };

    root.addEventListener("touchstart", (ev) => {
      cancel();
      if (ev.touches.length !== 1) return;
      const t = ev.touches[0];
      lastTouchStart = Date.now();
      touchDown = true;
      lastFinger = { x: t.clientX, y: t.clientY, sx: t.screenX, sy: t.screenY, target: ev.target };
      if (isMobileDevice() && (inTextSurface(ev.target) || zoneOf(ev.target) === "editor")) return; // mobile isolation (see above)
      if (isTextField(ev.target)) {
        if (nativeSelectionMenu()) return;
        // other mobile browsers: the menu belongs to an existing selection -- select first
        // (the browser's handles), then hold still on the block
        if (!hasSelectionIn(ev.target)) return;
      }
      lastTouchPoint = { x: t.clientX, y: t.clientY, sx: t.screenX, sy: t.screenY, target: ev.target };
      holdTimer = window.setTimeout(() => {
        const p = lastTouchPoint;
        holdTimer = 0;
        if (!p || !p.target || !p.target.isConnected) return;
        if (isMobileDevice() && zoneOf(p.target) === "editor") {
          traceFn()("menu.hold.skip", { why: "editor zone", target: describeEl(p.target) });
          return;
        }
        if (navigator.vibrate) { try { navigator.vibrate(20); } catch (_e) { /* not allowed */ } }
        openMenuAt(p.target, p, "hold");
      }, MENU_HOLD_MS);
      traceFn()("menu.hold.armed", { target: describeEl(ev.target) });
    }, { capture: true, passive: true });

    root.addEventListener("touchmove", (ev) => {
      if (!lastTouchPoint || !ev.touches[0]) return;
      const t = ev.touches[0];
      if (Math.hypot(t.clientX - lastTouchPoint.x, t.clientY - lastTouchPoint.y) > HOLD_MOVE_TOLERANCE) cancel();
    }, { capture: true, passive: true });
    const up = () => { cancel(); touchDown = false; lastTouchEnd = Date.now(); };
    root.addEventListener("touchend", up, { capture: true, passive: true });
    root.addEventListener("touchcancel", up, { capture: true, passive: true });
    // Dragging the selection handles (or extending a block) changes the selection while the
    // finger is down, and the browser keeps those touchmoves to itself: that is a selection
    // gesture, never a "hold for the menu".
    const onSelectionChange = () => {
      if (holdTimer) { cancel(); traceFn()("menu.hold.cancel", { why: "selectionchange" }); }
    };
    root.document.addEventListener("selectionchange", onSelectionChange, true);

    root.addEventListener("contextmenu", (ev) => {
      const zone = zoneOf(ev.target);
      if (ev[FLAG]) {
        // our own events: the editor zone on mobile takes only the toolbar "Menu" / ☰ button
        if (isMobileDevice() && zone === "editor" && ev[FLAG] === "hold") {
          traceFn()("contextmenu.block", { why: "editor zone refuses hold menu", target: describeEl(ev.target) });
          ev.stopImmediatePropagation();
          return;
        }
        traceFn()("contextmenu.allow", { why: `flagged:${ev[FLAG]}`, zone: zone || undefined });
        return;
      }
      if (realMouseContext()) {
        traceFn()("contextmenu.allow", { why: "mouse right button", zone: zone || undefined });
        return;
      }
      // Mobile isolation: on a phone / tablet the browser's own contextmenu never opens an IDE
      // menu unless it really comes from a mouse (firesTouchEvents === false). The IDE menus
      // there come from our flagged events only (1.2 s hold outside text, the "Menu" item).
      // Android's selection handles are separate native windows: dragging them sends the page
      // no touch events at all, and the contextmenu that follows can land on any element under
      // the finger (below the editor when dragging down) -- so no timing heuristic is safe.
      if (isMobileDevice()) {
        traceFn()("contextmenu.block", {
          why: "mobile: not flagged, no mouse right button", zone: zone || undefined, target: describeEl(ev.target),
          touchDown, sinceTouchEnd: Date.now() - lastTouchEnd,
          src: ev.sourceCapabilities ? String(ev.sourceCapabilities.firesTouchEvents) : "none"
        });
        ev.stopImmediatePropagation();
        return;
      }
      // A finger is down (however long a selection drag lasts) or was just lifted: the
      // browser's long-press / selection contextmenu, not a mouse right-click.
      const now = Date.now();
      const recentTouch = touchDown || now - lastTouchEnd < 800 || now - lastTouchStart < MENU_HOLD_MS + 400;
      const fromTouch = (ev.pointerType && ev.pointerType !== "mouse") ||
        Boolean(ev.sourceCapabilities && ev.sourceCapabilities.firesTouchEvents) ||
        recentTouch;
      if (!fromTouch) { traceFn()("contextmenu.allow", { why: "desktop, no recent touch" }); return; } // mouse right-click
      // Early native long-press: keep it from the IDE menus, but do not preventDefault so
      // the browser's own text selection (0.5 s) still works.
      traceFn()("contextmenu.block", { why: "desktop: recent touch", target: describeEl(ev.target) });
      ev.stopImmediatePropagation();
    }, true);

    /* "Menu" in the Android selection toolbar: open the IDE context menu where the finger was */
    root.__mbbOpenSelectionMenu = () => {
      const a = document.activeElement;
      let p = lastFinger && lastFinger.target && lastFinger.target.isConnected ? lastFinger : null;
      if (!p) {
        const el = a && a !== document.body ? a : document.body;
        const r = el.getBoundingClientRect();
        const x = r.left + Math.min(r.width / 2, 120);
        const y = r.top + Math.min(r.height / 2, 80);
        p = { x, y, sx: x, sy: y, target: el };
      }
      openMenuAt(p.target, p, "toolbar");
      return true;
    };
  }
  const NON_TEXT_INPUTS = /^(checkbox|radio|button|submit|reset|file|range|color|image|hidden)$/i;
  function isTextField(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA") return !el.classList.contains("xterm-helper-textarea");
    return el.tagName === "INPUT" && !NON_TEXT_INPUTS.test(el.type || "");
  }

  function hasSelectionIn(el) {
    if (el.isContentEditable) {
      const sel = window.getSelection && window.getSelection();
      return !!(sel && !sel.isCollapsed && sel.anchorNode && el.contains(sel.anchorNode));
    }
    try {
      return el.selectionStart != null && el.selectionStart !== el.selectionEnd;
    } catch (_e) {
      return false; // inputs without a selection API (number, email)
    }
  }

  /** A finger gesture became something else (e.g. a terminal selection): no menu at 1.2 s. */
  function cancelHoldMenu() {
    window.clearTimeout(holdTimer);
    holdTimer = 0;
    lastTouchPoint = null;
  }

  Object.assign(exports, {
    SELECT_HOLD_MS, TAB_DRAG_HOLD_MS, MENU_HOLD_MS, HOLD_MOVE_TOLERANCE,
    isFingerPointer, installTouchMenuTiming, cancelHoldMenu, openMenuAt, isMobileDevice, realMouseContext, FLAG
  });
});
