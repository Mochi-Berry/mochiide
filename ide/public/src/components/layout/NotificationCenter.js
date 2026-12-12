window.__MBB.define("components/layout/NotificationCenter", (require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted } = window.Vue;
  const { notifications } = require("services/notifications");

  const SEV = {
    info: { emoji: "ℹ️", codicon: "info" },
    warning: { emoji: "⚠️", codicon: "warning" },
    error: { emoji: "⛔", codicon: "error" }
  };
  function ago(t) {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 45) return "now";
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h`;
    return new Date(t).toLocaleDateString();
  }

  /* Toasts + the Notifications center (VS Code bottom-right); opened by the status bar bell */
  module.exports = defineComponent({
    name: "NotificationCenter",
    setup() {
      const n = notifications;
      const toasts = computed(() => n.toastIds.value.map((id) => n.items.value.find((x) => x.id === id)).filter(Boolean));
      function onKey(e) { if (e.key === "Escape" && n.centerOpen.value) n.openCenter(false); }
      function onDown(e) {
        if (!n.centerOpen.value) return;
        const t = e.target;
        if (t && t.closest && (t.closest(".mbb-notify-center") || t.closest(".status-bell") || t.closest(".sb-more-list"))) return;
        n.openCenter(false);
      }
      onMounted(() => { window.addEventListener("keydown", onKey); window.addEventListener("pointerdown", onDown, true); });
      onBeforeUnmount(() => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown, true); });
      return { n, toasts, SEV, ago };
    },
    template: `
      <teleport to="body">
        <div class="mbb-notify-layer" aria-live="polite">
          <section v-if="n.centerOpen.value" class="mbb-notify-center" role="dialog" aria-label="Notifications">
            <header class="mbb-notify-head">
              <span class="mbb-notify-title">{{ n.items.value.length ? 'NOTIFICATIONS' : 'NO NEW NOTIFICATIONS' }}</span>
              <button type="button" class="vs-action" title="Clear All Notifications" aria-label="Clear All Notifications" :disabled="!n.items.value.length" @click="n.clearAll()"><span class="ico-emoji" aria-hidden="true">🧹</span><i class="ico-code codicon codicon-clear-all" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" :class="{ active: n.dnd.value }" :title="n.dnd.value ? 'Turn Off Do Not Disturb' : 'Toggle Do Not Disturb Mode'" :aria-label="n.dnd.value ? 'Turn Off Do Not Disturb' : 'Toggle Do Not Disturb Mode'" @click="n.toggleDnd()"><span class="ico-emoji" aria-hidden="true">{{ n.dnd.value ? '🔕' : '🔔' }}</span><i class="ico-code codicon" :class="n.dnd.value ? 'codicon-bell-slash' : 'codicon-bell'" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" title="Hide Notifications" aria-label="Hide Notifications" @click="n.openCenter(false)"><span class="ico-emoji" aria-hidden="true">▾</span><i class="ico-code codicon codicon-chevron-down" aria-hidden="true"></i></button>
            </header>
            <div class="mbb-notify-list">
              <article v-for="item in n.items.value" :key="item.id" class="mbb-notify-item" :class="'sev-' + item.severity">
                <span class="mbb-notify-sev" aria-hidden="true"><span class="ico-emoji">{{ SEV[item.severity].emoji }}</span><i class="ico-code codicon" :class="'codicon-' + SEV[item.severity].codicon"></i></span>
                <div class="mbb-notify-body">
                  <div class="mbb-notify-msg">{{ item.message }}<span v-if="item.count > 1" class="mbb-notify-count">{{ item.count }}</span></div>
                  <div v-if="item.detail" class="mbb-notify-detail" data-i18n-skip>{{ item.detail }}</div>
                  <div class="mbb-notify-meta">
                    <span class="mbb-notify-source" data-i18n-skip>{{ item.source }}</span>
                    <span class="mbb-notify-time">{{ ago(item.at) }}</span>
                  </div>
                  <div v-if="item.actions && item.actions.length" class="mbb-notify-actions">
                    <button v-for="a in item.actions" :key="a.label" type="button" class="mbb-notify-btn" @click="n.runAction(item, a)">{{ a.label }}</button>
                  </div>
                </div>
                <button type="button" class="vs-action mbb-notify-close" title="Clear Notification" aria-label="Clear Notification" @click="n.dismiss(item.id)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-close" aria-hidden="true"></i></button>
              </article>
            </div>
          </section>

          <div v-else class="mbb-toasts">
            <article
              v-for="item in toasts"
              :key="item.id"
              class="mbb-notify-item mbb-toast"
              :class="'sev-' + item.severity"
              role="status"
              @pointerenter="n.pauseToast(item.id)"
              @pointerleave="n.resumeToast(item.id)"
            >
              <span class="mbb-notify-sev" aria-hidden="true"><span class="ico-emoji">{{ SEV[item.severity].emoji }}</span><i class="ico-code codicon" :class="'codicon-' + SEV[item.severity].codicon"></i></span>
              <div class="mbb-notify-body">
                <div class="mbb-notify-msg">{{ item.message }}<span v-if="item.count > 1" class="mbb-notify-count">{{ item.count }}</span></div>
                <div v-if="item.detail" class="mbb-notify-detail" data-i18n-skip>{{ item.detail }}</div>
                <div class="mbb-notify-meta"><span class="mbb-notify-source" data-i18n-skip>{{ item.source }}</span></div>
                <div v-if="item.actions && item.actions.length" class="mbb-notify-actions">
                  <button v-for="a in item.actions" :key="a.label" type="button" class="mbb-notify-btn" @click="n.runAction(item, a)">{{ a.label }}</button>
                </div>
              </div>
              <button type="button" class="vs-action mbb-notify-close" title="Clear Notification" aria-label="Clear Notification" @click="n.hideToast(item.id)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-close" aria-hidden="true"></i></button>
            </article>
          </div>
        </div>
      </teleport>
    `
  });
});
