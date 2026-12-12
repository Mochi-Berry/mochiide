window.__MBB.define("components/workbench/ExplorerOutline", (require, _exports, module) => {
  const { computed, defineComponent, nextTick, reactive, ref, watch, onBeforeUnmount } = window.Vue;
  const { KIND, extractSymbols, symbolAtLine } = require("services/outlineSymbols");

  /* Explorer › OUTLINE, like VS Code: the symbol tree of the active editor. Click = reveal,
   * Follow Cursor highlights the symbol at the cursor, Filter on Type, Sort By
   * Position / Name / Category, Collapse All, keyboard (↑ ↓ ← → Enter Home End). */
  const SORTS = ["position", "name", "kind"];
  const KIND_ORDER = ["module", "namespace", "class", "interface", "struct", "enum", "type", "constructor", "method", "function", "property", "field", "object", "array", "constant", "variable", "key", "string", "number", "boolean", "heading", "selector", "tag", "event"];
  const KIND_COLOR = {
    class: "#ee9d28", enum: "#ee9d28", struct: "#ee9d28", event: "#ee9d28",
    method: "#b180d7", function: "#b180d7", constructor: "#b180d7", module: "#b180d7",
    interface: "#75beff", variable: "#75beff", field: "#75beff", property: "#75beff", type: "#75beff",
    constant: "#c5c5c5", key: "#c5c5c5", string: "#c5c5c5", number: "#c5c5c5", boolean: "#c5c5c5",
    namespace: "#c5c5c5", object: "#c5c5c5", array: "#c5c5c5", heading: "#c5c5c5", tag: "#75beff", selector: "#ee9d28"
  };
  const store = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };
  const load = (k, d) => { try { const v = window.localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };

  module.exports = defineComponent({
    name: "ExplorerOutline",
    props: {
      file: { type: Object, default: null },
      fileKey: { type: String, default: "" },
      cursorLine: { type: Number, default: 1 },
      open: { type: Boolean, default: false },
      bodyHeight: { type: Number, default: 220 }
    },
    emits: ["toggle", "jump", "sash-down"],
    setup(props, { emit }) {
      const followCursor = ref(load("mbbide_outline_follow", "1") === "1");
      const filterOnType = ref(load("mbbide_outline_filter", "1") === "1");
      const sortBy = ref(SORTS.includes(load("mbbide_outline_sort", "position")) ? load("mbbide_outline_sort", "position") : "position");
      const collapsed = reactive({});
      const filterText = ref("");
      const focusedId = ref("");
      const menuOpen = ref(false);
      const menuStyle = ref({});
      const listRef = ref(null);
      const roots = ref([]);

      const supported = computed(() => {
        const f = props.file;
        return Boolean(f && !f.isGitDiff && !f.isExtensionTab && !f.mediaKind && typeof f.content === "string");
      });
      let timer = 0;
      function rebuild() {
        clearTimeout(timer);
        timer = setTimeout(() => {
          roots.value = supported.value ? extractSymbols(props.file.content, props.file.path, props.file.lang) : [];
        }, 200);
      }
      watch(() => [props.open, props.fileKey, props.file && props.file.content], () => { if (props.open) rebuild(); }, { immediate: true });
      watch(() => props.fileKey, () => { for (const k of Object.keys(collapsed)) delete collapsed[k]; filterText.value = ""; });
      onBeforeUnmount(() => clearTimeout(timer));

      function sorted(list) {
        if (sortBy.value === "name") return [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        if (sortBy.value === "kind") return [...list].sort((a, b) => (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) || a.line - b.line);
        return list;
      }
      const needle = computed(() => filterText.value.trim().toLowerCase());
      function matches(n) {
        if (!needle.value) return true;
        if (n.name.toLowerCase().includes(needle.value)) return true;
        return n.children.some(matches);
      }
      const rows = computed(() => {
        const out = [];
        const walk = (list, depth) => {
          for (const n of sorted(list)) {
            if (!matches(n)) continue;
            const hasKids = n.children.length > 0;
            const isOpen = needle.value ? true : !collapsed[n.id];
            out.push({ n, depth, hasKids, isOpen });
            if (hasKids && isOpen) walk(n.children, depth + 1);
          }
        };
        walk(roots.value, 0);
        return out;
      });
      const activeId = computed(() => {
        if (!followCursor.value) return "";
        const s = symbolAtLine(roots.value, props.cursorLine);
        return s ? s.id : "";
      });
      watch(activeId, (id) => {
        if (!id || !props.open) return;
        nextTick(() => {
          const el = listRef.value && listRef.value.querySelector(`[data-sym="${id}"]`);
          if (el) el.scrollIntoView({ block: "nearest" });
        });
      });

      function reveal(n) {
        focusedId.value = n.id;
        emit("jump", { key: props.fileKey, startIdx: n.startIdx, length: n.length, line: n.line });
      }
      function toggleNode(n) { collapsed[n.id] = !collapsed[n.id]; }
      function collapseAll() {
        const walk = (list) => { for (const n of list) { if (n.children.length) { collapsed[n.id] = true; walk(n.children); } } };
        walk(roots.value);
      }
      function onKey(e) {
        const list = rows.value;
        if (!list.length) return;
        let i = list.findIndex((r) => r.n.id === focusedId.value);
        const go = (j) => {
          const r = list[Math.max(0, Math.min(list.length - 1, j))];
          focusedId.value = r.n.id;
          nextTick(() => { const el = listRef.value && listRef.value.querySelector(`[data-sym="${r.n.id}"]`); if (el) el.scrollIntoView({ block: "nearest" }); });
        };
        const k = e.key;
        if (k === "ArrowDown") { e.preventDefault(); go(i + 1); }
        else if (k === "ArrowUp") { e.preventDefault(); go(i < 0 ? list.length - 1 : i - 1); }
        else if (k === "Home") { e.preventDefault(); go(0); }
        else if (k === "End") { e.preventDefault(); go(list.length - 1); }
        else if (k === "PageDown") { e.preventDefault(); go(i + 10); }
        else if (k === "PageUp") { e.preventDefault(); go(i - 10); }
        else if (k === "ArrowRight" && i >= 0) {
          e.preventDefault();
          const r = list[i];
          if (r.hasKids && !r.isOpen) collapsed[r.n.id] = false; else if (r.hasKids) go(i + 1);
        } else if (k === "ArrowLeft" && i >= 0) {
          e.preventDefault();
          const r = list[i];
          if (r.hasKids && r.isOpen && !needle.value) collapsed[r.n.id] = true;
          else { for (let j = i - 1; j >= 0; j -= 1) if (list[j].depth < r.depth) { go(j); break; } }
        } else if ((k === "Enter" || k === " ") && i >= 0) { e.preventDefault(); reveal(list[i].n); }
        else if (k === "Escape") { if (filterText.value) { e.preventDefault(); filterText.value = ""; } }
        else if (k === "Backspace" && filterOnType.value && filterText.value) { e.preventDefault(); filterText.value = filterText.value.slice(0, -1); }
        else if (filterOnType.value && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          filterText.value += k;
        }
      }

      function toggleMenu(e) {
        menuOpen.value = !menuOpen.value;
        if (!menuOpen.value) return;
        const r = e.currentTarget.getBoundingClientRect();
        const w = Math.min(220, window.innerWidth - 8);
        menuStyle.value = { left: Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4)) + "px", top: r.bottom + 2 + "px", width: w + "px" };
      }
      function setFollow() { followCursor.value = !followCursor.value; store("mbbide_outline_follow", followCursor.value ? "1" : "0"); menuOpen.value = false; }
      function setFilter() { filterOnType.value = !filterOnType.value; store("mbbide_outline_filter", filterOnType.value ? "1" : "0"); if (!filterOnType.value) filterText.value = ""; menuOpen.value = false; }
      function setSort(s) { sortBy.value = s; store("mbbide_outline_sort", s); menuOpen.value = false; }
      function onDocDown(e) {
        if (!menuOpen.value) return;
        if (e.target && e.target.closest && (e.target.closest(".outline-menu") || e.target.closest(".outline-more"))) return;
        menuOpen.value = false;
      }
      window.addEventListener("pointerdown", onDocDown, true);
      onBeforeUnmount(() => window.removeEventListener("pointerdown", onDocDown, true));

      const kindInfo = (k) => KIND[k] || KIND.variable || { codicon: "symbol-variable", emoji: "🔹", label: k };
      const fileName = computed(() => String(props.file?.path || "").split("/").pop());
      return {
        KIND, KIND_COLOR, kindInfo, followCursor, filterOnType, sortBy, filterText, focusedId, menuOpen, menuStyle, listRef,
        roots, rows, activeId, supported, fileName, reveal, toggleNode, collapseAll, onKey, toggleMenu, setFollow, setFilter, setSort
      };
    },
    template: `
      <section class="explorer-pane outline-pane" :class="{ open }">
        <div class="explorer-pane-sash" v-if="open" @pointerdown="$emit('sash-down', $event)" aria-hidden="true"></div>
        <div class="explorer-section-header pane-header" :class="{ expanded: open }" role="button" tabindex="0" :aria-expanded="open ? 'true' : 'false'" @click="$emit('toggle')" @keydown.enter.prevent="$emit('toggle')" @keydown.space.prevent="$emit('toggle')">
          <span class="section-twistie" aria-hidden="true"><span class="ico-emoji">{{ open ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
          <span class="section-title">OUTLINE</span>
          <div v-if="open" class="section-actions" @click.stop>
            <button type="button" class="vs-action" title="Collapse All" aria-label="Collapse All" @click="collapseAll"><span class="ico-emoji" aria-hidden="true">📦</span><i class="ico-code codicon codicon-collapse-all" aria-hidden="true"></i></button>
            <button type="button" class="vs-action outline-more" title="More Actions..." aria-label="More Actions..." @click="toggleMenu"><span class="ico-emoji" aria-hidden="true">…</span><i class="ico-code codicon codicon-ellipsis" aria-hidden="true"></i></button>
          </div>
        </div>
        <div v-if="open" class="explorer-pane-body" :style="{ height: bodyHeight + 'px' }">
          <div v-if="!file" class="pane-empty">There are no editors open that can provide outline information.</div>
          <div v-else-if="!supported || !roots.length" class="pane-empty">{{ supported ? "No symbols found in document '" + fileName + "'" : 'The active editor cannot provide outline information.' }}</div>
          <template v-else>
            <div v-if="filterText" class="pane-filter-chip"><span class="ico-emoji" aria-hidden="true">🔎</span><i class="ico-code codicon codicon-filter" aria-hidden="true"></i> <span data-i18n-skip>{{ filterText }}</span></div>
            <ul ref="listRef" class="outline-tree" tabindex="0" role="tree" aria-label="Outline" @keydown="onKey">
              <li
                v-for="r in rows"
                :key="r.n.id"
                :data-sym="r.n.id"
                class="tree-row outline-row"
                :class="{ 'outline-active': activeId === r.n.id, 'tree-focused': focusedId === r.n.id }"
                role="treeitem"
                :aria-expanded="r.hasKids ? (r.isOpen ? 'true' : 'false') : null"
                :title="r.n.name + (r.n.detail ? ' ' + r.n.detail : '') + ' — ' + kindInfo(r.n.kind).label + ', line ' + r.n.line"
                @click="reveal(r.n)"
              >
                <span v-for="i in r.depth" :key="i" class="tree-indent" aria-hidden="true"></span>
                <span class="tree-twistie" aria-hidden="true" @click.stop="r.hasKids && toggleNode(r.n)"><template v-if="r.hasKids"><span class="ico-emoji">{{ r.isOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="r.isOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></template></span>
                <span class="tree-icon ico-emoji" aria-hidden="true">{{ kindInfo(r.n.kind).emoji }}</span><i class="tree-icon ico-code codicon" :class="'codicon-' + kindInfo(r.n.kind).codicon" :style="{ color: KIND_COLOR[r.n.kind] }" aria-hidden="true"></i>
                <span class="tree-label outline-name" data-i18n-skip>{{ r.n.name }}</span>
                <span v-if="r.n.detail" class="outline-detail" data-i18n-skip>{{ r.n.detail }}</span>
              </li>
            </ul>
          </template>
        </div>
        <teleport to="body">
          <div v-if="menuOpen" class="outline-menu pastel-popup-menu panel-views-menu" :style="menuStyle" role="menu" aria-label="Outline">
            <button type="button" role="menuitemcheckbox" class="panel-views-row" :aria-checked="followCursor ? 'true' : 'false'" @click="setFollow"><span class="panel-views-check" aria-hidden="true"><i v-if="followCursor" class="ico-code codicon codicon-check"></i><span class="ico-emoji">{{ followCursor ? '✓' : '' }}</span></span><span></span><span class="panel-views-label">Follow Cursor</span></button>
            <button type="button" role="menuitemcheckbox" class="panel-views-row" :aria-checked="filterOnType ? 'true' : 'false'" @click="setFilter"><span class="panel-views-check" aria-hidden="true"><i v-if="filterOnType" class="ico-code codicon codicon-check"></i><span class="ico-emoji">{{ filterOnType ? '✓' : '' }}</span></span><span></span><span class="panel-views-label">Filter on Type</span></button>
            <div class="popup-divider"></div>
            <button v-for="s in [['position', 'Sort By: Position'], ['name', 'Sort By: Name'], ['kind', 'Sort By: Category']]" :key="s[0]" type="button" role="menuitemradio" class="panel-views-row" :aria-checked="sortBy === s[0] ? 'true' : 'false'" @click="setSort(s[0])"><span class="panel-views-check" aria-hidden="true"><i v-if="sortBy === s[0]" class="ico-code codicon codicon-check"></i><span class="ico-emoji">{{ sortBy === s[0] ? '✓' : '' }}</span></span><span></span><span class="panel-views-label">{{ s[1] }}</span></button>
          </div>
        </teleport>
      </section>
    `
  });
});
