window.__MBB.define("services/windowFrame", (_require, exports) => {
  /*
   * The workbench window frame.
   *
   * "Make to transparent background" (Ubah jadi tembus latar): the page background is dropped, so
   * the IDE window floats over whatever is behind the app (the Android wallpaper; the desktop on a
   * host that draws a transparent web view). Only in that mode the window is a real window: it moves
   * by its title bar and resizes from the 4 corners and the middle of the 4 edges, like on Windows.
   * Without it the window fills the screen as before. Minimize rolls the window up to its title bar
   * (window shade), Maximize fills the screen, both in either mode.
   *
   * Settings: localStorage mbbide_transparent_bg ("1" = on), mbbide_window_geom (x, y, w, h in px).
   * The native hosts are told through window.MochiAndroid.setTransparent(on) and the
   * mbbide:transparent-background event.
   */
  const { ref, computed, watch } = window.Vue;

  const KEY = "mbbide_transparent_bg";
  const GEOM_KEY = "mbbide_window_geom";
  const MIN_W = 320;
  const MIN_H = 220;
  const DIRS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

  function read(key) { try { return localStorage.getItem(key) || ""; } catch (_e) { return ""; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (_e) { /* private mode */ } }

  const transparent = ref(read(KEY) === "1");
  /* Android "Switch to floating": the whole WebView is an overlay window over other apps
   * (MainActivity.enterFloating). The page then fills that window; its title bar and edge handles
   * move / resize the native window through MochiAndroid.floatBy. */
  const bridge = () => window.MochiAndroid;
  const canFloat = Boolean(bridge() && typeof bridge().canFloat === "function" && bridge().canFloat());
  const nativeFloating = ref(Boolean(canFloat && bridge().isFloating && bridge().isFloating()));
  function syncNativeFloatingClass() {
    document.documentElement.classList.toggle("mbb-native-floating", nativeFloating.value);
  }
  syncNativeFloatingClass();
  window.addEventListener("mochi-floating", (e) => {
    nativeFloating.value = Boolean(e.detail && e.detail.on);
    syncNativeFloatingClass();
    if (e.detail && e.detail.denied) {
      try {
        _require("services/notifications").notify({ message: "Floating needs the \"Display over other apps\" permission.", severity: "warning", source: "Window" });
      } catch (_e) { /* no notifications */ }
    }
  });
  function setFloating(on) {
    if (!canFloat) return false;
    bridge().setFloating(Boolean(on));
    return true;
  }
  const geom = ref(loadGeom());
  const dragging = ref("");

  /* the area the window may use: the screen minus the Android system bars (--mochi-inset-*) */
  function area() {
    const cs = getComputedStyle(document.documentElement);
    const zoom = parseFloat(cs.getPropertyValue("--mbb-zoom")) || 1;
    const inset = (side) => (parseFloat(cs.getPropertyValue("--mochi-inset-" + side)) || 0) / zoom;
    const vw = document.documentElement.clientWidth / zoom;
    const vh = document.documentElement.clientHeight / zoom;
    const left = inset("left");
    const top = inset("top");
    return { left, top, right: vw - inset("right"), bottom: vh - inset("bottom") };
  }
  function defaultGeom() {
    const a = area();
    const w = Math.round((a.right - a.left) * 0.86);
    const h = Math.round((a.bottom - a.top) * 0.86);
    return { x: Math.round(a.left + (a.right - a.left - w) / 2), y: Math.round(a.top + (a.bottom - a.top - h) / 2), w, h };
  }
  function loadGeom() {
    try {
      const g = JSON.parse(read(GEOM_KEY));
      if (g && [g.x, g.y, g.w, g.h].every(Number.isFinite)) return g;
    } catch (_e) { /* none saved */ }
    return null;
  }
  /* keep the window on screen: at least its title bar stays reachable */
  function clamp(g) {
    const a = area();
    const maxW = a.right - a.left;
    const maxH = a.bottom - a.top;
    const w = Math.max(Math.min(MIN_W, maxW), Math.min(g.w, maxW));
    const h = Math.max(Math.min(MIN_H, maxH), Math.min(g.h, maxH));
    const x = Math.min(Math.max(g.x, a.left), a.right - w);
    const y = Math.min(Math.max(g.y, a.top), a.bottom - h);
    return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
  }
  function current() { return clamp(geom.value || defaultGeom()); }

  function applyClass() {
    document.documentElement.classList.toggle("mbb-transparent", transparent.value);
    const bridge = window.MochiAndroid;
    if (bridge && typeof bridge.setTransparent === "function") {
      try { bridge.setTransparent(transparent.value); } catch (_e) { /* older app */ }
    }
    window.dispatchEvent(new CustomEvent("mbbide:transparent-background", { detail: { on: transparent.value } }));
  }
  function setTransparent(on) {
    transparent.value = Boolean(on);
    write(KEY, transparent.value ? "1" : "0");
  applyClass();
  scheduleHitRects();
  }
  function toggleTransparent() { setTransparent(!transparent.value); }

  /* Touch pass-through: the native overlay is fullscreen and transparent; report the screen rects
   * of the visible HTML objects so that a touch which misses them all goes to the app below
   * (MainActivity.FloatingFrame). Empty string = not in the transparent floating mode. */
  function pushHitRects() {
    const b = window.MochiAndroid;
    if (!b || typeof b.setHitRects !== "function") return;
    if (!nativeFloating.value || !transparent.value) { b.setHitRects(""); return; }
    const rects = [];
    document.querySelectorAll(".mbb-window, .mbb-close-prompt, .mbb-closed-screen, .pastel-popup-menu, [role='dialog'], [role='menu']").forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rects.push([r.left, r.top, r.width, r.height].map(Math.round).join(","));
    });
    b.setHitRects(rects.join(";"));
  }
  let hitPending = false;
  function scheduleHitRects() {
    if (hitPending) return;
    hitPending = true;
    requestAnimationFrame(() => { hitPending = false; pushHitRects(); });
  }
  watch([geom, nativeFloating, transparent], scheduleHitRects);
  try {
    new MutationObserver(scheduleHitRects).observe(document.documentElement, { subtree: true, childList: true });
  } catch (_e) { /* no DOM */ }

  /** inline style of .mbb-window: a positioned box only while it floats */
  function frameStyle(maximized, minimized) {
    if (!transparent.value || maximized) return {};
    const g = current();
    // CSS variables: the theme layers size .mbb-window with !important, the .floating rule wins
    return { "--win-x": g.x + "px", "--win-y": g.y + "px", "--win-w": g.w + "px", "--win-h": minimized ? "auto" : g.h + "px" };
  }

  /* pointer drag: dir = "move" or one of DIRS */
  function startDrag(dir, ev, { maximized = false, minimized = false } = {}) {
    // Transparent + floating: the native overlay is fullscreen, the box is moved in the page.
    if (nativeFloating.value && !transparent.value) {
      if (!maximized) nativeDrag(dir, ev);
      return;
    }
    if (!transparent.value || maximized) return;
    if (ev.button !== undefined && ev.button !== 0) return;
    if (dir === "move" && ev.target.closest("button, input, select, textarea, a, [contenteditable], .no-drag")) return;
    if (dir !== "move" && minimized && /[ns]/.test(dir)) return;
    ev.preventDefault();
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mbb-zoom")) || 1;
    const start = current();
    const sx = ev.clientX / zoom;
    const sy = ev.clientY / zoom;
    dragging.value = dir;
    const target = ev.currentTarget;
    try { target.setPointerCapture(ev.pointerId); } catch (_e) { /* synthetic event */ }
    const onMove = (e) => {
      const dx = e.clientX / zoom - sx;
      const dy = e.clientY / zoom - sy;
      let { x, y, w, h } = start;
      if (dir === "move") { x += dx; y += dy; } else {
        if (dir.includes("e")) w = Math.max(MIN_W, start.w + dx);
        if (dir.includes("s")) h = Math.max(MIN_H, start.h + dy);
        if (dir.includes("w")) { w = Math.max(MIN_W, start.w - dx); x = start.x + start.w - w; }
        if (dir.includes("n")) { h = Math.max(MIN_H, start.h - dy); y = start.y + start.h - h; }
      }
      geom.value = clamp({ x, y, w, h });
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      dragging.value = "";
      write(GEOM_KEY, JSON.stringify(current()));
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  }
  /* The native floating window: on an axis where the window's origin moves with the pointer (move,
   * left / top edge) the pointer stays where it started in page coordinates, so the offset from the
   * start is the new step; on the right / bottom edge the origin stays and the page coordinate keeps
   * growing, so the step is the change since the last event. */
  function nativeDrag(dir, ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (dir === "move" && ev.target.closest("button, input, select, textarea, a, [contenteditable], .no-drag")) return;
    ev.preventDefault();
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--mbb-zoom")) || 1;
    const sx = ev.clientX, sy = ev.clientY;
    let lx = sx, ly = sy;
    const target = ev.currentTarget;
    try { target.setPointerCapture(ev.pointerId); } catch (_e) { /* synthetic event */ }
    dragging.value = dir;
    const onMove = (e) => {
      let dx = 0, dy = 0, dw = 0, dh = 0;
      if (dir === "move") { dx = e.clientX - sx; dy = e.clientY - sy; } else {
        if (dir.includes("w")) { const d = e.clientX - sx; dx = d; dw = -d; }
        if (dir.includes("e")) { dw = e.clientX - lx; lx = e.clientX; }
        if (dir.includes("n")) { const d = e.clientY - sy; dy = d; dh = -d; }
        if (dir.includes("s")) { dh = e.clientY - ly; ly = e.clientY; }
      }
      if (dx || dy || dw || dh) bridge().floatBy(dx, dy, dw, dh);
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      dragging.value = "";
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  }

  function resetGeometry() {
    geom.value = null;
    try { localStorage.removeItem(GEOM_KEY); } catch (_e) { /* ignore */ }
  }

  function setNativeFullscreen(on) {
    if (!nativeFloating.value) return false;
    const b = bridge();
    if (!b || typeof b.setFloatingFullscreen !== "function") return false;
    try { b.setFloatingFullscreen(Boolean(on)); } catch (_e) { return false; }
    return true;
  }
  function isNativeFullscreen() {
    const b = bridge();
    return Boolean(b && typeof b.isFloatingFullscreen === "function" && b.isFloatingFullscreen());
  }

  /* the screen changed size (rotation, keyboard, browser window): pull the window back on screen */
  window.addEventListener("resize", () => { if (geom.value || transparent.value) geom.value = clamp(geom.value || defaultGeom()); scheduleHitRects(); });
  applyClass();

  exports.DIRS = DIRS;
  exports.transparent = transparent;
  exports.canFloat = canFloat;
  exports.nativeFloating = nativeFloating;
  exports.setFloating = setFloating;
  exports.dragging = dragging;
  exports.geom = computed(() => geom.value);
  exports.setTransparent = setTransparent;
  exports.toggleTransparent = toggleTransparent;
  exports.frameStyle = frameStyle;
  exports.startDrag = startDrag;
  exports.resetGeometry = resetGeometry;
  exports.setNativeFullscreen = setNativeFullscreen;
  exports.isNativeFullscreen = isNativeFullscreen;
});
