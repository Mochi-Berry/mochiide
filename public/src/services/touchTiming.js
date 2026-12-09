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
  let lastTouchPoint = null;
  let holdTimer = 0;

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
    root.addEventListener("touchend", cancel, { capture: true, passive: true });
    root.addEventListener("touchcancel", cancel, { capture: true, passive: true });

    root.addEventListener("contextmenu", (ev) => {
      if (ev[FLAG]) return; // our own 1.2 s event
      const recentTouch = Date.now() - lastTouchStart < MENU_HOLD_MS + 400;
      const fromTouch = (ev.pointerType && ev.pointerType !== "mouse") ||
        Boolean(ev.sourceCapabilities && ev.sourceCapabilities.firesTouchEvents) ||
        (recentTouch && ev.button !== 2);
      if (!fromTouch) return; // mouse right-click: open immediately
      // Early native long-press: keep it from the IDE menus, but do not preventDefault so
      // the browser's own text selection (0.5 s) still works.
      ev.stopImmediatePropagation();
    }, true);
  }
  Object.assign(exports, { SELECT_HOLD_MS, TAB_DRAG_HOLD_MS, MENU_HOLD_MS, HOLD_MOVE_TOLERANCE, isFingerPointer, installTouchMenuTiming });
});
