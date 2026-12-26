window.__MBB.define("components/modals/SettingsModal", (require, _exports, module) => {
  const {
    FONT_SIZE_OPTIONS,
    MASCOT_MOOD_OPTIONS
  } = require("constants/ideDefaults");
  const BaseModal = require("components/modals/BaseModal");
  const ThemeGallery = require("components/settings/ThemeGallery");
  const ThemeSelect = require("components/common/ThemeSelect");
  const extraKeys = require("services/mobileExtraKeys");
  const { flags: featureFlags, setFlag } = require("services/featureFlags");
  const ideTrace = require("services/ideTrace");
  const { apiClient } = require("services/apiClient");
  const prefBackup = require("services/preferencesBackup");

  const TRACE_LEVELS = [
    { value: "off", label: "🚫 Off" },
    { value: "normal", label: "📝 Normal" },
    { value: "verbose", label: "🔬 Verbose (every movement)" }
  ];
  const { defineComponent, ref, computed, onBeforeUnmount, watch } = window.Vue;

  /* VS Code Settings editor: table of contents + search keywords per section */
  const SETTINGS_TOC = [
    { id: "theme", label: "Color Theme", keys: "color theme studio import export zip vsix json gallery" },
    { id: "transparentBackground", label: "Make to transparent background", keys: "transparent background window tembus latar transparan resize move float floating mengambang wallpaper" },
    { id: "themeMode", label: "Color Theme Mode", keys: "color theme mode auto system dark light follow manual preferred starter pack welcome" },
    { id: "language", label: "Language", keys: "language locale display system auto translate" },
    { id: "panel", label: "Workbench", keys: "workbench panel style layout vscode flat y2k scrapbook" },
    { id: "font", label: "Editor", keys: "editor font size text zoom" },
    { id: "mascot", label: "Mascot", keys: "mascot polaroid expression mood" },
    { id: "keys", label: "Extra Keys", keys: "mobile extra keys esc fn ctrl alt shift arrows keyboard phone tablet" },
    { id: "exthost", label: "Extensions", keys: "extension host developer activate restart" },
    { id: "debug", label: "Debug", keys: "debug trace log gaps ide parameter boot report" },
    { id: "mcp", label: "MCP", keys: "mcp agent claude code token bridge" },
    { id: "backup", label: "Backup & Restore", keys: "settings backup restore export import url snapshot preferences" }
  ];
  /* Keep the compact labels used in the settings controls. */
  const plainLabel = (t) => String(t || "").replace(/^[^\p{L}\p{N}(]+/u, "").trim() || String(t || "");

  const EXTRA_KEYS_OPTIONS = [
    { value: "auto", label: "📱 Auto (phone & tablet)" },
    { value: "always", label: "⌨️ Always shown" },
    { value: "off", label: "🚫 Off" }
  ];
  const PANEL_STYLE_OPTIONS = [
    { value: "auto", label: "Auto (Follow Theme)" },
    { value: "vscode-100", label: "100% VS Code Flat Panels" },
    { value: "y2k-pastel", label: "Y2K Pastel Scrapbook" }
  ];

  module.exports = defineComponent({
    name: "SettingsModal",
    components: { BaseModal, ThemeGallery, ThemeSelect },
    props: {
      open: { type: Boolean, default: false },
      fontSize: { type: String, required: true },
      mascotMood: { type: String, required: true },
      availableThemes: { type: Array, default: () => [] },
      activeTheme: { type: Object, default: null },
      panelStyleOverride: { type: String, default: "auto" },
      extBusy: { type: Boolean, default: false },
      extMessage: { type: String, default: "" },
      extError: { type: String, default: "" },
      initialSection: { type: String, default: "" }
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
      const settingsQuery = ref("");
      const tocActive = ref("theme");
      function showSection(id) {
        const q = settingsQuery.value.trim().toLowerCase();
        if (!q) return true;
        const t = SETTINGS_TOC.find((x) => x.id === id);
        return Boolean(t) && (t.label.toLowerCase() + " " + t.keys).includes(q);
      }
      const visibleSectionCount = computed(() => SETTINGS_TOC.filter((t) => showSection(t.id)).length);
      function scrollToSection(id) {
        tocActive.value = id;
        const el = document.querySelector('.vs-settings-modal [data-setting="' + id + '"]');
        if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      /* Deep link: Preferences: Open Settings (MCP / Backup / …) jumps to a section. */
      watch(
        () => _props.open,
        (open) => {
          if (!open || !_props.initialSection) return;
          const target = _props.initialSection;
          window.setTimeout(() => scrollToSection(target), 60);
        }
      );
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
      const languageSelectOptions = computed(() => [
        { value: "auto", label: "Auto (system language)" },
        ...langPacks.value.map((p) => ({ value: p.id, label: p.nativeName }))
      ]);
      const fontSizeSelectOptions = FONT_SIZE_OPTIONS.map((opt) => ({ value: opt.value, label: plainLabel(opt.label) }));
      const mascotMoodSelectOptions = MASCOT_MOOD_OPTIONS.map((opt) => ({ value: opt.value, label: plainLabel(opt.label) }));
      const extraKeysSelectOptions = EXTRA_KEYS_OPTIONS.map((opt) => ({ value: opt.value, label: plainLabel(opt.label) }));
      const traceLevelSelectOptions = TRACE_LEVELS.map((opt) => ({ value: opt.value, label: plainLabel(opt.label) }));

      /* Color theme mode: Auto follows the system light / dark setting (services/starterPack) */
      const starterPack = require("services/starterPack");
      const themeMode = ref(starterPack.getMode());
      const preferredLight = ref(starterPack.getPreferred().light);
      const preferredDark = ref(starterPack.getPreferred().dark);
      const systemDark = ref(starterPack.systemIsDark());
      const stopSystem = starterPack.onSystemChange((d) => { systemDark.value = d; });
      onBeforeUnmount(stopSystem);
      const lightThemes = computed(() => _props.availableThemes.filter((t) => !starterPack.isDarkTheme(t)));
      const darkThemes = computed(() => _props.availableThemes.filter((t) => starterPack.isDarkTheme(t)));
      function pickThemeMode(mode) {
        themeMode.value = mode === "auto" ? "auto" : "manual";
        starterPack.setMode(themeMode.value);
      }
      function pickPreferred(slot, id) {
        starterPack.setPreferred(slot, id);
        if (slot === "dark") preferredDark.value = id; else preferredLight.value = id;
        if (themeMode.value === "auto") window.dispatchEvent(new CustomEvent("mbbide:theme-mode", { detail: { mode: "auto" } }));
      }
      /* Make to transparent background (services/windowFrame) */
      const windowFrame = require("services/windowFrame");
      const transparentBg = windowFrame.transparent;
      function setTransparentBg(on) { windowFrame.setTransparent(on); }
      function resetWindowGeometry() { windowFrame.resetGeometry(); }
      const canFloat = windowFrame.canFloat;
      const nativeFloating = windowFrame.nativeFloating;
      function setFloating(on) { windowFrame.setFloating(on); }
      function openStarterPack() {
        emit("close");
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("mbbide:open-starter-pack")), 0);
      }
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
          markStatus.value = j && j.ok ? "✓ Marker written to boot.log, ide.log, parameter.log" : "Could not write the marker";
        } catch (err) {
          markStatus.value = `Failed: ${err && err.message ? err.message : err}`;
        }
      }
      /* ---- MCP: agents (Claude Code ...) drive the IDE ---- */
      const mcpInfo = ref(null);
      const mcpShowToken = ref(false);
      const mcpCopied = ref("");
      async function loadMcpInfo() {
        try {
          const res = await fetch("/api/agent/mcp-info");
          const data = await res.json().catch(() => ({}));
          mcpInfo.value = res.ok && data && data.ok !== false
            ? data
            : { ok: false, error: (data && data.error) || `MCP info failed (${res.status})` };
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
          debugReport.value = `Failed: ${err && err.message ? err.message : err}`;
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

      /* ---- Backup / Restore preferences (hybrid: file + URL, version-gated) ---- */
      const backupBusy = ref(false);
      const backupMsg = ref("");
      const backupError = ref("");
      const backupReport = ref(null);
      const includeSecrets = ref(false);
      const backupUrl = ref("");
      const snapshots = ref([]);
      const snapshotsLoaded = ref(false);
      const prefFileRef = ref(null);

      function backupThemeId() {
        return (_props.activeTheme && _props.activeTheme.id) || "";
      }

      function activeThemePayload() {
        const prefs = prefBackup.collect({ includeSecrets: includeSecrets.value });
        return {
          preferences: prefs,
          activeThemeId: backupThemeId(),
          includeWorkspace: true,
          includeTheme: true
        };
      }

      function downloadBundle(bundle) {
        const text = JSON.stringify(bundle, null, 2);
        const blob = new Blob([text], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "mbbide-preferences.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }

      async function exportBackup() {
        backupBusy.value = true;
        backupError.value = "";
        backupMsg.value = "";
        try {
          const res = await apiClient.exportPreferences(activeThemePayload());
          if (res && res.ok && res.bundle) {
            downloadBundle(res.bundle);
            const cats = prefBackup.summarize(res.bundle.preferences);
            backupMsg.value = res.bundle.theme
              ? `Backup ready — ${Object.keys(res.bundle.preferences || {}).length} settings · theme included`
              : `Backup ready — ${Object.keys(res.bundle.preferences || {}).length} settings · no theme`;
            backupReport.value = { mode: "export", categories: cats, ideVersion: res.bundle.ideVersion };
          } else {
            backupError.value = (res && res.error) || "Could not create the backup";
          }
        } catch (err) {
          backupError.value = String(err && err.message ? err.message : err);
        } finally {
          backupBusy.value = false;
        }
      }

      function triggerPrefImport() {
        prefFileRef.value?.click();
      }

      function onPrefFileSelected(event) {
        const file = event.target?.files?.[0];
        if (file) restoreFromFile(file);
        if (event.target) event.target.value = "";
      }

      async function restoreFromFile(file) {
        backupBusy.value = true;
        backupError.value = "";
        backupMsg.value = "";
        backupReport.value = null;
        try {
          const text = await file.text();
          const bundle = JSON.parse(text);
          const res = await apiClient.importPreferences({ bundle });
          handleImportResult(res);
        } catch (err) {
          backupError.value = `Restore failed: ${err && err.message ? err.message : err}`;
        } finally {
          backupBusy.value = false;
        }
      }

      async function restoreFromUrl() {
        const url = backupUrl.value.trim();
        if (!url) {
          backupError.value = "Enter the bundle URL first";
          return;
        }
        backupBusy.value = true;
        backupError.value = "";
        backupMsg.value = "";
        backupReport.value = null;
        try {
          const res = await apiClient.importPreferencesFromUrl(url);
          handleImportResult(res);
        } catch (err) {
          backupError.value = `Restore from URL failed: ${err && err.message ? err.message : err}`;
        } finally {
          backupBusy.value = false;
        }
      }

      /* Apply the server's result: write client prefs, refresh live keys, show the report. */
      function handleImportResult(res) {
        if (!res || !res.ok) {
          backupError.value = (res && res.error) || "Restore failed";
          return;
        }
        const report = prefBackup.apply(res.preferences || {});
        refreshLiveKeys(report);
        backupReport.value = {
          mode: "import",
          gate: res.gate,
          notes: res.notes || [],
          applied: report.applied,
          fallback: report.fallback,
          skipped: report.skipped,
          themeInstalled: res.appliedThemeId || "",
          workspaceMerged: Boolean(res.workspaceApplied)
        };
        const parts = [`${report.applied.length} settings applied`];
        if (report.fallback.length) parts.push(`${report.fallback.length} fell back to defaults`);
        if (report.skipped.length) parts.push(`${report.skipped.length} skipped (other version)`);
        backupMsg.value = `Restore done — ${parts.join(", ")}`;
        loadSnapshots();
      }

      /* Re-apply the settings that can update without a reload (theme, panel, lang, flags). */
      function refreshLiveKeys(report) {
        const applied = new Set(prefBackup.liveKeys(report));
        const raw = (k) => window.localStorage.getItem(k);
        if (applied.has("mbbide_panel_style")) emit("set-panel-style", raw("mbbide_panel_style") || "auto");
        if (applied.has("mbbide_theme_id") && _props.activeTheme) emit("apply-theme", _props.activeTheme);
        if (applied.has("mbbide.lang") && window.__MBB_I18N) {
          const lang = raw("mbbide.lang") || "auto";
          window.__MBB_I18N.setLanguage(lang);
        }
        ["extensionHost", "editorMenuButton", "autoSave"].forEach((f) => {
          if (applied.has(`mbbide.feature.${f}`)) setFlag(f, raw(`mbbide.feature.${f}`) === "1");
        });
        if (applied.has("mbbide.trace") && ideTrace.setLevel) ideTrace.setLevel(raw("mbbide.trace") || "normal");
        if (applied.has("mbbide.extraKeys")) {
          const mode = raw("mbbide.extraKeys");
          if (mode) extraKeys.setMode(mode);
        }
      }

      async function loadSnapshots() {
        try {
          const res = await apiClient.listPreferenceSnapshots();
          snapshots.value = (res && res.snapshots) || [];
          snapshotsLoaded.value = true;
        } catch {
          snapshots.value = [];
          snapshotsLoaded.value = true;
        }
      }

      async function createSnapshot() {
        backupBusy.value = true;
        backupError.value = "";
        try {
          await apiClient.savePreferenceSnapshot({ ...activeThemePayload(), label: "manual" });
          backupMsg.value = "Local snapshot created";
          loadSnapshots();
        } catch (err) {
          backupError.value = String(err && err.message ? err.message : err);
        } finally {
          backupBusy.value = false;
        }
      }

      async function restoreSnapshot(name) {
        backupBusy.value = true;
        backupError.value = "";
        try {
          const res = await apiClient.readPreferenceSnapshot(name);
          if (res && res.ok && res.bundle) {
            const imported = await apiClient.importPreferences({ bundle: res.bundle });
            handleImportResult(imported);
          } else {
            backupError.value = (res && res.error) || "The snapshot cannot be read";
          }
        } catch (err) {
          backupError.value = String(err && err.message ? err.message : err);
        } finally {
          backupBusy.value = false;
        }
      }

      async function removeSnapshot(name) {
        try {
          await apiClient.deletePreferenceSnapshot(name);
          loadSnapshots();
        } catch { /* ignore */ }
      }

      function gateLabel(gate) {
        if (gate === "newer") return "bundle version is NEWER";
        if (gate === "older") return "older bundle version (migrated)";
        if (gate === "unknown") return "unknown version";
        return "version matches";
      }

      loadSnapshots();

      return {
        transparentBg, setTransparentBg, resetWindowGeometry, canFloat, nativeFloating, setFloating,
        themeMode, preferredLight, preferredDark, systemDark, lightThemes, darkThemes, pickThemeMode, pickPreferred, openStarterPack,
        PANEL_STYLE_OPTIONS, languageSelectOptions, fontSizeSelectOptions, mascotMoodSelectOptions, extraKeysSelectOptions, traceLevelSelectOptions,
        SETTINGS_TOC,
        settingsQuery,
        tocActive,
        showSection,
        visibleSectionCount,
        scrollToSection,
        plainLabel,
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
        onZipSelected,
        backupBusy,
        backupMsg,
        backupError,
        backupReport,
        includeSecrets,
        backupUrl,
        snapshots,
        snapshotsLoaded,
        prefFileRef,
        exportBackup,
        triggerPrefImport,
        onPrefFileSelected,
        restoreFromUrl,
        createSnapshot,
        restoreSnapshot,
        removeSnapshot,
        gateLabel
      };
    },
    template: `
      <BaseModal :open="open" title="⚙️ Settings & Theme Studio (.zip)" modal-class="vs-settings-modal" @close="$emit('close')">
        <input
          ref="zipInputRef"
          type="file"
          accept=".zip,.vsix,.json"
          style="display:none"
          @change="onZipSelected"
        />
        <input
          ref="prefFileRef"
          type="file"
          accept=".json,application/json"
          style="display:none"
          @change="onPrefFileSelected"
        />

        <div class="vs-settings-head">
          <label class="vs-settings-search">
            <span class="ico-emoji" aria-hidden="true">🔍</span><i class="ico-code codicon codicon-search" aria-hidden="true"></i>
            <input v-model="settingsQuery" type="text" class="vs-settings-search-input" placeholder="Search settings" aria-label="Search settings" />
          </label>
          <span class="vs-settings-count" v-if="settingsQuery">{{ visibleSectionCount }} found</span>
        </div>
        <nav class="vs-settings-toc" aria-label="Settings table of contents">
          <button
            v-for="t in SETTINGS_TOC"
            v-show="showSection(t.id)"
            :key="t.id"
            type="button"
            class="vs-toc-item"
            :class="{ active: tocActive === t.id }"
            @click="scrollToSection(t.id)"
          >{{ t.label }}</button>
        </nav>

        <div class="setup-section" data-setting="theme" v-show="showSection('theme')">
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

        <div class="setup-section" data-setting="transparentBackground" v-show="showSection('transparentBackground')">
          <span class="setup-label">🪟 Make to transparent background — the window floats over the wallpaper / desktop, and can be moved and resized</span>
          <div class="chip-row choice-row">
            <button type="button" class="choice-chip" :class="{ selected: transparentBg }" @click="setTransparentBg(true)">On</button>
            <button type="button" class="choice-chip" :class="{ selected: !transparentBg }" @click="setTransparentBg(false)">Off</button>
          </div>
          <p class="mbb-debug-note"><span>Drag the title bar to move the window; drag its corners or edges to resize it. Double-click the title bar to maximize.</span></p>
          <div class="chip-row" style="margin-top:6px">
            <button type="button" class="tool-pill" @click="resetWindowGeometry">Reset Window Size and Position</button>
          </div>
          <div v-if="canFloat" class="chip-row" style="margin-top:6px">
            <button v-if="!nativeFloating" type="button" class="tool-pill pill-new" @click="setFloating(true)">🪟 Switch to floating</button>
            <button v-else type="button" class="tool-pill" @click="setFloating(false)">📱 Switch to app window</button>
          </div>
          <p v-if="canFloat" class="mbb-debug-note"><span>Floating shows the IDE over other apps. Android asks for the "Display over other apps" permission the first time.</span></p>
        </div>

        <div class="setup-section" data-setting="themeMode" v-show="showSection('themeMode')">
          <span class="setup-label">🌗 Color Theme Mode — Auto follows the system light / dark setting</span>
          <div class="chip-row choice-row">
            <button type="button" class="choice-chip" :class="{ selected: themeMode === 'auto' }" @click="pickThemeMode('auto')">🌗 Auto (follow system)</button>
            <button type="button" class="choice-chip" :class="{ selected: themeMode === 'manual' }" @click="pickThemeMode('manual')">🎨 Manual</button>
          </div>
          <label class="mbb-theme-mode-field">
            <span>Light theme (system light)</span>
            <ThemeSelect class="vs-setting-select" :model-value="preferredLight" :options="lightThemes" aria-label="Preferred light theme" @update:model-value="pickPreferred('light', $event)" />
          </label>
          <label class="mbb-theme-mode-field">
            <span>Dark theme (system dark)</span>
            <ThemeSelect class="vs-setting-select" :model-value="preferredDark" :options="darkThemes" aria-label="Preferred dark theme" @update:model-value="pickPreferred('dark', $event)" />
          </label>
          <p class="mbb-debug-note"><span>System</span> <b>{{ systemDark ? 'Dark' : 'Light' }}</b><template v-if="themeMode === 'manual'"> · <span>Manual: the theme picked in Theme Studio stays.</span></template></p>
          <div class="chip-row" style="margin-top:6px">
            <button type="button" class="tool-pill pill-new" @click="openStarterPack">🌱 Open Welcome Starter Pack</button>
          </div>
        </div>

        <div class="setup-section" data-setting="language" v-show="showSection('language')">
          <span class="setup-label">Language — follows the system with Auto</span>
          <ThemeSelect class="vs-setting-select" :model-value="langChoice" :options="languageSelectOptions" aria-label="Language" @update:model-value="pickLanguage" />
          <div class="chip-row choice-row">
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

        <div class="setup-section" data-setting="panel" v-show="showSection('panel')">
          <span class="setup-label">Workbench Panel Style (layout look, not the colors)</span>
          <ThemeSelect class="vs-setting-select" :model-value="panelStyleOverride" :options="PANEL_STYLE_OPTIONS" aria-label="Workbench Panel Style" @update:model-value="$emit('set-panel-style', $event)" />
          <div class="chip-row choice-row">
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

        <div class="setup-section" data-setting="font" v-show="showSection('font')">
          <span class="setup-label">Editor Font Size</span>
          <ThemeSelect class="vs-setting-select" :model-value="fontSize" :options="fontSizeSelectOptions" aria-label="Editor Font Size" @update:model-value="$emit('update:fontSize', $event)" />
          <div class="chip-row choice-row">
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

        <div class="setup-section" data-setting="mascot" v-show="showSection('mascot')">
          <span class="setup-label">Polaroid Mascot Expression Style</span>
          <ThemeSelect class="vs-setting-select" :model-value="mascotMood" :options="mascotMoodSelectOptions" aria-label="Mascot Expression Style" @update:model-value="$emit('update:mascotMood', $event)" />
          <div class="chip-row choice-row">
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

        <div class="setup-section" data-setting="keys" v-show="showSection('keys')">
          <span class="setup-label">Mobile Extra Keys (ESC · FN F1–F12 · CTRL · ALT · SHIFT · ⇥ · arrows)</span>
          <ThemeSelect class="vs-setting-select" :model-value="extraKeysMode" :options="extraKeysSelectOptions" aria-label="Mobile Extra Keys" @update:model-value="setExtraKeysMode" />
          <div class="chip-row choice-row">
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

        <div class="setup-section" data-setting="exthost" v-show="showSection('exthost')">
          <span class="setup-label">Extension Host (developer) — EXTENSION HOST tab, ▶ Activate / ↻ Restart on extension pages</span>
          <label class="vs-setting-check">
            <input type="checkbox" :checked="featureFlags.extensionHost" @change="setFlag('extensionHost', $event.target.checked)" />
            <span>Enable the Extension Host (EXTENSION HOST tab, Activate / Restart on extension pages)</span>
          </label>
          <div class="chip-row choice-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: featureFlags.extensionHost }"
              @click="setFlag('extensionHost', true)"
            >✅ On</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: !featureFlags.extensionHost }"
              @click="setFlag('extensionHost', false)"
            >🚫 Off</button>
          </div>
        </div>

        <div class="setup-section" data-setting="debug" v-show="showSection('debug')">
          <span class="setup-label">Debug — gaps.log · ide.log · parameter.log · boot.log (.ide/logs)</span>
          <ThemeSelect class="vs-setting-select" :model-value="traceLevel" :options="traceLevelSelectOptions" aria-label="Debug trace level" @update:model-value="pickTraceLevel" />
          <div class="chip-row choice-row">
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
              <div v-if="featureReport.features.blocked.length" data-i18n-allow>Cannot run (missing tools):</div>
              <ul v-if="featureReport.features.blocked.length">
                <li v-for="f in featureReport.features.blocked" :key="f.feature">
                  <code>{{ f.feature }}</code> needs {{ (f.needs || []).join(", ") }}<small v-if="f.why"> — {{ f.why }}</small>
                </li>
              </ul>
              <div v-if="featureReport.features.failing.length" data-i18n-allow>Failing when used:</div>
              <ul v-if="featureReport.features.failing.length">
                <li v-for="f in featureReport.features.failing.slice(0, 15)" :key="f.feature">
                  <code>{{ f.feature }}</code> ×{{ f.fail }}<small v-if="f.extra && f.extra.error"> — {{ f.extra.error }}</small>
                </li>
              </ul>
              <div v-if="!featureReport.features.blocked.length && !featureReport.features.failing.length" data-i18n-allow>No feature is blocked or failing.</div>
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

        <div class="setup-section" data-setting="mcp" v-show="showSection('mcp')">
          <span class="setup-label">MCP — agen (Claude Code, dll.) mengendalikan IDE ini</span>
          <div class="mbb-debug-row">
            <button type="button" class="tool-pill pill-view" @click="loadMcpInfo">🤖 Tampilkan koneksi MCP</button>
          </div>
          <div v-if="mcpInfo" class="mbb-debug-summary">
            <div v-if="mcpInfo.ok === false">{{ mcpInfo.error }}</div>
            <template v-else>
              <div>Endpoint: <code>{{ mcpInfo.url }}</code> · UI bridge: {{ mcpInfo.uiConnected ? "connected" : "not connected" }}</div>
              <div>Tools: {{ mcpInfo.tools.join(", ") }}</div>
              <div>
                Token: <code>{{ mcpShowToken ? mcpInfo.token : "••••••••" + mcpInfo.token.slice(-4) }}</code>
                <button type="button" class="choice-chip" @click="mcpShowToken = !mcpShowToken">{{ mcpShowToken ? "Hide" : "Show" }}</button>
              </div>
              <div class="mbb-debug-row">
                <button type="button" class="tool-pill pill-go" @click="copyMcp('cli')">📋 {{ mcpCopied === "cli" ? "Copied" : "Copy Claude Code command" }}</button>
                <button type="button" class="tool-pill pill-view" @click="copyMcp('json')">📋 {{ mcpCopied === "json" ? "Copied" : "Copy JSON (.mcp.json)" }}</button>
              </div>
              <p class="mbb-debug-note">Android from a PC: run <code>adb forward tcp:3001 tcp:3001</code> first. The token is a full access key (shell, files): do not share it.</p>
            </template>
          </div>
        </div>

        <div class="setup-section" data-setting="backup" v-show="showSection('backup')">
          <span class="setup-label">💾 Settings Backup &amp; Restore — file or URL (hybrid)</span>
          <p class="mbb-debug-note">
            One bundle with theme, panels, layout, language, features, agents &amp; workspace state. Save it to a file or share it by URL. A bundle from another version is still restored as far as possible (unknown keys are skipped, invalid values fall back to defaults).
          </p>
          <div class="chip-row">
            <button type="button" class="tool-pill pill-new" :disabled="backupBusy" @click="exportBackup">
              ⬇️ Ekspor ke File
            </button>
            <button type="button" class="tool-pill pill-load" :disabled="backupBusy" @click="triggerPrefImport">
              📁 Pulihkan dari File
            </button>
            <button type="button" class="tool-pill pill-view" :disabled="backupBusy" @click="createSnapshot">
              🕓 Snapshot Lokal
            </button>
            <label class="hs-check" style="margin-left:6px">
              <input v-model="includeSecrets" type="checkbox" /> Include agent API keys (secret)
            </label>
          </div>
          <div class="mbb-debug-row" style="margin-top:6px">
            <input v-model="backupUrl" type="text" class="pastel-input" placeholder="https://…/mbbide-preferences.json" />
            <button type="button" class="tool-pill pill-go" :disabled="backupBusy" @click="restoreFromUrl">🌐 Pulihkan dari URL</button>
          </div>
          <p v-if="backupMsg" class="mbb-debug-note">{{ backupMsg }}</p>
          <p v-if="backupError" class="search-error-banner">{{ backupError }}</p>
          <div v-if="backupReport" class="mbb-debug-summary">
            <div v-if="backupReport.mode === 'import'">
              <div>
                <span>Version status:</span> <code>{{ gateLabel(backupReport.gate) }}</code>
                <template v-if="backupReport.themeInstalled"> · theme <code>{{ backupReport.themeInstalled }}</code> installed</template>
                <template v-if="backupReport.workspaceMerged"> · workspace merged</template>
              </div>
              <div v-if="backupReport.fallback && backupReport.fallback.length">
                <span>Fell back to defaults:</span>
                <code v-for="f in backupReport.fallback" :key="f.key">{{ f.key }}</code>
              </div>
              <div v-if="backupReport.skipped && backupReport.skipped.length">
                <span>Skipped (keys of another version):</span>
                <code v-for="s in backupReport.skipped" :key="s">{{ s }}</code>
              </div>
              <ul v-if="backupReport.notes && backupReport.notes.length">
                <li v-for="(n, i) in backupReport.notes" :key="i">{{ n }}</li>
              </ul>
            </div>
            <div v-else>
              <div>
                <span>Categories:</span>
                <code v-for="(count, cat) in backupReport.categories" :key="cat">{{ cat }} × {{ count }}</code>
              </div>
              <div v-if="backupReport.ideVersion">From IDE <code>{{ backupReport.ideVersion }}</code></div>
            </div>
          </div>
          <div v-if="snapshotsLoaded && snapshots.length" class="mbb-debug-summary">
            <div><span>Local snapshots</span> (.ide/preferences/backups, last 20):</div>
            <ul>
              <li v-for="s in snapshots" :key="s.name">
                <button type="button" class="choice-chip" @click="restoreSnapshot(s.name)">♻️ {{ s.name }}</button>
                <small v-if="s.ideVersion"> · IDE {{ s.ideVersion }}</small>
                <button type="button" class="choice-chip" title="Delete" @click="removeSnapshot(s.name)">🗑️</button>
              </li>
            </ul>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill pill-settings" @click="$emit('close')">Done</button>
        </template>
      </BaseModal>
    `
  });
});
