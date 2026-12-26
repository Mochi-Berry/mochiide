window.__MBB.define("components/layout/StatusBar", (require, _exports, module) => {
  const { apiClient } = require("services/apiClient");
  const { execModeShort } = require("constants/ideDefaults");
  const { notifications } = require("services/notifications");
  const GIT_POLL_MS = 15000;
  const { computed, defineComponent, nextTick, ref, watch, onMounted, onBeforeUnmount } = window.Vue;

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
      lang: { type: String, default: "MBJS" },
      liveSyncNote: { type: String, default: "" }
    },
    emits: ["open-modal", "toggle-terminal", "open-remote", "open-scm", "open-problems"],
    setup(props, { emit }) {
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

      /* VS Code: ⎇ branch (+ sync) next to the >< remote indicator, when the folder is a Git repository */
      const git = ref({ initialized: false, branch: "", ahead: 0, behind: 0, upstream: "", dirty: 0 });
      let gitTimer = null;
      async function refreshGit() {
        if (document.hidden) return;
        try {
          const d = await apiClient.getScmStatus();
          git.value = {
            initialized: Boolean(d && d.initialized),
            branch: (d && d.branch) || "",
            ahead: Number(d && d.ahead) || 0,
            behind: Number(d && d.behind) || 0,
            upstream: (d && d.upstream) || "",
            dirty: Array.isArray(d && d.changes) ? d.changes.length : 0
          };
        } catch (_e) { /* no git: keep the last state */ }
      }
      const onScmRefresh = () => refreshGit();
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
        window.setTimeout(refreshGit, 1500);
        gitTimer = window.setInterval(refreshGit, GIT_POLL_MS);
        window.addEventListener("mbbide:scm-refresh", onScmRefresh);
      });
      onBeforeUnmount(() => {
        window.clearInterval(timer);
        window.clearInterval(gitTimer);
        window.removeEventListener("mbbide:scm-refresh", onScmRefresh);
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("mochi-insets", onInsets);
        window.removeEventListener("keydown", onKey);
        if (themeObserver) themeObserver.disconnect();
        window.clearTimeout(themeTimer);
      });

      /* ---- notifications bell (right end, like VS Code) ---- */
      const notes = notifications;
      const bellIcon = computed(() => (notes.dnd.value ? "bell-slash" : notes.unread.value ? "bell-dot" : "bell"));
      const bellTitle = computed(() =>
        notes.dnd.value ? "Do Not Disturb" : notes.unread.value ? `${notes.unread.value} New Notifications` : "No Notifications"
      );
      watch(staleBuild, (v) => {
        if (v) notes.notify({ message: "A new Mochi IDE build is available.", detail: v, severity: "info", source: "Mochi IDE", actions: [{ label: "Reload", run: deleteCache }] });
      });

      /* ---- overflow: everything fits -> "fit"; too wide in landscape -> "scroll" with < >;
       * too wide in portrait (or a very narrow bar) -> "list": the secondary items fold into a
       * vertical list opened from the "mbjs.exe ▾" button ---- */
      const barRef = ref(null);
      const trackRef = ref(null);
      const mode = ref("fit");
      const canLeft = ref(false);
      const canRight = ref(false);
      const moreOpen = ref(false);
      const moreStyle = ref({});
      let ro = null;
      let lastWidth = -1;
      let layoutBusy = false;
      function updateArrows() {
        const t = trackRef.value;
        if (!t) return;
        canLeft.value = t.scrollLeft > 2;
        canRight.value = t.scrollLeft + t.clientWidth < t.scrollWidth - 2;
      }
      async function relayout() {
        if (layoutBusy) return;
        layoutBusy = true;
        try {
          mode.value = "fit";
          await nextTick();
          const t = trackRef.value;
          const bar = barRef.value;
          if (!t || !bar) return;
          const overflow = t.scrollWidth > t.clientWidth + 1;
          const portrait = window.innerHeight > window.innerWidth;
          mode.value = !overflow ? "fit" : portrait || bar.clientWidth < 420 ? "list" : "scroll";
          if (mode.value !== "list") moreOpen.value = false;
          await nextTick();
          updateArrows();
        } finally {
          layoutBusy = false;
        }
      }
      function scrollTrack(dir) {
        const t = trackRef.value;
        if (!t) return;
        t.scrollBy({ left: dir * Math.max(80, t.clientWidth * 0.7), behavior: "smooth" });
        window.setTimeout(updateArrows, 350);
      }
      function toggleMore(e) {
        moreOpen.value = !moreOpen.value;
        if (moreOpen.value) {
          const r = (e && e.currentTarget ? e.currentTarget : barRef.value).getBoundingClientRect();
          const barTop = barRef.value ? barRef.value.getBoundingClientRect().top : r.top;
          moreStyle.value = { bottom: `${Math.max(0, window.innerHeight - barTop + 2)}px` };
        }
      }
      function onDocDown(e) {
        if (!moreOpen.value) return;
        const t = e.target;
        if (t && t.closest && (t.closest(".sb-more-list") || t.closest(".status-more"))) return;
        moreOpen.value = false;
      }
      const moreRows = computed(() => {
        const rows = [
          { id: "setup", emoji: "🎀", codicon: "settings", label: "Mochi Setup", value: `${execModeShort(props.setupState.execMode)} (${props.setupState.targetOs})`, run: () => emit("open-modal", "mochiSetup") },
          { id: "engine", emoji: props.engineStatus.available ? "⚡" : "○", codicon: props.engineStatus.available ? "zap" : "circle-slash", label: props.engineStatus.binaryName || "mbjs", value: props.engineStatus.available ? "ready" : "offline", run: () => emit("open-modal", "runOutput") },
          { id: "terminal", emoji: "💻", codicon: "terminal", label: "Terminal", value: `${props.terminalCount} · ${props.terminalOpen ? "shown" : "hidden"}`, run: () => emit("toggle-terminal") }
        ];
        if (props.liveSyncNote) rows.push({ id: "sync", emoji: "🔄", codicon: "sync", label: "Live sync", value: props.liveSyncNote });
        if (staleBuild.value) rows.push({ id: "stale", emoji: "⟳", codicon: "refresh", label: "New build — reload", value: staleBuild.value, run: deleteCache });
        rows.push(
          { id: "cursor", emoji: "📍", codicon: "location", label: "Go to Line/Column", value: `Ln ${props.cursorLine}, Col ${props.cursorCol}` },
          { id: "enc", emoji: "🔤", codicon: "symbol-text", label: "Select Encoding", value: "UTF-8" },
          { id: "lang", emoji: "🗂️", codicon: "code", label: "Select Language Mode", value: props.lang }
        );
        if (androidHost) rows.push({ id: "fs", emoji: isFullscreen.value ? "🗗" : "⛶", codicon: isFullscreen.value ? "screen-normal" : "screen-full", label: isFullscreen.value ? "Exit fullscreen (F11)" : "Fullscreen (F11)", value: "", run: toggleFullscreen });
        rows.push(
          { id: "ver", emoji: "🏷️", codicon: "tag", label: "Version", value: `v${version}` },
          { id: "flush", emoji: "🧹", codicon: "trash", label: "Delete cache", value: "", run: deleteCache }
        );
        return rows;
      });
      function pickRow(r) {
        if (r.run) r.run();
        moreOpen.value = false;
      }
      watch(
        () => [git.value.initialized, git.value.branch, git.value.dirty, git.value.ahead, git.value.behind, staleBuild.value, props.liveSyncNote, props.engineStatus.available, props.setupState.execMode, props.setupState.targetOs, props.terminalCount, props.lang],
        () => relayout()
      );
      const onWinResize = () => relayout();
      onMounted(() => {
        relayout();
        if (typeof ResizeObserver === "function" && barRef.value) {
          ro = new ResizeObserver((entries) => {
            const w = Math.round(entries[0].contentRect.width);
            if (w === lastWidth) return; // height-only changes (our own mode switch) are ignored
            lastWidth = w;
            relayout();
          });
          ro.observe(barRef.value);
        }
        window.addEventListener("orientationchange", onWinResize);
        window.addEventListener("pointerdown", onDocDown, true);
        // the language changed: the labels have a new width
        try { if (window.__MBB_I18N) window.__MBB_I18N.onChange(() => window.setTimeout(relayout, 50)); } catch { /* no i18n */ }
      });
      onBeforeUnmount(() => {
        if (ro) ro.disconnect();
        window.removeEventListener("orientationchange", onWinResize);
        window.removeEventListener("pointerdown", onDocDown, true);
      });

      return {
        execModeShort,
        version, buildId, flushing, steps, staleBuild, deleteCache, androidHost, isFullscreen, toggleFullscreen, git, refreshGit,
        notes, bellIcon, bellTitle,
        barRef, trackRef, mode, canLeft, canRight, updateArrows, scrollTrack, moreOpen, moreStyle, toggleMore, moreRows, pickRow
      };
    },
    template: `
      <footer ref="barRef" class="vscode-statusbar" :class="'sb-mode-' + mode">
        <button v-if="mode === 'scroll'" type="button" class="sb-nav sb-prev" :disabled="!canLeft" title="Scroll Left" aria-label="Scroll Left" @click="scrollTrack(-1)"><span class="ico-emoji" aria-hidden="true">‹</span><i class="ico-code codicon codicon-chevron-left" aria-hidden="true"></i></button>
        <div ref="trackRef" class="status-track" @scroll.passive="updateArrows">
        <div class="status-left">
          <button type="button" class="status-remote" title="Open a Remote Window" aria-label="Open a Remote Window" @click="$emit('open-remote')">
            <span class="ico-emoji" aria-hidden="true">&gt;&lt;</span><i class="ico-code codicon codicon-remote" aria-hidden="true"></i>
          </button>
          <button
            v-if="git.initialized"
            type="button"
            class="status-pill status-git"
            :title="git.branch + (git.dirty ? '*' : '') + ' (Git) — ' + (git.upstream ? 'Synchronize Changes with ' + git.upstream : 'Source Control')"
            @click="$emit('open-scm')"
          >
            <span class="ico-emoji" aria-hidden="true">🌿</span><i class="ico-code codicon codicon-git-branch" aria-hidden="true"></i>
            <span>{{ git.branch }}{{ git.dirty ? '*' : '' }}</span>
            <template v-if="git.upstream">
              <i v-if="!git.ahead && !git.behind" class="ico-code codicon codicon-sync" aria-hidden="true"></i>
              <span v-if="git.behind">{{ git.behind }}↓</span><span v-if="git.ahead">{{ git.ahead }}↑</span>
            </template>
          </button>
          <button type="button" class="status-pill status-problems" title="No Problems" aria-label="No Problems" @click="$emit('open-problems')">
            <span class="ico-emoji" aria-hidden="true">✓</span><i class="ico-code codicon codicon-error" aria-hidden="true"></i><span>0</span>
            <i class="ico-code codicon codicon-warning" aria-hidden="true"></i><span class="status-problems-warn">0</span>
          </button>
          <button type="button" class="status-pill status-setup-pill sb-c" @click="$emit('open-modal', 'mochiSetup')">
            🎀 Mochi Setup: {{ execModeShort(setupState.execMode) }} ({{ setupState.targetOs }})
          </button>
          <button
            type="button"
            class="status-pill engine-pill sb-c"
            :class="{ ready: engineStatus.available }"
            :title="engineStatus.binaryPath"
            @click="$emit('open-modal', 'runOutput')"
          >
            {{ engineStatus.available ? "⚡ " + (engineStatus.binaryName || "mbjs") + " ready" : "○ " + (engineStatus.binaryName || "mbjs") + " offline" }}
          </button>
          <button
            type="button"
            class="status-pill status-terminal-pill sb-c"
            title="Toggle Integrated Terminal (Ctrl+&#96;)"
            @click="$emit('toggle-terminal')"
          >
            💻 Terminal ({{ terminalCount }}){{ terminalOpen ? " ▾" : " ▸" }}
          </button>
          <span
            v-if="liveSyncNote"
            class="status-pill status-livesync-pill sb-c"
            title="Live sync: the Explorer follows on-disk changes (another device, git, an external editor)"
          >🔄 {{ liveSyncNote }}</span>
        </div>
        <div class="status-right">
          <button
            v-if="staleBuild"
            type="button"
            class="status-pill status-stale-pill sb-c"
            :title="'This tab runs build ' + buildId + '; the server has ' + staleBuild"
            @click="deleteCache"
          >⟳ New build — reload</button>
          <span class="sb-c sb-cursor">Ln {{ cursorLine }}, Col {{ cursorCol }}</span>
          <span class="sb-c">UTF-8</span>
          <span class="sb-c">{{ lang }}</span>
          <button
            v-if="androidHost"
            type="button"
            class="status-pill status-fullscreen-pill sb-c"
            :title="isFullscreen ? 'Exit fullscreen (F11)' : 'Fullscreen (F11)'"
            @click="toggleFullscreen"
          >{{ isFullscreen ? "🗗" : "⛶" }}</button>
          <span class="status-version sb-c" :title="'Build ' + buildId">v{{ version }}</span>
          <button type="button" class="status-pill status-flush-pill sb-c" title="Delete cache: rebuild and reload the IDE" @click="deleteCache">🧹 Delete cache</button>
        </div>
        </div>
        <button v-if="mode === 'scroll'" type="button" class="sb-nav sb-next" :disabled="!canRight" title="Scroll Right" aria-label="Scroll Right" @click="scrollTrack(1)"><span class="ico-emoji" aria-hidden="true">›</span><i class="ico-code codicon codicon-chevron-right" aria-hidden="true"></i></button>
        <button
          v-if="mode === 'list'"
          type="button"
          class="status-pill status-more"
          :class="{ open: moreOpen, ready: engineStatus.available }"
          title="More status items"
          aria-label="More status items"
          :aria-expanded="moreOpen ? 'true' : 'false'"
          @click="toggleMore"
        ><span class="ico-emoji" aria-hidden="true">{{ engineStatus.available ? '⚡' : '○' }}</span><i class="ico-code codicon" :class="engineStatus.available ? 'codicon-zap' : 'codicon-circle-slash'" aria-hidden="true"></i><span class="sb-more-label">{{ engineStatus.binaryName || "mbjs" }}</span><span class="ico-emoji" aria-hidden="true">{{ moreOpen ? '▴' : '▾' }}</span><i class="ico-code codicon" :class="moreOpen ? 'codicon-chevron-up' : 'codicon-chevron-down'" aria-hidden="true"></i></button>
        <button
          type="button"
          class="status-pill status-bell"
          :class="{ unread: notes.unread.value && !notes.dnd.value, dnd: notes.dnd.value }"
          :title="bellTitle"
          :aria-label="bellTitle"
          @click="notes.openCenter()"
        ><span class="ico-emoji" aria-hidden="true">{{ notes.dnd.value ? '🔕' : '🔔' }}</span><i class="ico-code codicon" :class="'codicon-' + bellIcon" aria-hidden="true"></i><span v-if="notes.unread.value && !notes.dnd.value" class="sb-bell-dot" aria-hidden="true"></span></button>
        <teleport to="body">
          <div v-if="moreOpen" class="sb-more-list" :style="moreStyle" role="menu" aria-label="Status bar items">
            <button
              v-for="r in moreRows"
              :key="r.id"
              type="button"
              role="menuitem"
              class="sb-more-row"
              :class="{ inert: !r.run }"
              @click="pickRow(r)"
            >
              <span class="sb-more-ico" aria-hidden="true"><span class="ico-emoji">{{ r.emoji }}</span><i class="ico-code codicon" :class="'codicon-' + r.codicon"></i></span>
              <span class="sb-more-name">{{ r.label }}</span>
              <span v-if="r.value" class="sb-more-value">{{ r.value }}</span>
            </button>
          </div>
        </teleport>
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
