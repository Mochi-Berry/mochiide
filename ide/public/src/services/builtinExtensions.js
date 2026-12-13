window.__MBB.define("services/builtinExtensions", (_require, exports) => {
  /*
   * Built-in extensions: real extension folders shipped with the IDE (ide/extensions/default/*)
   * or added by the user (.ide/extensions/default/*). The server reads their manifest, README,
   * CHANGELOG and icon like any installed extension and keeps the installed / enabled state in
   * .ide/extensions.json, so every device that opens this IDE sees the same state.
   *
   * state.<key> === true: installed and enabled (key = the manifest name, "mochibrowser").
   * list: the extension records from the server (same shape as installed extensions).
   */
  const { reactive } = window.Vue;
  const LEGACY_STORE = "mbbide_builtin_ext_v1";

  // shown until the server answers (and when it cannot be reached)
  const CATALOG = [
    {
      id: "mochi.mochibrowser",
      key: "mochibrowser",
      name: "MochiBrowser",
      publisher: "mochi",
      icon: "🌐",
      version: "0.1.0",
      description: "Browse the web inside MochiBerry BundleIDE: a light native Reader that no site can refuse (no iframe), and a sandboxed Full mode for pages that need JavaScript.",
      builtin: true,
      installed: false,
      enabled: false
    }
  ];

  const keyOf = (ext) => String((ext && (ext.extName || ext.key)) || (ext && ext.id ? String(ext.id).split(".").pop() : "")).toLowerCase();

  const list = reactive(CATALOG.map((e) => ({ ...e })));
  const state = reactive(Object.fromEntries(CATALOG.map((e) => [e.key, false])));
  let synced = false;

  function legacyInstalled() {
    try {
      const v = JSON.parse(window.localStorage.getItem(LEGACY_STORE) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch (_e) {
      return {};
    }
  }

  /** Called with the server's `builtin` array on every extensions payload. */
  function sync(serverList) {
    if (!Array.isArray(serverList)) return;
    list.splice(0, list.length, ...serverList.map((e) => ({ ...e, key: keyOf(e) })));
    for (const k of Object.keys(state)) state[k] = false;
    for (const e of list) state[e.key] = Boolean(e.installed && e.enabled);
    if (!synced) {
      synced = true;
      // one-time move of the old per-browser state to the server
      const legacy = legacyInstalled();
      for (const e of list) {
        if (legacy[e.key] && !e.installed) setState(e.key, { installed: true });
      }
      try { window.localStorage.removeItem(LEGACY_STORE); } catch (_e) { /* private mode */ }
    }
  }

  function find(keyOrId) {
    const k = String(keyOrId || "").toLowerCase();
    return list.find((e) => e.key === k || String(e.id).toLowerCase() === k) || null;
  }

  async function setState(keyOrId, patch) {
    const ext = find(keyOrId);
    if (!ext) return false;
    const { apiClient } = _require("services/apiClient");
    const data = await apiClient.toggleExtensionState({ id: ext.id, ...patch });
    if (data && Array.isArray(data.builtin)) sync(data.builtin);
    window.dispatchEvent(new CustomEvent("mbbide:builtin-ext", { detail: { key: ext.key, id: ext.id, ...patch, payload: data } }));
    return true;
  }

  exports.CATALOG = CATALOG;
  exports.list = list;
  exports.state = state;
  exports.sync = sync;
  exports.find = find;
  exports.install = (key) => setState(key, { installed: true });
  exports.uninstall = (key) => setState(key, { installed: false });
  exports.setEnabled = (key, enabled) => setState(key, { enabled: Boolean(enabled) });
  exports.isInstalled = (key) => Boolean(state[String(key || "").toLowerCase()]);
});
