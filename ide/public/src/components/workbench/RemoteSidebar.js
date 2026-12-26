window.__MBB.define("components/workbench/RemoteSidebar", (require, _exports, module) => {
  const { defineComponent, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const QrCodeModal = require("components/modals/QrCodeModal");
  const HvmBuildModal = require("components/modals/HvmBuildModal");
  const ThemeSelect = require("components/common/ThemeSelect");
  const TARGET_FILTER_OPTIONS = [
    "All Providers", "Git & GitHub", "Hotspot Workspace", "Dev Containers", "SSH", "WSL Targets", "Local Host"
  ];

  module.exports = defineComponent({
    name: "RemoteSidebar",
    components: { QrCodeModal, HvmBuildModal, ThemeSelect },
    props: {
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: ["open-mbjs-launcher", "open-modal"],
    setup() {
      const targetFilter = ref("All Providers");
      const loading = ref(false);
      const showAddSsh = ref(false);
      const sshAlias = ref("");
      const sshHostName = ref("");
      const sshUser = ref("");
      const sshPort = ref("22");
      const statusNote = ref("");
      // every result line of the Remote view also goes to the notifications (bell)
      watch(statusNote, (v) => {
        if (v) { try { require("services/notifications").notify({ message: v, source: "Remote Explorer" }); } catch { /* no notifications */ } }
      });

      /* Hotspot Remote Workspace */
      const hotspot = ref({ ok: false, enabled: false, state: "off", error: "", basePort: 9000, urls: [], joinUrls: [], addresses: null, devices: [], firewallHint: "" });
      const hotspotBusy = ref(false);
      const qrOpen = ref(false);
      const qrTitle = ref("Scan to connect");
      const qrUrls = ref([]);
      const qrNote = ref("");
      const buildOpen = ref(false);

      const info = ref({
        host: "127.0.0.1:8080",
        workspaceRoot: "",
        ptyAvailable: false,
        ptyMode: "pipe",
        platform: "",
        binaryName: "mbjs",
        sshConfigPath: "",
        sshHosts: [],
        wsl: { available: false, distros: [], error: "" },
        docker: { available: false, containers: [], error: "" },
        git: { initialized: false, branch: "", remotes: [], ahead: 0, behind: 0 },
        remoteRepos: []
      });

      const gitPullUrl = ref("");
      const gitPullBranch = ref("");
      const gitBusy = ref(false);

      async function pullGitRemoteIntoProject() {
        const url = gitPullUrl.value.trim();
        const hasRemotes = Array.isArray(info.value?.git?.remotes) && info.value.git.remotes.length > 0;
        if (!url && !hasRemotes) {
          statusNote.value = "Enter a GitHub / Git remote URL (e.g. https://github.com/user/repo.git or user/repo).";
          return;
        }
        gitBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.syncScmRepo({
            action: "pull",
            remote: "origin",
            url,
            branch: gitPullBranch.value.trim()
          });
          if (res && res.ok === false) {
            statusNote.value = res.error || "Git pull failed.";
            return;
          }
          statusNote.value = (res && res.output) || "Pulled from the Git remote.";
          window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          await loadInfo();
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Git pull failed.");
        } finally {
          gitBusy.value = false;
        }
      }

      async function cloneGitRemoteWorkspace() {
        const url = gitPullUrl.value.trim();
        if (!url) {
          statusNote.value = "Enter the repo URL to clone.";
          return;
        }
        gitBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.cloneGitRepository({
            repoUrl: url,
            branch: gitPullBranch.value.trim()
          });
          if (res && res.ok === false) {
            statusNote.value = res.error || "Git clone failed.";
            return;
          }
          statusNote.value = (res && res.cloneInfo) || "Clone done.";
          window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: true } }));
          await loadInfo();
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Git clone failed.");
        } finally {
          gitBusy.value = false;
        }
      }

      async function syncGitAction(action) {
        gitBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.syncScmRepo({
            action,
            remote: "origin",
            branch: gitPullBranch.value.trim()
          });
          if (res && res.ok === false) {
            statusNote.value = res.error || `Git ${action} failed.`;
            return;
          }
          statusNote.value = (res && res.output) || `Git ${action} done.`;
          if (action === "pull") {
            window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res?.workspace || null, freshOpen: false } }));
          } else {
            window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
          }
          await loadInfo();
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : `Git ${action} failed.`);
        } finally {
          gitBusy.value = false;
        }
      }

      async function removeGitRemote(name) {
        gitBusy.value = true;
        statusNote.value = "";
        try {
          await apiClient.manageScmRemote({ action: "remove", name });
          statusNote.value = `Remote "${name}" removed.`;
          window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
          await loadInfo();
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Removing the remote failed.");
        } finally {
          gitBusy.value = false;
        }
      }

      async function openClonedRepo(dir) {
        if (!dir || !dir.path) return;
        gitBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.openWorkspaceFolder(dir.path);
          if (res && res.workspace) {
            window.dispatchEvent(new CustomEvent("mbbide:workspace-reload", { detail: { workspace: res.workspace, freshOpen: true } }));
            statusNote.value = `Opened ${dir.name}`;
            await loadInfo();
          }
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Could not open the repo.");
        } finally {
          gitBusy.value = false;
        }
      }

      async function loadInfo() {
        loading.value = true;
        statusNote.value = "";
        try {
          const data = await apiClient.getRemoteInfo();
          if (data) info.value = data;
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Failed to query remote providers.");
        } finally {
          loading.value = false;
        }
      }

      async function saveSshHost() {
        if (!sshAlias.value.trim() || !sshHostName.value.trim()) {
          statusNote.value = "Host alias and HostName are required.";
          return;
        }
        loading.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.addRemoteSshHost({
            alias: sshAlias.value.trim(),
            hostName: sshHostName.value.trim(),
            user: sshUser.value.trim(),
            port: sshPort.value.trim() || "22"
          });
          info.value.sshHosts = res.sshHosts || [];
          sshAlias.value = "";
          sshHostName.value = "";
          sshUser.value = "";
          sshPort.value = "22";
          showAddSsh.value = false;
          statusNote.value = `Saved to ${res.configPath}`;
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : "Failed to save SSH host.");
        } finally {
          loading.value = false;
        }
      }

      async function loadHotspot() {
        try {
          const data = await apiClient.getHotspotStatus();
          if (data && data.ok) hotspot.value = data;
          else if (data) hotspot.value = { ...hotspot.value, ok: false, error: data.error || "" };
        } catch (err) {
          /* hotspot is optional: keep the provider list usable */
          hotspot.value = { ...hotspot.value, ok: false, enabled: false, error: String(err && err.message ? err.message : err) };
        }
      }

      async function enableHotspot() {
        hotspotBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.enableHotspot();
          if (res && res.ok) {
            statusNote.value = `Hotspot workspace on :${res.basePort}`;
            await loadHotspot();
            const urls = (res.joinUrls && res.joinUrls.length ? res.joinUrls : res.urls || []).map((u) => ({ address: u.address, kind: u.kind, url: u.url }));
            if (urls.length) showQr("Scan to join the workspace", urls, res.joinExpiresAt ? `Join token berlaku sampai ${res.joinExpiresAt} (sekali pakai)` : "");
            else statusNote.value = res.error || "Lobby on, but no LAN/hotspot address is reachable yet.";
          } else {
            statusNote.value = String(res && res.error ? res.error : "Could not start the hotspot workspace.");
          }
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : err);
        } finally {
          hotspotBusy.value = false;
        }
      }

      async function addDevice() {
        hotspotBusy.value = true;
        statusNote.value = "";
        try {
          const res = await apiClient.prepareHotspotDevice();
          if (res && res.ok) {
            statusNote.value = `Device slot ${res.port} ready (${res.stateDir})`;
            await loadHotspot();
          } else {
            statusNote.value = String(res && res.error ? res.error : "Could not allocate a device port.");
          }
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : err);
        } finally {
          hotspotBusy.value = false;
        }
      }

      function showQr(title, urls, note = "") {
        qrTitle.value = title;
        qrUrls.value = urls;
        qrNote.value = note;
        qrOpen.value = true;
      }

      async function disableHotspot() {
        hotspotBusy.value = true;
        try {
          const res = await apiClient.disableHotspot();
          statusNote.value = res && res.ok ? "Hotspot lobby off" : String((res && res.error) || "Could not stop the hotspot lobby.");
          await loadHotspot();
        } catch (err) {
          statusNote.value = String(err && err.message ? err.message : err);
        } finally {
          hotspotBusy.value = false;
        }
      }

      async function openLobbyQr() {
        await loadHotspot();
        const urls = (hotspot.value.joinUrls && hotspot.value.joinUrls.length ? hotspot.value.joinUrls : hotspot.value.urls || []).map((u) => ({ address: u.address, kind: u.kind, url: u.url }));
        showQr(
          "Scan to join the workspace",
          urls,
          hotspot.value.enabled
            ? (hotspot.value.joinExpiresAt ? `Join token berlaku sampai ${hotspot.value.joinExpiresAt} (sekali pakai)` : hotspot.value.firewallHint || "")
            : (hotspot.value.error || "Lobby is off — enable it first, then scan the QR.")
        );
      }

      function openDeviceQr(device) {
        const urls = (device.urls && device.urls.length ? device.urls : [device.url])
          .filter(Boolean)
          .map((url) => ({ address: String(url).replace(/^https?:\/\//, "").replace(/\/$/, ""), kind: "lan", url }));
        showQr(`Device ${device.label || device.deviceId} · port ${device.port}`, urls, device.stateDir || "");
      }

      function copySshCommand(host) {
        const target = host.user ? `${host.user}@${host.hostName}` : host.alias;
        const cmd = host.port && host.port !== "22" ? `ssh -p ${host.port} ${target}` : `ssh ${host.alias}`;
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(cmd).catch(() => {});
        }
        statusNote.value = `Copied: ${cmd}`;
      }

      function handleExternalRefresh() {
        loadInfo();
      }

      onMounted(() => {
        loadInfo();
        loadHotspot();
        if (typeof window !== "undefined") {
          window.addEventListener("mbbide:scm-refresh", handleExternalRefresh);
        }
      });

      onBeforeUnmount(() => {
        if (typeof window !== "undefined") {
          window.removeEventListener("mbbide:scm-refresh", handleExternalRefresh);
        }
      });

      return {
        TARGET_FILTER_OPTIONS,
        targetFilter,
        loading,
        showAddSsh,
        sshAlias,
        sshHostName,
        sshUser,
        sshPort,
        statusNote,
        info,
        gitPullUrl,
        gitPullBranch,
        gitBusy,
        pullGitRemoteIntoProject,
        cloneGitRemoteWorkspace,
        syncGitAction,
        removeGitRemote,
        openClonedRepo,
        loadInfo,
        saveSshHost,
        copySshCommand,
        hotspot,
        hotspotBusy,
        qrOpen,
        qrTitle,
        qrUrls,
        qrNote,
        buildOpen,
        loadHotspot,
        enableHotspot,
        disableHotspot,
        addDevice,
        openLobbyQr,
        openDeviceQr
      };
    },
    template: `
      <aside class="sidebar-page remote-view" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span class="explorer-title">REMOTE EXPLORER</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Refresh" aria-label="Refresh" @click="loadInfo"><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <ThemeSelect v-model="targetFilter" :options="TARGET_FILTER_OPTIONS" class="search-subinput remote-target-select" aria-label="Remote target type" />

          <div
            v-if="targetFilter === 'All Providers' || targetFilter === 'Git & GitHub'"
            class="launcher-card"
          >
            <div class="scm-branch-row">
              <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🐙</span><i class="ico-code codicon codicon-github" aria-hidden="true"></i> <span>Git &amp; GitHub Remote</span></div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Clone Repository"
                aria-label="Clone Repository"
                @click="$emit('open-modal', 'gitClone')"
              ><span class="ico-emoji" aria-hidden="true">⇄</span><i class="ico-code codicon codicon-repo-clone" aria-hidden="true"></i></button>
            </div>

            <div class="meta-kv-row">
              <span>Workspace</span>
              <strong :title="info.workspaceRoot">{{ (info.workspaceRoot || '').split('/').pop() || 'root' }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>Git Status</span>
              <strong>{{ info.git && info.git.initialized ? ('🌿 ' + (info.git.branch || 'main')) : 'empty / uninitialized' }}</strong>
            </div>

            <div class="search-filters-area" style="margin-top:6px">
              <input
                v-model="gitPullUrl"
                type="text"
                class="search-subinput"
                placeholder="GitHub URL / user/repo (e.g. octocat/Hello-World)"
                @keydown.enter="pullGitRemoteIntoProject"
              />
              <input
                v-model="gitPullBranch"
                type="text"
                class="search-subinput"
                placeholder="Branch (optional, auto default HEAD)"
                @keydown.enter="pullGitRemoteIntoProject"
              />
              <div class="search-input-row" style="gap:4px">
                <button
                  type="button"
                  class="launcher-btn blue"
                  :disabled="gitBusy"
                  title="Pull a repo from GitHub/Remote straight into the active project"
                  @click="pullGitRemoteIntoProject"
                ><span>{{ gitBusy ? '⏳ Pulling…' : '↓ Pull into Project' }}</span></button>
                <button
                  type="button"
                  class="launcher-btn"
                  :disabled="gitBusy || !gitPullUrl.trim()"
                  title="Clone into a new repo folder and open it"
                  @click="cloneGitRemoteWorkspace"
                ><span>🔗 Clone New</span></button>
              </div>
            </div>

            <div v-if="info.git && info.git.initialized" style="margin-top:6px">
              <div class="search-input-row" style="gap:4px;margin-bottom:4px">
                <button type="button" class="mini-icon-btn" :disabled="gitBusy" @click="syncGitAction('fetch')"><span class="ico-emoji" aria-hidden="true">⇓</span><i class="ico-code codicon codicon-repo-fetch" aria-hidden="true"></i> Fetch</button>
                <button type="button" class="mini-icon-btn" :disabled="gitBusy" @click="syncGitAction('pull')"><span class="ico-emoji" aria-hidden="true">↓</span><i class="ico-code codicon codicon-repo-pull" aria-hidden="true"></i> Pull</button>
                <button type="button" class="mini-icon-btn" :disabled="gitBusy" @click="syncGitAction('push')"><span class="ico-emoji" aria-hidden="true">↑</span><i class="ico-code codicon codicon-repo-push" aria-hidden="true"></i> Push</button>
              </div>
              <div v-if="info.git.remotes && info.git.remotes.length">
                <div v-for="r in info.git.remotes" :key="r.name" class="scm-remote-item">
                  <span class="scm-remote-name">{{ r.name }}</span>
                  <span class="scm-remote-url" :title="r.fetchUrl || r.url">{{ r.fetchUrl || r.url }}</span>
                  <button type="button" class="scm-ghost-btn danger vs-action" title="Remove Remote" aria-label="Remove Remote" @click="removeGitRemote(r.name)"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-trash" aria-hidden="true"></i></button>
                </div>
              </div>
              <p v-else class="launcher-desc" style="margin:2px 0 0">Git is empty — no remote added yet.</p>
            </div>

            <div v-if="info.remoteRepos && info.remoteRepos.length" style="margin-top:8px">
              <div class="search-section-title" style="margin-bottom:4px">CLONED REPOS ({{ info.remoteRepos.length }})</div>
              <div v-for="repo in info.remoteRepos" :key="repo.path" class="scm-remote-item">
                <span class="scm-remote-name"><span class="ico-emoji" aria-hidden="true">{{ repo.hasGit ? '🌿' : '📁' }}</span><i class="ico-code codicon" :class="repo.hasGit ? 'codicon-repo' : 'codicon-folder'" aria-hidden="true"></i></span>
                <span class="scm-remote-url" :title="repo.path">{{ repo.name }}</span>
                <button type="button" class="mini-icon-btn" :disabled="gitBusy" @click="openClonedRepo(repo)">Open</button>
              </div>
            </div>
          </div>

          <div
            v-if="targetFilter === 'All Providers' || targetFilter === 'Hotspot Workspace'"
            class="launcher-card"
          >
            <div class="scm-branch-row">
              <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">📶</span><i class="ico-code codicon codicon-broadcast" aria-hidden="true"></i> <span>Hotspot Remote Workspace</span></div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Show join QR"
                aria-label="Show join QR"
                @click="openLobbyQr"
              ><span class="ico-emoji" aria-hidden="true">▦</span><i class="ico-code codicon codicon-device-mobile" aria-hidden="true"></i></button>
            </div>

            <div class="meta-kv-row">
              <span>Lobby</span>
              <strong>{{ hotspotBusy ? 'starting…' : hotspot.enabled ? ':' + hotspot.basePort + ' (on)' : 'off' }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>Devices</span>
              <strong>{{ hotspot.devices ? hotspot.devices.length : 0 }}</strong>
            </div>

            <div class="search-input-row">
              <button
                v-if="!hotspot.enabled"
                type="button"
                class="launcher-btn blue"
                :disabled="hotspotBusy"
                @click="enableHotspot"
              ><span>Enable on :{{ hotspot.basePort }}</span></button>
              <template v-else>
                <button
                  type="button"
                  class="launcher-btn"
                  :disabled="hotspotBusy"
                  @click="addDevice"
                ><span>+ Device slot</span></button>
                <button
                  type="button"
                  class="launcher-btn"
                  :disabled="hotspotBusy"
                  @click="disableHotspot"
                ><span>Turn off</span></button>
              </template>
            </div>

            <template v-if="hotspot.devices && hotspot.devices.length">
              <div v-for="d in hotspot.devices" :key="d.deviceId" class="hotspot-device-row">
                <span class="hotspot-port">:{{ d.port }}</span>
                <span class="search-hit-path">{{ d.label || d.deviceId }}</span>
                <span class="search-hit-meta">{{ d.address || 'localhost' }}</span>
                <span class="folder-count">{{ d.running ? 'live' : 'idle' }}</span>
                <button type="button" class="mini-icon-btn" title="Show QR" aria-label="Show QR" @click="openDeviceQr(d)"><span class="ico-emoji" aria-hidden="true">▦</span><i class="ico-code codicon codicon-device-mobile" aria-hidden="true"></i></button>
              </div>
            </template>
            <p v-else class="launcher-desc">
              No devices yet — a phone that scans the join QR gets its own port and its own workspace.
            </p>

            <p v-if="hotspot.error" class="launcher-desc hotspot-hint">{{ hotspot.error }}</p>
            <p v-if="hotspot.firewallHint" class="launcher-desc hotspot-hint">{{ hotspot.firewallHint }}</p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'Hotspot Workspace'" class="launcher-card">
            <div class="scm-branch-row">
              <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🧱</span><i class="ico-code codicon codicon-package" aria-hidden="true"></i> <span>HRVM · Rspack</span></div>
              <button type="button" class="mini-icon-btn" title="Build with Rspack" aria-label="Build with Rspack" @click="buildOpen = true"><span class="ico-emoji" aria-hidden="true">⚙</span><i class="ico-code codicon codicon-gear" aria-hidden="true"></i></button>
            </div>
            <p class="launcher-desc">
              Rspack runs on Node (its core is a Node-API addon mbjs cannot load); mbjs-host loads the built
              <code>dist/main.js</code>.
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'Dev Containers'" class="launcher-card">
            <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🐳</span><i class="ico-code codicon codicon-vm" aria-hidden="true"></i> <span>Dev Containers</span></div>
            <template v-if="info.docker && info.docker.available && info.docker.containers.length">
              <div v-for="c in info.docker.containers" :key="c.name" class="scm-change-row">
                <span>📦</span>
                <span class="search-hit-path">{{ c.name }} ({{ c.image }})</span>
                <span class="folder-count">{{ c.status }}</span>
              </div>
            </template>
            <p v-else class="launcher-desc">
              {{ info.docker && info.docker.error ? info.docker.error : 'No running containers registered.' }}
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'SSH'" class="launcher-card">
            <div class="scm-branch-row">
              <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🌐</span><i class="ico-code codicon codicon-remote" aria-hidden="true"></i> <span>SSH Targets</span></div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Add SSH Host to ~/.ssh/config"
                aria-label="Add New SSH Host"
                @click="showAddSsh = !showAddSsh"
              ><span class="ico-emoji" aria-hidden="true">{{ showAddSsh ? '✕' : '+' }}</span><i class="ico-code codicon" :class="showAddSsh ? 'codicon-close' : 'codicon-add'" aria-hidden="true"></i></button>
            </div>

            <div v-if="showAddSsh" class="search-filters-area">
              <input v-model="sshAlias" type="text" class="search-subinput" placeholder="Alias (e.g. prod-box)" />
              <input v-model="sshHostName" type="text" class="search-subinput" placeholder="HostName / IP" />
              <div class="search-input-row">
                <input v-model="sshUser" type="text" class="search-subinput" placeholder="User (optional)" />
                <input v-model="sshPort" type="text" class="search-subinput" placeholder="Port (22)" style="max-width:68px" />
              </div>
              <button type="button" class="launcher-btn blue" :disabled="loading" @click="saveSshHost">
                <span>Save to ~/.ssh/config</span>
              </button>
            </div>

            <template v-if="info.sshHosts && info.sshHosts.length">
              <button
                v-for="node in info.sshHosts"
                :key="node.alias"
                type="button"
                class="search-hit-row"
                title="Click to copy ssh command"
                @click="copySshCommand(node)"
              >
                <span class="ico-emoji" aria-hidden="true">🖥️</span><i class="ico-code codicon codicon-remote" aria-hidden="true"></i>
                <span class="search-hit-path">{{ node.alias }}</span>
                <span class="search-hit-meta">{{ node.user ? node.user + '@' + node.hostName : node.hostName }}</span>
              </button>
            </template>
            <p v-else class="launcher-desc">
              No SSH hosts found in {{ info.sshConfigPath || '~/.ssh/config' }}.
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'WSL Targets'" class="launcher-card">
            <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🐧</span><i class="ico-code codicon codicon-terminal-linux" aria-hidden="true"></i> <span>WSL Targets</span></div>
            <template v-if="info.wsl && info.wsl.available && info.wsl.distros.length">
              <div v-for="distro in info.wsl.distros" :key="distro" class="scm-change-row">
                <span>🐧</span>
                <span class="search-hit-path">{{ distro }}</span>
                <span class="folder-count">WSL</span>
              </div>
            </template>
            <p v-else class="launcher-desc">
              {{ info.wsl && info.wsl.error ? info.wsl.error : 'No WSL distributions installed.' }}
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'Local Host'" class="launcher-card">
            <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🖥️</span><i class="ico-code codicon codicon-vm-active" aria-hidden="true"></i> <span>Local Host</span></div>
            <div class="meta-kv-row">
              <span>Endpoint</span>
              <strong>{{ info.host }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>PTY Bridge</span>
              <strong>{{ info.ptyAvailable ? info.ptyMode.toUpperCase() : 'pipe (no PTY)' }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>OS</span>
              <strong>{{ info.platform }}</strong>
            </div>
          </div>

          <div v-if="statusNote" class="search-status-banner">
            {{ statusNote }}
          </div>
        </div>
        <QrCodeModal :open="qrOpen" :title="qrTitle" :urls="qrUrls" :note="qrNote" @close="qrOpen = false" />
        <HvmBuildModal :open="buildOpen" :project-dir="info.workspaceRoot || ''" @close="buildOpen = false" />
      </aside>
    `
  });
});
