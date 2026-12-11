(() => {
  // Diagnostics: DOM trace -> .ide/logs/ide.log, workbench boot -> boot.log (services/ideTrace).
  const ideTrace = window.__MBB.require("services/ideTrace");
  ideTrace.install(window);
  // Finger input: 0.5 s select, 0.6 s tab drag, 1.2 s context menu (mouse: no delay).
  window.__MBB.require("services/touchTiming").installTouchMenuTiming(window);
  const App = window.__MBB.require("App");
  const { createApp } = window.Vue;
  const app = createApp(App);
  ideTrace.attachVue(app); // Vue errors / warnings -> GAP.vue-error / GAP.vue-warn
  ideTrace.bootStage("app.create");
  app.mount("#app");
  ideTrace.bootStage("app.mounted");
  // the server inlines the first workspace (window.__MBBIDE_BOOTSTRAP__): no request to wait for
  const boot = window.__MBBIDE_BOOTSTRAP__;
  if (boot) {
    const ws = boot.workspace || boot;
    ideTrace.bootStage("workspace.loaded", {
      source: "inline bootstrap",
      project: ws && ws.projectOpen ? ws.projectName : "(none)",
      files: ws && ws.files ? Object.keys(ws.files).length : undefined
    });
  }
  // Phones / tablets: Termux-style extra keys above the soft keyboard for every text field.
  window.__MBB.require("services/mobileExtraKeys").install(window);
  ideTrace.bootStage("extraKeys.installed");
})();
