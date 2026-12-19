window.__MBB.define("components/workbench/AgentJoystick", (require, _exports, module) => {
  /*
   * Floating "joystick" window for one agent: 🎮 opens it from the agent menu.
   * Tabs: Chat (private 1-on-1 DM), Think (reasoning level), Diary (diary.md notes +
   * an extra system prompt). The DM history never leaves this window; the sticky
   * note injects only what the agent should carry (pinned rules + diary digest).
   */
  const { computed, defineComponent, onBeforeUnmount, ref, watch } = window.Vue;
  const ma = require("services/mochiAgent");
  const ms = require("services/mochiSession");
  const hp = require("services/mochiProviders");
  const diary = require("services/agentDiary");
  const ThemeSelect = require("components/common/ThemeSelect");

  const THINK_OPTIONS = [
    { value: "default", label: "Auto (provider decides)" },
    { value: "off", label: "Off" },
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "xhigh", label: "X-High" }
  ];
  const EXTRA_PROMPT_KEY = "mbbide_agent_extra_prompt_v1";
  const DM_KEY = "mbbide_agent_dm_v1";

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_e) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_e) { /* quota/private mode */ }
  }

  module.exports = defineComponent({
    name: "AgentJoystick",
    components: { ThemeSelect },
    props: {
      agentId: { type: String, default: "mochi" },
      model: { type: String, default: "" },
      providerId: { type: String, default: "" },
      thinkLevel: { type: String, default: "default" }
    },
    emits: ["close", "update:thinkLevel"],
    setup(props, { emit }) {
      const tab = ref("chat");
      const pos = ref({
        x: Math.max(8, Math.round((window.innerWidth - 380) / 2)),
        y: Math.max(8, Math.round((window.innerHeight - 440) / 2))
      });
      const dragging = ref(false);
      let dragStart = null;

      const agentKey = computed(() => props.agentId || props.model || "mochi");
      const dmKey = computed(() => `${DM_KEY}:${agentKey.value}`);
      const extraKey = computed(() => `${EXTRA_PROMPT_KEY}:${agentKey.value}`);

      const dmMessages = ref(readJson(dmKey.value, []));
      const dmInput = ref("");
      const sending = ref(false);
      const error = ref("");
      let stopController = null;

      watch(dmKey, () => { dmMessages.value = readJson(dmKey.value, []); });
      watch(dmMessages, (v) => writeJson(dmKey.value, v.filter((m) => m.text || m.streaming)), { deep: true });

      function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
      function onDragStart(e) {
        if (e.target.closest("button, input, textarea, select")) return;
        dragging.value = true;
        dragStart = { x: e.clientX - pos.value.x, y: e.clientY - pos.value.y };
        if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId);
      }
      function onDragMove(e) {
        if (!dragging.value || !dragStart) return;
        pos.value = {
          x: clamp(e.clientX - dragStart.x, 0, window.innerWidth - 140),
          y: clamp(e.clientY - dragStart.y, 0, window.innerHeight - 48)
        };
      }
      function onDragEnd() { dragging.value = false; dragStart = null; }

      const think = computed({
        get: () => props.thinkLevel || "default",
        set: (v) => emit("update:thinkLevel", v)
      });

      const extraPrompt = ref(readJson(extraKey.value, ""));
      watch(extraKey, () => { extraPrompt.value = readJson(extraKey.value, ""); });
      function saveExtraPrompt() { writeJson(extraKey.value, extraPrompt.value); }

      const diaryEntries = computed(() => diary.entries.value || []);
      const newDiaryTitle = ref("");
      const newDiaryBody = ref("");
      function addDiaryNote() {
        const body = newDiaryBody.value.trim();
        if (!body) return;
        diary.add({ title: newDiaryTitle.value.trim() || "DM note", body, author: "user", pane: "dm" });
        newDiaryTitle.value = "";
        newDiaryBody.value = "";
      }
      function removeDiaryNote(id) { diary.remove(id); }

      function stickyNote() {
        const rules = extraPrompt.value.split("\n").map((l) => l.trim()).filter(Boolean);
        return ms.createStickyNote(agentKey.value, {
          pinnedRules: rules,
          dmSummary: dmMessages.value.filter((m) => m.text).slice(-2).map((m) => `${m.role}: ${m.text.slice(0, 160)}`).join(" / "),
          diaryHighlights: diary.digest(3, 800)
        });
      }

      async function sendDm() {
        const text = dmInput.value.trim();
        if (!text || sending.value) return;
        error.value = "";
        dmInput.value = "";
        dmMessages.value.push({ role: "user", text });
        const history = dmMessages.value.slice(0, -1).map((m) => ({ role: m.role, content: m.text }));
        const reply = { role: "assistant", text: "", streaming: true };
        dmMessages.value.push(reply);
        const settings = hp.loadSettings();
        const providers = hp.loadProviders();
        const provider = providers.find((p) => p.id === props.providerId) || providers[0];
        const ep = hp.resolveEndpoint(settings, provider, props.model || settings.model);
        if (!ep.baseUrl) {
          reply.text = "No provider base URL yet. Open ⚙ Setup providers & gateway.";
          reply.streaming = false;
          return;
        }
        const system = ms.injectStickyNote(
          "You are Mochi Agent in a private 1-on-1 DM with the user. Answer directly, keep it short, and remember what matters in a diary note when asked.",
          stickyNote()
        );
        const agent = new ma.MochiAgent({ baseUrl: ep.baseUrl, apiKey: ep.apiKey, model: ep.model, systemPrompt: system, maxIterations: 3 });
        agent.messages = history;
        stopController = new AbortController();
        sending.value = true;
        try {
          await agent.runConversation(text, {
            signal: stopController.signal,
            onDelta: (d) => { reply.text += d; },
            onReasoning: () => {}
          });
        } catch (err) {
          reply.text = reply.text || `DM failed: ${err && err.message ? err.message : err}`;
        } finally {
          reply.streaming = false;
          sending.value = false;
          stopController = null;
        }
      }

      function stopDm() {
        if (stopController) stopController.abort();
      }

      function clearDm() {
        dmMessages.value = [];
        writeJson(dmKey.value, []);
      }

      onBeforeUnmount(() => { stopDm(); });

      return {
        tab, pos, dragging, onDragStart, onDragMove, onDragEnd,
        THINK_OPTIONS, think,
        agentKey, dmMessages, dmInput, sending, error, sendDm, stopDm, clearDm,
        extraPrompt, saveExtraPrompt,
        diaryEntries, newDiaryTitle, newDiaryBody, addDiaryNote, removeDiaryNote
      };
    },
    template: `
      <div
        class="agent-joystick"
        :class="{ dragging }"
        :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
        role="dialog"
        aria-label="Agent Joystick"
      >
        <header class="aj-head" @pointerdown="onDragStart" @pointermove="onDragMove" @pointerup="onDragEnd" @pointercancel="onDragEnd">
          <span class="aj-title">🎮 Agent Joystick <small>{{ agentKey }}</small></span>
          <button type="button" class="aj-close" title="Close" @click="$emit('close')">✕</button>
        </header>
        <nav class="aj-tabs">
          <button type="button" :class="{ active: tab === 'chat' }" @click="tab = 'chat'">Chat</button>
          <button type="button" :class="{ active: tab === 'think' }" @click="tab = 'think'">Think</button>
          <button type="button" :class="{ active: tab === 'diary' }" @click="tab = 'diary'">Diary</button>
        </nav>

        <section v-if="tab === 'chat'" class="aj-pane aj-chat">
          <div class="aj-dm-head">
            <span class="aj-hint">DM privat — tidak masuk ke grup</span>
            <button type="button" class="aj-mini" title="Clear DM" @click="clearDm">⌫</button>
          </div>
          <ol class="aj-history">
            <li v-if="!dmMessages.length" class="aj-empty">Tanya apa saja ke agent ini, 1-on-1.</li>
            <li v-for="(m, i) in dmMessages" :key="i" :class="['aj-msg', m.role]">
              <pre>{{ m.text }}<span v-if="m.streaming" class="aj-caret">▌</span></pre>
            </li>
          </ol>
          <textarea
            v-model="dmInput"
            rows="2"
            class="aj-input"
            placeholder="DM ke agent ini…"
            @keydown.enter.exact.prevent="sendDm"
          ></textarea>
          <div class="aj-actions">
            <button v-if="sending" type="button" class="aj-btn" title="Stop" @click="stopDm">■ Stop</button>
            <button v-else type="button" class="aj-btn" :disabled="!dmInput.trim()" @click="sendDm">Kirim ➔</button>
          </div>
        </section>

        <section v-else-if="tab === 'think'" class="aj-pane">
          <label class="aj-label">Think level</label>
          <ThemeSelect id="aj-think" v-model="think" :options="THINK_OPTIONS" class="aj-select" aria-label="Think level" />
          <p class="aj-hint">Berlaku untuk agent ini di komposer utama.</p>
        </section>

        <section v-else class="aj-pane aj-diary">
          <label class="aj-label" for="aj-extra">System prompt tambahan</label>
          <textarea id="aj-extra" v-model="extraPrompt" rows="3" class="aj-input" placeholder="Aturan tetap agent ini…" @change="saveExtraPrompt"></textarea>
          <div class="aj-diary-list">
            <div v-for="e in diaryEntries.slice(0, 8)" :key="e.id" class="aj-diary-entry">
              <strong>{{ e.title }}</strong>
              <p>{{ e.body }}</p>
              <button type="button" class="aj-mini" title="Delete" @click="removeDiaryNote(e.id)">✕</button>
            </div>
            <p v-if="!diaryEntries.length" class="aj-hint">diary.md kosong.</p>
          </div>
          <input v-model="newDiaryTitle" class="aj-input" placeholder="Judul catatan" />
          <textarea v-model="newDiaryBody" rows="2" class="aj-input" placeholder="Catatan baru untuk diary.md…"></textarea>
          <div class="aj-actions">
            <button type="button" class="aj-btn" :disabled="!newDiaryBody.trim()" @click="addDiaryNote">Tambah ke diary.md</button>
          </div>
        </section>
      </div>
    `
  });
});
