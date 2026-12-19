window.__MBB.define("components/workbench/AgentModelMenu", (require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } = window.Vue;
  const hp = require("services/mochiProviders");

  /*
   * Mode / model picker for the Agent composer. Opens upward as a floating popover (like the
   * terminal "+" menu) so it never pushes the layout. Lists every model each saved provider
   * reports, grouped as:
   *
   *   <Provider name>
   *   ───────────────
   *   DeepSeek V4.1-Pro (Used)
   *   ...
   */
  module.exports = defineComponent({
    name: "AgentModelMenu",
    props: {
      mode: { type: String, default: "host" },
      providers: { type: Array, default: () => [] },
      settings: { type: Object, required: true }
    },
    emits: ["select-mode", "select-model", "open-setup"],
    setup(props, { emit }) {
      const open = ref(false);
      const anchorRef = ref(null);
      const popRef = ref(null);
      const popStyle = ref({});
      const filter = ref("");
      // providerId -> { loading, error, models }
      const lists = reactive({});

      const activeProvider = computed(() => props.providers.find((p) => p.id === props.settings.providerId) || null);
      const gatewayOn = computed(() => Boolean(props.settings.gateway && props.settings.gateway.enabled && props.settings.gateway.url));
      const label = computed(() => {
        if (props.mode === "host") return "Host Exec";
        if (props.mode === "assistant") return "Guide";
        if (!props.settings.model) return "Mochi · pick a model";
        return `${props.settings.model} · ${activeProvider.value ? activeProvider.value.name : "?"}`;
      });

      async function loadModels(provider, force = false) {
        lists[provider.id] = { loading: true, error: "", models: (lists[provider.id] && lists[provider.id].models) || [] };
        try {
          const models = await hp.fetchModels(provider, { force, settings: props.settings });
          lists[provider.id] = { loading: false, error: "", models };
        } catch (err) {
          lists[provider.id] = { loading: false, error: String(err && err.message ? err.message : err), models: [] };
        }
      }

      function place() {
        const rect = anchorRef.value && anchorRef.value.getBoundingClientRect();
        if (!rect) return;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const width = Math.min(320, vw - 16);
        let left = Math.max(8, Math.min(rect.left, vw - width - 8));
        const spaceAbove = rect.top - 8;
        const spaceBelow = vh - rect.bottom - 8;
        const up = spaceAbove >= 200 || spaceAbove >= spaceBelow;
        popStyle.value = {
          position: "fixed", left: `${left}px`, width: `${width}px`,
          maxHeight: `${Math.max(160, up ? spaceAbove : spaceBelow)}px`,
          ...(up ? { bottom: `${vh - rect.top + 6}px` } : { top: `${rect.bottom + 6}px` })
        };
      }

      function toggle() {
        open.value = !open.value;
        if (open.value) {
          filter.value = "";
          place();
          for (const p of props.providers) if (p.enabled !== false && (p.baseUrl || gatewayOn.value) && !lists[p.id]) loadModels(p);
          nextTick(() => popRef.value && popRef.value.querySelector("input")?.focus({ preventScroll: true }));
        }
      }

      function visibleModels(provider) {
        const entry = lists[provider.id];
        const q = filter.value.trim().toLowerCase();
        const models = entry ? entry.models : [];
        return q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : models;
      }

      function isUsed(provider, model) {
        return props.mode === "mochi" && props.settings.providerId === provider.id && props.settings.model === model.id;
      }

      function pickMode(mode) {
        emit("select-mode", mode);
        open.value = false;
      }
      function pickModel(provider, model) {
        emit("select-model", { providerId: provider.id, model: model.id });
        open.value = false;
      }
      function openSetup() {
        open.value = false;
        emit("open-setup");
      }

      function onDocDown(e) {
        if (!open.value) return;
        if (anchorRef.value && anchorRef.value.contains(e.target)) return;
        if (popRef.value && popRef.value.contains(e.target)) return;
        open.value = false;
      }
      const onResize = () => { if (open.value) place(); };
      onMounted(() => {
        document.addEventListener("pointerdown", onDocDown, true);
        window.addEventListener("resize", onResize);
      });
      onBeforeUnmount(() => {
        document.removeEventListener("pointerdown", onDocDown, true);
        window.removeEventListener("resize", onResize);
      });
      watch(() => props.providers.map((p) => `${p.id}|${p.baseUrl}|${p.apiKey ? 1 : 0}`).join(","), () => {
        for (const k of Object.keys(lists)) delete lists[k];
      });

      return { open, anchorRef, popRef, popStyle, filter, lists, label, gatewayOn, toggle, visibleModels, isUsed, pickMode, pickModel, openSetup, loadModels };
    },
    template: `
      <div class="agm-wrap">
        <button ref="anchorRef" type="button" class="agm-trigger" :class="{ open }" :title="label" @click="toggle">
          <span class="agm-trigger-label">{{ label }}</span>
          <span class="agm-caret">▴</span>
        </button>
        <Teleport to="body">
          <div v-if="open" ref="popRef" class="agm-pop" :style="popStyle" role="menu">
            <div class="agm-section-title">Mode</div>
            <div class="agm-rule"></div>
            <button type="button" class="agm-row" :class="{ used: mode === 'host' }" @click="pickMode('host')">
              <span class="agm-name">Host Exec</span><span v-if="mode === 'host'" class="agm-used">(Used)</span>
            </button>
            <button type="button" class="agm-row" :class="{ used: mode === 'assistant' }" @click="pickMode('assistant')">
              <span class="agm-name">Guide</span><span v-if="mode === 'assistant'" class="agm-used">(Used)</span>
            </button>

            <input v-if="providers.length" v-model="filter" class="agm-filter" type="search" placeholder="Filter models…" />

            <template v-for="p in providers" :key="p.id">
              <template v-if="p.enabled !== false">
                <div class="agm-section-title agm-provider">
                  <span>{{ p.name }}</span>
                  <button type="button" class="agm-mini" title="Reload models" @click.stop="loadModels(p, true)">↻</button>
                </div>
                <div class="agm-rule"></div>
                <div v-if="!p.baseUrl && !gatewayOn" class="agm-hint">No base URL — open setup.</div>
                <div v-else-if="lists[p.id] && lists[p.id].loading && !visibleModels(p).length" class="agm-hint">Loading models…</div>
                <div v-else-if="lists[p.id] && lists[p.id].error" class="agm-hint agm-err">Couldn't list models ({{ lists[p.id].error }})</div>
                <div v-else-if="!visibleModels(p).length" class="agm-hint">No models{{ filter ? ' match' : '' }}.</div>
                <button
                  v-for="m in visibleModels(p)"
                  :key="p.id + ':' + m.id"
                  type="button"
                  class="agm-row"
                  :class="{ used: isUsed(p, m) }"
                  :title="m.id"
                  @click="pickModel(p, m)"
                >
                  <span class="agm-name">{{ m.name }}</span><span v-if="isUsed(p, m)" class="agm-used">(Used)</span>
                </button>
              </template>
            </template>

            <div v-if="!providers.length" class="agm-hint">No providers yet.</div>
            <div class="agm-rule"></div>
            <button type="button" class="agm-row agm-setup" @click="openSetup">⚙ Setup providers &amp; gateway…</button>
          </div>
        </Teleport>
      </div>
    `
  });
});

