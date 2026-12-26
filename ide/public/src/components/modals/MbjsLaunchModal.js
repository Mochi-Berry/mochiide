window.__MBB.define("components/modals/MbjsLaunchModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { computed, defineComponent, reactive, watch } = window.Vue;

  const STRICT_LEVELS = [
    { value: 0, label: "0 · Default" },
    { value: 1, label: "1 · Sandbox" },
    { value: 2, label: "2 · Hardened" },
    { value: 3, label: "3 · Lockwall" }
  ];

  const SUPERSET_OPTIONS = [
    { value: "javascript", label: "JavaScript (default)" },
    { value: "typescript", label: "--superset=typescript" }
  ];

  const MODULE_MODES = [
    { value: "auto", label: "Auto-detect" },
    { value: "module", label: "-m (--module)" },
    { value: "script", label: "-C (--script)" }
  ];

  function createDefaultDraft() {
    return {
      typestricty: 0,
      superset: "javascript",
      moduleMode: "auto",
      autoline: false,
      autoclean: false,
      std: false,
      interactive: false,
      traceMemory: false,
      dumpMemory: false,
      memoryLimit: "",
      stackSize: "",
      includeFile: "",
      replTime: false,
      replHex: false,
      replHidden: false,
      replStrict: false,
      replColor: true,
      replTheme: "dark",
      replDepth: 3,
      loadFile: ""
    };
  }

  module.exports = defineComponent({
    name: "MbjsLaunchModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false }
    },
    emits: ["close", "launch"],
    setup(props, { emit }) {
      const draft = reactive(createDefaultDraft());

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) {
            Object.assign(draft, createDefaultDraft());
          }
        }
      );

      const previewCommand = computed(() => {
        const parts = [window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs"];
        if (draft.interactive) parts.push("-i");
        if (draft.autoline) parts.push("--autoline");
        if (draft.autoclean) parts.push("--autoclean");
        if (draft.std) parts.push("--std");
        if (draft.moduleMode === "module") parts.push("-m");
        else if (draft.moduleMode === "script") parts.push("-C");
        if (draft.traceMemory) parts.push("-T");
        if (draft.dumpMemory) parts.push("-d");
        if (draft.typestricty > 0) parts.push(`--typestricty=${draft.typestricty}`);
        if (draft.superset === "typescript") parts.push("--superset=typescript");
        if (draft.memoryLimit.trim()) parts.push(`--memory-limit ${draft.memoryLimit.trim()}`);
        if (draft.stackSize.trim()) parts.push(`--stack-size ${draft.stackSize.trim()}`);
        if (draft.includeFile.trim()) parts.push(`-I "${draft.includeFile.trim()}"`);
        return parts.join(" ");
      });

      const previewDirectives = computed(() => {
        const list = [];
        if (draft.replTime) list.push(".time");
        if (draft.replHex) list.push(".x");
        if (draft.replHidden) list.push(".hidden");
        if (draft.replStrict) list.push(".strict");
        if (draft.replColor) list.push(".color");
        if (draft.replTheme === "light") list.push(".light");
        if (Number(draft.replDepth) !== 3) list.push(`.depth ${draft.replDepth}`);
        if (draft.loadFile.trim()) list.push(`.load ${draft.loadFile.trim()}`);
        return list;
      });

      function launchDefault() {
        emit("launch", { defaultMode: true });
        emit("close");
      }

      function launchCustom() {
        const depth = Math.max(0, Math.min(16, Number.parseInt(draft.replDepth, 10) || 3));
        emit("launch", {
          defaultMode: false,
          typestricty: Number(draft.typestricty) || 0,
          superset: draft.superset,
          moduleMode: draft.moduleMode,
          autoline: Boolean(draft.autoline),
          autoclean: Boolean(draft.autoclean),
          std: Boolean(draft.std),
          interactive: Boolean(draft.interactive),
          traceMemory: Boolean(draft.traceMemory),
          dumpMemory: Boolean(draft.dumpMemory),
          memoryLimit: draft.memoryLimit.trim(),
          stackSize: draft.stackSize.trim(),
          includeFile: draft.includeFile.trim(),
          replTime: Boolean(draft.replTime),
          replHex: Boolean(draft.replHex),
          replHidden: Boolean(draft.replHidden),
          replStrict: Boolean(draft.replStrict),
          replColor: Boolean(draft.replColor),
          replTheme: draft.replTheme,
          replDepth: depth,
          loadFile: draft.loadFile.trim()
        });
        emit("close");
      }

      return {
        STRICT_LEVELS,
        SUPERSET_OPTIONS,
        MODULE_MODES,
        draft,
        previewCommand,
        previewDirectives,
        launchDefault,
        launchCustom
      };
    },
    template: `
      <BaseModal :open="open" title="⚡ Launch MochiBerry REPL (mbjs PTY)" @close="$emit('close')">
        <div class="setup-section">
          <span class="setup-label">1. STRICTNESS (--typestricty=N) &amp; LANGUAGE SUPERSET</span>
          <div class="chip-row">
            <button
              v-for="lvl in STRICT_LEVELS"
              :key="lvl.value"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.typestricty === lvl.value }"
              @click="draft.typestricty = lvl.value"
            >{{ lvl.label }}</button>
          </div>
          <div class="chip-row" style="margin-top: 6px;">
            <button
              v-for="sup in SUPERSET_OPTIONS"
              :key="sup.value"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.superset === sup.value }"
              @click="draft.superset = sup.value"
            >{{ sup.label }}</button>
            <button
              v-for="mm in MODULE_MODES"
              :key="mm.value"
              type="button"
              class="choice-chip"
              :class="{ selected: draft.moduleMode === mm.value }"
              @click="draft.moduleMode = mm.value"
            >{{ mm.label }}</button>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">2. ENGINE CLI FLAGS &amp; RUNTIME LIMITS</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.autoline }"
              @click="draft.autoline = !draft.autoline"
            >{{ draft.autoline ? "✓" : "+" }} --autoline</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.autoclean }"
              @click="draft.autoclean = !draft.autoclean"
            >{{ draft.autoclean ? "✓" : "+" }} --autoclean</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.std }"
              @click="draft.std = !draft.std"
            >{{ draft.std ? "✓" : "+" }} --std</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.interactive }"
              @click="draft.interactive = !draft.interactive"
            >{{ draft.interactive ? "✓" : "+" }} -i / --interactive</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.traceMemory }"
              @click="draft.traceMemory = !draft.traceMemory"
            >{{ draft.traceMemory ? "✓" : "+" }} -T (--trace)</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.dumpMemory }"
              @click="draft.dumpMemory = !draft.dumpMemory"
            >{{ draft.dumpMemory ? "✓" : "+" }} -d (--dump)</button>
          </div>

          <div class="mbjs-cli-grid">
            <label class="mbjs-field">
              <span>--memory-limit</span>
              <input v-model="draft.memoryLimit" type="text" class="pastel-input pastel-input-sm" placeholder="e.g. 64m" />
            </label>
            <label class="mbjs-field">
              <span>--stack-size</span>
              <input v-model="draft.stackSize" type="text" class="pastel-input pastel-input-sm" placeholder="e.g. 2m" />
            </label>
            <label class="mbjs-field">
              <span>-I / --include</span>
              <input v-model="draft.includeFile" type="text" class="pastel-input pastel-input-sm" placeholder="e.g. src/main.js" />
            </label>
          </div>
        </div>

        <div class="setup-section">
          <span class="setup-label">3. BONUS REPL STARTUP DIRECTIVES (.help)</span>
          <div class="chip-row">
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replColor }"
              @click="draft.replColor = !draft.replColor"
            >{{ draft.replColor ? "✓" : "+" }} .color</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replTime }"
              @click="draft.replTime = !draft.replTime"
            >{{ draft.replTime ? "✓" : "+" }} .time</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replHex }"
              @click="draft.replHex = !draft.replHex"
            >{{ draft.replHex ? "✓" : "+" }} .x (hex)</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replHidden }"
              @click="draft.replHidden = !draft.replHidden"
            >{{ draft.replHidden ? "✓" : "+" }} .hidden</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replStrict }"
              @click="draft.replStrict = !draft.replStrict"
            >{{ draft.replStrict ? "✓" : "+" }} .strict</button>
            <button
              type="button"
              class="choice-chip"
              :class="{ selected: draft.replTheme === 'light' }"
              @click="draft.replTheme = draft.replTheme === 'light' ? 'dark' : 'light'"
            >{{ draft.replTheme === 'light' ? "✓ .light" : "+ .dark (default)" }}</button>
          </div>

          <div class="mbjs-cli-grid mbjs-cli-grid-2">
            <label class="mbjs-field">
              <span>.depth (0..16)</span>
              <input v-model.number="draft.replDepth" type="number" min="0" max="16" class="pastel-input pastel-input-sm" />
            </label>
            <label class="mbjs-field">
              <span>.load &lt;file&gt;</span>
              <input v-model="draft.loadFile" type="text" class="pastel-input pastel-input-sm" placeholder="Optional file to load at start" />
            </label>
          </div>
          <div class="mbjs-repl-hint">
            Buffer: <code>/begin</code> <code>/run</code> <code>/clear</code> <code>/break</code> · Session: <code>.dump</code> <code>.restore</code> <code>.reset</code> <code>.version</code>
          </div>
        </div>

        <div class="mbjs-cmd-preview">
          <span>Command:</span>
          <code>{{ previewCommand }}</code>
          <template v-if="previewDirectives.length">
            <span class="mbjs-cmd-sep">→</span>
            <code>{{ previewDirectives.join(" ; ") }}</code>
          </template>
        </div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Cancel</button>
          <button type="button" class="tool-pill pill-run-default" @click="launchDefault">⚡ Run Default</button>
          <button type="button" class="tool-pill pill-run" @click="launchCustom">▶ Run</button>
        </template>
      </BaseModal>
    `
  });
});
