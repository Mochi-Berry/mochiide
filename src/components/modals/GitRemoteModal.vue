<template>
  <BaseModal :open="open" title="Git · Remote Workspace" @close="$emit('close')">
    <div class="remote-tabs">
      <button
        type="button"
        class="tab"
        :class="{ active: tab === 'clone' }"
        @click="tab = 'clone'"
      >
        Clone
      </button>
      <button
        type="button"
        class="tab"
        :class="{ active: tab === 'remotes' }"
        @click="tab = 'remotes'"
      >
        Remotes
      </button>
      <button
        type="button"
        class="tab"
        :class="{ active: tab === 'sync' }"
        @click="tab = 'sync'"
      >
        Sync
      </button>
    </div>

    <div v-if="tab === 'clone'" class="remote-body">
      <label class="field-label">Repository URL (git clone)</label>
      <input
        v-model="cloneUrl"
        class="text-input"
        placeholder="https://github.com/user/repo.git  or  git@github.com:user/repo.git"
        @keydown.enter="doClone"
      />
      <label class="field-label">Target folder (optional)</label>
      <input
        v-model="cloneTarget"
        class="text-input"
        :placeholder="defaultTargetPlaceholder"
      />
      <div class="row-actions">
        <button type="button" class="action-btn" :disabled="busy || !cloneUrl.trim()" @click="doClone">
          {{ busy ? "Cloning…" : "Clone & Open" }}
        </button>
      </div>
      <p v-if="error" class="remote-error">{{ error }}</p>
      <p v-if="info" class="remote-ok">{{ info }}</p>

      <div v-if="recent.length" class="recent-block">
        <div class="recent-head">Recent remote workspaces</div>
        <button
          v-for="item in recent"
          :key="item.diskPath"
          type="button"
          class="recent-item"
          @click="openRecent(item)"
        >
          <span class="recent-name">{{ item.name }}</span>
          <span class="recent-url">{{ item.url }}</span>
        </button>
      </div>
    </div>

    <div v-if="tab === 'remotes'" class="remote-body">
      <p v-if="!git.isRepo.value" class="remote-note">
        The current workspace is not a git repository. Clone a repo or initialize one first.
      </p>
      <template v-else>
        <div class="field-label">Add remote</div>
        <div class="remote-form">
          <input v-model="remoteName" class="text-input short" placeholder="origin" />
          <input v-model="remoteUrl" class="text-input" placeholder="https://…" />
        </div>
        <div class="row-actions">
          <button type="button" class="action-btn" :disabled="!remoteName || !remoteUrl" @click="doAddRemote">
            Add Remote
          </button>
        </div>

        <div class="recent-head">Configured remotes ({{ git.remotes.value.length }})</div>
        <div v-if="!git.remotes.value.length" class="remote-note">No remotes yet.</div>
        <div v-for="r in git.remotes.value" :key="r.name" class="remote-item">
          <div class="remote-item-info">
            <span class="remote-name">{{ r.name }}</span>
            <span class="remote-url">{{ r.fetchUrl || r.url }}</span>
          </div>
          <button type="button" class="ghost-btn" title="Remove remote" @click="doRemoveRemote(r)">✕</button>
        </div>
      </template>
    </div>

    <div v-if="tab === 'sync'" class="remote-body">
      <p v-if="!git.isRepo.value" class="remote-note">No git repository open.</p>
      <template v-else>
        <div class="field-label">Current branch</div>
        <div class="branch-display">{{ git.branch.value || "detached" }}</div>
        <div class="sync-grid">
          <button type="button" class="action-btn" :disabled="busy" @click="doFetch">Fetch</button>
          <button type="button" class="action-btn" :disabled="busy" @click="doPull">Pull</button>
          <button type="button" class="action-btn" :disabled="busy" @click="doPush">Push</button>
        </div>
        <div class="ahead-behind">
          <span v-if="git.ahead.value">▲ {{ git.ahead.value }} ahead of upstream</span>
          <span v-if="git.behind.value">▼ {{ git.behind.value }} behind upstream</span>
          <span v-if="!git.ahead.value && !git.behind.value">Up to date with upstream</span>
        </div>
        <p v-if="error" class="remote-error">{{ error }}</p>
        <p v-if="info" class="remote-ok">{{ info }}</p>

        <div class="recent-head">Recent commits</div>
        <div v-if="!git.commits.value.length" class="remote-note">No commits yet.</div>
        <div v-for="c in git.commits.value" :key="c.hash" class="commit-item">
          <span class="commit-hash">{{ c.hash }}</span>
          <span class="commit-subject">{{ c.subject }}</span>
          <span class="commit-meta">{{ c.author }} · {{ c.date }}</span>
        </div>
      </template>
    </div>

    <template #footer>
      <button type="button" class="ghost-btn" @click="$emit('close')">Close</button>
    </template>
  </BaseModal>
</template>

<script setup>
import { computed, ref, watch } from "vue";
import BaseModal from "./BaseModal.vue";
import { apiClient } from "@/services/apiClient";

const props = defineProps({
  open: { type: Boolean, default: false },
  git: { type: Object, required: true },
  projectsRoot: { type: String, default: "" }
});

const emit = defineEmits(["close", "workspace-opened"]);

const tab = ref("clone");
const cloneUrl = ref("");
const cloneTarget = ref("");
const recent = ref([]);
const remoteName = ref("origin");
const remoteUrl = ref("");
const busy = ref(false);
const error = ref("");
const info = ref("");

const defaultTargetPlaceholder = computed(() => {
  const root = props.projectsRoot || ".";
  return `${root}/my-repo`;
});

async function loadRecent() {
  try {
    const data = await apiClient.remoteList();
    recent.value = data.clones || [];
  } catch {
    recent.value = [];
  }
}