window.__MBB.define("components/workbench/MochiSetup", (require, _exports, module) => {
  const { computed, defineComponent, ref } = window.Vue;
  const hp = require("services/mochiProviders");
  const ThemeSelect = require("components/common/ThemeSelect");

  /* Provider + gateway setup for Mochi mode (inline in the Agent panel). */
  module.exports = defineComponent({
    name: "MochiSetup",
    components: { ThemeSelect },
    props: {
      providers: { type: Array, default: () => [] },
      settings: { type: Object, required: true },
      promptPreview: { type: Function, default: null }
    },
    emits: ["save", "close"],
    setup(props, { emit }) {
      // Edit copies; nothing is persisted until Save.
      const draft = ref(JSON.parse(JSON.stringify(props.providers)));
      const draftSettings = ref(JSON.parse(JSON.stringify(props.settings)));
      const presetName = ref(hp.PRESETS[0].name);
      const presetOptions = hp.PRESETS.map((preset) => ({ value: preset.name, label: preset.name }));
      const testState = ref({});
      // Every prompt part the next Mochi call would send (base + language + pane + diary…),
      // rebuilt live from the draft so nothing stays hidden in the script.
      const preview = computed(() => {
        try {
          return props.promptPreview ? props.promptPreview(draftSettings.value) : "";
        } catch (_e) {
          return "";
        }
      });

      function addProvider() {
        const preset = hp.PRESETS.find((p) => p.name === presetName.value) || hp.PRESETS[0];
        draft.value.push(hp.newProviderFromPreset(preset));
      }
      function removeProvider(idx) {
        const [gone] = draft.value.splice(idx, 1);
        if (gone && draftSettings.value.providerId === gone.id) draftSettings.value.providerId = "";
      }
      async function testProvider(p) {
        testState.value = { ...testState.value, [p.id]: "testing…" };
        try {
          const models = await hp.fetchModels(p, { force: true, settings: draftSettings.value });
          testState.value = { ...testState.value, [p.id]: `✓ ${models.length} models` };
        } catch (err) {
          testState.value = { ...testState.value, [p.id]: `✕ ${err && err.message ? err.message : err}` };
        }
      }
      function save() {
        emit("save", { providers: draft.value, settings: draftSettings.value });
      }
      return { presetOptions, draft, draftSettings, presetName, testState, preview, addProvider, removeProvider, testProvider, save };
    },
    template: `
      <form class="ag-mochi-settings hs-form" @submit.prevent="save">
        <div class="ag-mochi-title">⚙ Mochi — providers &amp; gateway</div>

        <div class="hs-section">Providers</div>
        <div v-for="(p, i) in draft" :key="p.id" class="hs-provider">
          <div class="hs-row">
            <input v-model.trim="p.name" class="ag-mochi-input hs-name" placeholder="Name" />
            <label class="hs-check"><input v-model="p.enabled" type="checkbox" /> on</label>
            <button type="button" class="ag-chip-btn" title="List models" @click="testProvider(p)">Test</button>
            <button type="button" class="ag-chip-btn" title="Remove" @click="removeProvider(i)">✕</button>
          </div>
          <input v-model.trim="p.baseUrl" class="ag-mochi-input" placeholder="Base URL (OpenAI-compatible, …/v1)" />
          <input v-model.trim="p.apiKey" class="ag-mochi-input" type="password" autocomplete="off" placeholder="API key (optional for local servers)" />
          <div v-if="testState[p.id]" class="hs-test">{{ testState[p.id] }}</div>
        </div>
        <div class="hs-row">
          <ThemeSelect v-model="presetName" :options="presetOptions" class="ag-mochi-input hs-grow" aria-label="Provider preset" />
          <button type="button" class="ag-chip-btn" @click="addProvider">+ Add provider</button>
        </div>

        <div class="hs-section">Gateway</div>
        <label class="hs-check"><input v-model="draftSettings.gateway.enabled" type="checkbox" /> Send every request through a gateway (LiteLLM / OpenRouter-style router)</label>
        <input v-model.trim="draftSettings.gateway.url" class="ag-mochi-input" :disabled="!draftSettings.gateway.enabled" placeholder="Gateway base URL, e.g. http://127.0.0.1:4000/v1" />
        <input v-model.trim="draftSettings.gateway.apiKey" class="ag-mochi-input" type="password" autocomplete="off" :disabled="!draftSettings.gateway.enabled" placeholder="Gateway key (blank = use the provider's key)" />
        <label class="hs-check"><input v-model="draftSettings.gateway.prefixProvider" type="checkbox" :disabled="!draftSettings.gateway.enabled" /> Prefix model with provider (deepseek/model)</label>

        <div class="hs-section">System prompt</div>
        <textarea v-model="draftSettings.systemPrompt" class="ag-mochi-input" rows="3" placeholder="Your instructions… (guide & memory live in diary.md)"></textarea>

        <div class="hs-section">Full prompt sent to the model (read-only)</div>
        <textarea :value="preview" class="ag-mochi-input hs-preview" rows="8" readonly></textarea>

        <div class="ag-mochi-actions">
          <button type="button" class="ag-chip-btn" @click="$emit('close')">Cancel</button>
          <button type="submit" class="ag-chip-btn">Save</button>
        </div>
      </form>
    `
  });
});

