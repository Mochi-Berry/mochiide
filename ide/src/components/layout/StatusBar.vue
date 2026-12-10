<template>
  <footer class="vscode-statusbar">
    <div class="status-left">
      <button
        type="button"
        class="status-pill"
        @click="$emit('open-modal', 'mochiSetup')"
      >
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
        v-if="git?.isRepo?.value"
        type="button"
        class="status-pill git-pill"
        :title="`Git branch ${git.branch.value}${git.upstream.value ? ' · upstream ' + git.upstream.value : ''}`"
        @click="$emit('open-remote')"
      >
        ⎇ {{ git.branch.value || "detached" }}
        <template v-if="git.ahead.value || git.behind.value">
          <span v-if="git.ahead.value" class="sync-ahead">↑{{ git.ahead.value }}</span>
          <span v-if="git.behind.value" class="sync-behind">↓{{ git.behind.value }}</span>
        </template>
      </button>
      <span class="status-ok">✓ 0 Errors · 0 Warnings</span>
    </div>
    <div class="status-right">
      <button
        v-if="staleBuild"
        type="button"
        class="status-pill stale-pill"
        :title="`This tab runs ${MOCHI_IDE_VERSION}; the server has ${staleBuild}`"
        @click="deleteCache"
      >
        ⟳ New build — reload
      </button>
      <span>Ln {{ cursorLine }}, Col {{ cursorCol }}</span>
      <span>UTF-8</span>
      <span>{{ lang }}</span>
      <span class="status-version" :title="'Mochi IDE ' + MOCHI_IDE_VERSION">Mochi IDE v{{ MOCHI_IDE_VERSION }}</span>
      <button
        type="button"
        class="status-pill flush-pill"
        title="Delete cache: flush the build and reload the IDE"
        @click="deleteCache"
      >
        🧹 Delete cache
      </button>
    </div>
    <teleport to="body">
      <div v-if="flushing" class="mbb-flush-overlay" role="alertdialog" aria-live="assertive">
        <div class="mbb-flush-card">
          <div class="mbb-flush-title"><span class="mbb-flush-spinner"></span> Flushing build…</div>
          <div class="mbb-flush-sub">Mochi IDE v{{ MOCHI_IDE_VERSION }}</div>
          <ul class="mbb-flush-steps">
            <li v-for="s in steps" :key="s.label" :class="'is-' + s.state">
              <span class="mbb-flush-mark">{{ mark(s.state) }}</span>
              <span>{{ s.label }}</span>
              <small v-if="s.detail">{{ s.detail }}</small>
            </li>
          </ul>
        </div>
      </div>
    </teleport>
  </footer>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";
import { MOCHI_IDE_VERSION } from "../../version";

defineProps({
  setupState: {
    type: Object,
    required: true
  },
  engineStatus: {
    type: Object,
    required: true
  },
  cursorLine: {
    type: Number,
    default: 1
  },
  cursorCol: {
    type: Number,
    default: 1
  },
  lang: {
    type: String,
    default: "MBJS"
  },
  git: {
    type: Object,
    default: null
  }
});

defineEmits(["open-modal", "open-remote"]);

const VERSION_POLL_MS = 60000;
const flushing = ref(false);
const steps = ref([]);
const staleBuild = ref("");

function mark(state) {
  if (state === "done") return "✓";
  if (state === "fail") return "✗";
  if (state === "skip") return "–";
  return "…";
}

function onStep(s) {
  const i = steps.value.findIndex((x) => x.label === s.label);
  if (i >= 0) steps.value.splice(i, 1, s);
  else steps.value.push(s);
}

/*
 * Delete cache / flush build.
 * 1. server: flush endpoint (in-memory frontend cache on 8080 / 8090 / 9000, static dist on :3001)
 * 2. browser: Cache Storage + service workers (never localStorage/sessionStorage: those hold the
 *    user's chats, layout and terminal sessions)
 * 3. reload onto the fresh build with a cache-busting query.
 */
