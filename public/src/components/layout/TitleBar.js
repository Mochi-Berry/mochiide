window.__MBB.define("components/layout/TitleBar", (_require, _exports, module) => {
  const { defineComponent } = window.Vue;

  module.exports = defineComponent({
    name: "TitleBar",
    emits: ["minimize", "maximize", "reset"],
    template: `
      <header class="mbb-titlebar">
        <div class="title-text">
          · · ✧ ☆ WELCOME TO MBBIDE — MOCHIBERRY BUNDLE IDE ★ ☆ ✧ · ·
        </div>
        <div class="win-controls">
          <button type="button" class="win-btn" title="Minimize" @click="$emit('minimize')">_</button>
          <button type="button" class="win-btn" title="Maximize" @click="$emit('maximize')">□</button>
          <button type="button" class="win-btn close" title="Reset View" @click="$emit('reset')">×</button>
        </div>
      </header>
    `
  });
});
