<template>
  <aside class="scm-panel" :class="{ 'open-drawer': isDrawerOpen }">
    <div class="scm-header">
      <span class="scm-title">SOURCE CONTROL</span>
      <div class="scm-actions">
        <button type="button" class="mini-btn" title="Refresh git status" @click="doRefresh">⟳</button>
        <button type="button" class="mini-btn" title="Open Git Remote / Workspace" @click="$emit('open-remote')">⇄</button>
      </div>
    </div>

    <div v-if="git.busy" class="scm-note">Reading git status…</div>
    <div v-else-if="!git.isRepo" class="scm-empty">
      <p>This folder is not a git repository.</p>
      <button type="button" class="mini-btn wide" @click="doInit">Initialize Repository</button>
      <button type="button" class="mini-btn wide" @click="$emit('open-remote')">Clone / Open Remote Workspace</button>
    </div>

    <template v-else>
      <div class="branch-row">
        <button type="button" class="branch-btn" :title="`Branch: ${git.branch}`" @click="branchOpen = !branchOpen">
          <span class="branch-icon">⎇</span>
          <span class="branch-name">{{ git.branch || "detached" }}</span>
          <span class="branch-caret">{{ branchOpen ? "▴" : "▾" }}</span>
        </button>
        <div class="sync-info" v-if="git.ahead || git.behind" :title="`${git.ahead} ahead, ${git.behind} behind`">
          <span v-if="git.ahead">↑{{ git.ahead }}</span>
          <span v-if="git.behind">↓{{ git.behind }}</span>
        </div>
      </div>

      <div v-if="branchOpen" class="branch-menu">
        <input
          v-model="newBranchName"
          class="branch-input"
          placeholder="New branch name…"
          @keydown.enter="doCreateBranch"
        />
        <div class="branch-list">
          <button
            v-for="b in git.branches.value"
            :key="b"
            type="button"
            class="branch-option"
            :class="{ current: b === git.branch.value }"
            @click="doCheckout(b)"
          >
            <span>{{ b }}</span>
            <span v-if="b === git.branch.value" class="current-dot">●</span>
          </button>
        </div>
      </div>

      <div class="scm-toolbar">
        <button type="button" class="mini-btn" title="Pull" @click="doPull">↓ Pull</button>
        <button type="button" class="mini-btn" title="Push" @click="doPush">↑ Push</button>
        <button type="button" class="mini-btn" title="Fetch" @click="doFetch">⇓ Fetch</button>
      </div>

      <div class="commit-box">
        <textarea
          v-model="commitMessage"
          rows="2"
          placeholder="Message (Ctrl+Enter to commit)"
          @keydown.ctrl.enter.prevent="doCommit"
          @keydown.meta.enter.prevent="doCommit"
        />
        <button
          type="button"
          class="commit-btn"
          :disabled="!canCommit || git.busy"
          @click="doCommit"
        >
          ✓ Commit {{ git.stagedChanges.value.length ? `(${git.stagedChanges.value.length})` : "All" }}
        </button>
      </div>

      <div class="scm-groups">
        <div class="group-head">
          <span class="group-caret" @click="stagedOpen = !stagedOpen">{{ stagedOpen ? "▾" : "▸" }}</span>
          <span class="group-title">Staged Changes</span>
          <span class="group-count">{{ git.stagedChanges.value.length }}</span>
          <button type="button" class="ghost-btn" title="Unstage all" @click="doUnstageAll">−</button>
        </div>
        <ul v-if="stagedOpen" class="change-list">
          <li
            v-for="item in git.stagedChanges.value"
            :key="'s-' + item.path"
            class="change-item"
            :class="{ selected: isSelected(item) }"
            @click="showDiff(item, true)"
          >
            <span class="st-status" :class="statusClass(item)">{{ statusLetter(item) }}</span>
            <span class="st-path" :title="item.path">{{ item.path }}</span>
            <span class="st-actions">
              <button type="button" class="ghost-btn" title="Unstage" @click.stop="doUnstage(item)">−</button>
            </span>
          </li>
          <li v-if="!git.stagedChanges.value.length" class="group-empty">No staged changes</li>
        </ul>

        <div class="group-head">
          <span class="group-caret" @click="unstagedOpen = !unstagedOpen">{{ unstagedOpen ? "▾" : "▸" }}</span>
          <span class="group-title">Changes</span>
          <span class="group-count">{{ git.unstagedChanges.value.length + git.untrackedChanges.value.length }}</span>
          <button type="button" class="ghost-btn" title="Stage all" @click="doStageAll">＋</button>
        </div>
        <ul v-if="unstagedOpen" class="change-list">
          <li
            v-for="item in [...git.unstagedChanges.value, ...git.untrackedChanges.value]"
            :key="'u-' + item.path"
            class="change-item"
            :class="{ selected: isSelected(item) }"
            @click="showDiff(item, false)"
          >
            <span class="st-status" :class="statusClass(item)">{{ statusLetter(item) }}</span>
            <span class="st-path" :title="item.path">{{ item.path }}</span>
            <span class="st-actions">
              <button type="button" class="ghost-btn" title="Stage" @click.stop="doStage(item)">＋</button>
              <button type="button" class="ghost-btn danger" title="Discard" @click.stop="doDiscard(item)">✕</button>
            </span>
          </li>
          <li v-if="!git.unstagedChanges.value.length && !git.untrackedChanges.value.length" class="group-empty">
            No changes
          </li>
        </ul>
      </div>

      <div class="diff-area">
        <div v-if="git.diffPath.value" class="diff-head">
          <span class="diff-title">{{ git.diffPath.value }}</span>
          <button type="button" class="ghost-btn" title="Close diff" @click="closeDiff">✕</button>
        </div>
        <pre v-if="git.diff.value" class="diff-text">{{ git.diff.value }}</pre>
        <div v-else class="diff-empty">Select a change to see the diff</div>
      </div>
    </template>

    <div v-if="git.error.value" class="scm-error">{{ git.error.value }}</div>
    <div v-if="git.message.value" class="scm-ok">{{ git.message.value }}</div>
  </aside>