window.__MBB.define("components/workbench/ThinkMenu", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref } = window.Vue;

  /* Thinking-style picker (reasoning effort) — upward popover like the model menu. */
  const LEVELS = [
    { value: "default", label: "Default", hint: "Let the provider decide" },
    { value: "off", label: "Off", hint: "Answer directly, no thinking" },
    { value: "low", label: "Low", hint: "Quick thought" },
    { value: "medium", label: "Medium", hint: "Balanced" },
    { value: "high", label: "High", hint: "Deep thinking, slower" },
    { value: "xhigh", label: "X-High", hint: "Maximum effort (models that support it)" }
  ];

  module.exports = defineComponent({
    name: "ThinkMenu",
    props: { modelValue: { type: String, default: "default" } },
    emits: ["update:modelValue"],
    setup(props, { emit }) {
      const open = ref(false);
      const anchorRef = ref(null);
      const popRef = ref(null);
      const popStyle = ref({});
      const current = computed(() => LEVELS.find((l) => l.value === props.modelValue) || LEVELS[0]);

      function toggle() {
        open.value = !open.value;
        if (!open.value) return;
        const rect = anchorRef.value.getBoundingClientRect();
        const width = 210;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        popStyle.value = { position: "fixed", left: `${left}px`, width: `${width}px`, bottom: `${window.innerHeight - rect.top + 6}px` };
      }
      function pick(v) {
        emit("update:modelValue", v);
        open.value = false;
      }
      function onDocDown(e) {
        if (!open.value) return;
        if (anchorRef.value && anchorRef.value.contains(e.target)) return;
        if (popRef.value && popRef.value.contains(e.target)) return;
        open.value = false;
      }
      onMounted(() => document.addEventListener("pointerdown", onDocDown, true));
      onBeforeUnmount(() => document.removeEventListener("pointerdown", onDocDown, true));
      return { LEVELS, open, anchorRef, popRef, popStyle, current, toggle, pick };
    },
    template: `
      <div class="agm-wrap">
        <button ref="anchorRef" type="button" class="agm-trigger agm-think" :class="{ open, off: modelValue === 'off' }" :title="'Thinking: ' + current.label" @click="toggle">
          <span>🧠</span><span class="agm-trigger-label">{{ current.label }}</span><span class="agm-caret">▴</span>
        </button>
        <Teleport to="body">
          <div v-if="open" ref="popRef" class="agm-pop" :style="popStyle" role="menu">
            <div class="agm-section-title">Thinking style</div>
            <div class="agm-rule"></div>
            <button v-for="l in LEVELS" :key="l.value" type="button" class="agm-row" :class="{ used: l.value === modelValue }" @click="pick(l.value)">
              <span class="agm-name">{{ l.label }} <small class="agm-sub">{{ l.hint }}</small></span>
              <span v-if="l.value === modelValue" class="agm-used">(Used)</span>
            </button>
          </div>
        </Teleport>
      </div>
    `
  });
});

