window.__MBB.define("components/workbench/ExplorerTimeline", (require, _exports, module) => {
  const { computed, defineComponent, ref, watch, onBeforeUnmount, onMounted } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const { localHistory } = require("services/localHistory");
  const { unifiedDiff } = require("services/lineDiff");

  /* Explorer › TIMELINE, like VS Code: the active file's history from two sources —
   * Git History (commits that touched the file, following renames) and Local History (every
   * save, kept in this browser/WebView). Click = diff; Local History entries can be restored
   * or deleted; Git entries can copy their commit id. Filter menu picks the sources. */
  const store = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };
  const load = (k, d) => { try { const v = window.localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };

  /** VS Code's short relative time: now, 5 mins, 2 hrs, 3 days, 2 wks, 4 mos, 1 yr */
  function ago(t) {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 45) return "now";
    const min = Math.round(s / 60);
    if (min < 60) return `${min} ${min === 1 ? "min" : "mins"}`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} ${h === 1 ? "hr" : "hrs"}`;
    const d = Math.round(h / 24);
    if (d < 7) return `${d} ${d === 1 ? "day" : "days"}`;
    const w = Math.round(d / 7);
    if (d < 30) return `${w} ${w === 1 ? "wk" : "wks"}`;
    const mo = Math.round(d / 30);
    if (d < 365) return `${mo} ${mo === 1 ? "mo" : "mos"}`;
    const y = Math.round(d / 365);
    return `${y} ${y === 1 ? "yr" : "yrs"}`;
  }

  module.exports = defineComponent({
    name: "ExplorerTimeline",
    props: {
      file: { type: Object, default: null },
      fileKey: { type: String, default: "" },
      projectName: { type: String, default: "" },
      open: { type: Boolean, default: false },
      bodyHeight: { type: Number, default: 200 }
    },
    emits: ["toggle", "open-diff", "restore", "sash-down"],
    setup(props, { emit }) {
      const showGit = ref(load("mbbide_timeline_git", "1") === "1");
      const showLocal = ref(load("mbbide_timeline_local", "1") === "1");
      const local = ref([]);
      const commits = ref([]);
      const gitError = ref("");
      const loading = ref(false);
      const menuOpen = ref(false);
      const menuStyle = ref({});
      const focusedId = ref("");

      const supported = computed(() => {
        const f = props.file;
        return Boolean(f && f.path && !f.isGitDiff && !f.isExtensionTab);
      });
      const path = computed(() => String(props.file?.path || "").replace(/^\/+/, ""));
      let token = 0;
      async function refresh() {
        if (!props.open || !supported.value) { local.value = []; commits.value = []; return; }
        const my = ++token;
        loading.value = true;
        const p = path.value;
        const [loc, git] = await Promise.all([
          localHistory.list(props.projectName, p),
          apiClient.getScmFileLog(p, 50).catch((err) => ({ ok: false, commits: [], error: String(err && err.message ? err.message : err) }))
        ]);
        if (my !== token) return;
        local.value = loc;
        commits.value = git && git.ok ? git.commits : [];
        gitError.value = git && !git.ok ? String(git.error || "") : "";
        loading.value = false;
      }
      watch(() => [props.open, props.fileKey, path.value], refresh, { immediate: true });
      const onLocal = (e) => { if (e && e.detail && String(e.detail.path || "") === path.value) refresh(); };
      const onScm = () => refresh();
      onMounted(() => { window.addEventListener("mbbide:local-history", onLocal); window.addEventListener("mbbide:scm-refresh", onScm); });
      onBeforeUnmount(() => { window.removeEventListener("mbbide:local-history", onLocal); window.removeEventListener("mbbide:scm-refresh", onScm); });

      const items = computed(() => {
        const out = [];
        if (showLocal.value) for (const e of local.value) out.push({ id: "l" + e.id, kind: "local", label: e.source || "File Saved", desc: "", at: e.at, entry: e });
        if (showGit.value) for (const c of commits.value) out.push({ id: "g" + c.hash, kind: "git", label: c.subject || c.short, desc: c.author, at: c.at, commit: c });
        return out.sort((a, b) => b.at - a.at);
      });

      const baseName = computed(() => path.value.split("/").pop());
      async function openItem(it) {
        focusedId.value = it.id;
        if (it.kind === "local") {
          const when = new Date(it.at).toLocaleString();
          const text = unifiedDiff(it.entry.content, props.file?.content ?? "", `${baseName.value} (Local History · ${when})`, `${baseName.value} (current)`);
          emit("open-diff", { key: `__gitdiff__:local:${it.entry.id}:${path.value}`, title: `${baseName.value} (${it.label} · ${ago(it.at)}) ↔ current`, content: text, path: path.value });
          return;
        }
        let text = "";
        try {
          const r = await apiClient.getScmCommitDiff(path.value, it.commit.hash);
          text = r && r.diff ? r.diff : `// ${it.commit.short}: no change to ${path.value}\n`;
        } catch (err) {
          text = `// Unable to load ${it.commit.short}\n// ${String(err && err.message ? err.message : err)}\n`;
        }
        emit("open-diff", { key: `__gitdiff__:commit:${it.commit.short}:${path.value}`, title: `${baseName.value} (${it.commit.short})`, content: text, path: path.value });
      }
      function restore(it) {
        emit("restore", { key: props.fileKey, content: it.entry.content, path: path.value });
      }
      async function removeLocal(it) {
        await localHistory.remove(it.entry.id);
        refresh();
      }
      async function copyCommit(it) {
        try { await navigator.clipboard.writeText(it.commit.hash); } catch { /* clipboard blocked */ }
      }
      function onKey(e) {
        const list = items.value;
        if (!list.length) return;
        const i = list.findIndex((x) => x.id === focusedId.value);
        if (e.key === "ArrowDown") { e.preventDefault(); focusedId.value = list[Math.min(list.length - 1, i + 1)].id; }
        else if (e.key === "ArrowUp") { e.preventDefault(); focusedId.value = list[Math.max(0, i < 0 ? list.length - 1 : i - 1)].id; }
        else if (e.key === "Home") { e.preventDefault(); focusedId.value = list[0].id; }
        else if (e.key === "End") { e.preventDefault(); focusedId.value = list[list.length - 1].id; }
        else if ((e.key === "Enter" || e.key === " ") && i >= 0) { e.preventDefault(); openItem(list[i]); }
      }
      function toggleMenu(e) {
        menuOpen.value = !menuOpen.value;
        if (!menuOpen.value) return;
        const r = e.currentTarget.getBoundingClientRect();
        const w = Math.min(220, window.innerWidth - 8);
        const top = r.bottom + 120 > window.innerHeight ? { bottom: window.innerHeight - r.top + 2 + "px" } : { top: r.bottom + 2 + "px" };
        menuStyle.value = { left: Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4)) + "px", width: w + "px", ...top };
      }
      function toggleSource(which) {
        if (which === "git") { showGit.value = !showGit.value; store("mbbide_timeline_git", showGit.value ? "1" : "0"); }
        else { showLocal.value = !showLocal.value; store("mbbide_timeline_local", showLocal.value ? "1" : "0"); }
      }
      function onDocDown(e) {
        if (!menuOpen.value) return;
        if (e.target && e.target.closest && (e.target.closest(".timeline-menu") || e.target.closest(".timeline-filter"))) return;
        menuOpen.value = false;
      }
      window.addEventListener("pointerdown", onDocDown, true);
      onBeforeUnmount(() => window.removeEventListener("pointerdown", onDocDown, true));

      return { showGit, showLocal, items, loading, gitError, supported, menuOpen, menuStyle, focusedId, ago, refresh, openItem, restore, removeLocal, copyCommit, onKey, toggleMenu, toggleSource };
    },
    template: `
      <section class="explorer-pane timeline-pane" :class="{ open }">
        <div class="explorer-pane-sash" v-if="open" @pointerdown="$emit('sash-down', $event)" aria-hidden="true"></div>
        <div class="explorer-section-header pane-header" :class="{ expanded: open }" role="button" tabindex="0" :aria-expanded="open ? 'true' : 'false'" @click="$emit('toggle')" @keydown.enter.prevent="$emit('toggle')" @keydown.space.prevent="$emit('toggle')">
          <span class="section-twistie" aria-hidden="true"><span class="ico-emoji">{{ open ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="open ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
          <span class="section-title">TIMELINE</span>
          <div v-if="open" class="section-actions" @click.stop>
            <button type="button" class="vs-action" title="Refresh" aria-label="Refresh" @click="refresh"><span class="ico-emoji" aria-hidden="true">🔄</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
            <button type="button" class="vs-action timeline-filter" title="Filter Timeline" aria-label="Filter Timeline" @click="toggleMenu"><span class="ico-emoji" aria-hidden="true">🔽</span><i class="ico-code codicon codicon-filter" aria-hidden="true"></i></button>
          </div>
        </div>
        <div v-if="open" class="explorer-pane-body" :style="{ height: bodyHeight + 'px' }">
          <div v-if="!supported" class="pane-empty">The active editor cannot provide timeline information.</div>
          <div v-else-if="loading && !items.length" class="pane-empty">Loading timeline…</div>
          <div v-else-if="!items.length" class="pane-empty">No timeline information was provided.<template v-if="gitError && showGit"><br /><small data-i18n-skip>{{ gitError.split('\\n')[0] }}</small></template></div>
          <ul v-else class="timeline-list" tabindex="0" role="list" aria-label="Timeline" @keydown="onKey">
            <li
              v-for="it in items"
              :key="it.id"
              class="tree-row timeline-row"
              :class="{ 'tree-focused': focusedId === it.id }"
              :title="(it.kind === 'git' ? it.commit.short + ' · ' + it.desc + ' · ' : '') + new Date(it.at).toLocaleString()"
              @click="openItem(it)"
            >
              <span class="tree-icon ico-emoji" aria-hidden="true">{{ it.kind === 'git' ? '🌿' : '💾' }}</span><i class="tree-icon ico-code codicon" :class="it.kind === 'git' ? 'codicon-git-commit' : 'codicon-circle-outline'" aria-hidden="true"></i>
              <span class="timeline-label" :data-i18n-skip="it.kind === 'git' ? '' : null">{{ it.label }}</span>
              <span v-if="it.desc" class="timeline-desc" data-i18n-skip>{{ it.desc }}</span>
              <span class="timeline-actions" @click.stop>
                <template v-if="it.kind === 'local'">
                  <button type="button" class="vs-action" title="Restore Contents" aria-label="Restore Contents" @click="restore(it)"><span class="ico-emoji" aria-hidden="true">↩️</span><i class="ico-code codicon codicon-discard" aria-hidden="true"></i></button>
                  <button type="button" class="vs-action" title="Delete" aria-label="Delete" @click="removeLocal(it)"><span class="ico-emoji" aria-hidden="true">🗑️</span><i class="ico-code codicon codicon-trash" aria-hidden="true"></i></button>
                </template>
                <button v-else type="button" class="vs-action" title="Copy Commit ID" aria-label="Copy Commit ID" @click="copyCommit(it)"><span class="ico-emoji" aria-hidden="true">📋</span><i class="ico-code codicon codicon-copy" aria-hidden="true"></i></button>
              </span>
              <span class="timeline-time">{{ ago(it.at) }}</span>
            </li>
          </ul>
        </div>
        <teleport to="body">
          <div v-if="menuOpen" class="timeline-menu pastel-popup-menu panel-views-menu" :style="menuStyle" role="menu" aria-label="Filter Timeline">
            <button type="button" role="menuitemcheckbox" class="panel-views-row" :aria-checked="showGit ? 'true' : 'false'" @click="toggleSource('git')"><span class="panel-views-check" aria-hidden="true"><i v-if="showGit" class="ico-code codicon codicon-check"></i><span class="ico-emoji">{{ showGit ? '✓' : '' }}</span></span><span></span><span class="panel-views-label">Git History</span></button>
            <button type="button" role="menuitemcheckbox" class="panel-views-row" :aria-checked="showLocal ? 'true' : 'false'" @click="toggleSource('local')"><span class="panel-views-check" aria-hidden="true"><i v-if="showLocal" class="ico-code codicon codicon-check"></i><span class="ico-emoji">{{ showLocal ? '✓' : '' }}</span></span><span></span><span class="panel-views-label">Local History</span></button>
          </div>
        </teleport>
      </section>
    `
  });
});
