window.__MBB.define("components/terminal/PanelViews", (require, _exports, module) => {
  const { apiClient } = require("services/apiClient");
  const { computed, defineComponent, nextTick, onBeforeUnmount, ref, watch } = window.Vue;
  const ThemeSelect = require("components/common/ThemeSelect");

  /* The bottom panel's other views, VS Code style (the TERMINAL view stays in TerminalPanel):
   *  PROBLEMS · MOCHI (read-only runner console: every mbjs run's stdout/stderr, like Node's console)
   *  · IDE (read-only IDE trace: ide / api & terminal / gaps / boot logs — agent, MCP, mochicode)
   *  · DEBUG CONSOLE (evaluate with mbjs) · PORTS · QUERY RESULTS · COMMENTS */
  const IDE_CHANNELS = [
    { id: "ide", label: "IDE (UI trace · agent · MCP)" },
    { id: "parameter", label: "API & Terminal (mochicode · shell)" },
    { id: "gaps", label: "Gaps & Errors" },
    { id: "boot", label: "Boot" }
  ];
  const stamp = () => {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  };

  module.exports = defineComponent({
    name: "PanelViews",
    components: { ThemeSelect },
    props: {
      view: { type: String, required: true },
      lastRunResult: { type: Object, default: null },
      setupState: { type: Object, default: () => ({}) }
    },
    emits: ["count"],
    setup(props) {
      /* ---- MOCHI: runner console, appended on every run; read-only ---- */
      const mochiLines = ref([]);
      watch(
        () => props.lastRunResult,
        (r) => {
          if (!r) return;
          const head = `[${stamp()}] ${r.ok === false ? "✗" : "▶"} mbjs run${r.filePath ? " " + r.filePath : ""}${r.durationMs != null ? " · " + r.durationMs + " ms" : ""}${r.exitCode != null ? " · exit " + r.exitCode : ""}`;
          const out = typeof r.output === "string" ? r.output : r.output != null ? JSON.stringify(r.output, null, 2) : String(r.stdout || "");
          const add = [{ t: "head", s: head }];
          for (const line of String(out || "").replace(/\s+$/, "").split("\n")) if (line !== "" || out) add.push({ t: "out", s: line });
          const err = r.stderr || r.error || "";
          for (const line of String(err).replace(/\s+$/, "").split("\n")) if (line) add.push({ t: "err", s: line });
          mochiLines.value = mochiLines.value.concat(add).slice(-4000);
          scrollEnd("mochi");
        },
        { immediate: true }
      );
      const mochiFilter = ref("");
      const mochiShown = computed(() => {
        const q = mochiFilter.value.trim().toLowerCase();
        return q ? mochiLines.value.filter((l) => l.s.toLowerCase().includes(q)) : mochiLines.value;
      });

      /* ---- IDE: server trace logs (read-only), refreshed while visible ---- */
      const ideChannel = ref(localStorage.getItem("mbbide_panel_ide_channel") || "ide");
      const ideFilter = ref("");
      const ideLines = ref([]);
      const ideError = ref("");
      let ideTimer = 0;
      async function loadIde() {
        try {
          const q = new URLSearchParams({ file: ideChannel.value, tail: "400", grep: ideFilter.value.trim() });
          const res = await fetch(`/api/debug/logs?${q}`, { cache: "no-store" });
          const data = await res.json();
          if (data && data.ok === false) { ideError.value = data.error || "log unavailable"; return; }
          ideError.value = "";
          const atEnd = isAtEnd("ide");
          ideLines.value = Array.isArray(data.lines) ? data.lines : [];
          if (atEnd) scrollEnd("ide");
        } catch (err) {
          ideError.value = String(err && err.message ? err.message : err);
        }
      }
      watch(ideChannel, (c) => { localStorage.setItem("mbbide_panel_ide_channel", c); ideLines.value = []; loadIde(); scrollEnd("ide"); });
      let filterTimer = 0;
      watch(ideFilter, () => { clearTimeout(filterTimer); filterTimer = setTimeout(loadIde, 250); });

      /* ---- DEBUG CONSOLE: evaluate with mbjs (each line runs as a small script) ---- */
      const dbgLines = ref([]);
      const dbgInput = ref("");
      const dbgBusy = ref(false);
      const dbgHistory = [];
      let dbgHistIdx = -1;
      async function evaluate() {
        const src = dbgInput.value.trim();
        if (!src || dbgBusy.value) return;
        dbgHistory.push(src);
        dbgHistIdx = dbgHistory.length;
        dbgInput.value = "";
        dbgLines.value.push({ t: "in", s: src });
        const looksLikeStatement = /;|\b(const|let|var|function|class|if|for|while|import|console\.)\b/.test(src);
        const code = looksLikeStatement
          ? src
          : `const __v = (${src});\nconsole.log(typeof __v === "string" ? JSON.stringify(__v) : typeof __v === "object" && __v !== null ? JSON.stringify(__v, null, 2) : String(__v));`;
        dbgBusy.value = true;
        try {
          const r = await apiClient.runMochiCode({ code, mode: props.setupState.execMode, target: props.setupState.targetOs });
          const raw = typeof r.output === "string" ? r.output : r.output != null ? JSON.stringify(r.output) : String(r.stdout || "");
          // mbjs prints the Temporal polyfill notice on every run: not part of the answer
          const out = raw.split("\n").filter((l) => !/polyfill should only be used|To polyfill Temporal/.test(l)).join("\n");
          for (const line of String(out).replace(/\s+$/, "").split("\n")) if (line) dbgLines.value.push({ t: "out", s: line });
          const err = r.stderr || r.error || "";
          for (const line of String(err).replace(/\s+$/, "").split("\n")) if (line) dbgLines.value.push({ t: "err", s: line });
          if (!out && !err) dbgLines.value.push({ t: "out", s: "undefined" });
        } catch (err) {
          dbgLines.value.push({ t: "err", s: String(err && err.message ? err.message : err) });
        } finally {
          dbgBusy.value = false;
          scrollEnd("debug");
        }
      }
      function dbgRecall(delta) {
        if (!dbgHistory.length) return;
        dbgHistIdx = Math.max(0, Math.min(dbgHistory.length, dbgHistIdx + delta));
        dbgInput.value = dbgHistory[dbgHistIdx] || "";
      }

      /* ---- PORTS: the IDE server and the hotspot device ports ---- */
      const ports = ref([]);
      async function loadPorts() {
        const rows = [];
        const here = window.location;
        rows.push({ port: here.port || (here.protocol === "https:" ? "443" : "80"), address: `${here.hostname}:${here.port}`, url: here.origin, process: "MochiBerry IDE server (mbjs)", origin: "Auto Forwarded" });
        try {
          const h = await apiClient.getHotspotStatus();
          if (h && h.enabled) {
            const urls = Array.isArray(h.urls) ? h.urls : [];
            for (const u of urls) {
              const url = typeof u === "string" ? u : u.url || "";
              const m = /:(\d+)/.exec(url.replace(/^\w+:\/\//, ""));
              rows.push({ port: m ? m[1] : String(h.basePort || ""), address: url.replace(/^\w+:\/\//, ""), url, process: (u && u.label) || "Hotspot device port", origin: "Hotspot" });
            }
          }
        } catch (_e) { /* hotspot off */ }
        ports.value = rows;
      }

      /* ---- visibility: refresh what the shown view needs ---- */
      function onView(v) {
        clearInterval(ideTimer);
        if (v === "ide") { loadIde(); ideTimer = setInterval(() => { if (!document.hidden) loadIde(); }, 3000); scrollEnd("ide"); }
        if (v === "ports") loadPorts();
        if (v === "mochi") scrollEnd("mochi");
      }
      watch(() => props.view, onView, { immediate: true });
      onBeforeUnmount(() => { clearInterval(ideTimer); clearTimeout(filterTimer); });

      /* ---- scrolling ---- */
      const scrollers = { mochi: ref(null), ide: ref(null), debug: ref(null) };
      function isAtEnd(name) {
        const el = scrollers[name].value;
        return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }
      function scrollEnd(name) {
        nextTick(() => { const el = scrollers[name].value; if (el) el.scrollTop = el.scrollHeight; });
      }
      async function copyLines(lines) {
        try { await navigator.clipboard.writeText(lines.map((l) => (typeof l === "string" ? l : l.s)).join("\n")); } catch (_e) { /* clipboard blocked */ }
      }
      const problemsFilter = ref("");

      return {
        IDE_CHANNELS, mochiShown, mochiFilter, mochiLines, ideChannel, ideFilter, ideLines, ideError, loadIde,
        dbgLines, dbgInput, dbgBusy, evaluate, dbgRecall, ports, loadPorts, copyLines, problemsFilter,
        mochiRef: scrollers.mochi, ideRef: scrollers.ide, debugRef: scrollers.debug
      };
    },
    template: `
      <div class="panel-view" :class="'panel-view-' + view" data-i18n-allow>
        <template v-if="view === 'problems'">
          <div class="panel-view-toolbar">
            <input v-model="problemsFilter" class="panel-filter" type="text" placeholder="Filter (e.g. text, **/*.ts, !**/node_modules/**)" aria-label="Filter problems" />
          </div>
          <div class="panel-empty">No problems have been detected in the workspace.</div>
        </template>

        <template v-else-if="view === 'mochi'">
          <div class="panel-view-toolbar">
            <span class="panel-channel-label">mbjs runner · std console (read-only)</span>
            <input v-model="mochiFilter" class="panel-filter" type="text" placeholder="Filter" aria-label="Filter Mochi output" />
            <button type="button" class="vs-action" title="Copy All" aria-label="Copy All" @click="copyLines(mochiShown)"><span class="ico-emoji" aria-hidden="true">📋</span><i class="ico-code codicon codicon-copy" aria-hidden="true"></i></button>
            <button type="button" class="vs-action" title="Clear Output" aria-label="Clear Output" @click="mochiLines = []"><span class="ico-emoji" aria-hidden="true">🧹</span><i class="ico-code codicon codicon-clear-all" aria-hidden="true"></i></button>
          </div>
          <div ref="mochiRef" class="panel-log" role="log" aria-readonly="true" tabindex="0" data-i18n-skip>
            <div v-if="!mochiShown.length" class="panel-empty" data-i18n-allow>No runs yet. Run a file (▶ Run / F5) and its console output appears here.</div>
            <div v-for="(l, i) in mochiShown" :key="i" class="panel-log-line" :class="'pl-' + l.t">{{ l.s }}</div>
          </div>
        </template>

        <template v-else-if="view === 'ide'">
          <div class="panel-view-toolbar">
            <ThemeSelect v-model="ideChannel" :options="IDE_CHANNELS" class="panel-select" aria-label="IDE log channel" />
            <input v-model="ideFilter" class="panel-filter" type="text" placeholder="Filter (grep, e.g. GAP|FAIL|mcp)" aria-label="Filter IDE log" />
            <button type="button" class="vs-action" title="Refresh" aria-label="Refresh" @click="loadIde"><span class="ico-emoji" aria-hidden="true">🔄</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
            <button type="button" class="vs-action" title="Copy All" aria-label="Copy All" @click="copyLines(ideLines)"><span class="ico-emoji" aria-hidden="true">📋</span><i class="ico-code codicon codicon-copy" aria-hidden="true"></i></button>
          </div>
          <div ref="ideRef" class="panel-log" role="log" aria-readonly="true" tabindex="0" data-i18n-skip>
            <div v-if="ideError" class="panel-empty" data-i18n-allow>{{ ideError }}</div>
            <div v-else-if="!ideLines.length" class="panel-empty" data-i18n-allow>No log lines (yet).</div>
            <div v-for="(l, i) in ideLines" :key="i" class="panel-log-line" :class="{ 'pl-err': /GAP|FAIL|ERROR|js-error/.test(l) }">{{ l }}</div>
          </div>
        </template>

        <template v-else-if="view === 'debug'">
          <div ref="debugRef" class="panel-log panel-debug-log" role="log" tabindex="0" data-i18n-skip>
            <div v-if="!dbgLines.length" class="panel-empty" data-i18n-allow><span>Evaluate an expression with mbjs.</span> <code>1 + 2</code> · <code>[1,2,3].map(x =&gt; x * 2)</code></div>
            <div v-for="(l, i) in dbgLines" :key="i" class="panel-log-line" :class="'pl-' + l.t">
              <span v-if="l.t === 'in'" class="pl-prompt" aria-hidden="true">›</span>{{ l.s }}
            </div>
          </div>
          <form class="panel-debug-input" @submit.prevent="evaluate">
            <span class="pl-prompt" aria-hidden="true"><span class="ico-emoji">›</span><i class="ico-code codicon codicon-chevron-right"></i></span>
            <input
              v-model="dbgInput"
              type="text"
              class="panel-debug-field"
              :placeholder="dbgBusy ? 'Evaluating…' : 'Evaluate expression (mbjs)'"
              :disabled="dbgBusy"
              spellcheck="false"
              autocomplete="off"
              aria-label="Debug console input"
              @keydown.up.prevent="dbgRecall(-1)"
              @keydown.down.prevent="dbgRecall(1)"
            />
          </form>
        </template>

        <template v-else-if="view === 'ports'">
          <div class="panel-view-toolbar">
            <span class="panel-channel-label">{{ ports.length }} port(s)</span>
            <button type="button" class="vs-action" title="Refresh" aria-label="Refresh" @click="loadPorts"><span class="ico-emoji" aria-hidden="true">🔄</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
          </div>
          <table class="panel-ports">
            <thead><tr><th>Port</th><th>Forwarded Address</th><th>Running Process</th><th>Origin</th></tr></thead>
            <tbody>
              <tr v-for="p in ports" :key="p.address">
                <td><span class="ico-emoji" aria-hidden="true">🟢</span><i class="ico-code codicon codicon-radio-tower" aria-hidden="true"></i> {{ p.port }}</td>
                <td><a :href="p.url" target="_blank" rel="noopener">{{ p.address }}</a></td>
                <td>{{ p.process }}</td>
                <td>{{ p.origin }}</td>
              </tr>
            </tbody>
          </table>
        </template>

        <template v-else-if="view === 'query'">
          <div class="panel-empty">No query results. Results from database / SQL extensions appear here.</div>
        </template>

        <template v-else-if="view === 'comments'">
          <div class="panel-empty">No comments have been added to this workspace yet.</div>
        </template>
      </div>
    `
  });
});