async function flushBuild() {
  const step = (label, state = "run", detail = "") => onStep({ label, state, detail });

  step("Flushing server build");
  try {
    const res = await fetch("/api/cache/flush", { method: "POST", cache: "no-store" });
    if (res.ok) {
      const r = await res.json();
      step(
        "Flushing server build",
        "done",
        `${r.mode || "ok"} · v${r.version || MOCHI_IDE_VERSION}${
          r.buildId ? ` · ${r.previousBuildId} → ${r.buildId} · ${r.buildMs} ms` : ""
        }`
      );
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

function deleteCache() {
  if (flushing.value) return;
  flushing.value = true; // the overlay shows immediately, before any request
  steps.value = [];
  flushBuild();
}

async function checkVersion() {
  if (document.hidden || flushing.value) return;
  try {
    const res = await fetch("/api/version", { cache: "no-store" });
    if (!res.ok) return;
    const v = await res.json();
    staleBuild.value = v.version && v.version !== MOCHI_IDE_VERSION ? v.version : "";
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
  window.setTimeout(checkVersion, 4000);
});

onBeforeUnmount(() => {
  window.clearInterval(timer);
  document.removeEventListener("visibilitychange", onVisible);
});
</script>

<style scoped>
.vscode-statusbar {
  background: linear-gradient(
    90deg,
    var(--pink-200) 0%,
    var(--lavender-200) 50%,
    var(--blue-200) 100%
  );
  border-top: var(--border-soft);
  padding: 3px 12px;
  font-size: 11px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
  user-select: none;
  white-space: nowrap;
  overflow: hidden;
}

.status-left,
.status-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.status-pill {
  background: rgba(255, 255, 255, 0.78);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 800;
  color: var(--ink);
  cursor: pointer;
}

.engine-pill.ready {
  background: var(--mint-100);
}

.git-pill {
  background: var(--lavender-100);
  font-family: var(--font-mono);
}

.stale-pill {
  background: #fde68a;
}

.flush-pill {
  background: var(--mint-100);
}

.status-version {
  font-family: var(--font-mono);
  opacity: 0.85;
}

.sync-ahead {
  color: #15803d;
}

.sync-behind {
  color: #b45309;
}

.mbb-flush-overlay {
  position: fixed;
  inset: 0;
  z-index: 100000;
  display: grid;
  place-items: center;
  background: rgba(40, 20, 50, 0.38);
  backdrop-filter: blur(3px);
}

.mbb-flush-card {
  min-width: 300px;
  max-width: min(92vw, 420px);
  padding: 18px 20px;
  background: #fff8fb;
  color: #3a2440;
  border: 2.5px solid #3a2440;
  border-radius: 18px;
  box-shadow: 6px 6px 0 #3a2440;
  font-family: inherit;
}

.mbb-flush-title {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 800;
  font-size: 16px;
}

.mbb-flush-sub {
  margin: 2px 0 12px 28px;
  font-size: 12px;
  opacity: 0.7;
}

.mbb-flush-spinner {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 3px solid #f3b6cf;
  border-top-color: #3a2440;
  animation: mbb-spin 0.7s linear infinite;
}

@keyframes mbb-spin {
  to {
    transform: rotate(360deg);
  }
}

.mbb-flush-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
  font-size: 13px;
}

.mbb-flush-steps li {
  display: grid;
  grid-template-columns: 18px 1fr;
  column-gap: 8px;
}

.mbb-flush-steps li small {
  grid-column: 2;
  opacity: 0.65;
  font-size: 11px;
}

.mbb-flush-steps li.is-done .mbb-flush-mark {
  color: #1f8a4c;
}

.mbb-flush-steps li.is-fail .mbb-flush-mark {
  color: #c0392b;
}

@media (max-width: 640px) {
  .status-ok {
    display: none;
  }
}
</style>
