window.__MBB.define("components/workbench/ExtensionsSidebar", (_require, _exports, module) => {
  const { computed, defineComponent, onMounted, ref } = window.Vue;
  const builtin = _require("services/builtinExtensions");

  module.exports = defineComponent({
    name: "ExtensionsSidebar",
    props: {
      extensions: { type: Array, default: () => [] },
      hostInfo: { type: Object, default: () => ({ triple: "windows-x86_64" }) },
      marketplaceResults: { type: Array, default: () => [] },
      marketplaceLoading: { type: Boolean, default: false },
      extVersionsMap: { type: Object, default: () => ({}) },
      extBusy: { type: Boolean, default: false },
      extMessage: { type: String, default: "" },
      extError: { type: String, default: "" },
      selectedExtId: { type: String, default: "" },
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: [
      "load-extensions",
      "search-marketplace",
      "install-archive",
      "upload-extension-file",
      "install-openvsx",
      "fetch-versions",
      "toggle-install",
      "toggle-enable",
      "toggle-auto-update",
      "trust-extension",
      "activate-extension",
      "restart-extension",
      "run-command",
      "open-extension-preview",
      "select-extension"
    ],
    setup(props, { emit }) {
      const builtinOpen = ref(localStorage.getItem("mbbide_ext_builtin_open") !== "0");
      const searchQuery = ref("");
      const filterMode = ref("installed"); // installed | openvsx
      const showInstaller = ref(true);
      const archivePath = ref("");
      const extFileInputRef = ref(null);
      const openVersionExtId = ref("");
      const versionFilter = ref("");

      onMounted(() => {
        emit("load-extensions");
      });

      const visibleBuiltin = computed(() => {
        const q = searchQuery.value.trim().toLowerCase();
        return builtin.list.filter((e) => !q ||
          String(e.name || "").toLowerCase().includes(q) ||
          String(e.description || "").toLowerCase().includes(q) ||
          String(e.id || "").toLowerCase().includes(q));
      });
      const visibleExtensions = computed(() => {
        if (filterMode.value === "openvsx") {
          /* Market results come from Open VSX and know nothing about the local disk;
           * after an install/uninstall the installed list is fresher, so merge it in:
           * card flips between Install and Disable/Uninstall without a re-search. */
          const installedById = new Map((props.extensions || []).map((ext) => [ext.id, ext]));
          return (props.marketplaceResults || []).map((ext) => {
            const installed = installedById.get(ext.id);
            return installed ? { ...ext, ...installed } : ext;
          });
        }
        const q = searchQuery.value.trim().toLowerCase();
        return (props.extensions || []).filter((ext) => {
          if (!q) return true;
          return (
            String(ext.name || "").toLowerCase().includes(q) ||
            String(ext.publisher || "").toLowerCase().includes(q) ||
            String(ext.description || "").toLowerCase().includes(q) ||
            (ext.tags || []).some((t) => String(t).toLowerCase().includes(q))
          );
        });
      });

      function triggerSearchMarketplace() {
        filterMode.value = "openvsx";
        emit("search-marketplace", searchQuery.value.trim());
      }

      function submitArchiveInstall() {
        const val = archivePath.value.trim();
        if (!val) return;
        emit("install-archive", val);
        archivePath.value = "";
      }

      function triggerExtFilePicker() {
        extFileInputRef.value?.click();
      }

      function onExtFilePicked(event) {
        const file = event.target?.files?.[0];
        if (file) {
          emit("upload-extension-file", file);
        }
        if (event.target) event.target.value = "";
      }

      function toggleVersionPicker(ext) {
        if (!ext?.id) return;
        if (openVersionExtId.value === ext.id) {
          openVersionExtId.value = "";
          return;
        }
        openVersionExtId.value = ext.id;
        versionFilter.value = "";
        if (!props.extVersionsMap?.[ext.id]?.length) {
          emit("fetch-versions", ext);
        }
      }

      function filteredVersionsFor(ext) {
        const list = props.extVersionsMap?.[ext?.id] || [];
        const q = versionFilter.value.trim().toLowerCase();
        if (!q) return list;
        return list.filter((v) => String(v).toLowerCase().includes(q));
      }

      function pickVersion(ext, nextVer) {
        if (!nextVer || nextVer === ext.version || props.extBusy) return;
        openVersionExtId.value = "";
        emit("install-openvsx", { ext, version: nextVer });
      }

      return {
        searchQuery,
        filterMode,
        showInstaller,
        archivePath,
        extFileInputRef,
        openVersionExtId,
        versionFilter,
        visibleExtensions,
        triggerSearchMarketplace,
        submitArchiveInstall,
        triggerExtFilePicker,
        onExtFilePicked,
        toggleVersionPicker,
        filteredVersionsFor,
        pickVersion,
        visibleBuiltin,
        builtinOpen,
        openBuiltin: (e) => { if (builtin.isInstalled(e.key)) window.dispatchEvent(new CustomEvent("mbbide:preview", { detail: { type: "open-browser", value: "" } })); }
      };
    },
    template: `
      <aside class="sidebar-page" :class="{ 'open-drawer': isDrawerOpen }">
        <input
          ref="extFileInputRef"
          type="file"
          accept=".vsix,.zip"
          style="display:none"
          @change="onExtFilePicked"
        />

        <div class="explorer-header">
          <span>EXTENSIONS ({{ hostInfo.triple }})</span>
          <div class="explorer-mini-actions">
            <button
              type="button"
              class="mini-icon-btn ext-install-btn"
              title="Install from VSIX... (.vsix / .zip)"
              aria-label="Install from VSIX"
              @click="triggerExtFilePicker"
            ><span class="ico-emoji" aria-hidden="true">📦</span><i class="ico-code codicon codicon-desktop-download" aria-hidden="true"></i><span class="ico-label">VSIX</span></button>
            <button
              type="button"
              class="mini-icon-btn"
              title="Install from Path..."
              aria-label="Install from Path"
              :class="{ active: showInstaller }"
              @click="showInstaller = !showInstaller"
            ><span class="ico-emoji" aria-hidden="true">{{ showInstaller ? '▴' : '▾' }}</span><i class="ico-code codicon codicon-folder-opened" aria-hidden="true"></i></button>
            <button
              type="button"
              class="mini-icon-btn"
              title="Refresh"
              aria-label="Refresh"
              @click="$emit('load-extensions')"
            ><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
          </div>
        </div>

        <div class="search-panel-box">
          <div class="search-input-row">
            <input
              v-model="searchQuery"
              type="text"
              class="search-input"
              placeholder="Search Installed or Open VSX..."
              @keydown.enter="filterMode === 'openvsx' && triggerSearchMarketplace()"
            />
            <button
              type="button"
              class="mini-icon-btn"
              title="Search Open VSX Online"
              :disabled="marketplaceLoading"
              @click="triggerSearchMarketplace"
            >{{ marketplaceLoading ? '⏳' : '🌐' }}</button>
          </div>

          <div class="scope-chips">
            <button
              type="button"
              class="scope-chip"
              :class="{ active: filterMode === 'installed' }"
              @click="filterMode = 'installed'"
            >Installed ({{ extensions.length }})</button>
            <button
              type="button"
              class="scope-chip"
              :class="{ active: filterMode === 'openvsx' }"
              @click="triggerSearchMarketplace"
            >Open VSX Online</button>
          </div>

          <div v-if="showInstaller" class="search-filters-area">
            <div class="search-input-row">
              <input
                v-model="archivePath"
                type="text"
                class="search-subinput"
                placeholder="Path to .vsix / .zip / local ext folder..."
                @keydown.enter="submitArchiveInstall"
              />
              <button
                type="button"
                class="mini-icon-btn ext-install-btn"
                title="Install from local path"
                :disabled="extBusy || !archivePath.trim()"
                @click="submitArchiveInstall"
              >Install</button>
            </div>
          </div>
        </div>

        <div v-if="extError" class="search-error-banner">{{ extError }}</div>
        <div v-if="extMessage" class="search-status-banner">{{ extMessage }}</div>

        <div class="sidebar-scroll">
          <div v-if="filterMode === 'installed'" class="ext-builtin-group">
            <div class="ext-builtin-head" role="button" tabindex="0" @click="builtinOpen = !builtinOpen">
              <span class="ico-emoji" aria-hidden="true">{{ builtinOpen ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="builtinOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'" aria-hidden="true"></i>
              <span>BUILT-IN</span>
              <span class="ext-builtin-count">{{ visibleBuiltin.length }}</span>
            </div>
            <template v-if="builtinOpen">
              <div
                v-for="e in visibleBuiltin"
                :key="e.id"
                class="ext-card ext-builtin-item"
                :class="{ selected: selectedExtId === e.id, disabled: e.installed && !e.enabled }"
                @click="$emit('select-extension', e.id); $emit('open-extension-preview', e)"
              >
                <div class="ext-card-top">
                  <span class="ext-icon-badge">
                    <img v-if="e.iconUrl" :src="e.iconUrl" :alt="e.name" class="ext-icon-img" />
                    <template v-else>{{ e.icon || '🧩' }}</template>
                  </span>
                  <div class="ext-meta">
                    <div class="ext-title-row">
                      <strong>{{ e.name }}</strong>
                      <span class="ext-ver">v{{ e.version }}</span>
                      <span v-if="e.hostState" class="ext-state-badge on">Active</span>
                      <span v-else-if="e.installed && !e.enabled" class="ext-state-badge off">Disabled</span>
                    </div>
                    <div class="ext-pub">{{ e.publisher }} · built-in</div>
                  </div>
                </div>
                <p class="ext-desc">{{ e.description }}</p>
                <div class="ext-actions" @click.stop>
                  <template v-if="e.installed">
                    <button v-if="e.enabled && e.key === 'mochibrowser'" type="button" class="mini-icon-btn ext-install-btn" @click="openBuiltin(e)">Open</button>
                    <button type="button" class="mini-icon-btn" :disabled="extBusy" @click="$emit('toggle-enable', e.id)">{{ e.enabled ? 'Disable' : 'Enable' }}</button>
                    <button type="button" class="mini-icon-btn" style="color:#9e2249" :disabled="extBusy" @click="$emit('toggle-install', e.id)">Uninstall</button>
                  </template>
                  <button v-else type="button" class="mini-icon-btn ext-install-btn" :disabled="extBusy" @click="$emit('toggle-install', e.id)">Install</button>
                </div>
              </div>
            </template>
          </div>
          <div v-if="!visibleExtensions.length && filterMode === 'installed'" class="launcher-card">
            <div class="launcher-title">🧩 No Extensions Installed</div>
            <p class="launcher-desc">
              Install real VS Code (.vsix) or flexible (.zip) extensions from your disk or Open VSX Registry. (Themes live in ⚙️ Settings.)
            </p>
            <button type="button" class="launcher-btn primary" @click="triggerExtFilePicker">
              <span>📦 Install .vsix / .zip from Disk...</span>
            </button>
            <button type="button" class="launcher-btn blue" @click="triggerSearchMarketplace">
              <span>🌐 Browse Open VSX Marketplace</span>
            </button>
          </div>

          <div
            v-for="ext in visibleExtensions"
            :key="ext.id"
            class="ext-card"
            :class="{ selected: selectedExtId === ext.id, disabled: ext.installed && !ext.enabled }"
            @click="$emit('select-extension', ext.id); $emit('open-extension-preview', ext)"
          >
            <div class="ext-card-top">
              <span class="ext-icon-badge">
                <img
                  v-if="ext.iconUrl"
                  :src="ext.iconUrl"
                  :alt="ext.name"
                  class="ext-icon-img"
                  @error="ext.iconUrl = ''"
                />
                <template v-else>📦</template>
              </span>
              <div class="ext-meta">
                <div class="ext-title-row">
                  <strong>{{ ext.name }}</strong>
                  <span class="ext-ver">v{{ ext.version }}</span>
                  <span v-if="ext.installed && ext.hostState" class="ext-state-badge on">{{ ext.hostState.stillActivating ? 'Activating' : 'Active' }}</span>
                  <span v-else-if="ext.installed && !ext.enabled" class="ext-state-badge off">Disabled</span>
                </div>
                <div class="ext-pub">
                  {{ ext.publisher }}
                  <template v-if="ext.format"> · {{ ext.format }}</template>
                  <template v-if="ext.downloads"> · ↓{{ ext.downloads }}</template>
                </div>
              </div>
            </div>

            <p class="ext-desc">{{ ext.description }}</p>

            <div v-if="ext.native && !ext.native.compatible" class="search-error-banner">
              ⚠ {{ ext.native.reason }}
            </div>

            <div class="ext-actions" @click.stop>
              <template v-if="ext.installed">
                <button
                  v-if="ext.native && ext.native.requiresTrust && !ext.trusted"
                  type="button"
                  class="mini-icon-btn"
                  style="background:#ffe17d"
                  @click="$emit('trust-extension', ext.id)"
                >Trust</button>
                <button
                  v-if="ext.enabled"
                  type="button"
                  class="mini-icon-btn ext-install-btn"
                  :disabled="extBusy || (ext.native && !ext.native.compatible)"
                  @click="ext.hostState ? $emit('restart-extension', ext.id) : $emit('activate-extension', ext.id)"
                >{{ ext.hostState ? '↻ Restart' : '▶ Activate' }}</button>
                <button
                  type="button"
                  class="mini-icon-btn"
                  :disabled="extBusy"
                  @click="$emit('toggle-enable', ext.id)"
                >{{ ext.enabled ? 'Disable' : 'Enable' }}</button>
                <button
                  v-if="ext.namespace && ext.extName"
                  type="button"
                  class="mini-icon-btn"
                  :class="{ active: openVersionExtId === ext.id }"
                  title="Change Version via Open VSX"
                  @click="toggleVersionPicker(ext)"
                >⇄ v{{ ext.version }} ▾</button>
                <button
                  type="button"
                  class="mini-icon-btn"
                  style="color:#9e2249"
                  :disabled="extBusy"
                  @click="$emit('toggle-install', ext.id)"
                >Uninstall</button>
              </template>
              <template v-else>
                <button
                  type="button"
                  class="mini-icon-btn ext-install-btn"
                  :disabled="extBusy"
                  @click="$emit('toggle-install', ext)"
                >+ Install (.vsix)</button>
              </template>
            </div>

            <div v-if="ext.installed && openVersionExtId === ext.id" class="ext-host-drawer ext-ver-drawer" @click.stop>
              <div class="ext-ver-head">
                <span class="ext-pub">Switch Version ({{ (extVersionsMap[ext.id] || []).length }})</span>
                <button type="button" class="mini-icon-btn" @click="openVersionExtId = ''">×</button>
              </div>
              <div v-if="!extVersionsMap[ext.id]" class="ext-pub">⏳ Loading versions from Open VSX...</div>
              <template v-else-if="extVersionsMap[ext.id].length">
                <input
                  v-if="extVersionsMap[ext.id].length > 6"
                  v-model="versionFilter"
                  type="text"
                  class="search-subinput ext-ver-filter"
                  placeholder="Filter version (e.g. 0.4)..."
                />
                <div class="ext-ver-list">
                  <button
                    v-for="(v, idx) in filteredVersionsFor(ext)"
                    :key="v"
                    type="button"
                    class="ext-ver-option"
                    :class="{ current: v === ext.version }"
                    :disabled="extBusy"
                    @click="pickVersion(ext, v)"
                  >
                    <span class="ext-ver-label">v{{ v }}</span>
                    <span class="ext-ver-badges">
                      <span v-if="idx === 0 && !versionFilter" class="ext-ver-tag latest">Latest</span>
                      <span v-if="v === ext.version" class="ext-ver-tag active">✓ Active</span>
                    </span>
                  </button>
                  <div v-if="!filteredVersionsFor(ext).length" class="ext-pub">No matching version.</div>
                </div>
              </template>
              <div v-else class="ext-pub">No other versions found on Open VSX.</div>
            </div>

            <div
              v-if="selectedExtId === ext.id && ext.hostState"
              class="ext-host-drawer"
              @click.stop
            >
              <div class="ext-host-block">
                <div class="search-section-title">
                  EXTENSION HOST ({{ ext.hostState.durationMs }}ms)
                </div>
                <div v-for="mod in ext.hostState.resolvedModules" :key="mod" class="ext-host-line">
                  {{ mod }}
                </div>
                <div v-for="cmdId in ext.hostState.commands" :key="cmdId" class="ext-cmd-row">
                  <button
                    type="button"
                    class="mini-icon-btn"
                    @click="$emit('run-command', { id: ext.id, commandId: cmdId })"
                  >▶ {{ cmdId }}</button>
                </div>
                <div v-for="(log, idx) in ext.hostState.logs" :key="idx" class="ext-host-line">
                  {{ log }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>
    `
  });
});
