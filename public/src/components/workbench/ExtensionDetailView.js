window.__MBB.define("components/workbench/ExtensionDetailView", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref } = window.Vue;

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderInlineMarkdown(line) {
    // Extract safe inline HTML tags (<img ...>, <br>, <sub>...</sub>) before escaping text
    const tokens = [];
    const stash = (safeHtml) => {
      const id = `\u0000TOK${tokens.length}\u0000`;
      tokens.push(safeHtml);
      return id;
    };

    let work = String(line || "");
    // Handle HTML <img> tags safely (only https:// or http:// or data:image/)
    work = work.replace(/<img\b([^>]*?)>/gi, (_m, attrs) => {
      const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      const altMatch = attrs.match(/\balt\s*=\s*["']([^"']*)["']/i);
      if (!srcMatch) return "";
      const src = srcMatch[1].trim();
      if (!/^(https?:\/\/|data:image\/)/i.test(src)) return "";
      const alt = escapeHtml(altMatch ? altMatch[1] : "");
      return stash(`<img src="${escapeHtml(src)}" alt="${alt}" class="ext-md-img" loading="lazy" />`);
    });
    work = work.replace(/<br\s*\/?>/gi, () => stash("<br />"));
    work = work.replace(/<sub>([\s\S]*?)<\/sub>/gi, (_m, inner) =>
      stash(`<sub class="ext-md-sub">${escapeHtml(inner)}</sub>`)
    );

    let html = escapeHtml(work);
    html = html.replace(/\[!\[([^\]]*)\]\([^)]*\)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" class="ext-md-badge">$1</a>');
    html = html.replace(/!\[([^\]]*)\]\((https?:\/\/[^)]+)\)/g, '<img src="$2" alt="$1" class="ext-md-img" loading="lazy" />');
    html = html.replace(/!\[([^\]]*)\]\([^)]*\)/g, '<span class="ext-md-badge">$1</span>');
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

    for (let i = 0; i < tokens.length; i += 1) {
      html = html.replace(`\u0000TOK${i}\u0000`, tokens[i]);
    }
    return html;
  }

  function markdownToSafeHtml(mdText) {
    const raw = String(mdText || "").trim();
    if (!raw) return "";
    const lines = raw.split(/\r?\n/);
    const out = [];
    let inCode = false;
    let inList = false;

    const closeList = () => {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
    };

    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        closeList();
        if (!inCode) {
          inCode = true;
          out.push("<pre class=\"ext-md-code\"><code>");
        } else {
          inCode = false;
          out.push("</code></pre>");
        }
        continue;
      }
      if (inCode) {
        out.push(escapeHtml(line) + "\n");
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        closeList();
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        closeList();
        const level = hMatch[1].length;
        out.push(`<h${level} class="ext-md-h${level}">${renderInlineMarkdown(hMatch[2])}</h${level}>`);
        continue;
      }

      const liMatch = trimmed.match(/^[-*+]\s+(.+)$/);
      if (liMatch) {
        if (!inList) {
          out.push('<ul class="ext-md-list">');
          inList = true;
        }
        out.push(`<li>${renderInlineMarkdown(liMatch[1])}</li>`);
        continue;
      }

      closeList();
      out.push(`<p class="ext-md-p">${renderInlineMarkdown(trimmed)}</p>`);
    }
    closeList();
    if (inCode) out.push("</code></pre>");
    return out.join("\n");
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
      const versionMenuOpen = ref(false);
      const versionFilter = ref("");
      const versionWrapRef = ref(null);

      const readmeHtml = computed(() =>
        markdownToSafeHtml(props.ext?.readmeMarkdown || "")
      );
      const changelogHtml = computed(() =>
        markdownToSafeHtml(props.ext?.changelogMarkdown || "")
      );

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
        availableVersionList,
        filteredVersionList,
        toggleVersionMenu,
        onVersionPick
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
                  v-if="ext.enabled"
                  type="button"
                  class="tool-pill pill-run"
                  :disabled="extBusy || (ext.native && !ext.native.compatible)"
                  @click="ext.hostState ? $emit('restart-extension', ext.id) : $emit('activate-extension', ext.id)"
                >{{ ext.hostState ? '↻ Restart Host' : '▶ Activate Extension' }}</button>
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
                >+ Install Extension (.vsix)</button>
              </template>

              <div
                v-if="ext.namespace && ext.extName"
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
          >FEATURES</button>
          <button
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'changelog' }"
            @click="activeSubTab = 'changelog'"
          >CHANGELOG</button>
          <button
            type="button"
            class="ext-subtab"
            :class="{ active: activeSubTab === 'runtime' }"
            @click="activeSubTab = 'runtime'"
          >EXTENSION HOST {{ ext.hostState ? '(' + ext.hostState.durationMs + 'ms)' : '' }}</button>
        </div>

        <div class="ext-preview-body">
          <div v-if="loadingDetails" class="media-state-box">⏳ Loading extension details...</div>

          <template v-else-if="activeSubTab === 'details'">
            <div v-if="readmeHtml" class="ext-markdown-body" v-html="readmeHtml"></div>
            <div v-else class="media-state-box">No README.md provided by this extension package.</div>
          </template>

          <template v-else-if="activeSubTab === 'features'">
            <div class="ext-features-grid">
              <div class="ext-feat-card">
                <h4>Entry Point &amp; Compatibility</h4>
                <p>Entry JS: <code>{{ ext.entryPoint || 'Declarative / None' }}</code></p>
                <p>Host Arch: <code>{{ ext.native?.host?.triple || 'windows-x86_64' }}</code></p>
                <p>Has node_modules: <strong>{{ ext.hasNodeModules ? 'Yes' : 'No' }}</strong></p>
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

          <template v-else-if="activeSubTab === 'runtime'">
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
            <div v-else class="media-state-box">
              Extension Host is not activated yet. Click <strong>▶ Activate Extension</strong> above to run <code>activate(context)</code>.
            </div>
          </template>
        </div>
      </div>
    `
  });
});
