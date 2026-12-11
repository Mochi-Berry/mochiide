window.__MBB.define("components/modals/SettingsModal", (require, _exports, module) => {
  const {
    FONT_SIZE_OPTIONS,
    MASCOT_MOOD_OPTIONS
  } = require("constants/ideDefaults");
  const BaseModal = require("components/modals/BaseModal");
  const ThemeGallery = require("components/settings/ThemeGallery");
  const extraKeys = require("services/mobileExtraKeys");
  const { flags: featureFlags, setFlag } = require("services/featureFlags");
  const ideTrace = require("services/ideTrace");

  const TRACE_LEVELS = [
    { value: "off", label: "🚫 Mati" },
    { value: "normal", label: "📝 Normal" },
    { value: "verbose", label: "🔬 Verbose (semua gerakan)" }
  ];
  const { defineComponent, ref, onBeforeUnmount } = window.Vue;

  const EXTRA_KEYS_OPTIONS = [
    { value: "auto", label: "📱 Auto (HP & tablet)" },
    { value: "always", label: "⌨️ Selalu tampil" },
    { value: "off", label: "🚫 Mati" }
  ];

  module.exports = defineComponent({
    name: "SettingsModal",
    components: { BaseModal, ThemeGallery },
    props: {
      open: { type: Boolean, default: false },
      fontSize: { type: String, required: true },
      mascotMood: { type: String, required: true },
      availableThemes: { type: Array, default: () => [] },
      activeTheme: { type: Object, default: null },
      panelStyleOverride: { type: String, default: "auto" },
      extBusy: { type: Boolean, default: false },
      extMessage: { type: String, default: "" },
      extError: { type: String, default: "" }
    },
    emits: [
      "close",
      "update:fontSize",
      "update:mascotMood",
      "apply-theme",
      "set-panel-style",
      "upload-theme-zip",
      "delete-theme",
      "export-theme-zip",
      "install-theme-ext",
      "search-theme-ext"
    ],
    setup(_props, { emit }) {
      const zipInputRef = ref(null);
      const extraKeysMode = ref(extraKeys.getMode());
      const stopWatchingMode = extraKeys.onModeChange((m) => { extraKeysMode.value = m; });
      onBeforeUnmount(stopWatchingMode);

      function setExtraKeysMode(m) {
        extraKeys.setMode(m);
      }

      /* ---- Language (ide/lang packs; "auto" follows the system language) ---- */
      const i18n = window.__MBB_I18N;
      const langPacks = ref(i18n ? i18n.packs() : []);
      const langChoice = ref(i18n ? i18n.getChoice() : "auto");
      const langCurrent = ref(i18n && i18n.current() ? i18n.current().id : "en");
      const langSystem = i18n ? i18n.systemLanguages()[0] || "" : "";
      const langCoverage = ref(i18n ? i18n.coverage() : []);
      const langMissing = ref(0);
      const offLang = i18n ? i18n.onChange((p) => { langCurrent.value = p ? p.id : "en"; }) : () => {};
      onBeforeUnmount(offLang);
      function pickLanguage(v) {
        if (!i18n) return;
        i18n.setLanguage(v);
        langChoice.value = i18n.getChoice();
        langPacks.value = i18n.packs();
        langCoverage.value = i18n.coverage();
        window.setTimeout(() => { langMissing.value = i18n.missing().length; }, 400);
      }
      if (i18n) window.setTimeout(() => { langMissing.value = i18n.missing().length; }, 400);

      /* ---- Debug (.ide/logs: boot.log, ide.log, parameter.log) ---- */
      const traceLevel = ref(ideTrace.getLevel());
      const traceLevelChanged = ref(false);
      function pickTraceLevel(v) {
        traceLevel.value = ideTrace.setLevel(v);
        traceLevelChanged.value = traceLevel.value !== ideTrace.getLevel();
      }
      const markLabel = ref("");
      const markStatus = ref("");
      async function markLogs() {
        const label = markLabel.value.trim() || "reproduce";
        ideTrace.trace("MARK", { label });
        ideTrace.flush(false);
        try {
          const res = await fetch("/api/debug/mark", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label }) });
          const j = await res.json();
          markStatus.value = j && j.ok ? "✓ Penanda ditulis di boot.log, ide.log, parameter.log" : "Gagal menulis penanda";
        } catch (err) {
          markStatus.value = `Gagal: ${err && err.message ? err.message : err}`;
        }
      }
      /* ---- MCP: agents (Claude Code ...) drive the IDE ---- */
      const mcpInfo = ref(null);
      const mcpShowToken = ref(false);
      const mcpCopied = ref("");
      async function loadMcpInfo() {
        try {
          mcpInfo.value = await (await fetch("/api/agent/mcp-info")).json();
        } catch (err) {
          mcpInfo.value = { ok: false, error: String(err && err.message ? err.message : err) };
        }
      }
      async function copyMcp(kind) {
        if (!mcpInfo.value) return;
        const textToCopy = kind === "json" ? JSON.stringify(mcpInfo.value.json, null, 2) : mcpInfo.value.claudeCode;
        try {
          await navigator.clipboard.writeText(textToCopy);
          mcpCopied.value = kind;
        } catch {
          mcpCopied.value = "fail";
        }
        window.setTimeout(() => { mcpCopied.value = ""; }, 2000);
      }
      const debugSummary = ref(null);
      const debugLoading = ref(false);
      async function loadDebugSummary() {
        debugLoading.value = true;
        ideTrace.flush(false);
        try {
          const res = await fetch("/api/debug/summary");
          debugSummary.value = await res.json();
        } catch (err) {
          debugSummary.value = { ok: false, error: String(err && err.message ? err.message : err) };
        } finally {
          debugLoading.value = false;
        }
      }

      /* ---- log viewer: tail / grep of the four logs (.ide/logs) ---- */
      const LOG_FILES_UI = ["gaps", "ide", "parameter", "boot"];
      const logFile = ref("gaps");
      const logTail = ref(200);
      const logGrep = ref("");
      const logView = ref(null);
      const logBusy = ref(false);
      async function loadLog(file) {
        if (file) logFile.value = file;
        logBusy.value = true;
        try {
          const q = new URLSearchParams({ file: logFile.value, tail: String(logTail.value), grep: logGrep.value });
          const res = await fetch(`/api/debug/logs?${q}`);
          logView.value = await res.json();
        } catch (err) {
          logView.value = { ok: false, error: String(err && err.message ? err.message : err) };
        } finally {
          logBusy.value = false;
        }
      }

      /* ---- human-readable debug report (paste into a bug report) ---- */
      const debugReport = ref("");
      const reportBusy = ref(false);
      async function loadDebugReport() {
        reportBusy.value = true;
        try {
          const res = await fetch("/api/debug/report");
          debugReport.value = await res.text();
        } catch (err) {
          debugReport.value = `Gagal: ${err && err.message ? err.message : err}`;
        } finally {
          reportBusy.value = false;
        }
      }

      /* ---- features that cannot work (missing tools) / are failing ---- */
      const featureReport = ref(null);
      async function loadFeatureReport() {
        try {
          const res = await fetch("/api/debug/features");
          featureReport.value = await res.json();
        } catch (err) {
          featureReport.value = { ok: false, error: String(err && err.message ? err.message : err) };
        }
      }

      function triggerZipImport() {
        zipInputRef.value?.click();
      }

      function onZipSelected(event) {
        const file = event.target?.files?.[0];
        if (file) {
          emit("upload-theme-zip", file);
        }
        if (event.target) event.target.value = "";
      }

      return {
        FONT_SIZE_OPTIONS,
        MASCOT_MOOD_OPTIONS,
        EXTRA_KEYS_OPTIONS,
        extraKeysMode,
        setExtraKeysMode,
        featureFlags,
        langPacks,
        langChoice,
        langCurrent,
        langSystem,
        langCoverage,
        langMissing,
        pickLanguage,
        setFlag,
        TRACE_LEVELS,
        traceLevel,
        traceLevelChanged,
        pickTraceLevel,
        markLabel,
        markStatus,
        markLogs,
        debugSummary,
        debugLoading,
        loadDebugSummary,
        LOG_FILES_UI,
        logFile,
        logTail,
        logGrep,
        logView,
        logBusy,
        loadLog,
        debugReport,
        reportBusy,
        loadDebugReport,
        featureReport,
        loadFeatureReport,
        mcpInfo,
        mcpShowToken,
        mcpCopied,
        loadMcpInfo,
        copyMcp,
        zipInputRef,
        triggerZipImport,
        onZipSelected
      };
    },
    template: `
      <BaseModal :open="open" title="⚙️ Settings & Theme Studio (.zip)" @close="$emit('close')">
        <input
          ref="zipInputRef"
          type="file"
          accept=".zip,.vsix,.json"
          style="display:none"
          @change="onZipSelected"
        />

        <div class="setup-section">
          <span class="setup-label">🎨 Color Theme — Theme Studio <span data-i18n-skip>({{ availableThemes.length }})</span></span>
          <ThemeGallery
            :themes="availableThemes"
            :active-theme="activeTheme"
            :busy="extBusy"
            @apply="$emit('apply-theme', $event)"
            @delete="$emit('delete-theme', $event)"
            @install="$emit('install-theme-ext', $event)"
            @search="$emit('search-theme-ext', $event)"
          />
          <div class="chip-row" style="margin-top:6px">
            <button
              type="button"
              class="tool-pill pill-new"
              :disabled="extBusy"
              @click="triggerZipImport"
            >📦 Import Theme (.zip / .vsix / .json)</button>
            <button
              type="button"
              class="tool-pill pill-load"
              :disabled="extBusy"
              @click="$emit('export-theme-zip', activeTheme?.extId || '')"
            >⬇️ Export Active Theme</button>
          </div>
          <div v-if="extError" class="search-error-banner" style="margin-top:6px">{{ extError }}</div>
          <div v-if="extMessage" class="search-status-banner" style="margin-top:6px">{{ extMessage }}</div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Language — follows the system with Auto</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: langChoice === 'auto' }"
              @click="pickLanguage('auto')"
            >🌐 Auto (system language)</button>
            <button
              v-for="p in langPacks"
              :key="p.id"
              type="button"
              class="choice-chip"
              :class="{ selected: langChoice === p.id }"
              data-i18n-skip
              @click="pickLanguage(p.id)"
            >{{ p.nativeName }}</button>
          </div>
          <p class="mbb-debug-note">
            <span>System language:</span> <code data-i18n-skip>{{ langSystem || "?" }}</code> → <code data-i18n-skip>{{ langCurrent }}</code>
            <template v-for="c in langCoverage" :key="c.id"><template v-if="c.id === langCurrent && c.id !== 'en'"> · <span>Translated:</span> {{ c.translated }}/{{ c.of }}</template></template>
            <template v-if="langMissing && langCurrent !== 'en'"> · <span>Untranslated text on screen:</span> {{ langMissing }} (mochi.lang())</template>
          </p>
        </div>

        <div class="setup-section">
          <span class="setup-label">Workbench Panel Style (layout look, not the colors)</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'auto' }"
              @click="$emit('set-panel-style', 'auto')"
            >✨ Auto (Follow Theme)</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'vscode-100' }"
              @click="$emit('set-panel-style', 'vscode-100')"
            >📐 100% VS Code Flat Panels</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: panelStyleOverride === 'y2k-pastel' }"
              @click="$emit('set-panel-style', 'y2k-pastel')"
            >🍓 Y2K Pastel Scrapbook</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Editor Font Size</span>
          <div class="chip-row">
            <button
              v-for="opt in FONT_SIZE_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: fontSize === opt.value }"
              @click="$emit('update:fontSize', opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Polaroid Mascot Expression Style</span>
          <div class="chip-row">
            <button
              v-for="opt in MASCOT_MOOD_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: mascotMood === opt.value }"
              @click="$emit('update:mascotMood', opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Mobile Extra Keys (ESC · FN F1–F12 · CTRL · ALT · SHIFT · ⇥ · arrows)</span>
          <div class="chip-row">
            <button
              v-for="opt in EXTRA_KEYS_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: extraKeysMode === opt.value }"
              @click="setExtraKeysMode(opt.value)"
            >{{ opt.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Extension Host (developer) — EXTENSION HOST tab, ▶ Activate / ↻ Restart on extension pages</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: featureFlags.extensionHost }"
              @click="setFlag('extensionHost', true)"
            >✅ Aktif</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: !featureFlags.extensionHost }"
              @click="setFlag('extensionHost', false)"
            >🚫 Mati</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">Debug — gaps.log · ide.log · parameter.log · boot.log (.ide/logs)</span>
          <div class="chip-row">
            <button
              v-for="opt in TRACE_LEVELS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: traceLevel === opt.value }"
              @click="pickTraceLevel(opt.value)"
            >{{ opt.label }}</button>
          </div>
          <p v-if="traceLevelChanged" class="mbb-debug-note">Muat ulang IDE agar level baru berlaku.</p>
          <div class="mbb-debug-row">
            <input v-model="markLabel" type="text" class="pastel-input" placeholder="Nama penanda, mis. 'drag select editor'" @keydown.enter="markLogs" />
            <button type="button" class="tool-pill pill-go" @click="markLogs">📍 Tandai log</button>
            <button type="button" class="tool-pill pill-view" :disabled="debugLoading" @click="loadDebugSummary">{{ debugLoading ? '⏳' : '🧭' }} Ringkasan GAP</button>
            <button type="button" class="tool-pill pill-view" @click="loadFeatureReport">🚧 Fitur kurang</button>
            <button type="button" class="tool-pill pill-view" :disabled="reportBusy" @click="loadDebugReport">{{ reportBusy ? '⏳' : '🧾' }} Laporan</button>
          </div>
          <p v-if="markStatus" class="mbb-debug-note">{{ markStatus }}</p>
          <div v-if="debugSummary" class="mbb-debug-summary">
            <div v-if="debugSummary.ok === false">{{ debugSummary.error }}</div>
            <template v-else>
              <div>
                API: {{ debugSummary.api.total }} panggilan · {{ debugSummary.api.failed }} gagal · {{ debugSummary.api.errors }} error · {{ debugSummary.api.slow }} lambat
                <span v-if="debugSummary.api.inflight.length"> · {{ debugSummary.api.inflight.length }} masih berjalan</span>
              </div>
              <div v-if="debugSummary.runId">Run <code>{{ debugSummary.runId }}</code> · uptime {{ Math.round(debugSummary.uptimeMs / 1000) }}s · journal dipulihkan: {{ debugSummary.journalRestored }} baris</div>
              <div v-if="debugSummary.tools && debugSummary.tools.missing.length">Tool hilang: <code>{{ debugSummary.tools.missing.join(", ") }}</code></div>
              <div v-if="Object.keys(debugSummary.gapsByKind).length">
                GAP: <span v-for="(n, k) in debugSummary.gapsByKind" :key="k" class="ext-chip">{{ k }} × {{ n }}</span>
              </div>
              <div v-else>Belum ada GAP tercatat sejak server menyala.</div>
              <ul v-if="debugSummary.gaps.length">
                <li v-for="g in debugSummary.gaps.slice(0, 25)" :key="g.kind + g.detail">
                  <code>{{ g.kind }}</code> {{ g.detail }} <small>×{{ g.count }}</small>
                </li>
              </ul>
              <div v-if="debugSummary.recentFailures.length">Gagal terakhir:</div>
              <ul v-if="debugSummary.recentFailures.length">
                <li v-for="r in debugSummary.recentFailures.slice(0, 8)" :key="r.id">
                  <code>{{ r.req }}</code> {{ r.status }} — {{ r.error }}
                </li>
              </ul>
            </template>
          </div>
          <div v-if="featureReport" class="mbb-debug-summary">
            <div v-if="featureReport.ok === false">{{ featureReport.error }}</div>
            <template v-else>
              <div v-if="featureReport.features.blocked.length">Tidak bisa jalan (tool kurang):</div>
              <ul v-if="featureReport.features.blocked.length">
                <li v-for="f in featureReport.features.blocked" :key="f.feature">
                  <code>{{ f.feature }}</code> butuh {{ (f.needs || []).join(", ") }}<small v-if="f.why"> — {{ f.why }}</small>
                </li>
              </ul>
              <div v-if="featureReport.features.failing.length">Gagal saat dipakai:</div>
              <ul v-if="featureReport.features.failing.length">
                <li v-for="f in featureReport.features.failing.slice(0, 15)" :key="f.feature">
                  <code>{{ f.feature }}</code> ×{{ f.fail }}<small v-if="f.extra && f.extra.error"> — {{ f.extra.error }}</small>
                </li>
              </ul>
              <div v-if="!featureReport.features.blocked.length && !featureReport.features.failing.length">Tidak ada fitur yang terblokir atau gagal.</div>
            </template>
          </div>
          <div class="mbb-debug-row">
            <button
              v-for="f in LOG_FILES_UI"
              :key="f"
              type="button"
              class="choice-chip"
              :class="{ selected: logFile === f }"
              @click="loadLog(f)"
            >📄 {{ f }}.log</button>
          </div>
          <div class="mbb-debug-row">
            <input v-model="logGrep" type="text" class="pastel-input" placeholder="grep, mis. GAP|FAIL|ERROR" @keydown.enter="loadLog()" />
            <button type="button" class="tool-pill pill-view" :disabled="logBusy" @click="loadLog()">{{ logBusy ? '⏳' : '🔍' }} Ambil log</button>
          </div>
          <div v-if="logView" class="mbb-debug-summary">
            <div v-if="logView.ok === false">{{ logView.error }}</div>
            <template v-else>
              <div>{{ logView.file }} — {{ logView.totalLines }} baris</div>
              <pre class="mbb-debug-log">{{ logView.lines.join("\\n") }}</pre>
            </template>
          </div>
          <div v-if="debugReport">
            <pre class="mbb-debug-log">{{ debugReport }}</pre>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">MCP — agen (Claude Code, dll.) mengendalikan IDE ini</span>
          <div class="mbb-debug-row">
            <button type="button" class="tool-pill pill-view" @click="loadMcpInfo">🤖 Tampilkan koneksi MCP</button>
          </div>
          <div v-if="mcpInfo" class="mbb-debug-summary">
            <div v-if="mcpInfo.ok === false">{{ mcpInfo.error }}</div>
            <template v-else>
              <div>Endpoint: <code>{{ mcpInfo.url }}</code> · UI bridge: {{ mcpInfo.uiConnected ? "terhubung" : "belum" }}</div>
              <div>Tools: {{ mcpInfo.tools.join(", ") }}</div>
              <div>
                Token: <code>{{ mcpShowToken ? mcpInfo.token : "••••••••" + mcpInfo.token.slice(-4) }}</code>
                <button type="button" class="choice-chip" @click="mcpShowToken = !mcpShowToken">{{ mcpShowToken ? "Sembunyikan" : "Lihat" }}</button>
              </div>
              <div class="mbb-debug-row">
                <button type="button" class="tool-pill pill-go" @click="copyMcp('cli')">📋 {{ mcpCopied === "cli" ? "Tersalin" : "Salin perintah Claude Code" }}</button>
                <button type="button" class="tool-pill pill-view" @click="copyMcp('json')">📋 {{ mcpCopied === "json" ? "Tersalin" : "Salin JSON (.mcp.json)" }}</button>
              </div>
              <p class="mbb-debug-note">Android dari PC: jalankan <code>adb forward tcp:3001 tcp:3001</code> dulu. Token adalah kunci akses penuh (shell, file): jangan dibagikan.</p>
            </template>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-settings" @click="$emit('close')">Done</button>
        </template>
      </BaseModal>
    `
  });
});
