window.__MBB.define("components/layout/StatusBar", (_require, _exports, module) => {
  const { defineComponent, ref, onMounted, onBeforeUnmount } = window.Vue;

  const BUILD = window.__MBBIDE_BUILD__ || { version: "dev", buildId: "" };
  const VERSION_POLL_MS = 60000;

  /*
   * Delete cache / flush build.
   * 1. server: drop the in-memory frontend cache and rebuild the bundle (owner only; device
   *    ports on the hotspot share the owner's build, so they skip this step),
   * 2. browser: Cache Storage + service workers (never localStorage/sessionStorage: those hold
   *    the user's chats, layout and terminal sessions),
   * 3. reload onto the fresh build with a cache-busting query.
   */
  async function flushBuild(onStep) {
    const step = (label, state = "run", detail = "") => onStep({ label, state, detail });
    step("Flushing server build");
    try {
      const res = await fetch("/api/cache/flush", { method: "POST", cache: "no-store" });
      if (res.ok) {
        const r = await res.json();
        step("Flushing server build", "done", `${r.previousBuildId} → ${r.buildId} · ${r.buildMs} ms`);
      } else {
        step("Flushing server build", "skip", "uses the host's build");
      }
    } catch (err) {
      step("Flushing server build", "fail", String(err && err.message ? err.message : err));
    }

    step("Clearing browser caches");
    let cleared = 0;
    try {
      if (window.caches && caches.keys) {
        for (const k of await caches.keys()) {
          if (await caches.delete(k)) cleared += 1;
        }
      }
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        for (const reg of await navigator.serviceWorker.getRegistrations()) {
          if (await reg.unregister()) cleared += 1;
        }
      }
      step("Clearing browser caches", "done", cleared ? `${cleared} cleared` : "nothing stale");
    } catch (err) {
      step("Clearing browser caches", "fail", String(err && err.message ? err.message : err));
    }

    step("Reloading fresh build");
    window.dispatchEvent(new Event("pagehide")); // persist terminals / agent runs first
    const url = new URL(window.location.href);
    url.searchParams.set("flush", Date.now().toString(36));
    window.setTimeout(() => window.location.replace(url.toString()), 350);
  }

  module.exports = defineComponent({
    name: "StatusBar",
    props: {
      setupState: { type: Object, required: true },
      engineStatus: { type: Object, required: true },
      terminalCount: { type: Number, default: 1 },
      terminalOpen: { type: Boolean, default: true },
      cursorLine: { type: Number, default: 1 },
      cursorCol: { type: Number, default: 1 },
      lang: { type: String, default: "MBJS" }
    },
    emits: ["open-modal", "toggle-terminal"],
    setup() {
      const version = BUILD.version;
      const buildId = BUILD.buildId;
      const flushing = ref(false);
      const steps = ref([]);
      const staleBuild = ref("");
      // Android host (KMP app): fullscreen toggle through the native bridge.
      const androidHost = typeof window.MochiAndroid !== "undefined";
      const isFullscreen = ref(androidHost ? Boolean(window.MochiAndroid.isFullscreen()) : false);
      function toggleFullscreen() {
        if (!androidHost) return;
        window.MochiAndroid.toggleFullscreen();
      }
      const onInsets = (e) => { if (e && e.detail) isFullscreen.value = Boolean(e.detail.fullscreen); };
      const onKey = (e) => { if (androidHost && e.key === "F11") { e.preventDefault(); toggleFullscreen(); } };

      // Android: black bar icons on a light theme, white icons on a dark theme.
      let themeObserver = null;
      let themeTimer = 0;
      let lastDark = null;
      function pageIsDark() {
        for (const el of [document.body, document.documentElement]) {
          const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
          if (!m || (m[4] !== undefined && Number(m[4]) === 0)) continue; // transparent: look further up
          const lum = (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
          return lum < 0.5;
        }
        return false;
      }
      function syncBarIcons() {
        if (!androidHost || typeof window.MochiAndroid.setDarkTheme !== "function") return;
        const dark = pageIsDark();
        if (dark === lastDark) return;
        lastDark = dark;
        window.MochiAndroid.setDarkTheme(dark);
      }
      function watchTheme() {
        if (!androidHost) return;
        syncBarIcons();
        themeObserver = new MutationObserver(() => {
          window.clearTimeout(themeTimer);
          themeTimer = window.setTimeout(syncBarIcons, 150);
        });
        const opts = { attributes: true, attributeFilter: ["class", "style", "data-theme"] };
        themeObserver.observe(document.documentElement, opts);
        themeObserver.observe(document.body, opts);
      }

      function onStep(s) {
        const i = steps.value.findIndex((x) => x.label === s.label);
        if (i >= 0) steps.value.splice(i, 1, s);
        else steps.value.push(s);
      }

      function deleteCache() {
        if (flushing.value) return;
        flushing.value = true; // the overlay shows immediately, before any request
        steps.value = [];
        flushBuild(onStep);
      }

      async function checkVersion() {
        if (document.hidden || flushing.value || !buildId) return;
        try {
          const res = await fetch("/api/version", { cache: "no-store" });
          if (!res.ok) return;
          const v = await res.json();
          staleBuild.value = v.buildId && v.buildId !== buildId ? `${v.version} (${v.buildId})` : "";
        } catch (_e) {
          /* server restarting: check again later */
        }
      }

      let timer = null;
      const onVisible = () => { if (!document.hidden) checkVersion(); };
      onMounted(() => {
        // Drop the cache-busting ?flush= marker from the address bar after the reload.
        const url = new URL(window.location.href);
        if (url.searchParams.has("flush")) {
          url.searchParams.delete("flush");
          window.history.replaceState(window.history.state, "", url.toString());
        }
        window.mbbideFlushCache = deleteCache; // also reachable from the devtools console
        timer = window.setInterval(checkVersion, VERSION_POLL_MS);
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("mochi-insets", onInsets);
        window.addEventListener("keydown", onKey);
        watchTheme();
        window.setTimeout(checkVersion, 4000);
      });
      onBeforeUnmount(() => {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("mochi-insets", onInsets);
        window.removeEventListener("keydown", onKey);
        if (themeObserver) themeObserver.disconnect();
        window.clearTimeout(themeTimer);
      });

      return { version, buildId, flushing, steps, staleBuild, deleteCache, androidHost, isFullscreen, toggleFullscreen };
    },
    template: `
      <footer class="vscode-statusbar">
        <div class="status-left">
          <button type="button" class="status-pill status-setup-pill" @click="$emit('open-modal', 'mochiSetup')">
            🎀 Mochi Setup: {{ setupState.execMode }} ({{ setupState.targetOs }})
          </button>
          <button
            type="button"
            class="status-pill engine-pill"
            :class="{ ready: engineStatus.available }"
            :title="engineStatus.binaryPath"
            @click="$emit('open-modal', 'runOutput')"
          >
            {{ engineStatus.available ? "⚡ mbjs.exe ready" : "○ mbjs.exe offline" }}
          </button>
          <button
            type="button"
            class="status-pill"
            title="Toggle Integrated Terminal (Ctrl+&#96;)"
            @click="$emit('toggle-terminal')"
          >
            💻 Terminal ({{ terminalCount }}){{ terminalOpen ? " ▾" : " ▸" }}
          </button>
          <span class="status-ok">✓ 0 Errors · 0 Warnings</span>
        </div>
        <div class="status-right">
          <button
            v-if="staleBuild"
            type="button"
            class="status-pill status-stale-pill"
            :title="'This tab runs build ' + buildId + '; the server has ' + staleBuild"
            @click="deleteCache"
          >⟳ New build — reload</button>
          <span>Ln {{ cursorLine }}, Col {{ cursorCol }}</span>
          <span>UTF-8</span>
          <span>{{ lang }}</span>
          <button
            v-if="androidHost"
            type="button"
            class="status-pill status-fullscreen-pill"
            :title="isFullscreen ? 'Exit fullscreen (F11)' : 'Fullscreen (F11)'"
            @click="toggleFullscreen"
          >{{ isFullscreen ? "🗗" : "⛶" }}</button>
          <span class="status-version" :title="'Build ' + buildId">v{{ version }}</span>
          <button type="button" class="status-pill status-flush-pill" title="Delete cache: rebuild and reload the IDE" @click="deleteCache">🧹 Delete cache</button>
        </div>
        <teleport to="body">
          <div v-if="flushing" class="mbb-flush-overlay" role="alertdialog" aria-live="assertive">
            <div class="mbb-flush-card">
              <div class="mbb-flush-title"><span class="mbb-flush-spinner"></span> Flushing build…</div>
              <div class="mbb-flush-sub">Mochi IDE v{{ version }}</div>
              <ul class="mbb-flush-steps">
                <li v-for="s in steps" :key="s.label" :class="'is-' + s.state">
                  <span class="mbb-flush-mark">{{ s.state === 'done' ? '✓' : s.state === 'fail' ? '✗' : s.state === 'skip' ? '–' : '…' }}</span>
                  <span>{{ s.label }}</span>
                  <small v-if="s.detail">{{ s.detail }}</small>
                </li>
              </ul>
            </div>
          </div>
        </teleport>
      </footer>
    `
  });
});
