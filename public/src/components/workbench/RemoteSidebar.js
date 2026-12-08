window.__MBB.define("components/workbench/RemoteSidebar", (require, _exports, module) => {
  const { defineComponent, onMounted, ref } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const QrCodeModal = require("components/modals/QrCodeModal");
  const HvmBuildModal = require("components/modals/HvmBuildModal");

  module.exports = defineComponent({
    name: "RemoteSidebar",
    components: { QrCodeModal, HvmBuildModal },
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

      /* Hotspot Remote Workspace */
      const hotspot = ref({ ok: false, enabled: false, basePort: 9000, urls: [], addresses: null, devices: [], firewallHint: "" });
      const hotspotBusy = ref(false);
      const qrOpen = ref(false);
      const qrTitle = ref("Scan to connect");
      const qrUrls = ref([]);
      const qrNote = ref("");
      const buildOpen = ref(false);

      const info = ref({
        host: "127.0.0.1:8080",
        workspaceRoot: "E:/mochiide",
        ptyAvailable: false,
        ptyMode: "pipe",
        platform: "win32",
        sshConfigPath: "",
        sshHosts: [],
        wsl: { available: false, distros: [], error: "" },
        docker: { available: false, containers: [], error: "" }
      });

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
            const urls = (res.urls || []).map((u) => ({ address: u.address, kind: u.kind, url: u.url }));
            if (urls.length) showQr("Scan to join the workspace", urls);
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

      function openLobbyQr() {
        const urls = (hotspot.value.urls || []).map((u) => ({ address: u.address, kind: u.kind, url: u.url }));
        showQr(
          "Scan to join the workspace",
          urls,
          hotspot.value.firewallHint || ""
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

      onMounted(() => {
        loadInfo();
        loadHotspot();
      });

      return {
        targetFilter,
        loading,
        showAddSsh,
        sshAlias,
        sshHostName,
        sshUser,
        sshPort,
        statusNote,
        info,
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
        addDevice,
        openLobbyQr,
        openDeviceQr
      };
    },
    template: `
      <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span>REMOTE EXPLORER</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Refresh Remote Providers" @click="loadInfo">↻</button>
          </div>
        </div>

        <div class="sidebar-scroll">
          <select v-model="targetFilter" class="search-subinput">
            <option>All Providers</option>
            <option>Hotspot Workspace</option>
            <option>Dev Containers</option>
            <option>SSH</option>
            <option>WSL Targets</option>
            <option>Local Host</option>
          </select>

          <div
            v-if="targetFilter === 'All Providers' || targetFilter === 'Hotspot Workspace'"
            class="launcher-card"
          >
            <div class="scm-branch-row">
              <div class="launcher-title">📶 Hotspot Remote Workspace</div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Show join QR"
                @click="openLobbyQr"
              >▦</button>
            </div>

            <div class="meta-kv-row">
              <span>Lobby</span>
              <strong>{{ hotspot.enabled ? ':' + hotspot.basePort + ' (on)' : 'off' }}</strong>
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
              <button
                v-else
                type="button"
                class="launcher-btn"
                :disabled="hotspotBusy"
                @click="addDevice"
              ><span>+ Device slot</span></button>
            </div>

            <template v-if="hotspot.devices && hotspot.devices.length">
              <div v-for="d in hotspot.devices" :key="d.deviceId" class="hotspot-device-row">
                <span class="hotspot-port">:{{ d.port }}</span>
                <span class="search-hit-path">{{ d.label || d.deviceId }}</span>
                <span class="search-hit-meta">{{ d.address || 'localhost' }}</span>
                <span class="folder-count">{{ d.running ? 'live' : 'idle' }}</span>
                <button type="button" class="mini-icon-btn" title="Show QR" @click="openDeviceQr(d)">▦</button>
              </div>
            </template>
            <p v-else class="launcher-desc">
              No devices yet — a phone that scans the join QR gets its own port and its own workspace.
            </p>

            <p v-if="hotspot.firewallHint" class="launcher-desc hotspot-hint">{{ hotspot.firewallHint }}</p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'Hotspot Workspace'" class="launcher-card">
            <div class="scm-branch-row">
              <div class="launcher-title">🧱 HVM · Rspack</div>
              <button type="button" class="mini-icon-btn" title="Build with Rspack" @click="buildOpen = true">⚙</button>
            </div>
            <p class="launcher-desc">
              Rspack runs on Node (its core is a Node-API addon mbjs cannot load); mbjs-host loads the built
              <code>dist/main.js</code>.
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'Dev Containers'" class="launcher-card">
            <div class="launcher-title">🐳 Dev Containers</div>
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
              <div class="launcher-title">🌐 SSH Targets</div>
              <button
                type="button"
                class="mini-icon-btn"
                title="Add SSH Host to ~/.ssh/config"
                @click="showAddSsh = !showAddSsh"
              >{{ showAddSsh ? '✕' : '+' }}</button>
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
                <span>🖥️</span>
                <span class="search-hit-path">{{ node.alias }}</span>
                <span class="search-hit-meta">{{ node.user ? node.user + '@' + node.hostName : node.hostName }}</span>
              </button>
            </template>
            <p v-else class="launcher-desc">
              No SSH hosts found in {{ info.sshConfigPath || '~/.ssh/config' }}.
            </p>
          </div>

          <div v-if="targetFilter === 'All Providers' || targetFilter === 'WSL Targets'" class="launcher-card">
            <div class="launcher-title">🐧 WSL Targets</div>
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
            <div class="launcher-title">🖥️ Local Host</div>
            <div class="meta-kv-row">
              <span>Endpoint</span>
              <strong>{{ info.host }}</strong>
            </div>
            <div class="meta-kv-row">
              <span>PTY Bridge</span>
              <strong>{{ info.ptyAvailable ? info.ptyMode.toUpperCase() : 'Pipe' }}</strong>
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
        <HvmBuildModal :open="buildOpen" @close="buildOpen = false" />
      </aside>
    `
  });
});
