window.__MBB.define("services/notifications", (_require, exports) => {
  const { computed, ref } = window.Vue;

  /* Notifications like VS Code: a toast in the bottom-right corner, kept in the Notifications
   * center behind the 🔔 bell at the right end of the status bar. Do Not Disturb hides the toasts
   * of info/warning (errors still show), and the bell becomes a slashed bell.
   *
   *   notify({ message, detail?, severity?: "info"|"warning"|"error", source?, actions?: [{ label, run }] })
   *   or from anywhere: window.dispatchEvent(new CustomEvent("mbbide:notify", { detail: {...} }))
   */
  const STORE = "mbbide_notifications";
  const DND_STORE = "mbbide_notifications_dnd";
  const MAX = 60;
  const TOAST_MS = { info: 6000, warning: 9000, error: 12000 };

  function load() {
    try {
      const raw = JSON.parse(window.localStorage.getItem(STORE) || "[]");
      return Array.isArray(raw) ? raw.filter((n) => n && n.message).slice(0, MAX).map((n) => ({ ...n, actions: [] })) : [];
    } catch { return []; }
  }
  const items = ref(load());
  const toastIds = ref([]);
  const centerOpen = ref(false);
  const dnd = ref((() => { try { return window.localStorage.getItem(DND_STORE) === "1"; } catch { return false; } })());
  const unread = computed(() => items.value.filter((n) => !n.read).length);
  let seq = Date.now();
  const timers = new Map();

  function save() {
    try {
      // actions are functions: they do not survive a reload
      window.localStorage.setItem(STORE, JSON.stringify(items.value.slice(0, MAX).map(({ actions, ...n }) => n)));
    } catch { /* quota / private mode */ }
  }

  /** "Git push gagal." / "Save failed 😿" / "Could not …" -> error; "warning"/"⚠" -> warning */
  function guessSeverity(text) {
    const s = String(text || "");
    if (/gagal|fail|error|could not|cannot|can't|offline|denied|refused|😿|✗/i.test(s)) return "error";
    if (/warn|⚠|stale|retry|timeout/i.test(s)) return "warning";
    return "info";
  }

  function hideToast(id) {
    toastIds.value = toastIds.value.filter((x) => x !== id);
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function notify(input) {
    const o = typeof input === "string" ? { message: input } : input || {};
    const message = String(o.message || "").trim();
    if (!message) return null;
    const severity = ["info", "warning", "error"].includes(o.severity) ? o.severity : guessSeverity(message + " " + (o.detail || ""));
    // the same text again within a few seconds: bump the existing one instead of stacking
    const dup = items.value.find((n) => n.message === message && n.detail === (o.detail || "") && Date.now() - n.at < 8000);
    if (dup) {
      dup.count = (dup.count || 1) + 1;
      dup.at = Date.now();
      dup.read = false;
      save();
      return dup.id;
    }
    const n = {
      id: "n" + (seq++).toString(36),
      message,
      detail: String(o.detail || ""),
      severity,
      source: String(o.source || "Mochi IDE"),
      at: Date.now(),
      read: centerOpen.value,
      count: 1,
      actions: Array.isArray(o.actions) ? o.actions.filter((a) => a && a.label && typeof a.run === "function") : []
    };
    items.value = [n, ...items.value].slice(0, MAX);
    save();
    if (!centerOpen.value && (!dnd.value || severity === "error")) {
      toastIds.value = [n.id, ...toastIds.value].slice(0, 3);
      timers.set(n.id, setTimeout(() => hideToast(n.id), TOAST_MS[severity]));
    }
    try { window.__MBB.require("services/ideTrace").trace("notify", { severity, source: n.source, message: message.slice(0, 160) }); } catch { /* no trace */ }
    return n.id;
  }

  function dismiss(id) {
    hideToast(id);
    items.value = items.value.filter((n) => n.id !== id);
    save();
  }
  function clearAll() {
    for (const id of [...toastIds.value]) hideToast(id);
    items.value = [];
    save();
  }
  function markAllRead() {
    if (!items.value.some((n) => !n.read)) return;
    items.value = items.value.map((n) => ({ ...n, read: true }));
    save();
  }
  function openCenter(open) {
    centerOpen.value = open === undefined ? !centerOpen.value : Boolean(open);
    if (centerOpen.value) {
      for (const id of [...toastIds.value]) hideToast(id);
      markAllRead();
    }
  }
  function toggleDnd() {
    dnd.value = !dnd.value;
    try { window.localStorage.setItem(DND_STORE, dnd.value ? "1" : "0"); } catch { /* private mode */ }
    if (dnd.value) for (const id of [...toastIds.value]) {
      const n = items.value.find((x) => x.id === id);
      if (!n || n.severity !== "error") hideToast(id);
    }
  }
  function runAction(n, a) {
    try { a.run(); } catch (err) { console.warn("[notify] action failed", err); }
    dismiss(n.id);
  }
  function pauseToast(id) { clearTimeout(timers.get(id)); }
  function resumeToast(id) {
    const n = items.value.find((x) => x.id === id);
    if (n) timers.set(id, setTimeout(() => hideToast(id), 4000));
  }

  window.addEventListener("mbbide:notify", (e) => notify(e && e.detail));
  window.mbbideNotify = notify;

  exports.notify = notify;
  exports.guessSeverity = guessSeverity;
  exports.notifications = {
    items, toastIds, centerOpen, dnd, unread,
    notify, dismiss, clearAll, markAllRead, openCenter, toggleDnd, runAction, hideToast, pauseToast, resumeToast
  };
});