</template>

<script setup>
import { computed, ref } from "vue";

const props = defineProps({
  git: { type: Object, required: true },
  isDrawerOpen: { type: Boolean, default: false }
});

const emit = defineEmits(["refresh", "open-remote"]);

const branchOpen = ref(false);
const stagedOpen = ref(true);
const unstagedOpen = ref(true);
const commitMessage = ref("");
const newBranchName = ref("");

const canCommit = computed(() => {
  const msg = commitMessage.value.trim();
  const hasStaged = props.git.stagedChanges.value.length > 0;
  const hasAny = props.git.changes.value.length > 0;
  return msg && (hasStaged || hasAny);
});

function statusLetter(item) {
  if (item.untracked) return "U";
  if (item.status === "added") return "A";
  if (item.status === "deleted") return "D";
  if (item.status === "renamed") return "R";
  if (item.status === "conflicted") return "C";
  return "M";
}

function statusClass(item) {
  return {
    mod: item.status === "modified",
    add: item.status === "added" || item.untracked,
    del: item.status === "deleted",
    ren: item.status === "renamed",
    con: item.status === "conflicted"
  };
}

function isSelected(item) {
  return props.git.diffPath.value === item.path;
}

function showDiff(item, staged) {
  props.git.loadDiff({ path: item.path, staged: staged && item.staged });
}

function closeDiff() {
  props.git.diff.value = "";
  props.git.diffPath.value = "";
}

function doRefresh() {
  props.git.refresh();
  emit("refresh");
}

function doInit() {
  props.git.init();
}

function doStage(item) {
  props.git.stage([item.path]);
}

function doUnstage(item) {
  props.git.unstage([item.path]);
}

function doDiscard(item) {
  if (!window.confirm(`Discard changes to ${item.path}? This cannot be undone.`)) return;
  props.git.discard([item.path]);
}

function doStageAll() {
  props.git.stageAll();
}

function doUnstageAll() {
  props.git.unstageAll();
}

async function doCommit() {
  const all = props.git.stagedChanges.value.length === 0;
  const res = await props.git.commit(commitMessage.value, { all });
  if (res.ok) {
    commitMessage.value = "";
  }
}

function doPush() {
  props.git.push({ setUpstream: !props.git.upstream.value });
}

function doPull() {
  props.git.pull({});
}

function doFetch() {
  props.git.fetch({});
}

async function doCreateBranch() {
  const name = newBranchName.value.trim();
  if (!name) return;
  const res = await props.git.createBranch(name);
  if (res.ok) {
    newBranchName.value = "";
    branchOpen.value = false;
  }
}

function doCheckout(name) {
  if (name === props.git.branch.value) return;
  props.git.checkoutBranch(name);
  branchOpen.value = false;
}
</script>

<style scoped>
.scm-panel {
  background: var(--white);
  border: var(--border-soft);
  border-radius: 12px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  overflow: hidden;
}

.scm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: linear-gradient(90deg, var(--mint-100), var(--blue-100));
  border: 1.5px solid var(--ink);
  border-radius: 8px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 900;
  letter-spacing: 0.4px;
  flex-shrink: 0;
}

.scm-actions {
  display: flex;
  gap: 3px;
}