window.__MBB.define("components/workbench/PermMenu", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref } = window.Vue;

  /* Permission picker for the agent sandbox (same levels as the top-bar shield),
     placed right of the Thinking menu so both live in one place. */
  module.exports = defineComponent({
    name: "PermMenu",
    props: {
      level: { type: String, default: "ask" },
      readOnly: { type: Boolean, default: false },
      levels: { type: Array, default: () => [] }
    },
    emits: ["update:level", "update:readonly"],
    setup(props, { emit }) {
      const open = ref(false);
      const anchorRef = ref(null);
      const popRef = ref(null);
      const popStyle = ref({});
      const current = computed(() => props.levels.find((l) => l.id === props.level) || { label: props.level, icon: "🛡" });

      function toggle() {
        open.value = !open.value;
        if (!open.value) return;
        const rect = anchorRef.value.getBoundingClientRect();
        const width = 250;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        popStyle.value = { position: "fixed", left: `${left}px`, width: `${width}px`, bottom: `${window.innerHeight - rect.top + 6}px` };
      }
      function pick(id) {
        emit("update:level", id);
      }
      function onDocDown(e) {
        if (!open.value) return;
        if (anchorRef.value && anchorRef.value.contains(e.target)) return;
        if (popRef.value && popRef.value.contains(e.target)) return;
        open.value = false;
      }
      onMounted(() => document.addEventListener("pointerdown", onDocDown, true));
      onBeforeUnmount(() => document.removeEventListener("pointerdown", onDocDown, true));
      return { open, anchorRef, popRef, popStyle, current, toggle, pick };
    },
    template: `
      <div class="agm-wrap">
        <button ref="anchorRef" type="button" class="agm-trigger agm-perm" :class="{ open, ro: readOnly }" :title="'Permission: ' + current.label + (readOnly ? ' (read-only)' : '')" @click="toggle">
          <span>📝</span><span class="agm-caret">▴</span>
        </button>
        <Teleport to="body">
          <div v-if="open" ref="popRef" class="agm-pop" :style="popStyle" role="menu">
            <div class="agm-section-title">Permissions</div>
            <div class="agm-rule"></div>
            <button v-for="l in levels" :key="l.id" type="button" class="agm-row" :class="{ used: l.id === level }" @click="pick(l.id)">
              <span class="agm-name">{{ l.icon }} {{ l.label }}</span>
              <span v-if="l.id === level" class="agm-used">(Used)</span>
            </button>
            <div class="agm-rule"></div>
            <label class="agm-row agm-check">
              <span class="agm-name">Read-only workspace</span>
              <input type="checkbox" :checked="readOnly" @change="$emit('update:readonly', $event.target.checked)" />
            </label>
          </div>
        </Teleport>
      </div>
    `
  });
});
