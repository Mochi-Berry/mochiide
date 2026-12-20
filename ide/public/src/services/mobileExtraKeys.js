window.__MBB.define("services/mobileExtraKeys", (_require, _exports, module) => {
  /*
   * Termux-style extra keys for phones and tablets (styles/extra-keys.css).
   *
   *   ESC  FN    SHIFT  HOME  ↑  END  PGUP
   *   ⇥    CTRL  ALT    ←     ↓  →    PGDN        FN grows F1–F12 upward (top-most layer)
   *
   * Shows 0.3 s after any text field gets focus (input, textarea, contenteditable, the xterm
   * terminal) and hides when focus leaves text fields. CTRL / ALT / SHIFT are sticky: one tap
   * arms them for the next key (also a letter typed on the soft keyboard: CTRL + c = ^C),
   * a second tap locks them, a third releases. Arrows and PGUP/PGDN repeat while held.
   *
   * Where the key goes:
   *   xterm terminal  -> the VT sequence straight into the PTY (term.input), honouring the
   *                      application-cursor mode and xterm's modifier encoding (ESC[1;5A ...)
   *   text fields     -> a keydown (key, code, keyCode, modifiers) for the app's own handlers
   *                      (REPL history, shortcuts, modals); if none handles it, the edit itself:
   *                      caret moves, Shift selections, line Home/End, Tab indent
   *
   * Mode (localStorage "mbbide.extraKeys", Settings): "auto" = touch devices only (default),
   * "always" = also with mouse + keyboard, "off".
   */
  const STORAGE_KEY = "mbbide.extraKeys";
  const MODES = ["auto", "always", "off"];
  const SHOW_DELAY_MS = 300;
  const REPEAT_DELAY_MS = 380;
  const REPEAT_EVERY_MS = 55;
  const REPEATING = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown"]);

  const ROWS = [
    [
      { key: "Escape", label: "ESC" },
      { mod: "FN", label: "FN" },
      { mod: "SHIFT", label: "SHIFT" },
      { key: "Home", label: "HOME" },
      { key: "ArrowUp", label: "↑" },
      { key: "End", label: "END" },
      { key: "PageUp", label: "PGUP" }
    ],
    [
      { key: "Tab", label: "⇥" },
      { mod: "CTRL", label: "CTRL" },
      { mod: "ALT", label: "ALT" },
      { key: "ArrowLeft", label: "←" },
      { key: "ArrowDown", label: "↓" },
      { key: "ArrowRight", label: "→" },
      { key: "PageDown", label: "PGDN" }
    ]
  ];

  const KEY_CODES = {
    Escape: 27, Tab: 9, Home: 36, End: 35, PageUp: 33, PageDown: 34,
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40
  };
  for (let i = 1; i <= 12; i++) KEY_CODES["F" + i] = 111 + i;

  const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "image", "hidden"]);
  const PIN_KEY = "mbbide.extraKeys.pinned";
  const FLOAT_KEY = "mbbide.extraKeys.floating";

  let installed = false;
  let mode = "auto";
  let pinned = false; // toolbar toggle keeps the dock (and phone keyboard) visible
  let floating = false;
  const listeners = new Set();
  const pinListeners = new Set();

  function readPinned() {
    try {
      return window.localStorage.getItem(PIN_KEY) === "1";
    } catch {
      return false;
    }
  }

  function readFloating() {
    try {
      return window.localStorage.getItem(FLOAT_KEY) === "1";
    } catch {
      return false;
    }
  }

  function readMode() {
    try {
      const v = window.localStorage.getItem(STORAGE_KEY);
      return MODES.includes(v) ? v : "auto";
    } catch {
      return "auto";
    }
  }

  function isTouchDevice() {
    const ua = navigator.userAgent || "";
    const mobileUA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
    const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
    const coarse = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    const androidHost = document.documentElement.classList.contains("mochi-android");
    return mobileUA || iPadOS || coarse || androidHost;
  }

  function enabledHere() {
    if (pinned) return true;
    if (mode === "off") return false;
    if (mode === "always") return true;
    return isTouchDevice();
  }

  /* ---------- what is being typed into ---------- */

  function xtermOf(el) {
    if (!el || !el.classList || !el.classList.contains("xterm-helper-textarea")) return null;
    const host = el.closest(".xterm-host") || el.closest(".xterm")?.parentElement;
    return (host && host.__mbbXterm) || null;
  }

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest && el.closest(".mbb-xkeys")) return false;
    if (el.classList && el.classList.contains("mbb-xkeys-catcher")) return false;
    if (el.isContentEditable) return true;
    // every text field, read-only ones too (the arrows / Home / End / Ctrl+C still help there)
    if (el.tagName === "TEXTAREA") return !el.disabled;
    if (el.tagName === "INPUT") return !NON_TEXT_INPUT_TYPES.has(String(el.type || "").toLowerCase()) && !el.disabled;
    const role = el.getAttribute && el.getAttribute("role");
    return role === "textbox" || role === "searchbox" || (role === "combobox" && el.tagName !== "SELECT");
  }

  function install(win = window) {
    if (installed) return api;
    installed = true;
    mode = readMode();
    pinned = readPinned();
    floating = readFloating();
    const doc = win.document;
    const root = doc.documentElement;
    let layoutViewportHeight = win.innerHeight;

    /* ---------- DOM ---------- */
    const bar = doc.createElement("div");
    bar.className = "mbb-xkeys";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Mobile extra keys");
    bar.setAttribute("aria-hidden", "true");

    const floatingButton = doc.createElement("button");
    floatingButton.type = "button";
    floatingButton.tabIndex = -1;
    floatingButton.className = "mbb-xkeys-key mbb-xkeys-mode-toggle";
    const screenIcon = doc.createElement("span");
    screenIcon.className = "mbb-xkeys-screen-icon";
    screenIcon.setAttribute("aria-hidden", "true");
    floatingButton.appendChild(screenIcon);

    const drawer = doc.createElement("div");
    drawer.className = "mbb-xkeys-fn-drawer";
    const drawerInner = doc.createElement("div");
    drawerInner.className = "mbb-xkeys-fn-inner";
    const fnGrid = doc.createElement("div");
    fnGrid.className = "mbb-xkeys-fn-grid";
    for (let i = 1; i <= 12; i++) fnGrid.appendChild(makeKey({ key: "F" + i, label: "F" + i }, "fn-subkey"));
    drawerInner.appendChild(fnGrid);
    drawer.appendChild(drawerInner);

    const rows = doc.createElement("div");
    rows.className = "mbb-xkeys-rows";
    for (const row of ROWS) {
      const r = doc.createElement("div");
      r.className = "mbb-xkeys-row";
      for (const def of row) {
        r.appendChild(makeKey(def, def.mod ? "mod-key" : ""));
        if (def.mod === "ALT") r.appendChild(floatingButton);
      }
      rows.appendChild(r);
    }
    bar.appendChild(drawer);
    bar.appendChild(rows);
    doc.body.appendChild(bar);

    /* Pinned with no text field focused: an invisible field keeps the phone keyboard up so
     * letters + CTRL / ALT / SHIFT / F-keys reach the IDE as PC shortcuts (Ctrl+S, Ctrl+P…). */
    const catcher = doc.createElement("textarea");
    catcher.className = "mbb-xkeys-catcher";
    catcher.setAttribute("aria-hidden", "true");
    catcher.setAttribute("autocomplete", "off");
    catcher.setAttribute("autocorrect", "off");
    catcher.setAttribute("autocapitalize", "off");
    catcher.setAttribute("spellcheck", "false");
    catcher.tabIndex = -1;
    doc.body.appendChild(catcher);
    let controlEl = null; // last focused non-text element: where shortcut keys go

    function makeKey(def, extraClass) {
      const b = doc.createElement("button");
      b.type = "button";
      b.tabIndex = -1;
      b.className = "mbb-xkeys-key" + (extraClass ? " " + extraClass : "");
      b.textContent = def.label;
      if (def.key) b.dataset.key = def.key;
      if (def.mod) b.dataset.mod = def.mod;
      b.setAttribute("aria-label", def.mod ? def.mod : def.key);
      return b;
    }

    /* ---------- state ---------- */
    const mods = { FN: false, CTRL: 0, ALT: 0, SHIFT: 0 }; // 0 off, 1 armed (one key), 2 locked
    let visible = false;
    let showTimer = null;
    let hideTimer = null;
    let target = null; // last focused text field

    /* ---------- layout ---------- */
    /* The fallback IDE zoom (App.js applyBodyFallbackZoom) sets CSS zoom on <body>, which also
     * scales this bar: fixed lengths and getBoundingClientRect() would double the zoom. Work in
     * unzoomed units so left / width / bottom stay glued to the .mbb-window at any zoom level. */
    function zoomFactor() {
      let z = 1;
      try {
        z = parseFloat(win.getComputedStyle(doc.body).zoom);
      } catch {
        /* older engines without CSS zoom */
      }
      return z > 0 ? z : 1;
    }

    /* Keep a scrollable full-height document while the visual viewport is reduced by the keyboard. */
    function syncViewportHeight(keyboardInset = 0) {
      const vv = win.visualViewport;
      const currentHeight = Math.round(win.innerHeight);
      const visualHeight = vv ? Math.round(vv.height) : currentHeight;
      const active = doc.activeElement;
      const hasTextFocus = active === catcher || xtermOf(active) || isEditable(active);
      const nativeInset = parseFloat(win.getComputedStyle(root).getPropertyValue("--mochi-inset-bottom")) || 0;
      const viewportReduction = Math.max(layoutViewportHeight - currentHeight, layoutViewportHeight - visualHeight);
      const keyboardOpen = keyboardInset > 110 || nativeInset > 110 || (hasTextFocus && viewportReduction > 110);
      if (!keyboardOpen) layoutViewportHeight = currentHeight;
      const layoutHeight = keyboardOpen ? Math.max(layoutViewportHeight, currentHeight) : currentHeight;
      const visibleHeight = keyboardOpen && root.classList.contains("mochi-android") && nativeInset > 110
        ? Math.max(0, currentHeight - nativeInset)
        : visualHeight;
      root.classList.toggle("mbb-xkeys-keyboard-open", keyboardOpen);
      root.style.setProperty("--mbb-xkeys-layout-vh", Math.round(layoutHeight) + "px");
      root.style.setProperty("--vvh", Math.round(visibleHeight) + "px");
    }

    function syncLayout() {
      let kb = 0;
      const vv = win.visualViewport;
      // Android host: the keyboard is already in --mochi-inset-bottom (the WebView is not resized)
      if (vv && !root.classList.contains("mochi-android")) {
        kb = Math.max(0, Math.round(win.innerHeight - (vv.height + vv.offsetTop)));
      }
      syncViewportHeight(kb);
      const z = zoomFactor();
      root.style.setProperty("--mbb-xkeys-kb", kb / z + "px");
      alignToWindow();
      const bodyStyle = win.getComputedStyle(doc.body);
      const bodyRect = doc.body.getBoundingClientRect ? doc.body.getBoundingClientRect() : { bottom: 0 };
      const bodyContentBottom = bodyRect.bottom - (parseFloat(bodyStyle.paddingBottom) || 0) * z;
      const barTransform = win.getComputedStyle(bar).transform || "none";
      const transformValues = barTransform === "none"
        ? []
        : barTransform.slice(barTransform.indexOf("(") + 1, -1).split(",");
      let translateY = 0;
      if (barTransform.indexOf("matrix3d(") === 0) {
        translateY = (parseFloat(transformValues[13]) || 0) * z;
      } else if (barTransform.indexOf("matrix(") === 0) {
        translateY = (parseFloat(transformValues[5]) || 0) * z;
      }
      const rowTop = rows.getBoundingClientRect().top - translateY;
      if (visible && !floating) {
        // Stop the IDE at the dock's outer edge so the two surfaces meet without overlap.
        const dockTop = bar.getBoundingClientRect().top - translateY;
        const reserved = Math.max(0, bodyContentBottom - dockTop) / z;
        root.style.setProperty("--mbb-xkeys-reserved", reserved + "px");
      } else {
        root.style.setProperty("--mbb-xkeys-reserved", "0px");
      }
      const visibleHeight = parseFloat(root.style.getPropertyValue("--vvh")) || win.innerHeight;
      const paddingTop = parseFloat(bodyStyle.paddingTop) || 0;
      const layoutHeight = parseFloat(root.style.getPropertyValue("--mbb-xkeys-layout-vh")) || win.innerHeight;
      // Two layout screens of travel keep one full screen available in either direction.
      const floatingScroll = visible && floating
        ? Math.max(layoutHeight + visibleHeight, paddingTop + visibleHeight - rowTop / z) + 1
        : 0;
      root.style.setProperty("--mbb-xkeys-floating-scroll", floatingScroll + "px");
      const floatingCenter = visible && floating ? layoutHeight : 0;
      root.style.setProperty("--mbb-xkeys-floating-center", floatingCenter + "px");
    }

    function centerFloatingScroll() {
      win.requestAnimationFrame(() => {
        if (!floating || !visible) return;
        const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
        root.scrollTop = Math.round(maxScroll / 2);
      });
    }

    function syncViewportLayout() {
      syncLayout();
      if (floating) centerFloatingScroll();
    }

    /* same left edge and width as the Mochi IDE window (.mbb-window), so the bar reads as part
     * of the window; without a window (or one too narrow) it falls back to the CSS insets */
    let windowEl = null;
    let windowObserver = null;
    function alignToWindow() {
      if (!windowEl || !windowEl.isConnected) {
        windowEl = doc.querySelector(".mbb-window");
        if (windowEl && typeof ResizeObserver === "function") {
          if (windowObserver) windowObserver.disconnect();
          windowObserver = new ResizeObserver(() => { if (visible) alignToWindow(); });
          windowObserver.observe(windowEl);
        }
      }
      const r = windowEl ? windowEl.getBoundingClientRect() : null;
      const z = zoomFactor();
      if (!r || r.width / z < 200) {
        root.classList.remove("mbb-xkeys-aligned");
        return;
      }
      root.style.setProperty("--mbb-xkeys-left", Math.round(r.left / z) + "px");
      root.style.setProperty("--mbb-xkeys-width", Math.round(r.width / z) + "px");
      root.classList.add("mbb-xkeys-aligned");
    }

    function show(el, now = false) {
      if (!enabledHere()) return;
      if (el) target = el;
      clearTimeout(hideTimer);
      if (visible) return;
      clearTimeout(showTimer);
      showTimer = setTimeout(() => {
        if (!pinned && (!target || !target.isConnected)) return;
        visible = true;
        bar.classList.add("is-visible");
        bar.setAttribute("aria-hidden", "false");
        root.classList.add("mbb-xkeys-on");
        win.requestAnimationFrame(() => {
          syncLayout();
          if (floating) centerFloatingScroll();
          setTimeout(revealTarget, 300);
        });
      }, now ? 0 : SHOW_DELAY_MS);
    }

    function hide() {
      if (pinned) {
        target = null; // stay up; keys now go to the IDE (controlEl)
        return;
      }
      clearTimeout(showTimer);
      stopRepeat();
      if (!visible) {
        target = null;
        return;
      }
      visible = false;
      target = null;
      mods.FN = false;
      mods.CTRL = mods.ALT = mods.SHIFT = 0;
      refreshMods();
      bar.classList.remove("is-visible");
      bar.setAttribute("aria-hidden", "true");
      root.classList.remove("mbb-xkeys-on");
      syncLayout();
    }

    function revealTarget() {
      const el = target;
      if (!el || !el.isConnected || xtermOf(el) || el === catcher) return; // xterm keeps its own cursor in view
      try {
        el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      } catch {
        /* old engines */
      }
    }

    function refreshMods() {
      bar.classList.toggle("fn-expanded", mods.FN);
      for (const b of bar.querySelectorAll("[data-mod]")) {
        const m = b.dataset.mod;
        if (m === "FN") {
          b.classList.toggle("is-locked", mods.FN);
          continue;
        }
        b.classList.toggle("is-armed", mods[m] === 1);
        b.classList.toggle("is-locked", mods[m] === 2);
      }
    }

    function consumeOneShot() {
      let changed = false;
      for (const m of ["CTRL", "ALT", "SHIFT"]) {
        if (mods[m] === 1) {
          mods[m] = 0;
          changed = true;
        }
      }
      if (changed) refreshMods();
    }

    const anyMod = () => mods.CTRL > 0 || mods.ALT > 0 || mods.SHIFT > 0;

    function refreshFloatingButton() {
      const label = floating ? "Use docked keyboard controls" : "Float keyboard controls over the IDE";
      floatingButton.classList.toggle("is-active", floating);
      floatingButton.setAttribute("aria-label", label);
      floatingButton.setAttribute("aria-pressed", floating ? "true" : "false");
      floatingButton.title = label;
      bar.classList.toggle("is-floating", floating);
      root.classList.toggle("mbb-xkeys-floating", floating);
    }

    floatingButton.addEventListener("click", (e) => {
      e.stopPropagation();
      api.toggleFloating();
    });

    /* ---------- focus tracking ---------- */
    doc.addEventListener("focusin", (e) => {
      const el = e.target;
      if (el === catcher) {
        syncLayout();
        return;
      }
      if (xtermOf(el) || isEditable(el)) {
        show(el);
        syncLayout();
      }
      else if (!bar.contains(el)) controlEl = el;
    }, true);

    doc.addEventListener("focusout", () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        const a = doc.activeElement;
        if (a && (xtermOf(a) || isEditable(a))) {
          target = a;
          syncLayout();
          return;
        }
        hide();
        syncLayout();
      }, 90);
    }, true);

    if (win.visualViewport) {
      win.visualViewport.addEventListener("resize", () => {
        const a = doc.activeElement;
        const kbOpen = win.innerHeight - win.visualViewport.height > 110;
        if (kbOpen && a && (xtermOf(a) || isEditable(a))) show(a);
        syncViewportLayout();
      });
      win.visualViewport.addEventListener("scroll", syncLayout);
    }
    win.addEventListener("mochi-insets", () => {
      syncViewportLayout();
      if (visible) setTimeout(revealTarget, 200);
    });
    win.addEventListener("resize", syncViewportLayout);
    // The fallback zoom changes <body> style.zoom without firing resize / visualViewport events
    if (typeof MutationObserver === "function") {
      new MutationObserver(() => syncLayout()).observe(doc.body, { attributes: true, attributeFilter: ["style"] });
    }
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => { if (visible) syncLayout(); }).observe(rows);
    }

    /* ---------- pointer input on the bar ---------- */
    let repeatTimer = null;
    let pressedBtn = null;

    function stopRepeat() {
      clearTimeout(repeatTimer);
      clearInterval(repeatTimer);
      repeatTimer = null;
      if (pressedBtn) pressedBtn.classList.remove("is-pressed");
      pressedBtn = null;
    }

    bar.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest(".mbb-xkeys-key");
      if (!btn) return; // leave empty dock space available for scrolling
      if (btn === floatingButton) return; // preserve the native click on touch devices
      e.preventDefault(); // never take focus (the soft keyboard stays up)
      stopRepeat();
      if (pinned && !fieldTarget() && doc.activeElement !== catcher) focusCatcher();

      const mod = btn.dataset.mod;
      if (mod === "FN") {
        mods.FN = !mods.FN;
        refreshMods();
        if (mods.FN) setTimeout(revealTarget, 260);
        return;
      }
      if (mod) {
        mods[mod] = (mods[mod] + 1) % 3;
        refreshMods();
        return;
      }

      const key = btn.dataset.key;
      if (!key) return;
      pressedBtn = btn;
      btn.classList.add("is-pressed");
      sendKey(key);
      if (REPEATING.has(key)) {
        repeatTimer = setTimeout(() => {
          repeatTimer = setInterval(() => sendKey(key, true), REPEAT_EVERY_MS);
        }, REPEAT_DELAY_MS);
      }
    });
    for (const ev of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) {
      bar.addEventListener(ev, stopRepeat);
    }
    bar.addEventListener("contextmenu", (e) => e.preventDefault());
    bar.addEventListener("mousedown", (e) => {
      const btn = e.target.closest(".mbb-xkeys-key");
      if (btn && btn !== floatingButton) e.preventDefault();
    });
    bar.addEventListener("touchstart", (e) => {
      const btn = e.target.closest(".mbb-xkeys-key");
      if (btn && btn !== floatingButton && e.cancelable) e.preventDefault();
    }, { passive: false });

    /* ---------- soft-keyboard letters while CTRL / ALT / SHIFT are armed ---------- */
    doc.addEventListener("beforeinput", (e) => {
      if (e.target === catcher) {
        e.preventDefault();
        catcherInput(e);
        return;
      }
      if (!visible || !anyMod()) return;
      if (e.inputType !== "insertText" || typeof e.data !== "string" || [...e.data].length !== 1) return;
      const el = e.target;
      const term = xtermOf(el);
      if (term) {
        e.preventDefault();
        term.input(charSequence(e.data), true);
        consumeOneShot();
        return;
      }
      if (!isEditable(el)) return;
      if (mods.CTRL > 0 || mods.ALT > 0) {
        e.preventDefault();
        const ch = mods.SHIFT > 0 ? e.data.toUpperCase() : e.data;
        const ke = dispatchKey(el, ch);
        if (!ke.defaultPrevented && mods.CTRL > 0) ctrlFallback(el, ch.toLowerCase());
        consumeOneShot();
        return;
      }
      // SHIFT alone: upper-case the letter
      if (mods.SHIFT > 0 && e.data.toUpperCase() !== e.data) {
        e.preventDefault();
        insertText(el, e.data.toUpperCase());
      }
      consumeOneShot();
    }, true);

    /* ---------- sending one key ---------- */
    function fieldTarget() {
      const a = doc.activeElement;
      if (a && a !== catcher && (xtermOf(a) || isEditable(a))) return a;
      return target && target.isConnected && target !== catcher ? target : null;
    }

    /* no text field: the key is a PC shortcut for the IDE itself */
    function controlTarget() {
      if (controlEl && controlEl.isConnected && controlEl !== doc.body) return controlEl;
      return doc.body;
    }

    function focusCatcher() {
      const a = doc.activeElement;
      if (a && a !== doc.body && a !== catcher && !isEditable(a) && !xtermOf(a)) controlEl = a;
      try { catcher.focus({ preventScroll: true }); } catch { catcher.focus(); }
    }

    /* letters / Enter / Backspace typed on the phone keyboard while the catcher has focus */
    function catcherInput(e) {
      const t = e.inputType || "";
      let keys = [];
      if (t === "insertText" || t === "insertCompositionText" || t === "insertReplacementText") {
        keys = [...String(e.data || "")];
      } else if (t === "insertLineBreak" || t === "insertParagraph") keys = ["Enter"];
      else if (t.startsWith("deleteContentBackward") || t === "deleteWordBackward") keys = ["Backspace"];
      else if (t.startsWith("deleteContentForward") || t === "deleteWordForward") keys = ["Delete"];
      for (const k of keys) {
        dispatchKey(controlTarget(), k.length === 1 && mods.SHIFT > 0 ? k.toUpperCase() : k);
      }
      if (keys.length) consumeOneShot();
      catcher.value = "";
    }
    catcher.addEventListener("input", () => { catcher.value = ""; });
    // Gboard sends real keydown for Enter / Backspace on an empty field: forward those too
    catcher.addEventListener("keydown", (e) => {
      if (e.isTrusted && (e.key === "Enter" || e.key === "Backspace")) {
        e.preventDefault();
        dispatchKey(controlTarget(), e.key);
        consumeOneShot();
      }
    });

    function sendKey(key, repeat = false) {
      const el = fieldTarget();
      if (!el) {
        if (pinned) dispatchKey(controlTarget(), key, repeat);
        if (!repeat) consumeOneShot();
        return;
      }
      const term = xtermOf(el);
      if (term) {
        const seq = vtSequence(key, term);
        if (seq) term.input(seq, true);
      } else {
        const ke = dispatchKey(el, key, repeat);
        if (!ke.defaultPrevented) editFallback(el, key);
      }
      if (!repeat) consumeOneShot();
    }

    function modParam() {
      return 1 + (mods.SHIFT > 0 ? 1 : 0) + (mods.ALT > 0 ? 2 : 0) + (mods.CTRL > 0 ? 4 : 0);
    }

    /* xterm's own encoding of special keys (same as typing them on a PC keyboard) */
    function vtSequence(key, term) {
      const m = modParam();
      const appCursor = !!(term.modes && term.modes.applicationCursorKeysMode);
      const csiLetter = (c) => (m > 1 ? `\x1b[1;${m}${c}` : appCursor ? `\x1bO${c}` : `\x1b[${c}`);
      const tilde = (n) => (m > 1 ? `\x1b[${n};${m}~` : `\x1b[${n}~`);
      switch (key) {
        case "Escape": return "\x1b";
        case "Tab":
          if (mods.SHIFT > 0) return "\x1b[Z";
          return mods.ALT > 0 ? "\x1b\t" : "\t";
        case "ArrowUp": return csiLetter("A");
        case "ArrowDown": return csiLetter("B");
        case "ArrowRight": return csiLetter("C");
        case "ArrowLeft": return csiLetter("D");
        case "Home": return csiLetter("H");
        case "End": return csiLetter("F");
        case "PageUp": return tilde(5);
        case "PageDown": return tilde(6);
        default: break;
      }
      const f = /^F(\d{1,2})$/.exec(key);
      if (f) {
        const n = Number(f[1]);
        if (n <= 4) {
          const c = "PQRS"[n - 1];
          return m > 1 ? `\x1b[1;${m}${c}` : `\x1bO${c}`;
        }
        return tilde({ 5: 15, 6: 17, 7: 18, 8: 19, 9: 20, 10: 21, 11: 23, 12: 24 }[n]);
      }
      return "";
    }

    /* a typed character under CTRL / ALT / SHIFT, as the terminal expects it */
    function charSequence(ch) {
      let out = mods.SHIFT > 0 ? ch.toUpperCase() : ch;
      if (mods.CTRL > 0) {
        const c = out.toUpperCase();
        const code = c.charCodeAt(0);
        if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64); // @ A–Z [ \ ] ^ _
        else if (c === " " || c === "2") out = "\x00";
        else if (c === "?" || c === "8") out = "\x7f";
        else if (c === "3") out = "\x1b";
        else if (c === "4") out = "\x1c";
        else if (c === "5") out = "\x1d";
        else if (c === "6") out = "\x1e";
        else if (c === "7" || c === "/") out = "\x1f";
      }
      if (mods.ALT > 0) out = "\x1b" + out;
      return out;
    }

    function dispatchKey(el, key, repeat = false) {
      const isChar = [...key].length === 1;
      const keyCode = KEY_CODES[key] || (isChar ? key.toUpperCase().charCodeAt(0) : 0);
      const init = {
        key,
        code: isChar ? (/[a-z]/i.test(key) ? "Key" + key.toUpperCase() : /\d/.test(key) ? "Digit" + key : "") : key,
        ctrlKey: mods.CTRL > 0,
        altKey: mods.ALT > 0,
        shiftKey: mods.SHIFT > 0,
        metaKey: false,
        repeat,
        bubbles: true,
        cancelable: true,
        composed: true
      };
      const ev = new KeyboardEvent("keydown", init);
      // keyCode / which are read by older handlers; KeyboardEventInit cannot set them
      try {
        Object.defineProperty(ev, "keyCode", { get: () => keyCode });
        Object.defineProperty(ev, "which", { get: () => keyCode });
      } catch {
        /* read-only in this engine */
      }
      el.dispatchEvent(ev);
      el.dispatchEvent(new KeyboardEvent("keyup", init));
      return ev;
    }

    /* ---------- default editing when no handler took the key ---------- */
    function editFallback(el, key) {
      if (el.isContentEditable) return editableFallback(el, key);
      if (el.tagName !== "TEXTAREA" && el.tagName !== "INPUT") return;
      if (key === "Tab") {
        if (mods.SHIFT === 0) insertText(el, el.tagName === "TEXTAREA" ? "  " : "\t");
        return;
      }
      if (key === "Escape" || /^F\d+$/.test(key)) return;

      let start, end, value;
      try {
        start = el.selectionStart;
        end = el.selectionEnd;
        value = el.value;
      } catch {
        return; // e.g. type=number has no selection API
      }
      if (start == null) return;
      const dir = el.selectionDirection === "backward" ? "backward" : "forward";
      const head = dir === "backward" ? start : end;
      const anchor = dir === "backward" ? end : start;
      const multiline = el.tagName === "TEXTAREA";
      let next = head;

      const lineStart = (p) => value.lastIndexOf("\n", p - 1) + 1;
      const lineEnd = (p) => { const i = value.indexOf("\n", p); return i < 0 ? value.length : i; };
      const wordLeft = (p) => { let i = p; while (i > 0 && /\s/.test(value[i - 1])) i--; while (i > 0 && /\w/.test(value[i - 1])) i--; return i === p ? Math.max(0, p - 1) : i; };
      const wordRight = (p) => { let i = p; while (i < value.length && /\s/.test(value[i])) i++; while (i < value.length && /\w/.test(value[i])) i++; return i === p ? Math.min(value.length, p + 1) : i; };
      const vertical = (p, lines) => {
        const col = p - lineStart(p);
        let ls = lineStart(p);
        if (lines < 0) {
          for (let n = 0; n < -lines; n++) { if (ls === 0) return 0; ls = lineStart(ls - 1); }
        } else {
          for (let n = 0; n < lines; n++) { const le = lineEnd(ls); if (le >= value.length) return value.length; ls = le + 1; }
        }
        return Math.min(ls + col, lineEnd(ls));
      };
      const pageLines = () => {
        const lh = parseFloat(win.getComputedStyle(el).lineHeight) || 18;
        return Math.max(1, Math.floor(el.clientHeight / lh) - 1);
      };

      switch (key) {
        case "ArrowLeft":
          next = mods.SHIFT === 0 && start !== end ? start : mods.CTRL > 0 ? wordLeft(head) : Math.max(0, head - 1);
          break;
        case "ArrowRight":
          next = mods.SHIFT === 0 && start !== end ? end : mods.CTRL > 0 ? wordRight(head) : Math.min(value.length, head + 1);
          break;
        case "ArrowUp":
          next = multiline ? vertical(head, -1) : 0;
          break;
        case "ArrowDown":
          next = multiline ? vertical(head, 1) : value.length;
          break;
        case "Home":
          next = mods.CTRL > 0 || !multiline ? 0 : lineStart(head);
          break;
        case "End":
          next = mods.CTRL > 0 || !multiline ? value.length : lineEnd(head);
          break;
        case "PageUp":
          next = multiline ? vertical(head, -pageLines()) : 0;
          break;
        case "PageDown":
          next = multiline ? vertical(head, pageLines()) : value.length;
          break;
        default:
          return;
      }
      try {
        if (mods.SHIFT > 0) {
          if (next < anchor) el.setSelectionRange(next, anchor, "backward");
          else el.setSelectionRange(anchor, next, "forward");
        } else {
          el.setSelectionRange(next, next);
        }
      } catch {
        return;
      }
      if (multiline) keepCaretVisible(el, next, value);
    }

    function keepCaretVisible(el, pos, value) {
      const lh = parseFloat(win.getComputedStyle(el).lineHeight) || 18;
      const line = value.slice(0, pos).split("\n").length - 1;
      const y = line * lh;
      if (y < el.scrollTop) el.scrollTop = y;
      else if (y + lh > el.scrollTop + el.clientHeight) el.scrollTop = y + lh - el.clientHeight;
    }

    function editableFallback(_el, key) {
      const sel = win.getSelection && win.getSelection();
      if (!sel || typeof sel.modify !== "function") {
        if (key === "Tab") doc.execCommand("insertText", false, "  ");
        return;
      }
      const alter = mods.SHIFT > 0 ? "extend" : "move";
      const word = mods.CTRL > 0;
      switch (key) {
        case "ArrowLeft": sel.modify(alter, "backward", word ? "word" : "character"); break;
        case "ArrowRight": sel.modify(alter, "forward", word ? "word" : "character"); break;
        case "ArrowUp": sel.modify(alter, "backward", "line"); break;
        case "ArrowDown": sel.modify(alter, "forward", "line"); break;
        case "Home": sel.modify(alter, "backward", word ? "documentboundary" : "lineboundary"); break;
        case "End": sel.modify(alter, "forward", word ? "documentboundary" : "lineboundary"); break;
        case "PageUp": for (let i = 0; i < 10; i++) sel.modify(alter, "backward", "line"); break;
        case "PageDown": for (let i = 0; i < 10; i++) sel.modify(alter, "forward", "line"); break;
        case "Tab": if (mods.SHIFT === 0) doc.execCommand("insertText", false, "  "); break;
        default: break;
      }
    }

    function insertText(el, text) {
      if (el.isContentEditable) {
        doc.execCommand("insertText", false, text);
        return;
      }
      try {
        const s = el.selectionStart;
        const t = el.selectionEnd;
        el.setRangeText(text, s, t, "end");
      } catch {
        el.value += text;
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }

    /* CTRL + letter in a field when no app shortcut took it */
    function ctrlFallback(el, k) {
      const hasSel = () => { try { return el.selectionStart !== el.selectionEnd; } catch { return false; } };
      const selected = () => { try { return el.value.slice(el.selectionStart, el.selectionEnd); } catch { return String(win.getSelection() || ""); } };
      switch (k) {
        case "a":
          if (el.select) el.select(); else doc.execCommand("selectAll");
          break;
        case "c":
          if (navigator.clipboard && (hasSel() || el.isContentEditable)) navigator.clipboard.writeText(selected()).catch(() => {});
          break;
        case "x":
          if (navigator.clipboard && hasSel()) {
            navigator.clipboard.writeText(selected()).catch(() => {});
            insertText(el, "");
          }
          break;
        case "v":
          if (navigator.clipboard && navigator.clipboard.readText) {
            navigator.clipboard.readText().then((t) => { if (t) insertText(el, t); }).catch(() => {});
          }
          break;
        case "z": doc.execCommand("undo"); break;
        case "y": doc.execCommand("redo"); break;
        default: break;
      }
    }

    /* ---------- mode changes (Settings) ---------- */
    api._apply = () => {
      if (!enabledHere()) {
        hide();
        return;
      }
      const a = doc.activeElement;
      if (a && (xtermOf(a) || isEditable(a))) show(a);
    };

    api._pin = (on) => {
      pinned = on;
      bar.classList.toggle("is-pinned", on);
      if (on) {
        show(fieldTarget(), true);
        if (!fieldTarget()) focusCatcher(); // called from the toolbar tap: the keyboard opens
      } else {
        if (doc.activeElement === catcher) catcher.blur();
        const a = doc.activeElement;
        if (a && a !== catcher && (xtermOf(a) || isEditable(a)) && enabledHere()) {
          syncLayout();
          return;
        }
        hide();
      }
      syncLayout();
    };
    api._setFloating = (on) => {
      root.classList.add("mbb-xkeys-layout-snapping");
      floating = on;
      refreshFloatingButton();
      syncLayout();
      win.requestAnimationFrame(() => {
        root.classList.remove("mbb-xkeys-layout-snapping");
        if (floating) centerFloatingScroll();
        else root.scrollTop = 0;
      });
    };
    bar.classList.toggle("is-pinned", pinned);
    refreshFloatingButton();
    if (pinned) show(null, true);

    syncLayout();
    return api;
  }

  const api = {
    install,
    MODES,
    getMode() {
      return installed ? mode : readMode();
    },
    setMode(next) {
      if (!MODES.includes(next)) return;
      mode = next;
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* private mode */
      }
      if (api._apply) api._apply();
      for (const fn of listeners) {
        try { fn(next); } catch { /* listener error */ }
      }
    },
    onModeChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Keep the dock (and phone keyboard) visible until toggled off. */
    isPinned() {
      return installed ? pinned : readPinned();
    },
    setPinned(next) {
      const on = !!next;
      try {
        window.localStorage.setItem(PIN_KEY, on ? "1" : "0");
      } catch {
        /* private mode */
      }
      if (api._pin) api._pin(on);
      else pinned = on;
      for (const fn of pinListeners) {
        try { fn(on); } catch { /* listener error */ }
      }
    },
    togglePinned() {
      api.setPinned(!api.isPinned());
    },
    onPinnedChange(fn) {
      pinListeners.add(fn);
      return () => pinListeners.delete(fn);
    },
    isFloating() {
      return installed ? floating : readFloating();
    },
    setFloating(next) {
      const on = !!next;
      try {
        window.localStorage.setItem(FLOAT_KEY, on ? "1" : "0");
      } catch {
        /* private mode */
      }
      if (api._setFloating) api._setFloating(on);
      else floating = on;
    },
    toggleFloating() {
      api.setFloating(!api.isFloating());
    },
    isTouchDevice,
    _apply: null,
    _pin: null,
    _setFloating: null
  };

  module.exports = api;
});
