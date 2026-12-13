window.__MBB.define("components/workbench/ExtensionDetailView", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { flags: featureFlags } = _require("services/featureFlags");

  const { escapeHtml, sanitizeHtml, renderMarkdown } = _require("services/markdown");

  function formatBytes(n) {
    const v = Number(n || 0);
    if (!v) return "";
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / 1024 / 1024).toFixed(2)} MB`;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  module.exports = defineComponent({
    name: "ExtensionDetailView",
    props: {
      ext: { type: Object, required: true },
      extBusy: { type: Boolean, default: false },
      loadingDetails: { type: Boolean, default: false },
      extVersions: { type: Array, default: () => [] },
      extError: { type: String, default: "" },
      extMessage: { type: String, default: "" }
    },
    emits: [
      "toggle-install",
      "toggle-enable",
      "trust-extension",
      "activate-extension",
      "restart-extension",
      "run-command",
      "fetch-versions",
      "install-openvsx"
    ],
    setup(props, { emit }) {
      const activeSubTab = ref("details"); // details | features | changelog | runtime
      const hostEnabled = computed(() => featureFlags.extensionHost);
      watch(hostEnabled, (on) => { if (!on && activeSubTab.value === "runtime") activeSubTab.value = "details"; });

      /*
       * Like VS Code: with the Extension Host feature on, an installed + enabled extension is
       * activated by itself (activate(context)) when its page opens -- no button press. One
       * automatic attempt per extension per session; a failure shows its error with a retry.
       */
      const autoTried = new Set();
      const canActivate = computed(() => {
        const e = props.ext || {};
        return hostEnabled.value && e.installed && e.enabled && !e.hostState &&
          !(e.native && !e.native.compatible) && !(e.native && e.native.requiresTrust && !e.trusted);
      });
      const autoActivating = computed(() => canActivate.value && props.extBusy);
      watch(
        () => [canActivate.value, props.ext && props.ext.id, props.extBusy],
        () => {
          const id = props.ext && props.ext.id;
          if (!id || !canActivate.value || props.extBusy || autoTried.has(id)) return;
          autoTried.add(id);
          emit("activate-extension", id);
        },
        { immediate: true }
      );
      const versionMenuOpen = ref(false);
      const versionFilter = ref("");
      const versionWrapRef = ref(null);

      const readmeHtml = computed(() => renderMarkdown(props.ext?.readmeMarkdown || "", props.ext?.readmeBase || ""));
      const changelogHtml = computed(() => renderMarkdown(props.ext?.changelogMarkdown || "", props.ext?.readmeBase || ""));
      const info = computed(() => props.ext?.moreInfo || {});
      const feat = computed(() => props.ext?.contributesFull || null);
      const resources = computed(() => {
        const i = info.value;
        return [
          { label: "Marketplace", url: i.marketplaceUrl },
          { label: "Repository", url: i.repository },
          { label: "Homepage", url: i.homepage && i.homepage !== i.repository ? i.homepage : "" },
          { label: "Issues", url: i.bugs },
          { label: "Q & A", url: i.qna },
          { label: "License", url: i.licenseUrl }
        ].filter((r) => r.url && /^https?:/i.test(r.url));
      });
      const featureCount = computed(() => {
        const x = feat.value;
        if (!x) return 0;
        return (x.settingsCount || 0) + (x.commandsCount || 0) + (x.keybindingsCount || 0) + (x.languagesCount || 0) +
          (x.grammarsCount || 0) + (x.themes || []).length + (x.iconThemes || []).length + (x.snippets || []).length + (x.views || []).length;
      });

      const availableVersionList = computed(() => {
        if (props.extVersions && props.extVersions.length) return props.extVersions;
        if (props.ext?.versions && props.ext.versions.length) return props.ext.versions;
        return [];
      });

      const filteredVersionList = computed(() => {
        const q = versionFilter.value.trim().toLowerCase();
        if (!q) return availableVersionList.value;
        return availableVersionList.value.filter((v) => String(v).toLowerCase().includes(q));
      });

      function toggleVersionMenu() {
        versionMenuOpen.value = !versionMenuOpen.value;
        if (versionMenuOpen.value) {
          versionFilter.value = "";
          if (!availableVersionList.value.length && props.ext?.namespace && props.ext?.extName) {
            emit("fetch-versions", props.ext);
          }
        }
      }

      function onVersionPick(ver) {
        if (!ver || ver === props.ext?.version || props.extBusy) return;
        versionMenuOpen.value = false;
        emit("install-openvsx", { ext: props.ext, version: ver });
      }

      function handleOutsideClick(event) {
        if (!versionMenuOpen.value) return;
        if (versionWrapRef.value && !versionWrapRef.value.contains(event.target)) {
          versionMenuOpen.value = false;
        }
      }

      function handleEscape(event) {
        if (event.key === "Escape" && versionMenuOpen.value) {
          versionMenuOpen.value = false;
        }
      }

      onMounted(() => {
        document.addEventListener("mousedown", handleOutsideClick);
        document.addEventListener("keydown", handleEscape);
      });

      onBeforeUnmount(() => {
        document.removeEventListener("mousedown", handleOutsideClick);
        document.removeEventListener("keydown", handleEscape);
      });

      return {
        activeSubTab,
        versionMenuOpen,
        versionFilter,
        versionWrapRef,
        readmeHtml,
        changelogHtml,
        hostEnabled,
        canActivate,
        autoActivating,
        info,
        feat,
        resources,
        featureCount,
        formatBytes,
        formatDate,
        availableVersionList,
        filteredVersionList,
        toggleVersionMenu,
        onVersionPick,
        openBuiltinBrowser: () => window.dispatchEvent(new CustomEvent("mbbide:preview", { detail: { type: "open-browser", value: "" } }))
      };
    },
    template: `
      <div class="ext-preview-root">
        <div class="ext-preview-header">
          <div class="ext-preview-icon-box">
            <img
              v-if="ext.iconUrl"
              :src="ext.iconUrl"
              :alt="ext.name"
              class="ext-preview-img"
              @error="ext.iconUrl = ''"
            />
            <span v-else class="ext-preview-emoji">📦</span>
          </div>

          <div class="ext-preview-title-col">
            <div class="ext-preview-headline">
              <h2>{{ ext.name }}</h2>
              <span class="ext-preview-ver-pill">v{{ ext.version }}</span>
              <span v-if="ext.format" class="ext-preview-ver-pill">{{ ext.format }}</span>
              <span v-if="ext.installed && ext.hostState" class="ext-state-badge on">{{ ext.hostState.stillActivating ? 'Activating' : 'Active' }}</span>
              <span v-else-if="ext.installed && !ext.enabled" class="ext-state-badge off">Disabled</span>
              <span v-else-if="!ext.installed && ext.builtin" class="ext-state-badge">Not installed</span>
            </div>
            <div class="ext-preview-submeta">
              <span><strong>{{ ext.publisher }}</strong> ({{ ext.id }})</span>
              <span v-if="ext.downloads">· ↓ {{ ext.downloads }}</span>
              <span v-if="ext.rating && ext.rating !== '—'">· ★ {{ ext.rating }}</span>
              <span v-if="ext.license">· {{ ext.license }}</span>
            </div>
            <p class="ext-preview-summary">{{ ext.description }}</p>

            <div class="ext-preview-actions">
              <template v-if="ext.installed">
                <button
                  v-if="ext.native && ext.native.requiresTrust && !ext.trusted"
                  type="button"
                  class="tool-pill pill-go"
                  @click="$emit('trust-extension', ext.id)"
                >Trust Binary</button>
                <button
                  v-if="ext.enabled && hostEnabled"
                  type="button"
                  class="tool-pill pill-run"
                  :disabled="extBusy || (ext.native && !ext.native.compatible)"
                  @click="ext.hostState ? $emit('restart-extension', ext.id) : $emit('activate-extension', ext.id)"
                >{{ ext.hostState ? '↻ Restart Host' : '▶ Activate Extension' }}</button>
                <button
                  v-if="ext.builtin && ext.enabled && ext.extName === 'mochibrowser'"
                  type="button"
                  class="tool-pill pill-go"
                  @click="openBuiltinBrowser"
                >🌐 Open MochiBrowser</button>
                <button
                  type="button"
                  class="tool-pill pill-edit"
                  :disabled="extBusy"
                  @click="$emit('toggle-enable', ext.id)"
                >{{ ext.enabled ? 'Disable' : 'Enable' }}</button>
                <button
                  type="button"
                  class="tool-pill"
                  style="color:#9e2249"
                  :disabled="extBusy"
                  @click="$emit('toggle-install', ext.id)"
                >Uninstall</button>
              </template>
              <template v-else>
                <button
                  type="button"
                  class="tool-pill pill-new"
                  :disabled="extBusy"
                  @click="$emit('toggle-install', ext)"
                >{{ ext.builtin ? '+ Install (built-in)' : '+ Install Extension (.vsix)' }}</button>
              </template>

              <div
                v-if="ext.namespace && ext.extName && !ext.builtin"
                ref="versionWrapRef"
                class="ext-ver-dropdown"
              >
                <button
                  type="button"
                  class="tool-pill pill-view"
                  :disabled="extBusy"
                  @click="toggleVersionMenu"
                >⇄ v{{ ext.version }} ▾</button>

                <div v-if="versionMenuOpen" class="ext-ver-popover" @click.stop>
                  <div class="ext-ver-head">
                    <span class="ext-pub">Switch Version ({{ availableVersionList.length }})</span>
                    <button type="button" class="mini-icon-btn" @click="versionMenuOpen = false">×</button>
                  </div>
                  <input
                    v-if="availableVersionList.length > 6"
                    v-model="versionFilter"
                    type="text"
                    class="search-subinput ext-ver-filter"
                    placeholder="Filter version..."
                  />
                  <div v-if="!availableVersionList.length" class="ext-ver-empty">
                    ⏳ Fetching versions from Open VSX...
                  </div>
                  <div v-else class="ext-ver-list">
                    <button
                      v-for="(v, idx) in filteredVersionList"
                      :key="v"
                      type="button"
                      class="ext-ver-option"
                      :class="{ current: v === ext.version }"
                      :disabled="extBusy"
                      @click="onVersionPick(v)"
                    >
                      <span class="ext-ver-label">v{{ v }}</span>
                      <span class="ext-ver-badges">
                        <span v-if="idx === 0 && !versionFilter" class="ext-ver-tag latest">Latest</span>
                        <span v-if="v === ext.version" class="ext-ver-tag active">✓ Active</span>
                      </span>
                    </button>
                    <div v-if="!filteredVersionList.length" class="ext-ver-empty">
                      No matching version.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div v-if="extError" class="search-error-banner" style="margin: 8px 16px 0">{{ extError }}</div>
        <div v-if="extMessage" class="search-status-banner" style="margin: 8px 16px 0">{{ extMessage }}</div>

        <div class="ext-preview-tabs">
          <button
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'details' }"
            @click="activeSubTab = 'details'"
          >DETAILS</button>
          <button
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'features' }"
            @click="activeSubTab = 'features'"
          >FEATURES{{ featureCount ? ' (' + featureCount + ')' : '' }}</button>
          <button
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'changelog' }"
            @click="activeSubTab = 'changelog'"
          >CHANGELOG</button>
          <button
            v-if="hostEnabled"
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'runtime' }"
            @click="activeSubTab = 'runtime'"
          >EXTENSION HOST {{ ext.hostState ? '(' + ext.hostState.durationMs + 'ms)' : '' }}</button>
        </div>

        <div class="ext-preview-body">
          <div v-if="loadingDetails" class="media-state-box">⏳ Loading extension details...</div>

          <template v-else-if="activeSubTab === 'details'">
            <div class="ext-details-layout">
              <div class="ext-details-main">
                <div v-if="readmeHtml" class="ext-markdown-body" v-html="readmeHtml"></div>
                <div v-else class="media-state-box">No README.md provided by this extension package.</div>
              </div>
              <aside class="ext-more-info">
                <section v-if="ext.installed">
                  <h4>Installation</h4>
                  <dl>
                    <dt>Identifier</dt><dd><code>{{ info.identifier || ext.id }}</code></dd>
                    <dt>Version</dt><dd>{{ ext.version }}</dd>
                    <template v-if="info.installedAt"><dt>Installed</dt><dd>{{ formatDate(info.installedAt) }}</dd></template>
                    <template v-if="info.sizeBytes"><dt>Size</dt><dd>{{ formatBytes(info.sizeBytes) }}</dd></template>
                    <template v-if="ext.format"><dt>Format</dt><dd>{{ ext.format }}</dd></template>
                  </dl>
                </section>
                <section v-if="ext.builtin">
                  <h4>Built-in</h4>
                  <dl>
                    <dt>Source</dt><dd>{{ ext.builtinSource === 'user' ? '.ide/extensions/default' : 'ide/extensions/default' }}</dd>
                    <template v-if="info.builtinPath"><dt>Folder</dt><dd><code>{{ info.builtinPath }}</code></dd></template>
                    <dt>Download</dt><dd>None (ships with the IDE)</dd>
                  </dl>
                </section>
                <section>
                  <h4>{{ ext.builtin ? 'Publisher' : 'Marketplace' }}</h4>
                  <dl>
                    <template v-if="!ext.installed"><dt>Identifier</dt><dd><code>{{ info.identifier || ext.id }}</code></dd></template>
                    <template v-if="info.lastUpdated"><dt>Last Released</dt><dd>{{ formatDate(info.lastUpdated) }}</dd></template>
                    <template v-if="info.published"><dt>Published</dt><dd>{{ formatDate(info.published) }}</dd></template>
                    <dt>Publisher</dt><dd>{{ info.publisherName || ext.publisher }}<span v-if="info.verified" class="ext-verified" title="Verified publisher"> ✔</span></dd>
                    <template v-if="ext.downloads && Number(ext.downloads)"><dt>Downloads</dt><dd>{{ Number(ext.downloads).toLocaleString() }}</dd></template>
                    <template v-if="ext.rating && ext.rating !== '—'"><dt>Rating</dt><dd>★ {{ ext.rating }}<span v-if="info.reviewCount"> ({{ info.reviewCount }})</span></dd></template>
                    <template v-if="ext.license"><dt>License</dt><dd>{{ ext.license }}</dd></template>
                    <template v-if="info.preRelease"><dt>Channel</dt><dd>Pre-release</dd></template>
                  </dl>
                </section>
                <section v-if="info.engine || info.targetPlatform">
                  <h4>Requirements</h4>
                  <dl>
                    <template v-if="info.engine"><dt>VS Code</dt><dd><code>{{ info.engine }}</code></dd></template>
                    <template v-if="info.targetPlatform"><dt>Platform</dt><dd>{{ info.targetPlatform }}</dd></template>
                  </dl>
                </section>
                <section v-if="ext.categories && ext.categories.length">
                  <h4>Categories</h4>
                  <div class="ext-chip-row"><span v-for="c in ext.categories" :key="c" class="ext-chip">{{ c }}</span></div>
                </section>
                <section v-if="info.tags && info.tags.length">
                  <h4>Tags</h4>
                  <div class="ext-chip-row"><span v-for="t in info.tags" :key="t" class="ext-chip tag">{{ t }}</span></div>
                </section>
                <section v-if="resources.length">
                  <h4>Resources</h4>
                  <ul class="ext-resource-list">
                    <li v-for="r in resources" :key="r.label"><a :href="r.url" target="_blank" rel="noopener noreferrer">{{ r.label }}</a></li>
                  </ul>
                </section>
                <section v-if="info.dependencies && info.dependencies.length">
                  <h4>Dependencies</h4>
                  <ul class="ext-resource-list"><li v-for="d in info.dependencies" :key="d"><code>{{ d }}</code></li></ul>
                </section>
                <section v-if="info.extensionPack && info.extensionPack.length">
                  <h4>Extension Pack ({{ info.extensionPack.length }})</h4>
                  <ul class="ext-resource-list"><li v-for="d in info.extensionPack" :key="d"><code>{{ d }}</code></li></ul>
                </section>
              </aside>
            </div>
          </template>

          <template v-else-if="activeSubTab === 'features'">
            <div class="ext-features-grid">
              <div class="ext-feat-card">
                <h4>Entry Point &amp; Compatibility</h4>
                <p>Entry JS: <code>{{ ext.entryPoint || 'Declarative / None' }}</code></p>
                <p>Host Arch: <code>{{ ext.native?.host?.triple || '—' }}</code></p>
                <p v-if="ext.installed">Has node_modules: <strong>{{ ext.hasNodeModules ? 'Yes' : 'No' }}</strong></p>
                <p v-if="feat && feat.activationEvents && feat.activationEvents.length">Activation: <code>{{ feat.activationEvents.slice(0, 6).join(', ') }}{{ feat.activationEvents.length > 6 ? ' …' : '' }}</code></p>
              </div>
              <div v-if="feat && feat.settingsCount" class="ext-feat-card wide">
                <h4>Settings ({{ feat.settingsCount }})</h4>
                <table class="ext-feat-table">
                  <thead><tr><th>ID</th><th>Type</th><th>Default</th><th>Description</th></tr></thead>
                  <tbody>
                    <tr v-for="st in feat.settings" :key="st.key"><td><code>{{ st.key }}</code></td><td>{{ st.type }}</td><td><code>{{ st.default }}</code></td><td>{{ st.description }}</td></tr>
                  </tbody>
                </table>
              </div>
              <div v-if="feat && feat.keybindingsCount" class="ext-feat-card wide">
                <h4>Keyboard Shortcuts ({{ feat.keybindingsCount }})</h4>
                <table class="ext-feat-table">
                  <thead><tr><th>Key</th><th>Command</th><th>When</th></tr></thead>
                  <tbody>
                    <tr v-for="(k, idx) in feat.keybindings" :key="idx"><td><kbd>{{ k.key || k.mac }}</kbd></td><td><code>{{ k.command }}</code></td><td>{{ k.when }}</td></tr>
                  </tbody>
                </table>
              </div>
              <div v-if="feat && feat.commandsCount && !(ext.contributes?.commands?.length)" class="ext-feat-card">
                <h4>Commands ({{ feat.commandsCount }})</h4>
                <ul><li v-for="c in feat.commands" :key="c.command"><code>{{ c.command }}</code> — {{ c.category ? c.category + ': ' : '' }}{{ c.title }}</li></ul>
              </div>
              <div v-if="feat && feat.themes && feat.themes.length" class="ext-feat-card">
                <h4>Color Themes ({{ feat.themes.length }})</h4>
                <ul><li v-for="t in feat.themes" :key="t.label">{{ t.label }} <small v-if="t.uiTheme">({{ t.uiTheme }})</small></li></ul>
              </div>
              <div v-if="feat && feat.iconThemes && feat.iconThemes.length" class="ext-feat-card">
                <h4>File Icon Themes</h4>
                <ul><li v-for="t in feat.iconThemes" :key="t.label">{{ t.label }}</li></ul>
              </div>
              <div v-if="feat && feat.snippets && feat.snippets.length" class="ext-feat-card">
                <h4>Snippets ({{ feat.snippets.length }})</h4>
                <ul><li v-for="(sn, idx) in feat.snippets" :key="idx"><strong>{{ sn.language }}</strong> <code>{{ sn.path }}</code></li></ul>
              </div>
              <div v-if="feat && ((feat.views && feat.views.length) || (feat.viewsContainers && feat.viewsContainers.length))" class="ext-feat-card">
                <h4>Views</h4>
                <ul>
                  <li v-for="v in feat.viewsContainers" :key="'c' + v.id">📁 {{ v.title }}</li>
                  <li v-for="v in feat.views" :key="'v' + v.id">{{ v.name }} <code>{{ v.id }}</code></li>
                </ul>
              </div>
              <div v-if="feat && feat.debuggersCount" class="ext-feat-card">
                <h4>Debuggers ({{ feat.debuggersCount }})</h4>
                <ul><li v-for="d in feat.debuggers" :key="d.type"><code>{{ d.type }}</code> {{ d.label }}</li></ul>
              </div>
              <div v-if="ext.contributes?.commands?.length" class="ext-feat-card">
                <h4>Commands ({{ ext.contributes.commandsCount }})</h4>
                <ul>
                  <li v-for="c in ext.contributes.commands" :key="c.command">
                    <code>{{ c.command }}</code> — {{ c.title }}
                  </li>
                </ul>
              </div>
              <div v-if="ext.contributes?.languages?.length" class="ext-feat-card">
                <h4>Languages ({{ ext.contributes.languagesCount }})</h4>
                <ul>
                  <li v-for="l in ext.contributes.languages" :key="l.id">
                    <strong>{{ l.aliases?.[0] || l.id }}</strong> ({{ (l.extensions || []).join(', ') }})
                  </li>
                </ul>
              </div>
              <div v-if="ext.contributes?.grammars?.length" class="ext-feat-card">
                <h4>TextMate Grammars ({{ ext.contributes.grammarsCount }})</h4>
                <ul>
                  <li v-for="g in ext.contributes.grammars" :key="g.scopeName">
                    <code>{{ g.scopeName }}</code> → {{ g.language || 'embedded' }}
                  </li>
                </ul>
              </div>
            </div>
          </template>

          <template v-else-if="activeSubTab === 'changelog'">
            <div v-if="changelogHtml" class="ext-markdown-body" v-html="changelogHtml"></div>
            <div v-else class="media-state-box">No CHANGELOG.md provided by this extension package.</div>
          </template>

          <template v-else-if="activeSubTab === 'runtime' && hostEnabled">
            <div v-if="ext.hostState" class="ext-host-block">
              <div class="search-section-title">
                ACTIVATED AT {{ ext.hostState.activatedAt }} ({{ ext.hostState.durationMs }}ms)
              </div>
              <div v-if="ext.hostState.commands?.length" class="ext-cmd-row" style="margin:6px 0">
                <button
                  v-for="cmdId in ext.hostState.commands"
                  :key="cmdId"
                  type="button"
                  class="mini-icon-btn ext-install-btn"
                  @click="$emit('run-command', { id: ext.id, commandId: cmdId })"
                >▶ {{ cmdId }}</button>
              </div>
              <div class="search-section-title">RESOLVED MODULES (vscode + node_modules + mochi_modules)</div>
              <div v-for="mod in ext.hostState.resolvedModules" :key="mod" class="ext-host-line">{{ mod }}</div>
              <div class="search-section-title" style="margin-top:6px">HOST LOGS &amp; NOTIFICATIONS</div>
              <div v-for="(log, idx) in ext.hostState.logs" :key="'l'+idx" class="ext-host-line">{{ log }}</div>
              <div v-for="(n, idx) in ext.hostState.notifications" :key="'n'+idx" class="ext-host-line">[{{ n.level }}] {{ n.message }}</div>
            </div>
            <div v-else-if="autoActivating || (canActivate && !extError)" class="media-state-box">
              ⏳ Starting the Extension Host — running <code>activate(context)</code>…
            </div>
            <div v-else-if="extError" class="media-state-box">
              The Extension Host could not start this extension: {{ extError }}
              <div style="margin-top:8px">
                <button type="button" class="tool-pill pill-run" :disabled="extBusy" @click="$emit('activate-extension', ext.id)">↻ Try again</button>
              </div>
            </div>
            <div v-else-if="ext.native && ext.native.requiresTrust && !ext.trusted" class="media-state-box">
              This extension ships native binaries: press <strong>Trust Binary</strong> above, then it starts by itself.
            </div>
            <div v-else-if="ext.native && !ext.native.compatible" class="media-state-box">
              This extension's native binaries do not support this device ({{ ext.native.host && ext.native.host.triple || 'this platform' }}).
            </div>
            <div v-else-if="!ext.installed" class="media-state-box">
              Install the extension to run it in the Extension Host.
            </div>
            <div v-else-if="!ext.enabled" class="media-state-box">
              The extension is disabled — press <strong>Enable</strong> above and it starts by itself.
            </div>
            <div v-else class="media-state-box">⏳ Starting the Extension Host…</div>
          </template>
        </div>
      </div>
    `
  });
});
