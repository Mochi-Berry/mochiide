/*
 * Theme Studio gallery (Settings): every theme grouped like the theme brief —
 * Mochi categories (ide/themes/mochiberry.mochi-themes), VS Code's built-in themes,
 * themes of installed extensions (.vsix from Open VSX / disk), imported themes (.ide/themes),
 * plus popular VS Code Marketplace themes to install from Open VSX in one tap.
 */
window.__MBB.define("components/settings/ThemeGallery", (require, exports, module) => {
  const { defineComponent, ref, computed } = window.Vue;

  /* the order of the Mochi groups (ids from the theme package's mochi.category) */
  const MOCHI_GROUPS = [
    ["default-mochi", "🍓 Default Mochi"],
    ["yolk", "🍳 Default Yolk Mochi"],
    ["y2k", "📒 Y2K Scrapbook"],
    ["yogurt", "🍨 Dessert Yogurt Mochi"],
    ["moon", "🌙 Moon Mochi (Dark)"],
    ["quick", "⚡ Quick Presets"],
    ["chibi", "🐰 Chibi Anime Lover"],
    ["pastel", "☁️ Aesthetic Anime / Pastel Dream"],
    ["retro", "💾 Retro Old Cute"],
    ["sid", "😈 Sid-tan Chaos"],
    ["garden", "🌱 Nature / Sprout / Berry Garden"]
  ];

  /* popular VS Code Marketplace themes on Open VSX: installing one adds its themes here */
  const MARKETPLACE = [
    { label: "One Dark Pro", ns: "zhuangtongfa", name: "material-theme" },
    { label: "Dracula Official", ns: "dracula-theme", name: "theme-dracula" },
    { label: "GitHub Theme (Dark / Light Default)", ns: "GitHub", name: "github-vscode-theme" },
    { label: "Tokyo Night (+ Storm)", ns: "enkia", name: "tokyo-night" },
    { label: "Catppuccin (Mocha · Macchiato · Frappé · Latte)", ns: "Catppuccin", name: "catppuccin-vsc" },
    { label: "Night Owl / Light Owl", ns: "sdras", name: "night-owl" },
    { label: "Ayu (Dark · Mirage · Light)", ns: "teabyii", name: "ayu" },
    { label: "Nord", ns: "arcticicestudio", name: "nord-visual-studio-code" },
    { label: "Shades of Purple", ns: "ahmadawais", name: "shades-of-purple" },
    { label: "Cobalt2", ns: "wesbos", name: "theme-cobalt2" },
    { label: "SynthWave '84", ns: "RobbOwen", name: "synthwave-vscode" },
    { label: "Horizon", ns: "jolaleye", name: "horizon-theme-vscode" },
    { label: "Winter Is Coming", ns: "johnpapa", name: "winteriscoming" },
    // not published on Open VSX by their authors: search shows the forks that are
    { label: "Andromeda", search: "andromeda theme" },
    { label: "Palenight Theme", search: "palenight" }
  ];

  module.exports = defineComponent({
    name: "ThemeGallery",
    props: {
      themes: { type: Array, default: () => [] },
      activeTheme: { type: Object, default: null },
      busy: { type: Boolean, default: false }
    },
    emits: ["apply", "delete", "install", "search"],
    setup(props) {
      const query = ref("");
      const open = ref({});

      const groups = computed(() => {
        const q = query.value.trim().toLowerCase();
        const match = (t) => !q || `${t.label} ${t.description || ""} ${t.packageName || ""}`.toLowerCase().includes(q);
        const list = (props.themes || []).filter(match);
        const out = [];
        for (const [id, label] of MOCHI_GROUPS) {
          const items = list.filter((t) => t.source === "mochi" && t.category === id);
          if (items.length) out.push({ id, label, items });
        }
        const otherMochi = list.filter((t) => t.source === "mochi" && !MOCHI_GROUPS.some(([id]) => id === t.category));
        if (otherMochi.length) out.push({ id: "mochi-other", label: "🍡 Mochi", items: otherMochi });
        const vs = list.filter((t) => t.source === "vscode-builtin");
        if (vs.length) out.push({ id: "vscode-builtin", label: "🧩 VS Code — Built-in", items: vs });
        const ext = list.filter((t) => t.source === "extension");
        if (ext.length) out.push({ id: "extension", label: "📦 Installed Extensions (.vsix)", items: ext });
        const custom = list.filter((t) => t.source === "custom" || !t.source);
        if (custom.length) out.push({ id: "custom", label: "🎨 Imported Themes", items: custom });
        return out;
      });

      const activeGroup = computed(() => {
        const a = props.activeTheme;
        if (!a) return "";
        const g = groups.value.find((x) => x.items.some((t) => t.id === a.id));
        return g ? g.id : "";
      });
      const isOpen = (id) => (
        open.value[id] !== undefined
          ? open.value[id]
          : Boolean(query.value) || id === activeGroup.value || id === "vscode-builtin"
      );
      function toggle(id) {
        open.value = { ...open.value, [id]: !isOpen(id) };
      }
      const allOpen = computed(() => groups.value.every((g) => isOpen(g.id)));
      function toggleAll() {
        const to = !allOpen.value;
        const next = {};
        for (const g of groups.value) next[g.id] = to;
        next.marketplace = to;
        open.value = next;
      }

      const installedExt = computed(() => new Set((props.themes || []).filter((t) => t.source === "extension").map((t) => String(t.extId || "").toLowerCase())));
      const marketplace = computed(() =>
        MARKETPLACE.filter((m) => !query.value.trim() || m.label.toLowerCase().includes(query.value.trim().toLowerCase())).map((m) => ({
          ...m,
          installed: m.ns ? installedExt.value.has(`${m.ns}.${m.name}`.toLowerCase()) : false
        }))
      );

      const swatchStyle = (t) => {
        const c = (t.swatch || []).filter(Boolean);
        if (!c.length) return {};
        const step = 100 / c.length;
        return { background: `linear-gradient(90deg, ${c.map((x, i) => `${x} ${i * step}%, ${x} ${(i + 1) * step}%`).join(", ")})` };
      };
      const icon = (t) => (t.mochi && t.mochi.dark) || t.uiTheme === "vs-dark" || t.uiTheme === "hc-black" ? "🌙" : t.source === "mochi" ? "🎀" : "☀️";

      return { query, groups, isOpen, toggle, allOpen, toggleAll, marketplace, swatchStyle, icon, total: computed(() => (props.themes || []).length) };
    },
    template: `
      <div class="theme-gallery">
        <div class="theme-gallery-bar">
          <input v-model="query" class="search-input theme-gallery-search" type="search" placeholder="Search themes…" />
          <button type="button" class="tool-pill pill-load" @click="toggleAll">{{ allOpen ? '▴ Collapse all' : '▾ Expand all' }}</button>
        </div>
        <div v-for="g in groups" :key="g.id" class="theme-group">
          <button type="button" class="theme-group-head" @click="toggle(g.id)">
            <span>{{ isOpen(g.id) ? '▾' : '▸' }}</span> <span>{{ g.label }}</span> <span class="theme-group-count" data-i18n-skip>{{ g.items.length }}</span>
          </button>
          <div v-if="isOpen(g.id)" class="theme-grid">
            <div
              v-for="th in g.items"
              :key="th.id"
              class="theme-card"
              :class="{ selected: activeTheme && activeTheme.id === th.id }"
              :title="th.description || th.packageName || th.label"
              role="button"
              tabindex="0"
              @click="$emit('apply', th)"
              @keydown.enter="$emit('apply', th)"
            >
              <span class="theme-swatch" :style="swatchStyle(th)"></span>
              <span class="theme-card-name" data-i18n-skip>{{ icon(th) }} {{ th.label }}</span>
              <button
                v-if="th.source === 'custom' && th.dirName"
                type="button"
                class="mini-icon-btn theme-card-del"
                title="Remove Custom Theme"
                @click.stop="$emit('delete', th.dirName)"
              >×</button>
            </div>
          </div>
        </div>
        <div class="theme-group">
          <button type="button" class="theme-group-head" @click="toggle('marketplace')">
            <span>{{ isOpen('marketplace') ? '▾' : '▸' }}</span> <span>🛒 VS Code Marketplace (Open VSX)</span>
          </button>
          <div v-if="isOpen('marketplace')" class="theme-market">
            <div v-for="m in marketplace" :key="m.label" class="theme-market-row">
              <span class="theme-card-name" data-i18n-skip>{{ m.label }}</span>
              <span v-if="m.installed" class="theme-market-ok">✓ Installed</span>
              <button v-else-if="m.ns" type="button" class="tool-pill pill-new" :disabled="busy" @click="$emit('install', { id: m.ns + '.' + m.name, namespace: m.ns, extName: m.name, name: m.name })">⬇ Install</button>
              <button v-else type="button" class="tool-pill pill-load" @click="$emit('search', m.search)">🔎 Search</button>
            </div>
            <p class="mbb-debug-note">Any color theme .vsix works: install it in Extensions or import it here; its themes join this list.</p>
          </div>
        </div>
      </div>
    `
  });
});
