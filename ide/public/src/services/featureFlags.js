window.__MBB.define("services/featureFlags", (_require, exports) => {
  /**
   * Optional IDE features the user turns on in Settings (localStorage, per browser):
   *   extensionHost  the EXTENSION HOST tab + ▶ Activate / ↻ Restart buttons on an extension's
   *                  page (running an extension's activate() in mbjs is a developer feature).
   *   editorMenuButton  a ☰ button in the editor that opens its menu (View > Show Menu Button
   *                  on Editor). Off: on phones the menu opens from the selection toolbar "Menu".
   *   autoSave       edits are written to disk as you type (default, as before); off: tabs show
   *                  ● until File > Save (Ctrl+S) / Save All. Title bar switch + File menu.
   * Components read them through `flags` (a reactive object) so the UI updates at once.
   */
  const { reactive } = window.Vue;
  const PREFIX = "mbbide.feature.";
  const DEFAULTS = { extensionHost: false, editorMenuButton: false, autoSave: true };

  function read(name) {
    try {
      const v = window.localStorage.getItem(PREFIX + name);
      return v === null ? DEFAULTS[name] : v === "1";
    } catch {
      return DEFAULTS[name];
    }
  }

  const flags = reactive(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, read(k)])));

  function setFlag(name, on) {
    if (!(name in DEFAULTS)) return;
    flags[name] = Boolean(on);
    try {
      window.localStorage.setItem(PREFIX + name, on ? "1" : "0");
    } catch {
      /* private mode: kept for this session */
    }
  }

  Object.assign(exports, { flags, setFlag });
});
