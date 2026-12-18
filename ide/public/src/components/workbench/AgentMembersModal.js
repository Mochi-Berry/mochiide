window.__MBB.define("components/workbench/AgentMembersModal", (require, _exports, module) => {
  /*
   * "Kelola Pengguna Agent": members of the current group session behave like users
   * (join / leave / subagents). Adding an agent whose model the router does not have
   * never fails silently: it offers A/B/C alternatives, D cancel, E free text.
   */
  const { computed, defineComponent, ref, watch } = window.Vue;
  const hp = require("services/mochiProviders");
  const ms = require("services/mochiSession");

  const ROLES = [
    { id: "worker", label: "Worker" },
    { id: "team_lead", label: "Team Lead" },
    { id: "observer", label: "Observer" }
  ];

  module.exports = defineComponent({
    name: "AgentMembersModal",
    props: {
      members: { type: Array, default: () => [] },
      providers: { type: Array, default: () => [] },
      settings: { type: Object, default: () => ({}) },
      teamReplies: { type: Boolean, default: false }
    },
    emits: ["close", "add", "remove", "update-team"],
    setup(props, { emit }) {
      const name = ref("");
      const role = ref("worker");
      const providerId = ref((props.providers[0] && props.providers[0].id) || "");
      const model = ref("");
      const subagents = ref("");
      const proactive = ref(false);
      const nonstop = ref(false);
      const models = ref([]);
      const loading = ref(false);
      const listError = ref("");
      const formError = ref("");
      const fallback = ref(null);
      const customModel = ref("");

      const provider = computed(() => props.providers.find((p) => p.id === providerId.value) || props.providers[0] || null);

      async function loadModels() {
        models.value = [];
        listError.value = "";
        if (!provider.value) return;
        loading.value = true;
        try {
          models.value = await hp.fetchModels(provider.value, { settings: props.settings });
        } catch (err) {
          listError.value = String((err && err.message) || err);
        } finally {
          loading.value = false;
        }
      }
      watch(providerId, loadModels, { immediate: true });

      function resetForm() {
        name.value = "";
        role.value = "worker";
        model.value = "";
        subagents.value = "";
        proactive.value = false;
        nonstop.value = false;
        formError.value = "";
        fallback.value = null;
        customModel.value = "";
      }

      function submit() {
        formError.value = "";
        const wanted = model.value.trim();
        if (!wanted) { formError.value = "Isi nama model dulu."; return; }
        if (!name.value.trim()) { formError.value = "Isi nama agent dulu."; return; }
        if (models.value.length && !models.value.some((m) => m.id.toLowerCase() === wanted.toLowerCase() || m.name.toLowerCase() === wanted.toLowerCase())) {
          fallback.value = ms.resolveModelRequest(wanted, models.value.map((m) => ({ id: m.id, label: m.name })));
          return;
        }
        add(wanted);
      }

      function pickFallback(opt) {
        if (!fallback.value || !opt) return;
        if (opt.action === "cancel") { fallback.value = null; return; }
        if (opt.action === "custom_input") return; // E: the free-text box below
        model.value = opt.modelId;
        add(opt.modelId);
      }

      function add(modelId) {
        emit("add", {
          id: `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          displayName: name.value.trim(),
          role: role.value,
          providerId: providerId.value,
          model: modelId,
          subagents: subagents.value.split(",").map((s) => s.trim()).filter(Boolean),
          proactive: proactive.value,
          nonstop: nonstop.value
        });
        resetForm();
      }

      return {
        ROLES, name, role, providerId, model, subagents, proactive, nonstop,
        models, loading, listError, formError, fallback, customModel,
        submit, pickFallback, resetForm
      };
    },
    template: `
      <div class="pastel-modal agent-members-modal" role="dialog" aria-label="Kelola Pengguna Agent">
        <div class="modal-head">
          <strong>👥 Kelola Pengguna Agent</strong>
          <button type="button" class="ag-mini-act" @click="$emit('close')">✕</button>
        </div>
        <div class="modal-body">
          <label class="am-row am-check">
            <input type="checkbox" :checked="teamReplies" @change="$emit('update-team', $event.target.checked)" />
            <span>Balasan bergiliran (one by one) dari tiap agent</span>
          </label>

          <ul class="am-list">
            <li v-for="m in members" :key="m.id" class="am-member">
              <span class="am-av">🧑‍💻</span>
              <span class="am-info">
                <strong>{{ m.displayName }}</strong>
                <small>{{ m.role }} · {{ m.model }}<template v-if="m.subagents && m.subagents.length"> · sub: {{ m.subagents.join(", ") }}</template></small>
              </span>
              <span v-if="m.proactive" class="am-tag">proaktif</span>
              <span v-if="m.nonstop" class="am-tag">nonstop</span>
              <button type="button" class="ag-mini-act" title="Keluarkan" @click="$emit('remove', m.id)">✕</button>
            </li>
            <li v-if="!members.length" class="am-empty">Belum ada agent. Sesi ini masih 1-on-1.</li>
          </ul>

          <div class="am-form">
            <div class="am-form-title">Tambah agent</div>
            <div class="am-row">
              <input v-model="name" class="ag-mochi-input" placeholder="Nama agent (mis. Kimi)" />
              <select v-model="role" class="ag-mochi-input">
                <option v-for="r in ROLES" :key="r.id" :value="r.id">{{ r.label }}</option>
              </select>
            </div>
            <div class="am-row">
              <select v-model="providerId" class="ag-mochi-input">
                <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
              <input v-model="model" class="ag-mochi-input" list="am-models" placeholder="Model (mis. glm-5.2)" />
              <datalist id="am-models"><option v-for="m in models" :key="m.id" :value="m.id">{{ m.name }}</option></datalist>
            </div>
            <div class="am-hint">
              <span v-if="loading">Mengambil daftar model…</span>
              <span v-else-if="listError">Daftar model tidak bisa diambil ({{ listError }}). Nama model akan dipakai apa adanya.</span>
              <span v-else>{{ models.length }} model tersedia di provider ini.</span>
            </div>
            <input v-model="subagents" class="ag-mochi-input" placeholder="Subagent, pisahkan koma (mis. A0, A1)" />
            <div class="am-row am-flags">
              <label><input v-model="proactive" type="checkbox" /> Proaktif</label>
              <label><input v-model="nonstop" type="checkbox" /> Nonstop</label>
            </div>

            <div v-if="fallback" class="am-fallback">
              <p>{{ fallback.message }}</p>
              <div class="am-options">
                <button v-for="o in fallback.options" :key="o.key" type="button" class="ag-chip-btn" @click="pickFallback(o)">
                  <strong>{{ o.key }}</strong> {{ o.label }}
                </button>
              </div>
              <div class="am-row">
                <input v-model="customModel" class="ag-mochi-input" placeholder="E: tulis nama model sendiri…" />
                <button type="button" class="ag-chip-btn" @click="fallback = null; model = customModel.trim(); submit()">Pakai</button>
              </div>
            </div>

            <div class="am-actions">
              <span class="am-error">{{ formError }}</span>
              <button type="button" class="ag-chip-btn" @click="resetForm">Reset</button>
              <button type="button" class="ag-chip-btn am-add" @click="submit">+ Tambahkan</button>
            </div>
          </div>
        </div>
      </div>
    `
  });
});
