window.__MBB.define("components/modals/GitCloneModal", (require, _exports, module) => {
  const BaseModal = require("components/modals/BaseModal");
  const { defineComponent, ref, watch } = window.Vue;
  const { apiClient } = require("services/apiClient");

  module.exports = defineComponent({
    name: "GitCloneModal",
    components: { BaseModal },
    props: {
      open: { type: Boolean, default: false },
      onClone: { type: Function, default: null }
    },
    emits: ["close", "clone"],
    setup(props, { emit }) {
      const tab = ref("clone");
      const repoUrl = ref("");
      const branch = ref("");
      const targetDir = ref("");
      const busy = ref(false);
      const feedback = ref("");
      const error = ref("");

      const remotes = ref([]);
      const commits = ref([]);
      const remoteName = ref("origin");
      const remoteUrl = ref("");
      const scmBranch = ref("");
      const scmUpstream = ref("");
      const scmAhead = ref(0);
      const scmBehind = ref(0);
      const initialized = ref(false);

      async function loadScm() {
        try {
          const data = await apiClient.getScmStatus();
          initialized.value = Boolean(data.initialized);
          scmBranch.value = data.branch || "main";
          scmUpstream.value = data.upstream || "";
          scmAhead.value = Number(data.ahead) || 0;
          scmBehind.value = Number(data.behind) || 0;
          remotes.value = Array.isArray(data.remotes) ? data.remotes : [];
        } catch {
          initialized.value = false;
        }
      }

      async function loadLog() {
        try {
          const data = await apiClient.getScmLog(12);
          commits.value = Array.isArray(data.commits) ? data.commits : [];
        } catch {
          commits.value = [];
        }
      }

      function clearMsgs() {
        feedback.value = "";
        error.value = "";
      }

      async function submit() {
        if (busy.value) return;
        if (!repoUrl.value.trim()) {
          error.value = "Repository URL is required.";
          return;
        }
        busy.value = true;
        error.value = "";
        feedback.value = "";
        const payload = {
          repoUrl: repoUrl.value.trim(),
          branch: branch.value.trim(),
          targetDir: targetDir.value.trim()
        };
        try {
          let result;
          if (typeof props.onClone !== "function") {
            throw new Error("Clone handler is not wired (onClone prop missing).");
          }
          result = await props.onClone(payload);
          if (result && result.ok === false) {
            error.value = result.error || "Clone failed.";
            busy.value = false;
            return;
          }
          feedback.value = result && result.cloneInfo ? result.cloneInfo : "Clone complete.";
          setTimeout(() => {
            busy.value = false;
            emit("close");
          }, 600);
        } catch (err) {
          error.value = String(err && err.message ? err.message : "Clone failed.");
          busy.value = false;
        }
      }

      async function sync(action) {
        busy.value = true;
        clearMsgs();
        try {
          const res = await apiClient.syncScmRepo({
            action,
            remote: remoteName.value.trim() || "origin",
            branch: branch.value.trim(),
            url: action === "pull" ? repoUrl.value.trim() : ""
          });
          if (res && res.ok === false) {
            error.value = res.error || `${action} failed.`;
            return;
          }
          feedback.value = res.output || `${action} completed`;
          if (action === "pull") {
            window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          } else {
            window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
          }
          await loadScm();
          await loadLog();
        } catch (err) {
          error.value = String(err && err.message ? err.message : `${action} failed.`);
        } finally {
          busy.value = false;
        }
      }

      async function pullIntoCurrent() {
        if (busy.value) return;
        const url = repoUrl.value.trim();
        if (!url && (!remotes.value || !remotes.value.length)) {
          error.value = "Repository URL is required to pull into current project.";
          return;
        }
        busy.value = true;
        clearMsgs();
        try {
          const res = await apiClient.syncScmRepo({
            action: "pull",
            remote: remoteName.value.trim() || "origin",
            url,
            branch: branch.value.trim()
          });
          if (res && res.ok === false) {
            error.value = res.error || "Pull failed.";
            return;
          }
          feedback.value = res.output || "Pulled into active project.";
          window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          await loadScm();
          await loadLog();
        } catch (err) {
          error.value = String(err && err.message ? err.message : "Pull failed.");
        } finally {
          busy.value = false;
        }
      }

      async function addRemote() {
        if (!remoteName.value.trim() || !remoteUrl.value.trim()) {
          error.value = "Remote name and URL are required.";
          return;
        }
        busy.value = true;
        clearMsgs();
        try {
          await apiClient.manageScmRemote({
            action: "add",
            name: remoteName.value.trim(),
            url: remoteUrl.value.trim()
          });
          remoteUrl.value = "";
          feedback.value = `Remote "${remoteName.value}" added.`;
          await loadScm();
        } catch (err) {
          error.value = String(err && err.message ? err.message : "Add remote failed.");
        } finally {
          busy.value = false;
        }
      }

      async function removeRemote(name) {
        if (!window.confirm(`Remove remote "${name}"?`)) return;
        busy.value = true;
        clearMsgs();
        try {
          await apiClient.manageScmRemote({ action: "remove", name });
          feedback.value = `Remote "${name}" removed.`;
          await loadScm();
        } catch (err) {
          error.value = String(err && err.message ? err.message : "Remove remote failed.");
        } finally {
          busy.value = false;
        }
      }

      watch(
        () => props.open,
        (isOpen) => {
          if (isOpen) {
            clearMsgs();
            loadScm();
            loadLog();
          }
        }
      );

      return {
        tab,
        repoUrl,
        branch,
        targetDir,
        busy,
        feedback,
        error,
        remotes,
        commits,
        remoteName,
        remoteUrl,
        scmBranch,
        scmUpstream,
        scmAhead,
        scmBehind,
        initialized,
        submit,
        pullIntoCurrent,
        sync,
        addRemote,
        removeRemote
      };
    },
    template: `
      <BaseModal :open="open" title="🔗 Git · Remote Workspace" @close="$emit('close')">
        <div class="remote-tabs" style="display:flex;gap:4px;margin-bottom:10px">
          <button type="button" class="tool-pill" :class="{ 'pill-setup': tab === 'clone' }" @click="tab = 'clone'">Clone</button>
          <button type="button" class="tool-pill" :class="{ 'pill-setup': tab === 'remotes' }" @click="tab = 'remotes'">Remotes</button>
          <button type="button" class="tool-pill" :class="{ 'pill-setup': tab === 'sync' }" @click="tab = 'sync'">Sync</button>
          <button type="button" class="tool-pill" :class="{ 'pill-setup': tab === 'log' }" @click="tab = 'log'">Log</button>
        </div>

        <div v-if="tab === 'clone'">
          <label class="setup-label" for="gitRepoUrlInput">Repository URL (git clone)</label>
          <input
            id="gitRepoUrlInput"
            v-model="repoUrl"
            type="text"
            class="pastel-input"
            placeholder="https://github.com/org/repo.git"
            @keydown.enter="submit"
          />
          <label class="setup-label" for="gitBranchInput">Branch (optional)</label>
          <input
            id="gitBranchInput"
            v-model="branch"
            type="text"
            class="pastel-input"
            placeholder="(remote default branch)"
            @keydown.enter="submit"
          />
          <label class="setup-label" for="gitTargetInput">Target folder (optional)</label>
          <input
            id="gitTargetInput"
            v-model="targetDir"
            type="text"
            class="pastel-input"
            placeholder="(defaults to the workspace projects folder)"
            @keydown.enter="submit"
          />
          <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="tool-pill" @click="$emit('close')" :disabled="busy">Cancel</button>
            <button type="button" class="tool-pill" :disabled="busy || !repoUrl.trim()" @click="pullIntoCurrent">{{ busy ? '⏳ Working…' : '↓ Pull into Current Project' }}</button>
            <button type="button" class="tool-pill pill-setup" :disabled="busy || !repoUrl.trim()" @click="submit">{{ busy ? '⏳ Cloning…' : '🔗 Clone &amp; Open' }}</button>
          </div>
          <p v-if="busy" style="margin-top:10px;color:#8a8a9a;font-size:12px">Cloning repository… this may take a moment for large repos.</p>
          <p v-if="feedback" style="margin-top:10px;color:#3f9e6b;font-size:12px">✅ {{ feedback }}</p>
          <p v-if="error" style="margin-top:10px;color:#c0392b;font-size:12px;white-space:pre-wrap">⚠️ {{ error }}</p>
        </div>

        <div v-if="tab === 'remotes'">
          <p class="launcher-desc" v-if="!initialized">The current workspace is not a git repository. Clone or initialize one first.</p>
          <template v-else>
            <label class="setup-label">Add remote</label>
            <div style="display:flex;gap:6px">
              <input v-model="remoteName" type="text" class="pastel-input" placeholder="origin" style="flex:0 0 110px" />
              <input v-model="remoteUrl" type="text" class="pastel-input" placeholder="https://…" />
            </div>
            <button type="button" class="tool-pill pill-setup" style="margin-top:6px" :disabled="!remoteName.trim() || !remoteUrl.trim()" @click="addRemote">＋ Add Remote</button>

            <div class="search-section" style="margin-top:10px">
              <div class="search-section-title">CONFIGURED REMOTES ({{ remotes.length }})</div>
              <div v-if="!remotes.length" class="search-empty-hint">No remotes yet.</div>
              <div v-for="r in remotes" :key="r.name" class="search-hit-row" style="align-items:center">
                <strong>{{ r.name }}</strong>
                <span class="search-hit-path" style="flex:1;overflow:hidden;text-overflow:ellipsis">{{ r.fetchUrl || r.url }}</span>
                <button type="button" class="tool-pill" @click="removeRemote(r.name)">✕</button>
              </div>
            </div>
          </template>
        </div>

        <div v-if="tab === 'sync'">
          <p class="launcher-desc" v-if="!initialized">No git repository open.</p>
          <template v-else>
            <div class="meta-kv-row"><span>Branch</span><strong>{{ scmBranch }}</strong></div>
            <div class="meta-kv-row"><span>Upstream</span><strong>{{ scmUpstream || 'none' }}</strong></div>
            <div class="meta-kv-row"><span>Ahead / Behind</span><strong>{{ scmAhead }} / {{ scmBehind }}</strong></div>
            <div style="display:flex;gap:6px;margin-top:8px">
              <button type="button" class="tool-pill" :disabled="busy" @click="sync('fetch')">⇓ Fetch</button>
              <button type="button" class="tool-pill" :disabled="busy" @click="sync('pull')">↓ Pull</button>
              <button type="button" class="tool-pill pill-setup" :disabled="busy" @click="sync('push')">↑ Push</button>
            </div>
          </template>
        </div>

        <div v-if="tab === 'log'">
          <div v-if="!commits.length" class="search-empty-hint">No commits yet.</div>
          <div v-for="c in commits" :key="c.hash" style="border:1px solid var(--ink,#2d1e38);border-radius:6px;padding:4px 6px;margin-bottom:4px;background:var(--white,#fff)">
            <div style="font-size:0.68rem;font-weight:900;color:#ec4899;font-family:var(--font-mono,monospace)">{{ c.hash }}</div>
            <div style="font-size:0.72rem;font-weight:700">{{ c.subject }}</div>
            <div style="font-size:0.62rem;color:var(--ink-soft,#6b5a73)">{{ c.author }} · {{ c.date }}</div>
          </div>
        </div>

        <div v-if="feedback" class="search-status-banner" style="margin-top:8px">{{ feedback }}</div>
        <div v-if="error" class="search-error-banner" style="margin-top:8px">{{ error }}</div>

        <template #footer>
          <button type="button" class="tool-pill" @click="$emit('close')">Close</button>
        </template>
      </BaseModal>
    `
  });
});
