window.__MBB.define("components/workbench/GitDiffView", (require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { apiClient } = require("services/apiClient");

  /* ------------------------------------------------------------------
   * Unified diff parsing (git diff output) -> hunks with line numbers.
   * ------------------------------------------------------------------ */
  function parseUnifiedDiff(rawText) {
    const lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
    if (lines.length && lines[lines.length - 1] === "") lines.pop(); // final "\n"
    const hunks = [];
    let cur = null;
    let oldNo = 0;
    let newNo = 0;
    let binary = false;
    let isNewFile = false;
    let isDeletedFile = false;

    for (const text of lines) {
      if (/^(warning|hint):\s/.test(text)) continue;
      if (text.startsWith("Binary files ")) { binary = true; continue; }
      if (text.startsWith("new file mode")) { isNewFile = true; continue; }
      if (text.startsWith("deleted file mode")) { isDeletedFile = true; continue; }
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(text);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[3]);
        cur = { header: text, section: (m[5] || "").trim(), oldStart: oldNo, newStart: newNo, rows: [] };
        hunks.push(cur);
        continue;
      }
      if (!cur) continue; // file headers (diff --git, index, ---/+++)
      if (text.startsWith("\\")) continue; // "\ No newline at end of file"
      const sign = text.charAt(0);
      const body = text.slice(1);
      if (sign === "+") {
        cur.rows.push({ type: "add", oldNo: null, newNo: newNo++, text: body });
      } else if (sign === "-") {
        cur.rows.push({ type: "del", oldNo: oldNo++, newNo: null, text: body });
      } else if (sign === " " || text === "") {
        cur.rows.push({ type: "ctx", oldNo: oldNo++, newNo: newNo++, text: body });
      }
    }
    return { hunks, binary, isNewFile, isDeletedFile };
  }

  /* Word-level diff between a deleted and an added line (LCS on tokens). */
  function tokenize(s) {
    return String(s).match(/\s+|[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/g) || [];
  }

  function wordDiff(a, b) {
    const ta = tokenize(a);
    const tb = tokenize(b);
    if (ta.length * tb.length > 40000) {
      return { left: [{ t: a, ch: true }], right: [{ t: b, ch: true }] };
    }
    const dp = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
    for (let i = ta.length - 1; i >= 0; i -= 1) {
      for (let j = tb.length - 1; j >= 0; j -= 1) {
        dp[i][j] = ta[i] === tb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const left = [];
    const right = [];
    const push = (arr, t, ch) => {
      const last = arr[arr.length - 1];
      if (last && last.ch === ch) last.t += t;
      else arr.push({ t, ch });
    };
    let i = 0;
    let j = 0;
    while (i < ta.length && j < tb.length) {
      if (ta[i] === tb[j]) { push(left, ta[i], false); push(right, tb[j], false); i += 1; j += 1; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { push(left, ta[i], true); i += 1; }
      else { push(right, tb[j], true); j += 1; }
    }
    while (i < ta.length) { push(left, ta[i], true); i += 1; }
    while (j < tb.length) { push(right, tb[j], true); j += 1; }
    return { left, right };
  }

  /* Pair consecutive del/add blocks into side-by-side rows. */
  function buildSideBySide(hunk) {
    const out = [];
    const rows = hunk.rows;
    let i = 0;
    while (i < rows.length) {
      const r = rows[i];
      if (r.type === "ctx") {
        out.push({ left: r, right: r, kind: "ctx" });
        i += 1;
        continue;
      }
      const dels = [];
      const adds = [];
      while (i < rows.length && rows[i].type === "del") { dels.push(rows[i]); i += 1; }
      while (i < rows.length && rows[i].type === "add") { adds.push(rows[i]); i += 1; }
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k += 1) {
        const l = dels[k] || null;
        const rr = adds[k] || null;
        let segs = null;
        if (l && rr) segs = wordDiff(l.text, rr.text);
        out.push({ left: l, right: rr, kind: "change", segs });
      }
    }
    return out;
  }

  function buildInline(hunk) {
    const out = [];
    const rows = hunk.rows;
    let i = 0;
    while (i < rows.length) {
      if (rows[i].type === "ctx") { out.push({ row: rows[i] }); i += 1; continue; }
      const dels = [];
      const adds = [];
      while (i < rows.length && rows[i].type === "del") { dels.push(rows[i]); i += 1; }
      while (i < rows.length && rows[i].type === "add") { adds.push(rows[i]); i += 1; }
      const pairs = Math.min(dels.length, adds.length);
      const segsDel = [];
      const segsAdd = [];
      for (let k = 0; k < pairs; k += 1) {
        const s = wordDiff(dels[k].text, adds[k].text);
        segsDel[k] = s.left;
        segsAdd[k] = s.right;
      }
      dels.forEach((d, k) => out.push({ row: d, segs: segsDel[k] || null }));
      adds.forEach((a, k) => out.push({ row: a, segs: segsAdd[k] || null }));
    }
    return out;
  }

  function loadPref(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function savePref(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  module.exports = defineComponent({
    name: "GitDiffView",
    props: {
      file: { type: Object, required: true }
    },
    emits: ["stage", "unstage", "discard", "close", "refresh"],
    setup(props, { emit }) {
      const busy = ref(false);
      const note = ref("");
      const bodyRef = ref(null);
      const rootRef = ref(null);
      const narrow = ref(false);
      const userMode = ref(loadPref("mbbide_diff_mode", ""));
      const collapsed = ref({});
      const currentChange = ref(-1);
      let ro = null;

      const path = computed(() => props.file?.diffPath || String(props.file?.path || "").replace(/ \((Staged|Working Tree)\)$/, ""));
      const staged = computed(() => Boolean(props.file?.diffStaged));
      const parsed = computed(() => parseUnifiedDiff(props.file?.content || ""));
      const hunks = computed(() => parsed.value.hunks);

      const mode = computed(() => {
        if (userMode.value === "inline" || userMode.value === "split") {
          // On a phone-width editor the split view is unreadable; force inline.
          return narrow.value ? "inline" : userMode.value;
        }
        return narrow.value ? "inline" : "split";
      });

      const view = computed(() =>
        hunks.value.map((h, idx) => ({
          idx,
          header: h.header,
          section: h.section,
          oldStart: h.oldStart,
          newStart: h.newStart,
          split: mode.value === "split" ? buildSideBySide(h) : [],
          inline: mode.value === "inline" ? buildInline(h) : []
        }))
      );

      const adds = computed(() => hunks.value.reduce((n, h) => n + h.rows.filter((r) => r.type === "add").length, 0));
      const dels = computed(() => hunks.value.reduce((n, h) => n + h.rows.filter((r) => r.type === "del").length, 0));
      const hasDiff = computed(() => hunks.value.length > 0);

      function setMode(next) {
        userMode.value = next;
        savePref("mbbide_diff_mode", next);
      }

      function toggleHunk(idx) {
        collapsed.value = { ...collapsed.value, [idx]: !collapsed.value[idx] };
      }

      function changeEls() {
        const root = bodyRef.value;
        if (!root) return [];
        return Array.from(root.querySelectorAll("[data-change-start]"));
      }

      function gotoChange(delta) {
        const els = changeEls();
        if (!els.length) return;
        let next = currentChange.value + delta;
        if (next < 0) next = els.length - 1;
        if (next >= els.length) next = 0;
        currentChange.value = next;
        els[next].scrollIntoView({ block: "center" });
        els.forEach((el, i) => el.classList.toggle("diff-focus", i === next));
      }

      async function action(kind) {
        if (busy.value) return;
        busy.value = true;
        note.value = "";
        try {
          if (kind === "stage") await apiClient.stageScmPaths([path.value]);
          else if (kind === "unstage") await apiClient.unstageScmPaths([path.value]);
          else if (kind === "discard") {
            if (!window.confirm(`Discard changes to ${path.value}? This cannot be undone.`)) {
              busy.value = false;
              return;
            }
            await apiClient.discardScmPaths([path.value]);
          }
          emit("refresh");
          window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
          note.value = kind === "discard" ? "Changes discarded." : kind === "stage" ? "Staged." : "Unstaged.";
        } catch (err) {
          note.value = String(err && err.message ? err.message : "Git action failed.");
        } finally {
          busy.value = false;
        }
      }

      function close() {
        emit("close");
      }

      function measure() {
        const w = rootRef.value?.clientWidth || window.innerWidth;
        narrow.value = w < 640;
      }

      /* A row starts a change block if it is changed and the previous row isn't. */
      function isChangeStart(list, i, getKind) {
        if (getKind(list[i]) === "ctx") return false;
        return i === 0 || getKind(list[i - 1]) === "ctx";
      }
      const splitKind = (r) => r.kind;
      const inlineKind = (r) => r.row.type === "ctx" ? "ctx" : "chg";

      watch(() => props.file?.content, () => {
        collapsed.value = {};
        currentChange.value = -1;
        nextTick(() => { if (bodyRef.value) bodyRef.value.scrollTop = 0; });
      });

      onMounted(() => {
        measure();
        if (typeof ResizeObserver === "function" && rootRef.value) {
          ro = new ResizeObserver(measure);
          ro.observe(rootRef.value);
        } else {
          window.addEventListener("resize", measure);
        }
      });

      onBeforeUnmount(() => {
        if (ro) ro.disconnect();
        window.removeEventListener("resize", measure);
      });

      return {
        path, staged, parsed, view, adds, dels, hasDiff, busy, note, mode, narrow, collapsed,
        bodyRef, rootRef, action, close, setMode, toggleHunk, gotoChange,
        isChangeStart, splitKind, inlineKind
      };
    },
    template: `
      <div ref="rootRef" class="git-diff">
        <div class="git-diff-header">
          <span class="git-diff-icon">±</span>
          <span class="git-diff-title" :title="path">{{ path }}</span>
          <span class="git-diff-badge" :class="staged ? 'staged' : 'worktree'">
            {{ staged ? 'STAGED' : 'WORKING TREE' }}
          </span>
          <span class="git-diff-stat"><span class="add">+{{ adds }}</span> <span class="del">−{{ dels }}</span></span>
          <div class="git-diff-actions">
            <button type="button" class="git-diff-btn icon" title="Previous change" :disabled="!hasDiff" @click="gotoChange(-1)">↑</button>
            <button type="button" class="git-diff-btn icon" title="Next change" :disabled="!hasDiff" @click="gotoChange(1)">↓</button>
            <div class="git-diff-seg" role="group" aria-label="Diff layout">
              <button
                type="button"
                class="git-diff-btn"
                :class="{ on: mode === 'split' }"
                :disabled="narrow"
                :title="narrow ? 'Editor too narrow for side-by-side' : 'Side-by-side'"
                @click="setMode('split')"
              >⫴</button>
              <button type="button" class="git-diff-btn" :class="{ on: mode === 'inline' }" title="Inline" @click="setMode('inline')">☰</button>
            </div>
            <button v-if="!staged" type="button" class="git-diff-btn primary" :disabled="busy" @click="action('stage')">＋ Stage</button>
            <button v-else type="button" class="git-diff-btn" :disabled="busy" @click="action('unstage')">− Unstage</button>
            <button type="button" class="git-diff-btn danger" :disabled="busy || staged" title="Discard changes" @click="action('discard')">↺</button>
            <button type="button" class="git-diff-btn icon" title="Close diff" @click="close">✕</button>
          </div>
        </div>
        <div v-if="note" class="git-diff-note">{{ note }}</div>
        <div v-if="mode === 'split' && hasDiff" class="git-diff-colhead">
          <span>{{ parsed.isNewFile ? '(new file)' : path }} <em>· original</em></span>
          <span>{{ parsed.isDeletedFile ? '(deleted)' : path }} <em>· {{ staged ? 'staged' : 'working tree' }}</em></span>
        </div>

        <div ref="bodyRef" class="git-diff-body">
          <div v-if="parsed.binary" class="git-diff-empty">Binary file changed — no text diff available.</div>
          <div v-else-if="!hasDiff" class="git-diff-empty">No changes to show.</div>

          <template v-for="h in view" :key="h.idx">
            <div class="gd-hunk" @click="toggleHunk(h.idx)" :title="h.header">
              <span class="gd-hunk-caret">{{ collapsed[h.idx] ? '▸' : '▾' }}</span>
              <span class="gd-hunk-range">{{ h.header.replace(/@@(.*)@@.*/, '@@$1@@') }}</span>
              <span v-if="h.section" class="gd-hunk-section">{{ h.section }}</span>
            </div>

            <template v-if="!collapsed[h.idx]">
              <!-- Side-by-side -->
              <div v-if="mode === 'split'" class="gd-split">
                <div
                  v-for="(r, i) in h.split"
                  :key="i"
                  class="gd-split-row"
                  :data-change-start="isChangeStart(h.split, i, splitKind) ? '1' : null"
                >
                  <div class="gd-cell" :class="r.kind === 'ctx' ? 'ctx' : (r.left ? 'del' : 'pad')">
                    <span class="gd-no">{{ r.left ? r.left.oldNo : '' }}</span>
                    <span class="gd-sign">{{ r.kind !== 'ctx' && r.left ? '−' : '' }}</span>
                    <span class="gd-code" v-if="r.left && r.segs"><span v-for="(s, k) in r.segs.left" :key="k" :class="{ 'gd-word-del': s.ch }">{{ s.t }}</span></span>
                    <span class="gd-code" v-else-if="r.left">{{ r.left.text }}</span>
                  </div>
                  <div class="gd-cell" :class="r.kind === 'ctx' ? 'ctx' : (r.right ? 'add' : 'pad')">
                    <span class="gd-no">{{ r.right ? r.right.newNo : '' }}</span>
                    <span class="gd-sign">{{ r.kind !== 'ctx' && r.right ? '+' : '' }}</span>
                    <span class="gd-code" v-if="r.right && r.segs"><span v-for="(s, k) in r.segs.right" :key="k" :class="{ 'gd-word-add': s.ch }">{{ s.t }}</span></span>
                    <span class="gd-code" v-else-if="r.right">{{ r.right.text }}</span>
                  </div>
                </div>
              </div>

              <!-- Inline -->
              <div v-else class="gd-inline">
                <div
                  v-for="(r, i) in h.inline"
                  :key="i"
                  class="gd-inline-row"
                  :class="r.row.type"
                  :data-change-start="isChangeStart(h.inline, i, inlineKind) ? '1' : null"
                >
                  <span class="gd-no">{{ r.row.oldNo ?? '' }}</span>
                  <span class="gd-no">{{ r.row.newNo ?? '' }}</span>
                  <span class="gd-sign">{{ r.row.type === 'add' ? '+' : r.row.type === 'del' ? '−' : '' }}</span>
                  <span class="gd-code" v-if="r.segs"><span v-for="(s, k) in r.segs" :key="k" :class="{ 'gd-word-add': s.ch && r.row.type === 'add', 'gd-word-del': s.ch && r.row.type === 'del' }">{{ s.t }}</span></span>
                  <span class="gd-code" v-else>{{ r.row.text }}</span>
                </div>
              </div>
            </template>
          </template>
        </div>
      </div>
    `
  });
});
