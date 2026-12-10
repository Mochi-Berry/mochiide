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

    const cancel = () => { window.clearTimeout(holdTimer); holdTimer = 0; lastTouchPoint = null; };

    root.addEventListener("touchstart", (ev) => {
      cancel();
      if (ev.touches.length !== 1) return;
      const t = ev.touches[0];
      lastTouchStart = Date.now();
      touchDown = true;
      lastFinger = { x: t.clientX, y: t.clientY, sx: t.screenX, sy: t.screenY, target: ev.target };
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
        if (navigator.vibrate) { try { navigator.vibrate(20); } catch (_e) { /* not allowed */ } }
        const menu = new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, view: window, button: 2, buttons: 0,
          clientX: p.x, clientY: p.y, screenX: p.sx, screenY: p.sy
        });
        menu[FLAG] = true;
        p.target.dispatchEvent(menu);
      }, MENU_HOLD_MS);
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
    const onSelectionChange = () => { if (holdTimer) cancel(); };
    root.document.addEventListener("selectionchange", onSelectionChange, true);

    root.addEventListener("contextmenu", (ev) => {
      if (ev[FLAG]) return; // our own 1.2 s event
      // A finger is down (however long a selection drag lasts) or was just lifted: the
      // browser's long-press / selection contextmenu, not a mouse right-click.
      const now = Date.now();
      const recentTouch = touchDown || now - lastTouchEnd < 800 || now - lastTouchStart < MENU_HOLD_MS + 400;
      const fromTouch = (ev.pointerType && ev.pointerType !== "mouse") ||
        Boolean(ev.sourceCapabilities && ev.sourceCapabilities.firesTouchEvents) ||
        recentTouch;
      if (!fromTouch) return; // mouse right-click: open immediately
      // Early native long-press: keep it from the IDE menus, but do not preventDefault so
      // the browser's own text selection (0.5 s) still works.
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
      const menu = new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, view: window, button: 2, buttons: 0,
        clientX: p.x, clientY: p.y, screenX: p.sx, screenY: p.sy
      });
      menu[FLAG] = true;
      p.target.dispatchEvent(menu);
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
    isFingerPointer, installTouchMenuTiming, cancelHoldMenu
  });
});
