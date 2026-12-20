window.__MBB.define("components/modals/CommandPalette", (_require, _exports, module) => {
  const { defineComponent, computed, nextTick, ref, watch } = window.Vue;

  const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
  }

  /* VS Code-style fuzzy match: subsequence + a score (contiguous runs, word starts, camelCase
   * boundaries and matches near the beginning win). Any start position for the first character
   * is tried and the best-scoring alignment is kept, so "set" prefers "Settings" over "Close".
   * Returns { score, indexes } or null. */
  function fuzzy(text, query) {
    const t = String(text || "");
    const q = String(query || "").trim().toLowerCase();
    if (!q) return { score: 0, indexes: [] };
    const lower = t.toLowerCase();
    let best = null;
    let from = 0;
    while (from < lower.length) {
      const first = lower.indexOf(q[0], from);
      if (first === -1) break;
      const hit = align(q, lower, t, first);
      if (hit && (!best || hit.score > best.score)) best = hit;
      from = first + 1;
    }
    return best;
  }

  function align(q, lower, t, start) {
    const indexes = [start];
    let last = start;
    for (let qi = 1; qi < q.length; qi += 1) {
      const at = lower.indexOf(q[qi], last + 1);
      if (at === -1) return null;
      indexes.push(at);
      last = at;
    }
    let score = 0;
    for (let i = 0; i < indexes.length; i += 1) {
      const at = indexes[i];
      const prev = at > 0 ? t[at - 1] : "/";
      const wordStart = at === 0 || /[\s_\-./\\:@]/.test(prev);
      const camel = at > 0 && /[a-z0-9]/.test(prev) && /[A-Z]/.test(t[at]);
      const contiguous = i > 0 && at === indexes[i - 1] + 1;
      if (wordStart) score += 8;
      if (camel) score += 6;
      if (contiguous) score += 12;
      if (at < 6) score += 2;
      if (prev === "/" || prev === ".") score += 4;
      const gap = i === 0 ? at : at - indexes[i - 1] - 1;
      score -= Math.min(4, gap);
    }
    return { score, indexes };
  }

  function highlight(text, indexes) {
    if (!indexes || !indexes.length) return escapeHtml(text);
    const set = new Set(indexes);
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
      const ch = escapeHtml(text[i]);
      out += set.has(i) ? `<mark>${ch}</mark>` : ch;
    }
    return out;
  }

  function fileIcon(f) {
    const ext = String((f.path || "").split(".").pop() || "").toLowerCase();
    if (f.mediaKind) return "🖼️";
    return { js: "📜", mjs: "📜", json: "🧾", md: "📝", css: "🎨", html: "🌐", vue: "💚", ts: "📘", py: "🐍", sh: "🐚", txt: "📄", mb: "🍡", c: "🔧", h: "🔧" }[ext] || "📄";
  }

  function kindIcon(kind) {
    return { function: "ƒ", method: "ƒ", class: "C", variable: "x", constant: "x", section: "#", heading: "#", property: "p" }[kind] || "ƒ";
  }

  function webLabel(queryText) {
    try {
      const i18n = window.__MBB_I18N;
      if (i18n && typeof i18n.t === "function") {
        const out = i18n.t("ui.search_the_internet_for_query", { query: queryText }, `Search the internet for "${queryText}"`);
        if (out && out !== "ui.search_the_internet_for_query") return out;
      }
    } catch { /* not booted yet */ }
    return `Search the internet for "${queryText}"`;
  }

  module.exports = defineComponent({
    name: "CommandPalette",
    props: {
      open: { type: Boolean, default: false },
      mode: { type: String, default: "file" }, // "file" | "command"
      files: { type: Array, default: () => [] },
      commands: { type: Array, default: () => [] },
      symbols: { type: Array, default: () => [] },
      helpItems: { type: Array, default: () => [] },
      /* a VS Code quick pick (e.g. the >< remote indicator): its own list, shown with mode "quick" */
      quickItems: { type: Array, default: () => [] },
      quickPlaceholder: { type: String, default: "Select an option to open a Remote Window" }
    },
    emits: ["close", "open-file", "run-command", "open-symbol", "search-web", "goto-line"],
    setup(props, { emit }) {
      const query = ref("");
      const sel = ref(0);
      const listRef = ref(null);
      const inputRef = ref(null);

      watch(
        () => props.open,
        (open) => {
          if (!open) return;
          query.value = ({ command: ">", goto: ":", symbol: "@", help: "?" })[props.mode] || "";
          sel.value = 0;
          nextTick(() => {
            const el = inputRef.value;
            if (el) {
              el.focus();
              el.select();
            }
          });
        }
      );

      const prefix = computed(() => {
        const first = String(query.value || "").trimStart()[0] || "";
        return [">", "@", "#", "?", ":"].includes(first) ? first : "";
      });
      const term = computed(() => {
        const q = String(query.value || "");
        const raw = prefix.value ? q.slice(q.indexOf(prefix.value) + 1) : q;
        return raw.replace(/^\s+/, "").trim();
      });
      const activeMode = computed(() => {
        if (prefix.value === ">") return "command";
        if (prefix.value === "@") return "symbol-file";
        if (prefix.value === "#") return "symbol-workspace";
        if (prefix.value === "?") return "help";
        if (prefix.value === ":") return "goto-line";
        if (props.mode === "quick") return "quick";
        return "file";
      });

      const results = computed(() => {
        const t = term.value;
        const rows = [];
        if (activeMode.value === "quick") {
          for (const it of props.quickItems) {
            const hit = t ? fuzzy(it.title, t) : { score: 1, indexes: [] };
            if (t && !hit) continue;
            rows.push({ kind: "command", icon: it.icon || "", codicon: it.codicon || "", label: it.title, desc: it.desc || "", shortcut: "", hl: hit ? highlight(it.title, hit.indexes) : escapeHtml(it.title), ref: it, sort: hit ? hit.score : 1, group: it.group || "" });
          }
          if (t) rows.sort((a, b) => b.sort - a.sort);
          return rows;
        }
        if (activeMode.value === "command") {
          // VS Code: a command is found by its title in the UI language and by its English title.
          // Commands contributed by an extension are NOT translated: that text belongs to the
          // extension, it is not in our language packs, and running it through the fuzzy
          // translator corrupted it ("Error Lens" -> "Error Len ", "tools" -> "tool ").
          const i18n = window.__MBB_I18N;
          for (const cmd of props.commands) {
            const fromExtension = Boolean(cmd.extensionId);
            const local = (!fromExtension && i18n && i18n.translateText && i18n.translateText(cmd.title)) || cmd.title;
            const localHit = t ? fuzzy(local, t) : { score: 1, indexes: [] };
            const enHit = t && local !== cmd.title ? fuzzy(cmd.title, t) : null;
            if (t && !localHit && !enHit) continue;
            const best = Math.max(localHit ? localHit.score : 0, enHit ? enHit.score : 0) || 1;
            rows.push({ kind: "command", icon: cmd.icon || "⚙️", label: local, desc: cmd.category || "", shortcut: cmd.shortcut || "", hl: localHit ? highlight(local, localHit.indexes) : escapeHtml(local), ref: cmd, sort: best });
          }
          rows.sort((a, b) => b.sort - a.sort);
        } else if (activeMode.value === "symbol-file" || activeMode.value === "symbol-workspace") {
          const pool = activeMode.value === "symbol-file" ? props.symbols.filter((s) => s.inActiveFile) : props.symbols;
          for (const sym of pool) {
            const hit = t ? fuzzy(sym.name, t) : { score: 1, indexes: [] };
            if (t && !hit) continue;
            rows.push({
              kind: "symbol",
              icon: kindIcon(sym.kind),
              label: sym.name,
              desc: `${sym.kind} · ${sym.path}${sym.line ? `:${sym.line}` : ""}`,
              hl: hit ? highlight(sym.name, hit.indexes) : escapeHtml(sym.name),
              ref: sym,
              sort: hit ? hit.score : 1
            });
          }
          rows.sort((a, b) => b.sort - a.sort);
        } else if (activeMode.value === "goto-line") {
          const m = /^(\d+)(?::(\d+))?$/.exec(t);
          if (m) {
            const line = parseInt(m[1], 10);
            const col = m[2] ? parseInt(m[2], 10) : 1;
            const label = col > 1 ? `Go to Line ${line}, Column ${col}` : `Go to Line ${line}`;
            rows.push({ kind: "goto", icon: "→", label, desc: "current file", hl: escapeHtml(label), ref: { line, col } });
          }
        } else if (activeMode.value === "help") {
          for (const item of props.helpItems) {
            const hit = t ? fuzzy(`${item.label} ${item.shortcut || ""}`, t) : { score: 1, indexes: [] };
            if (t && !hit) continue;
            rows.push({ kind: "help", icon: "⌨", label: item.label, desc: item.desc || "", shortcut: item.shortcut || "", hl: hit ? highlight(item.label, hit.indexes) : escapeHtml(item.label), ref: item, sort: hit ? hit.score : 1 });
          }
          rows.sort((a, b) => b.sort - a.sort);
        } else {
          const scored = [];
          for (const f of props.files) {
            const hit = t ? fuzzy(f.path, t) : null;
            if (t && !hit) continue;
            const score = (hit ? hit.score : 0) + (f.isOpen ? 15 : 0);
            scored.push({ f, hit, score });
          }
          scored.sort((a, b) => b.score - a.score);
          for (const { f, hit } of scored.slice(0, 60)) {
            rows.push({
              kind: "file",
              icon: fileIcon(f),
              label: f.path,
              desc: f.isOpen ? "open" : "",
              hl: hit && hit.indexes ? highlight(f.path, hit.indexes) : escapeHtml(f.path),
              ref: f
            });
          }
        }

        /* "Search the internet" is always available while typing (VS Code has the same idea in the
           quick input); the user wanted the literal words from the prompt. */
        if (t.length >= 2 && (activeMode.value === "file" || activeMode.value === "command")) {
          const label = webLabel(t);
          rows.push({ kind: "web", icon: "🌐", label, desc: "web", hl: escapeHtml(label), ref: { q: t } });
        }
        return rows;
      });

      watch(
        () => results.value.length,
        () => {
          sel.value = 0;
          scrollSelIntoView();
        }
      );

      function scrollSelIntoView() {
        nextTick(() => {
          const list = listRef.value;
          if (!list) return;
          const active = list.children && list.children[Math.min(sel.value, list.children.length - 1)];
          if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
        });
      }

      function move(delta) {
        const n = results.value.length;
        if (!n) return;
        sel.value = (sel.value + delta + n) % n;
        scrollSelIntoView();
      }

      function pick(row) {
        if (!row) return;
        if (row.kind === "command") emit("run-command", row.ref.id);
        else if (row.kind === "file") emit("open-file", row.ref);
        else if (row.kind === "symbol") emit("open-symbol", row.ref);
        else if (row.kind === "goto") emit("goto-line", row.ref);
        else if (row.kind === "web") emit("search-web", row.ref.q);
        emit("close");
      }

      function onKey(event) {
        switch (event.key) {
          case "ArrowDown": event.preventDefault(); move(1); break;
          case "ArrowUp": event.preventDefault(); move(-1); break;
          case "PageDown": event.preventDefault(); move(8); break;
          case "PageUp": event.preventDefault(); move(-8); break;
          case "Home": event.preventDefault(); sel.value = 0; scrollSelIntoView(); break;
          case "End": event.preventDefault(); sel.value = Math.max(0, results.value.length - 1); scrollSelIntoView(); break;
          case "Enter": event.preventDefault(); pick(results.value[sel.value]); break;
          case "Escape": event.preventDefault(); emit("close"); break;
          case "Tab": {
            event.preventDefault();
            const row = results.value[sel.value];
            if (row && (row.kind === "file" || row.kind === "command")) {
              query.value = activeMode.value === "command" ? `>${row.ref.title}` : row.ref.path;
              sel.value = 0;
            }
            break;
          }
          default: break;
        }
      }

      function onRowClick(row) {
        const idx = results.value.indexOf(row);
        if (idx >= 0) sel.value = idx;
        pick(row);
      }

      const modeLabel = computed(() => {
        switch (activeMode.value) {
          case "command": return "Commands";
          case "symbol-file": return "Symbols in file";
          case "symbol-workspace": return "Symbols in workspace";
          case "help": return "Shortcuts";
          case "goto-line": return "Go to Line";
          case "quick": return "Remote";
          default: return "Files";
        }
      });
      const modeIcon = computed(() => {
        switch (activeMode.value) {
          case "command": return ">";
          case "symbol-file": return "@";
          case "symbol-workspace": return "#";
          case "help": return "?";
          case "goto-line": return ":";
          case "quick": return "><";
          default: return "🔎";
        }
      });
      const placeholder = computed(() => {
        switch (activeMode.value) {
          case "command": return "type a command name";
          case "symbol-file": return "symbol in the open file (@)";
          case "symbol-workspace": return "symbol in the workspace (#)";
          case "help": return "type to filter shortcuts (?)";
          case "goto-line": return "line or line:column (:)";
          case "quick": return props.quickPlaceholder;
          default: return "search files by path, or the internet";
        }
      });

      return {
        query, sel, results, inputRef, listRef,
        activeMode, onKey, onRowClick, modeLabel, modeIcon, placeholder
      };
    },
    template: `
      <div v-if="open" class="mbb-cp-backdrop" @mousedown.self="$emit('close')">
        <div class="mbb-cp" role="dialog" aria-modal="true" aria-label="Command palette">
          <div class="mbb-cp-input-row">
            <span class="mbb-cp-mode" :class="'mbb-cp-mode-' + activeMode" :title="modeLabel">{{ modeIcon }}</span>
            <input
              ref="inputRef"
              class="mbb-cp-input"
              type="text"
              v-model="query"
              spellcheck="false"
              autocomplete="off"
              autocapitalize="off"
              :placeholder="placeholder"
              aria-label="Command palette"
              @keydown="onKey"
            />
            <span class="mbb-cp-badge">{{ modeLabel }}</span>
          </div>
          <ul v-if="results.length" ref="listRef" class="mbb-cp-list">
            <li
              v-for="(row, i) in results"
              :key="row.kind + '-' + i"
              class="mbb-cp-item"
              :class="{ active: i === sel }"
              @mousedown.prevent="onRowClick(row)"
              @mousemove="sel = i"
            >
              <span class="mbb-cp-item-icon" aria-hidden="true"><span :class="row.codicon ? 'ico-emoji' : ''">{{ row.icon }}</span><i v-if="row.codicon" class="ico-code codicon" :class="'codicon-' + row.codicon"></i></span>
              <span class="mbb-cp-item-label" data-i18n-skip v-html="row.hl"></span>
              <span v-if="row.desc" class="mbb-cp-item-desc" data-i18n-skip>{{ row.desc }}</span>
              <span v-if="row.shortcut" class="mbb-cp-item-key" data-i18n-skip>{{ row.shortcut }}</span>
            </li>
          </ul>
          <div v-else class="mbb-cp-empty">No matching results</div>
          <div class="mbb-cp-hint">
            <span>↑↓ navigate</span>
            <span>↵ open</span>
            <span>Esc close</span>
            <span>&gt; commands</span>
            <span>@ symbols (file)</span>
            <span># symbols (workspace)</span>
            <span>? shortcuts</span>
            <span>: line</span>
          </div>
        </div>
      </div>
    `
  });
});
