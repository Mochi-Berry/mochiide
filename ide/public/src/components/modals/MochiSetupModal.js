window.__MBB.define("components/modals/MochiSetupModal", (require, _exports, module) => {
  const {
    EXEC_MODE_OPTIONS,
    MOCHI_PACKAGES,
    TARGET_OS_OPTIONS
  } = require("constants/ideDefaults");
  const BaseModal = require("components/modals/BaseModal");
  const { apiClient } = require("services/apiClient");
  const { computed, defineComponent, reactive, ref, watch } = window.Vue;

  /*
   * Mochi Setup: real, not a mock-up.
   *  - reads the project's berry.json and what the engine really has (mbjs, mbjsc, installed modules)
   *  - "Save" writes berry.json into the project folder (other fields are kept)
   *  - "Build scripts" also writes scripts/build.sh + scripts/build.cmd with the same commands
   *  - "Save & Run" runs the project the way the chosen mode says, and shows each step's output
   */
  module.exports = defineComponent({
    name: "MochiSetupModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      setupState: { type: Object, required: true },
      // @apply from the parent arrives as this prop, so the modal can wait for the save
      onApply: { type: Function, default: null }
    },
    emits: ["close", "apply"],
    setup(props, { emit }) {
      const draft = reactive({
        execMode: props.setupState.execMode,
        targetOs: props.setupState.targetOs,
        packages: [...props.setupState.packages],
        writeScripts: localStorage.getItem("mbbide_setup_scripts") === "1"
      });
      const info = ref(null);
      const infoError = ref("");
      const busy = ref("");
      const result = ref(null);
      const savedNote = ref("");

      async function loadInfo() {
        infoError.value = "";
        try {
          info.value = await apiClient.getMochiSetupInfo();
          const b = info.value && info.value.berry;
          if (b) {
            if (b.mode && EXEC_MODE_OPTIONS.some((o) => o.value === b.mode)) draft.execMode = b.mode;
            if (b.target && TARGET_OS_OPTIONS.some((o) => o.value === b.target)) draft.targetOs = b.target;
            if (Array.isArray(b.packages)) draft.packages = b.packages.map(String);
          }
        } catch (err) {
          info.value = null;
          infoError.value = String(err && err.message ? err.message : err);
        }
      }

      watch(
        () => props.open,
        (isOpen) => {
          if (!isOpen) return;
          draft.execMode = props.setupState.execMode;
          draft.targetOs = props.setupState.targetOs;
          draft.packages = [...props.setupState.packages];
          result.value = null;
          savedNote.value = "";
          loadInfo();
        },
        { immediate: true }
      );

      /* modules: what is installed, plus whatever berry.json already lists */
      const packageOptions = computed(() => {
        const list = [];
        const seen = new Set();
        const add = (id, label, installed, source) => {
          if (seen.has(id)) return;
          seen.add(id);
          list.push({ id, label: label || id, installed, source: source || "" });
        };
        const mods = (info.value && info.value.tools && info.value.tools.modules) || [];
        for (const m of mods) add(m.id, m.id, true, m.source);
        for (const p of MOCHI_PACKAGES) add(p.id, p.label, false, "");
        for (const id of draft.packages) add(id, id, false, "");
        return list;
      });
      const modeDetail = computed(() => (EXEC_MODE_OPTIONS.find((o) => o.value === draft.execMode) || {}).detail || "");
      const tools = computed(() => (info.value && info.value.tools) || null);

      function togglePackage(pkgId) {
        const idx = draft.packages.indexOf(pkgId);
        if (idx === -1) draft.packages.push(pkgId);
        else draft.packages.splice(idx, 1);
      }

      async function persist() {
        try { localStorage.setItem("mbbide_setup_scripts", draft.writeScripts ? "1" : "0"); } catch (_e) { /* private mode */ }
        const payload = {
          execMode: draft.execMode,
          targetOs: draft.targetOs,
          packages: [...draft.packages],
          writeScripts: draft.writeScripts
        };
        if (typeof props.onApply === "function") return (await props.onApply(payload)) || { ok: true, written: [] };
        emit("apply", payload);
        return { ok: true, written: [] };
      }

      async function save() {
        busy.value = "save";
        try {
          const r = await persist();
          if (r && r.ok === false) {
            savedNote.value = "Not saved: " + (r.error || "");
            return;
          }
          emit("close");
        } finally {
          busy.value = "";
        }
      }

      async function saveAndRun() {
        busy.value = "run";
        result.value = null;
        try {
          const r = await persist();
          savedNote.value = r && r.ok === false ? "Not saved: " + (r.error || "") : (r && r.written && r.written.length ? "Saved: " + r.written.join(", ") : "Saved.");
          result.value = await apiClient.runMochiSetup({ mode: draft.execMode, target: draft.targetOs });
        } catch (err) {
          result.value = { ok: false, error: String(err && err.message ? err.message : err), steps: [] };
        } finally {
          busy.value = "";
        }
      }

      function formatSize(n) {
        if (!n) return "";
        if (n < 1024) return n + " B";
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
        return (n / 1024 / 1024).toFixed(2) + " MB";
      }

      return {
        EXEC_MODE_OPTIONS,
        TARGET_OS_OPTIONS,
        draft,
        info,
        infoError,
        tools,
        busy,
        result,
        savedNote,
        packageOptions,
        modeDetail,
        togglePackage,
        save,
        saveAndRun,
        loadInfo,
        formatSize
      };
    },
    template: `
      <BaseModal :open="open" title="🎀 Mochi Setup — berry.json, Engine & Modules" @close="$emit('close')">
        <div class="setup-info">
          <template v-if="tools">
            <div class="setup-info-row"><span class="setup-info-key">Engine</span><code class="setup-info-val">{{ tools.version || 'mbjs' }}</code><span class="setup-dot" :class="tools.mbjsOk ? 'ok' : 'bad'">{{ tools.mbjsOk ? 'found' : 'missing' }}</span></div>
            <div class="setup-info-row"><span class="setup-info-key">Compiler</span><code class="setup-info-val">mbjsc</code><span class="setup-dot" :class="tools.mbjscOk ? 'ok' : 'bad'">{{ tools.mbjscOk ? 'found' : 'missing' }}</span></div>
            <div class="setup-info-row"><span class="setup-info-key">This machine</span><code class="setup-info-val">{{ tools.hostTarget }}</code></div>
          </template>
          <div v-if="info" class="setup-info-row">
            <span class="setup-info-key">berry.json</span>
            <span class="setup-info-val">{{ info.projectOpen ? (info.berry ? 'found' : 'will be created') : 'no project open' }}</span>
            <span v-if="info.projectOpen" class="setup-info-sub">entry: <code>{{ info.entry }}</code></span>
          </div>
          <div v-if="infoError" class="setup-error">{{ infoError }}</div>
        </div>

        <div class="setup-section">
          <span class="setup-label">1. EXECUTION MODE</span>
          <div class="chip-row">
            <button
              v-for="opt in EXEC_MODE_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.execMode === opt.value }"
              @click="draft.execMode = opt.value"
            >{{ opt.label }}</button>
          </div>
          <div v-if="modeDetail" class="setup-hint">{{ modeDetail }}</div>
        </div>

        <div class="setup-section">
          <span class="setup-label">2. TARGET PLATFORM</span>
          <div class="chip-row">
            <button
              v-for="opt in TARGET_OS_OPTIONS"
              :key="opt.value"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.targetOs === opt.value }"
              @click="draft.targetOs = opt.value"
            >{{ opt.label }}</button>
          </div>
          <div v-if="draft.execMode === 'Native AOT' && tools" class="setup-hint">Native AOT builds for this machine ({{ tools.hostTarget }}); for another target run scripts/build.sh there.</div>
        </div>

        <div class="setup-section">
          <span class="setup-label">3. MOCHI MODULES (saved in berry.json)</span>
          <div class="chip-row" data-i18n-skip>
            <button
              v-for="pkg in packageOptions"
              :key="pkg.id"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.packages.includes(pkg.id), 'not-installed': !pkg.installed }"
              :title="pkg.installed ? 'Installed: ' + pkg.source : 'Not installed on this engine'"
              @click="togglePackage(pkg.id)"
            >{{ draft.packages.includes(pkg.id) ? "✓" : "+" }} {{ pkg.label }}<span v-if="pkg.installed" class="setup-installed" aria-hidden="true"> ●</span></button>
          </div>
          <div class="setup-hint">● installed on this engine</div>
        </div>

        <label class="setup-check">
          <input v-model="draft.writeScripts" type="checkbox" />
          <span>Also write build scripts (scripts/build.sh + scripts/build.cmd) for this mode</span>
        </label>

        <div v-if="savedNote" class="setup-hint">{{ savedNote }}</div>
        <div v-if="busy === 'run'" class="setup-hint">Running…</div>
        <div v-if="result" class="setup-result" data-i18n-skip>
          <div v-if="result.error" class="setup-error">{{ result.error }}</div>
          <div v-for="(st, i) in result.steps || []" :key="i" class="setup-step" :class="st.ok ? 'ok' : 'bad'">
            <div class="setup-step-head">
              <strong>{{ st.ok ? '✓' : '✗' }} {{ st.label }}</strong>
              <span class="setup-step-meta">{{ st.ms }} ms<template v-if="st.artifact"> · {{ st.artifact }} {{ formatSize(st.size) }}</template><template v-if="!st.ok"> · exit {{ st.exitCode }}</template></span>
            </div>
            <code class="setup-step-cmd">{{ st.command }}</code>
            <pre v-if="st.output" class="setup-step-out">{{ st.output }}</pre>
          </div>
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill" :disabled="!!busy || (info && !info.projectOpen)" @click="saveAndRun">▶ Save &amp; Run</button>
          <button type="button" class="tool-pill pill-setup" :disabled="!!busy" @click="save">✨ Save to berry.json</button>
        </template>
      </BaseModal>
    `
  });
});
