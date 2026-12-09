(() => {
  // Finger input: 0.5 s select, 0.6 s tab drag, 1.2 s context menu (mouse: no delay).
  window.__MBB.require("services/touchTiming").installTouchMenuTiming(window);
  const App = window.__MBB.require("App");
  const { createApp } = window.Vue;
  createApp(App).mount("#app");
})();