function clearMessages() {
  error.value = "";
  info.value = "";
}

async function doClone() {
  clearMessages();
  busy.value = true;
  try {
    const res = await apiClient.remoteClone({ url: cloneUrl.value.trim(), targetDir: cloneTarget.value.trim() });
    if (!res.ok) {
      error.value = res.error || "Clone failed.";
      return;
    }
    info.value = res.alreadyCloned
      ? `Already cloned at ${res.diskPath}. Workspace opened.`
      : `Cloned to ${res.diskPath}. Workspace opened.`;
    cloneUrl.value = "";
    cloneTarget.value = "";
    emit("workspace-opened", res.diskPath);
    await loadRecent();
  } catch (err) {
    error.value = String(err && err.message ? err.message : err);
  } finally {
    busy.value = false;
  }
}

async function openRecent(item) {
  clearMessages();
  try {
    const res = await apiClient.openWorkspaceFolder(item.diskPath);
    if (res?.workspace) {
      info.value = `Opened ${item.name}.`;
      emit("workspace-opened", item.diskPath);
    } else {
      error.value = res?.error || "Could not open workspace.";
    }
  } catch (err) {
    error.value = String(err && err.message ? err.message : err);
  }
}

async function doAddRemote() {
  clearMessages();
  const res = await props.git.addRemote(remoteName.value.trim(), remoteUrl.value.trim());
  if (!res.ok) {
    error.value = res.error || "Add remote failed.";
    return;
  }
  info.value = `Remote "${remoteName.value}" added.`;
  remoteUrl.value = "";
}

async function doRemoveRemote(r) {
  clearMessages();
  if (!window.confirm(`Remove remote "${r.name}"?`)) return;
  const res = await props.git.removeRemote(r.name);
  if (!res.ok) {
    error.value = res.error || "Remove remote failed.";
    return;
  }
  info.value = `Remote "${r.name}" removed.`;
}

async function doFetch() {
  clearMessages();
  busy.value = true;
  const res = await props.git.fetch({});
  if (!res.ok) error.value = res.error || "Fetch failed.";
  else info.value = res.output || "Fetch complete.";
  busy.value = false;
}

async function doPull() {
  clearMessages();
  busy.value = true;
  const res = await props.git.pull({});
  if (!res.ok) error.value = res.error || "Pull failed.";
  else info.value = res.output || "Pull complete.";
  busy.value = false;
}

async function doPush() {
  clearMessages();
  busy.value = true;
  const res = await props.git.push({ setUpstream: !props.git.upstream.value });
  if (!res.ok) error.value = res.error || "Push failed.";
  else info.value = res.output || "Push complete.";
  busy.value = false;
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      loadRecent();
      clearMessages();
      if (props.git) {
        props.git.loadRemotes();
        props.git.loadBranches();
        props.git.loadLog();
      }
    }
  }
);
</script>

<style scoped>
.remote-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 10px;
}

.tab {
  background: var(--lavender-100);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.tab.active {
  background: var(--yellow-100);
}

.remote-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 11px;
  font-weight: 900;
  color: var(--ink-soft);
  margin-top: 4px;
}

.text-input {
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 5px 7px;
  font-size: 12px;
  font-family: var(--font-mono);
  background: var(--white);
  color: var(--ink);
  width: 100%;
}

.text-input.short {
  flex: 0 0 110px;
  width: 110px;
}

.remote-form {
  display: flex;
  gap: 6px;
}

.row-actions {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}

.action-btn {
  background: var(--mint-100);
  border: 1.5px solid var(--ink);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 900;
  cursor: pointer;
  color: var(--ink);
}

.action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.remote-error {
  color: #b91c1c;
  font-size: 11px;
  margin: 4px 0 0;
}

.remote-ok {
  color: #15803d;
  font-size: 11px;
  margin: 4px 0 0;
}

.remote-note {
  font-size: 11px;
  color: var(--ink-soft);
  margin: 4px 0;
}

.recent-block {
  margin-top: 10px;
}

.recent-head {
  font-size: 11px;
  font-weight: 900;
  color: var(--ink-soft);
  margin: 10px 0 4px;
  border-top: 1px dashed var(--ink);
  padding-top: 6px;
}

.recent-item,
.remote-item {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--ink);
  border-radius: 6px;
  padding: 4px 6px;
  margin-bottom: 4px;
  background: var(--white);
  width: 100%;
  text-align: left;
}

.recent-item {
  cursor: pointer;
}

.recent-item:hover {
  background: var(--pink-100);
}

.recent-name,
.remote-name {
  font-weight: 900;
  font-size: 12px;
  flex-shrink: 0;
}

.recent-url,
.remote-url {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--ink-soft);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.remote-item-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  gap: 1px;
}

.ghost-btn {
  background: var(--white);
  border: 1px solid var(--ink);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 6px;
  cursor: pointer;
  color: var(--ink);
}

.branch-display {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 800;
  border: 1px solid var(--ink);
  border-radius: 6px;
  padding: 4px 6px;
  background: var(--lavender-100);
}

.sync-grid {
  display: flex;
  gap: 6px;
  margin-top: 4px;
}

.ahead-behind {
  font-size: 11px;
  color: var(--ink-soft);
  margin-top: 4px;
}

.commit-item {
  display: flex;
  gap: 8px;
  align-items: baseline;
  border: 1px solid var(--ink);
  border-radius: 6px;
  padding: 4px 6px;
  margin-bottom: 4px;
  background: var(--white);
}

.commit-hash {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--pink-400, #f472b6);
  flex-shrink: 0;
}

.commit-subject {
  font-size: 12px;
  font-weight: 700;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.commit-meta {
  font-size: 10px;
  color: var(--ink-soft);
  flex-shrink: 0;
}
</style>
