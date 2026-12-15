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
  const { ref, computed } = window.Vue;

  const KEY = "mbbide_transparent_bg";
  const GEOM_KEY = "mbbide_window_geom";
  const MIN_W = 320;
  const MIN_H = 220;
  const DIRS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

  function read(key) { try { return localStorage.getItem(key) || ""; } catch (_e) { return ""; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (_e) { /* private mode */ } }

  const transparent = ref(read(KEY) === "1");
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
  }
  function toggleTransparent() { setTransparent(!transparent.value); }

  /** inline style of .mbb-window: a positioned box only while it floats */
  function frameStyle(maximized, minimized) {
    if (!transparent.value || maximized) return {};
    const g = current();
    // CSS variables: the theme layers size .mbb-window with !important, the .floating rule wins
    return { "--win-x": g.x + "px", "--win-y": g.y + "px", "--win-w": g.w + "px", "--win-h": minimized ? "auto" : g.h + "px" };
  }

  /* pointer drag: dir = "move" or one of DIRS */
  function startDrag(dir, ev, { maximized = false, minimized = false } = {}) {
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
  function resetGeometry() {
    geom.value = null;
    try { localStorage.removeItem(GEOM_KEY); } catch (_e) { /* ignore */ }
  }

  /* the screen changed size (rotation, keyboard, browser window): pull the window back on screen */
  window.addEventListener("resize", () => { if (geom.value || transparent.value) geom.value = clamp(geom.value || defaultGeom()); });
  applyClass();

  exports.DIRS = DIRS;
  exports.transparent = transparent;
  exports.dragging = dragging;
  exports.geom = computed(() => geom.value);
  exports.setTransparent = setTransparent;
  exports.toggleTransparent = toggleTransparent;
  exports.frameStyle = frameStyle;
  exports.startDrag = startDrag;
  exports.resetGeometry = resetGeometry;
});
