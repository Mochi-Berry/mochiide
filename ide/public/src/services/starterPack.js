window.__MBB.define("services/starterPack", (_require, exports) => {
  /*
   * Welcome Starter Pack: the 10 starter themes, their vector thumbnails, and the color theme
   * mode (Auto = follow the system light / dark setting, Manual = one fixed theme).
   *
   * Thumbnails
   *   VS Code: the 4 pictures of VS Code's own welcome page ("Choose your theme":
   *   microsoft/vscode src/vs/workbench/contrib/welcomeGettingStarted/common/media/dark.png,
   *   light.png, dark-hc.png, light-hc.png, MIT License, Copyright (c) Microsoft Corporation).
   *   VS Code ships them as PNG; they are redrawn here as SVG with the same shapes, positions and
   *   colors (sampled from the PNG pixels, 874 x 600), so they stay sharp at any size.
   *   MochiBerry: the 4 binder / shadow variants of the MBBIDE thumbnail brief, plus the two High
   *   Contrast versions of the same drawing.
   *
   * Auto mode (VS Code: window.autoDetectColorScheme + preferredLight/DarkColorTheme)
   *   localStorage mbbide_theme_mode   "auto" | "manual" (missing = manual: nothing changes for
   *                                    people who already picked a theme)
   *   localStorage mbbide_theme_light  theme used while the system is light
   *   localStorage mbbide_theme_dark   theme used while the system is dark
   *   System appearance: the Android app's bridge (MochiAndroid.systemDark(), and the
   *   "mochi-system-theme" event when it changes); elsewhere prefers-color-scheme.
   */

  const MODE_KEY = "mbbide_theme_mode";
  const LIGHT_KEY = "mbbide_theme_light";
  const DARK_KEY = "mbbide_theme_dark";
  const DONE_KEY = "mbbide_starter_done_v1";

  /* ---------------- VS Code thumbnails (redrawn from VS Code's welcome PNGs) ---------------- */
  const VS_SIDEBAR_BARS = [[77, 146], [124, 146], [171, 90], [217, 122], [264, 102], [311, 117]];
  const VS_CODE_ROWS = [
    [161, [353, 436, "kw1"], [450, 710, "str"]],
    [238, [353, 499, "typ"], [513, 751, "kw"]],
    [284, [353, 508, "kw"], [522, 678, "red"]],
    [330, [353, 452, "kw"], [467, 678, "red"]],
    [400, [353, 591, "blue"], [605, 751, "typ"]]
  ];
  const VS_PALETTES = {
    dark: { frame: "#454545", side: "#181818", editor: "#1e1e1e", bar: "#3d3d3d", tab: "#393939", kw1: "#b180d7", kw: "#b180d7", str: "#8addff", typ: "#d7ba7d", red: "#f14c4c", blue: "#007acc" },
    light: { frame: "#cccccc", side: "#f8f8f8", editor: "#ffffff", bar: "#7f7f7f", tab: "#7f7f7f", kw1: "#af02db", kw: "#b180d7", str: "#8addff", typ: "#d7ba7d", red: "#a31515", blue: "#160eff" },
    "dark-hc": { hc: true, frame: "#6fc3df", side: "#000000", editor: "#000000", bar: "#ffffff", tab: "#ffffff", kw1: "#d2b0f5", kw: "#d2b0f5", str: "#91cbff", typ: "#d7ba7d", red: "#e98785", blue: "#91cbff" },
    "light-hc": { hc: true, frame: "#0f4a85", side: "#ffffff", editor: "#ffffff", bar: "#252526", tab: "#252526", kw1: "#8a00ad", kw: "#8a00ad", str: "#160eff", typ: "#d7ba7d", red: "#b5200d", blue: "#160eff" }
  };
  function pill(x, y, w, h, fill) {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/>`;
  }
  function vscodeThumb(kind) {
    const p = VS_PALETTES[kind];
    const parts = [`<rect x="6" y="6" width="862" height="588" rx="14" fill="${p.side}"/>`];
    if (p.hc) {
      // high contrast: no tab, every part outlined in the border color
      parts.push(
        `<rect x="12" y="44" width="850" height="4" fill="${p.frame}"/>`,
        `<rect x="12" y="567" width="850" height="4" fill="${p.frame}"/>`,
        `<rect x="48" y="44" width="4" height="527" fill="${p.frame}"/>`,
        `<rect x="314" y="44" width="4" height="527" fill="${p.frame}"/>`
      );
    } else {
      parts.push(`<path d="M319 48H600V126H861V581A6 6 0 0 1 855 587H319Z" fill="${p.editor}"/>`);
    }
    for (const [y, w] of VS_SIDEBAR_BARS) parts.push(pill(81, y, w, 17, p.bar));
    parts.push(pill(352, 78, 215, 18, p.tab));
    for (const [y, ...bars] of VS_CODE_ROWS) for (const [x1, x2, c] of bars) parts.push(pill(x1, y, x2 - x1, 19, p[c]));
    parts.push(`<rect x="6" y="6" width="862" height="588" rx="14" fill="none" stroke="${p.frame}" stroke-width="12"/>`);
    return `<svg viewBox="0 0 874 600" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${parts.join("")}</svg>`;
  }

  /* ---------------- MochiBerry thumbnails (MBBIDE thumbnail brief) ---------------- */
  const MOCHI_PALETTES = {
    beige: { bg: "#f6ebd6", side: "#efe0c2", editor: "#fffaf0", ink: "#3d2846", head: "#ff9fd0", line: "#3d2846", lineOp: 0.25, ring: "#ffffff", ringLine: "#b8a8c8", code: ["#ff7eb6", "#5bc0eb", "#9b72cf", "#43aa8b", "#f8961e"] },
    clean: { bg: "#ffffff", side: "#f5f0ff", editor: "#ffffff", ink: "#3d2846", head: "#9be0ff", line: "#3d2846", lineOp: 0.22, code: ["#ff7eb6", "#5bc0eb", "#9b72cf", "#43aa8b", "#f8961e"] },
    "hc-dark": { bg: "#000000", side: "#000000", editor: "#000000", ink: "#ffffff", head: "#ff6ec7", line: "#ffffff", lineOp: 0.9, code: ["#ff8ad8", "#91cbff", "#d2b0f5", "#7ee787", "#ffd75e"] },
    "hc-light": { bg: "#ffffff", side: "#ffffff", editor: "#ffffff", ink: "#000000", head: "#c0006a", line: "#000000", lineOp: 0.85, code: ["#c0006a", "#0f4a85", "#8a00ad", "#00733b", "#8a5a00"] }
  };
  function mochiThumb(paletteId, { binder = false, shadow = true } = {}) {
    const p = MOCHI_PALETTES[paletteId];
    const sw = shadow ? 2.5 : 2;
    const [pink, blue, purple, green, orange] = p.code;
    // the card frame (thick ink, round corners) and its hard shadow are drawn in the picture
    // itself, so no stylesheet (the VS Code flat layer squares every border) can change them
    const shadowColor = paletteId === "hc-dark" ? "#ff6ec7" : "#3d2846";
    const parts = [
      shadow ? `<rect x="14" y="14" width="320" height="200" rx="26" fill="${shadowColor}"/>` : "",
      `<rect x="3" y="3" width="320" height="200" rx="26" fill="${p.bg}" stroke="#3d2846" stroke-width="6"/>`,
      `<g transform="translate(3 3)">`,
      `<rect x="14" y="14" width="76" height="172" rx="8" fill="${p.side}" stroke="${p.ink}" stroke-width="${sw}"/>`,
      pill(24, 28, 44, 8, p.head)
    ];
    for (const [y, w] of [[46, 52], [61, 46], [76, 50], [91, 38]]) parts.push(`<rect x="24" y="${y}" width="${w}" height="7" rx="3.5" fill="${p.line}" opacity="${p.lineOp}"/>`);
    parts.push(
      `<rect x="104" y="14" width="202" height="172" rx="8" fill="${p.editor}" stroke="${p.ink}" stroke-width="${sw}"/>`,
      pill(122, 34, 66, 8, pink), pill(196, 34, 46, 8, blue),
      pill(136, 54, 42, 8, purple), pill(186, 54, 82, 8, green),
      pill(136, 74, 94, 8, orange),
      pill(136, 94, 52, 8, blue), pill(196, 94, 62, 8, pink),
      pill(122, 114, 74, 8, green),
      `<rect x="122" y="136" width="144" height="8" rx="4" fill="${purple}" opacity="0.7"/>`,
      `<rect x="122" y="156" width="106" height="8" rx="4" fill="${orange}" opacity="0.75"/>`
    );
    if (binder) {
      // paper binder rings joining the Explorer to the editor
      const rings = [44, 81, 119, 156].map((y) =>
        `<circle cx="84" cy="${y}" r="3.2" fill="${p.ink}"/><circle cx="110" cy="${y}" r="3.2" fill="${p.ink}"/>`
        + `<rect x="82" y="${y - 3.5}" width="30" height="7" rx="3.5" fill="${p.ring}"/>`
        + `<line x1="87" y1="${y - 1}" x2="107" y2="${y - 1}" stroke="${p.ringLine}" stroke-width="1.5" stroke-linecap="round"/>`);
      parts.push(`<g stroke="${p.ink}" stroke-width="2">${rings.join("")}</g>`);
    }
    parts.push("</g>");
    return `<svg viewBox="0 0 337 217" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${parts.join("")}</svg>`;
  }

  /* "Automatic": the four quadrants mix the light (beige) and dark MochiBerry looks, with and
   * without the hard shadow (drawn from ide5.html). Frame and shadow are part of the picture, like
   * mochiThumb, and the shadow only runs along the right half (the shaded quadrants 2 and 4). */
  const AUTO_INNER = "<defs><clipPath id=\"sp-auto-l\"><rect x=\"0\" y=\"0\" width=\"160\" height=\"100\"/><rect x=\"160\" y=\"100\" width=\"160\" height=\"100\"/></clipPath><clipPath id=\"sp-auto-d\"><rect x=\"160\" y=\"0\" width=\"160\" height=\"100\"/><rect x=\"0\" y=\"100\" width=\"160\" height=\"100\"/></clipPath></defs><g clip-path=\"url(#sp-auto-l)\"><rect x=\"0\" y=\"0\" width=\"320\" height=\"200\" fill=\"#f6ebd6\"/><rect x=\"14\" y=\"14\" width=\"76\" height=\"172\" rx=\"8\" fill=\"#efe0c2\" stroke=\"#3d2846\" stroke-width=\"2.5\"/><rect x=\"24\" y=\"26\" width=\"44\" height=\"8\" rx=\"4\" fill=\"#ff9fd0\"/><rect x=\"24\" y=\"43\" width=\"52\" height=\"7\" rx=\"3.5\" fill=\"#3d2846\" opacity=\"0.25\"/><rect x=\"24\" y=\"57\" width=\"46\" height=\"7\" rx=\"3.5\" fill=\"#3d2846\" opacity=\"0.25\"/><rect x=\"24\" y=\"71\" width=\"50\" height=\"7\" rx=\"3.5\" fill=\"#3d2846\" opacity=\"0.25\"/><rect x=\"24\" y=\"85\" width=\"38\" height=\"7\" rx=\"3.5\" fill=\"#3d2846\" opacity=\"0.25\"/><rect x=\"104\" y=\"14\" width=\"202\" height=\"172\" rx=\"8\" fill=\"#fffaf0\" stroke=\"#3d2846\" stroke-width=\"2.5\"/><rect x=\"122\" y=\"30\" width=\"68\" height=\"8\" rx=\"4\" fill=\"#ff7eb6\"/><rect x=\"198\" y=\"30\" width=\"46\" height=\"8\" rx=\"4\" fill=\"#5bc0eb\"/><rect x=\"136\" y=\"48\" width=\"44\" height=\"8\" rx=\"4\" fill=\"#9b72cf\"/><rect x=\"188\" y=\"48\" width=\"82\" height=\"8\" rx=\"4\" fill=\"#43aa8b\"/><rect x=\"136\" y=\"66\" width=\"96\" height=\"8\" rx=\"4\" fill=\"#f8961e\"/><rect x=\"136\" y=\"84\" width=\"52\" height=\"8\" rx=\"4\" fill=\"#5bc0eb\"/><rect x=\"196\" y=\"84\" width=\"64\" height=\"8\" rx=\"4\" fill=\"#ff7eb6\"/><rect x=\"122\" y=\"110\" width=\"76\" height=\"8\" rx=\"4\" fill=\"#43aa8b\"/><rect x=\"206\" y=\"110\" width=\"52\" height=\"8\" rx=\"4\" fill=\"#5bc0eb\"/><rect x=\"136\" y=\"128\" width=\"48\" height=\"8\" rx=\"4\" fill=\"#9b72cf\"/><rect x=\"192\" y=\"128\" width=\"80\" height=\"8\" rx=\"4\" fill=\"#43aa8b\"/><rect x=\"136\" y=\"146\" width=\"116\" height=\"8\" rx=\"4\" fill=\"#f8961e\" opacity=\"0.82\"/><rect x=\"122\" y=\"164\" width=\"142\" height=\"8\" rx=\"4\" fill=\"#9b72cf\" opacity=\"0.72\"/><g stroke=\"#3d2846\" stroke-width=\"2\"><circle cx=\"84\" cy=\"44\" r=\"3.2\" fill=\"#3d2846\"/><circle cx=\"110\" cy=\"44\" r=\"3.2\" fill=\"#3d2846\"/><rect x=\"82\" y=\"40.5\" width=\"30\" height=\"7\" rx=\"3.5\" fill=\"#ffffff\"/><line x1=\"87\" y1=\"43\" x2=\"107\" y2=\"43\" stroke=\"#b8a8c8\" stroke-width=\"1.5\" stroke-linecap=\"round\"/><circle cx=\"84\" cy=\"81\" r=\"3.2\" fill=\"#3d2846\"/><circle cx=\"110\" cy=\"81\" r=\"3.2\" fill=\"#3d2846\"/><rect x=\"82\" y=\"77.5\" width=\"30\" height=\"7\" rx=\"3.5\" fill=\"#ffffff\"/><line x1=\"87\" y1=\"80\" x2=\"107\" y2=\"80\" stroke=\"#b8a8c8\" stroke-width=\"1.5\" stroke-linecap=\"round\"/></g></g><g clip-path=\"url(#sp-auto-d)\"><rect x=\"0\" y=\"0\" width=\"320\" height=\"200\" fill=\"#161220\"/><rect x=\"14\" y=\"14\" width=\"76\" height=\"172\" rx=\"8\" fill=\"#1d182b\" stroke=\"#e9dff5\" stroke-width=\"2.5\"/><rect x=\"24\" y=\"110\" width=\"46\" height=\"8\" rx=\"4\" fill=\"#67e8f9\"/><rect x=\"24\" y=\"127\" width=\"54\" height=\"7\" rx=\"3.5\" fill=\"#ff85c0\"/><rect x=\"24\" y=\"141\" width=\"44\" height=\"7\" rx=\"3.5\" fill=\"#fbbf24\"/><rect x=\"24\" y=\"155\" width=\"50\" height=\"7\" rx=\"3.5\" fill=\"#34d399\"/><rect x=\"24\" y=\"169\" width=\"36\" height=\"7\" rx=\"3.5\" fill=\"#c084fc\"/><rect x=\"104\" y=\"14\" width=\"202\" height=\"172\" rx=\"8\" fill=\"#0b0912\" stroke=\"#e9dff5\" stroke-width=\"2.5\"/><rect x=\"122\" y=\"30\" width=\"68\" height=\"8\" rx=\"4\" fill=\"#ff85c0\"/><rect x=\"198\" y=\"30\" width=\"46\" height=\"8\" rx=\"4\" fill=\"#67e8f9\"/><rect x=\"136\" y=\"48\" width=\"44\" height=\"8\" rx=\"4\" fill=\"#c084fc\"/><rect x=\"188\" y=\"48\" width=\"82\" height=\"8\" rx=\"4\" fill=\"#34d399\"/><rect x=\"136\" y=\"66\" width=\"96\" height=\"8\" rx=\"4\" fill=\"#fbbf24\"/><rect x=\"136\" y=\"84\" width=\"52\" height=\"8\" rx=\"4\" fill=\"#67e8f9\"/><rect x=\"196\" y=\"84\" width=\"64\" height=\"8\" rx=\"4\" fill=\"#ff85c0\"/><rect x=\"122\" y=\"110\" width=\"76\" height=\"8\" rx=\"4\" fill=\"#34d399\"/><rect x=\"206\" y=\"110\" width=\"52\" height=\"8\" rx=\"4\" fill=\"#67e8f9\"/><rect x=\"136\" y=\"128\" width=\"48\" height=\"8\" rx=\"4\" fill=\"#c084fc\"/><rect x=\"192\" y=\"128\" width=\"80\" height=\"8\" rx=\"4\" fill=\"#34d399\"/><rect x=\"136\" y=\"146\" width=\"116\" height=\"8\" rx=\"4\" fill=\"#fbbf24\"/><rect x=\"122\" y=\"164\" width=\"142\" height=\"8\" rx=\"4\" fill=\"#c084fc\"/><g stroke=\"#e9dff5\" stroke-width=\"2\"><circle cx=\"84\" cy=\"119\" r=\"3.2\" fill=\"#0b0912\"/><circle cx=\"110\" cy=\"119\" r=\"3.2\" fill=\"#0b0912\"/><rect x=\"82\" y=\"115.5\" width=\"30\" height=\"7\" rx=\"3.5\" fill=\"#2c243d\"/><line x1=\"87\" y1=\"118\" x2=\"107\" y2=\"118\" stroke=\"#a78bfa\" stroke-width=\"1.5\" stroke-linecap=\"round\"/><circle cx=\"84\" cy=\"156\" r=\"3.2\" fill=\"#0b0912\"/><circle cx=\"110\" cy=\"156\" r=\"3.2\" fill=\"#0b0912\"/><rect x=\"82\" y=\"152.5\" width=\"30\" height=\"7\" rx=\"3.5\" fill=\"#2c243d\"/><line x1=\"87\" y1=\"155\" x2=\"107\" y2=\"155\" stroke=\"#a78bfa\" stroke-width=\"1.5\" stroke-linecap=\"round\"/></g></g>";
  function autoThumb() {
    return '<svg viewBox="0 0 337 217" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<defs><clipPath id="sp-auto-sh"><rect x="163" y="0" width="174" height="217"/></clipPath>' +
      '<clipPath id="sp-auto-card"><rect x="3" y="3" width="320" height="200" rx="26"/></clipPath></defs>' +
      '<rect x="14" y="14" width="320" height="200" rx="26" fill="#3d2846" clip-path="url(#sp-auto-sh)"/>' +
      '<g clip-path="url(#sp-auto-card)"><g transform="translate(3 3)">' + AUTO_INNER + '</g></g>' +
      '<rect x="3" y="3" width="320" height="200" rx="26" fill="none" stroke="#3d2846" stroke-width="6"/>' +
      '</svg>';
  }

  /* ---------------- the 10 starter themes ---------------- */
  // family: "vscode" (flat VS Code window, ide3 style) | "mochi" (scrapbook window, ide2 style)
  // pair: the theme Auto mode uses for the other system appearance
  const STARTER_THEMES = [
    { id: "Default Dark Modern", label: "Dark Modern", family: "vscode", dark: true, pair: "Default Light Modern", thumb: vscodeThumb("dark"), frame: "vs" },
    { id: "Default Light Modern", label: "Light Modern", family: "vscode", dark: false, pair: "Default Dark Modern", thumb: vscodeThumb("light"), frame: "vs" },
    { id: "Default High Contrast", label: "Dark High Contrast", family: "vscode", dark: true, hc: true, pair: "Default High Contrast Light", thumb: vscodeThumb("dark-hc"), frame: "vs" },
    { id: "Default High Contrast Light", label: "Light High Contrast", family: "vscode", dark: false, hc: true, pair: "Default High Contrast", thumb: vscodeThumb("light-hc"), frame: "vs" },
    { id: "mochi.y2k-scrapbook-beige", label: "Y2K Beige", sub: "Beige · binder · hard shadow", family: "mochi", dark: false, pair: "mochi.moon-mochi", thumb: mochiThumb("beige", { binder: true, shadow: true }), frame: "beige-shadow" },
    { id: "mochi.y2k-scrapbook-default", label: "Y2K Scrapbook", sub: "Non-beige · hard shadow", family: "mochi", dark: false, pair: "mochi.moon-mochi", thumb: mochiThumb("clean", { shadow: true }), frame: "clean-shadow" },
    { id: "mochi.y2k-scrapbook-beige-flat", label: "Y2K Beige Flat", sub: "Beige · binder · no shadow", family: "mochi", dark: false, pair: "mochi.moon-mochi", thumb: mochiThumb("beige", { binder: true, shadow: false }), frame: "beige-flat" },
    { id: "mochi.y2k-scrapbook-flat", label: "Y2K Flat", sub: "Non-beige · no shadow", family: "mochi", dark: false, pair: "mochi.moon-mochi", thumb: mochiThumb("clean", { shadow: false }), frame: "clean-flat" },
    { id: "mochi.mochiberry-high-contrast-dark", label: "MochiBerry High Contrast Dark", family: "mochi", dark: true, hc: true, pair: "mochi.mochiberry-high-contrast-light", thumb: mochiThumb("hc-dark", { shadow: true }), frame: "hc-dark" },
    { id: "mochi.mochiberry-high-contrast-light", label: "MochiBerry High Contrast Light", family: "mochi", dark: false, hc: true, pair: "mochi.mochiberry-high-contrast-dark", thumb: mochiThumb("hc-light", { shadow: true }), frame: "hc-light" }
  ];

  /* "Automatic" is not a theme: it turns on the Auto mode with a light and a dark MochiBerry theme */
  const AUTO_ID = "auto";
  const AUTO_LIGHT = "mochi.y2k-scrapbook-beige";
  const AUTO_DARK = "mochi.moon-mochi";
  const AUTO_STARTER = { id: AUTO_ID, label: "Automatic", sub: "Follows the system light / dark setting", family: "mochi", auto: true, dark: false, pair: "", thumb: autoThumb(), frame: "auto" };

  function findStarter(id) { return id === AUTO_ID ? AUTO_STARTER : (STARTER_THEMES.find((t) => t.id === id) || null); }
  /* Auto-mode partners that are not starter themes themselves */
  const PAIR_LABELS = { "mochi.moon-mochi": "Moon Mochi" };
  /** {id, label} of a starter theme or of a pair theme */
  function themeRef(id) { const t = findStarter(id); return t ? { id: t.id, label: t.label } : (id ? { id, label: PAIR_LABELS[id] || id } : null); }

  /* ---------------- system appearance ---------------- */
  function systemIsDark() {
    try {
      const a = window.MochiAndroid;
      if (a && typeof a.systemDark === "function") return Boolean(a.systemDark());
    } catch (_e) { /* old Android app: no bridge method */ }
    try { return window.matchMedia("(prefers-color-scheme: dark)").matches; } catch (_e) { return false; }
  }
  /** cb(isDark) on every system light/dark change; returns a function that stops listening */
  function onSystemChange(cb) {
    const onAndroid = (e) => cb(Boolean(e && e.detail && e.detail.dark));
    window.addEventListener("mochi-system-theme", onAndroid);
    let mq = null;
    const onMq = () => { if (!(window.MochiAndroid && typeof window.MochiAndroid.systemDark === "function")) cb(mq.matches); };
    try {
      mq = window.matchMedia("(prefers-color-scheme: dark)");
      if (mq.addEventListener) mq.addEventListener("change", onMq); else mq.addListener(onMq);
    } catch (_e) { mq = null; }
    return () => {
      window.removeEventListener("mochi-system-theme", onAndroid);
      if (mq) { if (mq.removeEventListener) mq.removeEventListener("change", onMq); else mq.removeListener(onMq); }
    };
  }

  /* ---------------- mode + preferred themes ---------------- */
  function read(key, fallback = "") { try { return localStorage.getItem(key) || fallback; } catch (_e) { return fallback; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (_e) { /* private mode */ } }

  function getMode() { return read(MODE_KEY) === "auto" ? "auto" : "manual"; }
  function setMode(mode) {
    write(MODE_KEY, mode === "auto" ? "auto" : "manual");
    window.dispatchEvent(new CustomEvent("mbbide:theme-mode", { detail: { mode: getMode() } }));
  }
  function getPreferred() {
    return { light: read(LIGHT_KEY, "Default Light Modern"), dark: read(DARK_KEY, "Default Dark Modern") };
  }
  function setPreferred(slot, id) { if (id) write(slot === "dark" ? DARK_KEY : LIGHT_KEY, id); }
  /**
   * Remember a picked theme for Auto mode: it takes its own slot (light or dark), and a starter
   * theme also sets its pair for the other slot when that slot still belongs to another family.
   */
  function rememberPick(theme) {
    if (!theme || !theme.id) return;
    setPreferred(isDarkTheme(theme) ? "dark" : "light", theme.id);
  }
  /** the theme id Auto mode wants right now */
  function autoThemeId() {
    const p = getPreferred();
    return systemIsDark() ? p.dark : p.light;
  }
  function isDarkTheme(theme) {
    const ui = String(theme && (theme.uiTheme || theme.type) || "");
    if (/dark|hc-black/i.test(ui)) return true;
    if (theme && theme.mochi && typeof theme.mochi.dark === "boolean") return theme.mochi.dark;
    const s = findStarter(theme && theme.id);
    return Boolean(s && s.dark);
  }

  function isDone() { return read(DONE_KEY) === "1"; }
  function markDone() { write(DONE_KEY, "1"); }

  exports.STARTER_THEMES = STARTER_THEMES;
  exports.AUTO_ID = AUTO_ID;
  exports.AUTO_LIGHT = AUTO_LIGHT;
  exports.AUTO_DARK = AUTO_DARK;
  exports.AUTO_STARTER = AUTO_STARTER;
  exports.autoThumb = autoThumb;
  exports.findStarter = findStarter;
  exports.themeRef = themeRef;
  exports.vscodeThumb = vscodeThumb;
  exports.mochiThumb = mochiThumb;
  exports.systemIsDark = systemIsDark;
  exports.onSystemChange = onSystemChange;
  exports.getMode = getMode;
  exports.setMode = setMode;
  exports.getPreferred = getPreferred;
  exports.setPreferred = setPreferred;
  exports.rememberPick = rememberPick;
  exports.autoThemeId = autoThemeId;
  exports.isDarkTheme = isDarkTheme;
  exports.isDone = isDone;
  exports.markDone = markDone;
});