.mini-btn {
  background: var(--white);
  border: 1.5px solid var(--ink);
  border-radius: 5px;
  padding: 1px 6px;
  font-size: 10.5px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.mini-btn.wide {
  width: 100%;
  padding: 4px;
}

.mini-btn:hover {
  background: var(--yellow-100);
}

.scm-note,
.scm-empty {
  font-size: 11px;
  color: var(--ink-soft);
  padding: 6px 4px;
  line-height: 1.4;
}

.scm-empty p {
  margin: 0 0 8px;
}

.branch-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.branch-btn {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--lavender-100);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 3px 6px;
  font-size: 11.5px;
  font-weight: 800;
  cursor: pointer;
  color: var(--ink);
  min-width: 0;
}

.branch-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.branch-icon {
  font-size: 12px;
}

.sync-info {
  display: flex;
  gap: 4px;
  font-size: 11px;
  font-weight: 900;
  color: var(--ink);
  flex-shrink: 0;
}

.branch-menu {
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  background: var(--white);
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex-shrink: 0;
}

.branch-input {
  border: 1.5px solid var(--ink);
  border-radius: 5px;
  padding: 3px 6px;
  font-size: 11px;
  font-family: var(--font-mono);
  background: var(--white);
  color: var(--ink);
}

.branch-list {
  max-height: 110px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.branch-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: transparent;
  border: none;
  text-align: left;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 6px;
  cursor: pointer;
  border-radius: 4px;
}

.branch-option:hover {
  background: var(--pink-100);
}

.branch-option.current {
  font-weight: 900;
}

.current-dot {
  color: var(--pink-400, #f472b6);
}

.scm-toolbar {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.commit-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex-shrink: 0;
}

.commit-box textarea {
  resize: vertical;
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 11px;
  font-family: var(--font-mono);
  background: var(--white);
  color: var(--ink);
  min-height: 36px;
}

.commit-btn {
  background: var(--mint-100);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 4px;
  font-size: 11px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.commit-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.scm-groups {
  overflow-y: auto;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.group-head {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 900;
  padding: 3px 2px;
}

.group-caret {
  cursor: pointer;
  width: 12px;
}

.group-title {
  flex: 1;
}

.group-count {
  font-family: var(--font-mono);
  font-size: 10px;
  background: var(--blue-100);
  border: 1px solid var(--ink);
  border-radius: 4px;
  padding: 0 4px;
}

.change-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.change-item {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 4px;
  border-radius: 5px;
  font-size: 11.5px;
  cursor: pointer;
}

.change-item:hover {
  background: var(--pink-100);
}

.change-item.selected {
  background: var(--yellow-100);
  border: 1px solid var(--ink);
}

.st-status {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 900;
  width: 14px;
  text-align: center;
  flex-shrink: 0;
}

.st-status.mod {
  color: #b45309;
}

.st-status.add {
  color: #15803d;
}

.st-status.del {
  color: #b91c1c;
}

.st-status.ren {
  color: #7c3aed;
}

.st-status.con {
  color: #b91c1c;
}

.st-path {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st-actions {
  display: none;
  gap: 2px;
  flex-shrink: 0;
}

.change-item:hover .st-actions,
.change-item.selected .st-actions {
  display: flex;
}

.ghost-btn {
  background: var(--white);
  border: 1px solid var(--ink);
  border-radius: 4px;
  font-size: 10px;
  line-height: 1;
  padding: 1px 3px;
  cursor: pointer;
  color: var(--ink);
}

.ghost-btn.danger:hover {
  background: var(--pink-100);
}

.group-empty {
  font-size: 10.5px;
  color: var(--ink-soft);
  padding: 3px 8px;
}

.diff-area {
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  background: var(--lavender-100);
  flex-shrink: 0;
  max-height: 160px;
  min-height: 60px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.diff-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px;
  font-size: 10px;
  font-weight: 900;
  border-bottom: 1px solid var(--ink);
}

.diff-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-text {
  font-family: var(--font-mono);
  font-size: 9.5px;
  margin: 0;
  padding: 4px 6px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--ink);
}

.diff-empty {
  font-size: 10.5px;
  color: var(--ink-soft);
  padding: 8px;
  text-align: center;
}

.scm-error {
  font-size: 10.5px;
  color: #b91c1c;
  background: var(--pink-100);
  border: 1px solid var(--ink);
  border-radius: 5px;
  padding: 3px 6px;
  flex-shrink: 0;
}

.scm-ok {
  font-size: 10px;
  color: #15803d;
  background: var(--mint-100);
  border: 1px solid var(--ink);
  border-radius: 5px;
  padding: 2px 6px;
  flex-shrink: 0;
  max-height: 44px;
  overflow: hidden;
}
</style>
