window.__MBB.define("components/workbench/SearchSidebar", (require, _exports, module) => {
  const { computed, defineComponent, onMounted, reactive, ref, watch } = window.Vue;
  const { DEFAULT_EXTENSIONS } = require("data/extensionsCatalog");
  const { apiClient } = require("services/apiClient");
  const { vsFileIcon } = require("constants/ideDefaults");

  function globToRegex(globText) {
    const raw = String(globText || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!raw.length) return null;

    const parts = raw.map((pattern) => {
      const normalized = pattern.replace(/\\/g, "/");
      let regexStr = "";
      for (let i = 0; i < normalized.length; i += 1) {
        const ch = normalized[i];
        if (ch === "*") {
          if (normalized[i + 1] === "*") {
            regexStr += ".*";
            i += 1;
          } else {
            regexStr += "[^/]*";
          }
        } else if (ch === "?") {
          regexStr += "[^/]";
        } else if (/[.+^${}()|[\]\\]/.test(ch)) {
          regexStr += "\\" + ch;
        } else {
          regexStr += ch;
        }
      }
      return "(^|/)" + regexStr + "$|^" + regexStr;
    });

    try {
      return new RegExp(parts.join("|"), "i");
    } catch {
      return null;
    }
  }

  function escapeRegex(text) {
    return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function applyPreserveCase(sample, replacement) {
    if (!sample) return replacement;
    if (sample === sample.toUpperCase()) return replacement.toUpperCase();
    if (sample === sample.toLowerCase()) return replacement.toLowerCase();
    if (sample[0] === sample[0].toUpperCase() && sample.slice(1) === sample.slice(1).toLowerCase()) {
      return replacement.charAt(0).toUpperCase() + replacement.slice(1).toLowerCase();
    }
    return replacement;
  }

  module.exports = defineComponent({
    name: "SearchSidebar",
    props: {
      files: { type: Object, default: () => ({}) },
      openTabKeys: { type: Array, default: () => [] },
      extensions: { type: Array, default: () => DEFAULT_EXTENSIONS },
      isDrawerOpen: { type: Boolean, default: false }
    },
    emits: [
      "jump-result",
      "select-file",
      "open-disk-file",
      "update-file-content",
      "open-extension"
    ],
    setup(props, { emit }) {
      const query = ref("");
      const replaceText = ref("");
      const showReplace = ref(true);
      const showFilters = ref(true);
      const matchCase = ref(false);
      const wholeWord = ref(false);
      const useRegex = ref(false);
      const preserveCase = ref(false);
      const openEditorsOnly = ref(false);
      const includeGlob = ref("");
      const excludeGlob = ref("");
      const scopeMode = ref("all"); // all | code | files | media | symbols | extensions
      const collapsedFiles = reactive({});
      const statusMsg = ref("");
      const diskFiles = ref([]);
      const diskLoading = ref(false);
      let diskTimer = null;

      async function refreshDiskSearch() {
        const mode = scopeMode.value;
        const q = query.value.trim();
        if (mode !== "all" && mode !== "files" && mode !== "media") {
          diskFiles.value = [];
          return;
        }
        if (!q && mode === "all") {
          diskFiles.value = [];
          return;
        }
        diskLoading.value = true;
        try {
          const res = await apiClient.searchDiskFiles(q, mode === "media" ? "media" : "all", 160);
          diskFiles.value = Array.isArray(res?.files) ? res.files : [];
        } catch {
          diskFiles.value = [];
        } finally {
          diskLoading.value = false;
        }
      }

      function scheduleDiskSearch() {
        clearTimeout(diskTimer);
        diskTimer = setTimeout(refreshDiskSearch, 110);
      }

      onMounted(() => {
        if (scopeMode.value === "files" || scopeMode.value === "media") {
          refreshDiskSearch();
        }
      });

      watch([query, scopeMode], () => {
        scheduleDiskSearch();
      });

      function matchesFileQuery(filePath, badge, lang, mediaKind, mime, needle) {
        if (!needle) return true;
        if (String(filePath || "").toLowerCase().includes(needle)) return true;
        if (String(badge || "").toLowerCase().includes(needle)) return true;
        if (String(lang || "").toLowerCase().includes(needle)) return true;
        if (String(mediaKind || "").toLowerCase().includes(needle)) return true;
        if (String(mime || "").toLowerCase().includes(needle)) return true;
        if (mediaKind && ["media", "asset", "assets"].includes(needle)) return true;
        if ((mediaKind === "image" || mediaKind === "vector") && ["img", "foto", "photo", "gambar", "pic"].includes(needle)) return true;
        if (mediaKind === "audio" && ["musik", "music", "lagu", "sound", "suara"].includes(needle)) return true;
        if (mediaKind === "video" && ["vid", "vidio", "clip", "movie"].includes(needle)) return true;
        return false;
      }

      function formatSizeLabel(bytes) {
        const b = Number(bytes || 0);
        if (!b) return "";
        if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
        if (b >= 1024) return `${Math.round(b / 1024)} KB`;
        return `${b} B`;
      }

      const compiledMatcher = computed(() => {
        const q = query.value;
        if (!q) return { regex: null, error: "" };

        try {
          let pattern = useRegex.value ? q : escapeRegex(q);
          if (wholeWord.value) {
            pattern = `\\b(?:${pattern})\\b`;
          }
          const flags = matchCase.value ? "g" : "gi";
          return { regex: new RegExp(pattern, flags), error: "" };
        } catch (err) {
          return { regex: null, error: String(err && err.message ? err.message : "Invalid regex") };
        }
      });

      const filteredEntries = computed(() => {
        const includeRe = globToRegex(includeGlob.value);
        const excludeRe = globToRegex(excludeGlob.value);
        const openSet = new Set(props.openTabKeys || []);

        return Object.entries(props.files || {}).filter(([key, file]) => {
          if (file?.isExtensionTab) return false;
          if (openEditorsOnly.value && !openSet.has(key)) return false;
          const filePath = String(file?.path || key).replace(/\\/g, "/");
          if (includeRe && !includeRe.test(filePath)) return false;
          if (excludeRe && excludeRe.test(filePath)) return false;
          return true;
        });
      });

      const mergedFilePool = computed(() => {
        const includeRe = globToRegex(includeGlob.value);
        const excludeRe = globToRegex(excludeGlob.value);
        const map = new Map();

        for (const [key, file] of filteredEntries.value) {
          const cleanPath = String(file?.path || key).replace(/\\/g, "/");
          map.set(cleanPath.toLowerCase(), {
            key,
            path: cleanPath,
            badge: file.badge || "FILE",
            lang: file.lang || "",
            mediaKind: file.mediaKind || null,
            mime: file.mime || "",
            sizeBytes: file.sizeBytes || 0,
            isDisk: false,
            raw: file
          });
        }

        if (!openEditorsOnly.value) {
          for (const df of diskFiles.value || []) {
            const cleanPath = String(df.path || "").replace(/\\/g, "/");
            if (!cleanPath) continue;
            if (includeRe && !includeRe.test(cleanPath)) continue;
            if (excludeRe && excludeRe.test(cleanPath)) continue;
            const mapKey = cleanPath.toLowerCase();
            if (map.has(mapKey)) continue;
            map.set(mapKey, {
              key: "",
              path: cleanPath,
              badge: String(df.ext || "FILE").slice(0, 5),
              lang: df.ext || "",
              mediaKind: df.mediaKind || null,
              mime: df.mime || "",
              sizeBytes: df.sizeBytes || 0,
              isDisk: true,
              raw: df
            });
          }
        }
        return Array.from(map.values());
      });

      const filePathMatches = computed(() => {
        const mode = scopeMode.value;
        const needle = query.value.trim().toLowerCase();
        if (mode !== "all" && mode !== "files") return [];
        if (mode === "all" && !needle) return [];
        return mergedFilePool.value
          .filter((item) =>
            matchesFileQuery(item.path, item.badge, item.lang, item.mediaKind, item.mime, needle)
          )
          .slice(0, 120);
      });

      const mediaMatches = computed(() => {
        const mode = scopeMode.value;
        const needle = query.value.trim().toLowerCase();
        if (mode !== "all" && mode !== "media") return [];
        if (mode === "all" && !needle) return [];
        return mergedFilePool.value
          .filter((item) => Boolean(item.mediaKind))
          .filter((item) =>
            matchesFileQuery(item.path, item.badge, item.lang, item.mediaKind, item.mime, needle)
          )
          .slice(0, 120);
      });

      const symbolMatches = computed(() => {
        if (!query.value.trim()) return [];
        if (scopeMode.value !== "all" && scopeMode.value !== "symbols") return [];
        const needle = query.value.trim().toLowerCase();
        const symbolRe = /^(?:\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|\s*(?:const|let|var|class|interface|type)\s+([A-Za-z0-9_$]+)|\s*[A-Za-z_][A-Za-z0-9_*\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\()/;
        const found = [];

        for (const [key, file] of filteredEntries.value) {
          const content = String(file?.content || "");
          const lines = content.split("\n");
          let offset = 0;
          for (let i = 0; i < lines.length; i += 1) {
            const lineText = lines[i];
            const m = lineText.match(symbolRe);
            if (m) {
              const name = m[1] || m[2] || m[3] || "";
              if (name && name.toLowerCase().includes(needle)) {
                const colOffset = lineText.indexOf(name);
                found.push({
                  key,
                  path: file.path,
                  name,
                  line: i + 1,
                  col: colOffset + 1,
                  startIdx: offset + Math.max(0, colOffset),
                  length: name.length
                });
              }
            }
            offset += lineText.length + 1;
          }
        }
        return found.slice(0, 60);
      });

      const codeFileGroups = computed(() => {
        if (scopeMode.value !== "all" && scopeMode.value !== "code") return [];
        const matcher = compiledMatcher.value.regex;
        if (!matcher) return [];

        const groups = [];
        for (const [key, file] of filteredEntries.value) {
          const content = String(file?.content || "");
          const lines = content.split("\n");
          const matches = [];
          let lineOffset = 0;

          for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
            const rawLine = lines[lineIdx];
            const lineRe = new RegExp(matcher.source, matcher.flags);
            let m;
            let guard = 0;
            while ((m = lineRe.exec(rawLine)) !== null && guard < 30) {
              guard += 1;
              if (m[0].length === 0) {
                lineRe.lastIndex += 1;
                continue;
              }
              const matchStart = m.index;
              const matchText = m[0];
              matches.push({
                id: `${key}:${lineIdx}:${matchStart}`,
                key,
                line: lineIdx + 1,
                col: matchStart + 1,
                startIdx: lineOffset + matchStart,
                length: matchText.length,
                before: rawLine.slice(Math.max(0, matchStart - 22), matchStart),
                hit: matchText,
                after: rawLine.slice(matchStart + matchText.length, matchStart + matchText.length + 34)
              });
              if (matches.length >= 120) break;
            }
            lineOffset += rawLine.length + 1;
            if (matches.length >= 120) break;
          }

          if (matches.length) {
            groups.push({
              key,
              path: file.path,
              badge: file.badge || "FILE",
              matches
            });
          }
        }
        return groups;
      });

      const extensionMatches = computed(() => {
        const needle = query.value.trim().toLowerCase();
        if (!needle && scopeMode.value !== "extensions") return [];
        if (scopeMode.value !== "all" && scopeMode.value !== "extensions") return [];
        const list = props.extensions || DEFAULT_EXTENSIONS;
        return list.filter((ext) => {
          if (!needle) return true;
          return (
            ext.name.toLowerCase().includes(needle) ||
            ext.publisher.toLowerCase().includes(needle) ||
            ext.description.toLowerCase().includes(needle) ||
            (ext.tags || []).some((t) => t.toLowerCase().includes(needle))
          );
        });
      });

      const totalCodeMatches = computed(() =>
        codeFileGroups.value.reduce((acc, g) => acc + g.matches.length, 0)
      );

      function toggleGroup(key) {
        collapsedFiles[key] = !collapsedFiles[key];
      }

      function collapseAll() {
        for (const g of codeFileGroups.value) {
          collapsedFiles[g.key] = true;
        }
      }

      function expandAll() {
        for (const g of codeFileGroups.value) {
          collapsedFiles[g.key] = false;
        }
      }

      function clearSearch() {
        query.value = "";
        replaceText.value = "";
        statusMsg.value = "";
      }

      function buildReplacement(matchText) {
        const raw = replaceText.value || "";
        return preserveCase.value ? applyPreserveCase(matchText, raw) : raw;
      }

      function replaceSingleMatch(hitItem) {
        const file = props.files?.[hitItem.key];
        if (!file) return;
        const content = String(file.content || "");
        const updated =
          content.slice(0, hitItem.startIdx) +
          buildReplacement(hitItem.hit) +
          content.slice(hitItem.startIdx + hitItem.length);
        emit("update-file-content", { key: hitItem.key, content: updated });
        statusMsg.value = `Replaced 1 occurrence in ${file.path}`;
      }

      function replaceAllMatches() {
        const matcher = compiledMatcher.value.regex;
        if (!matcher || !codeFileGroups.value.length) return;
        let replacedCount = 0;
        let fileCount = 0;

        for (const group of codeFileGroups.value) {
          const file = props.files?.[group.key];
          if (!file) continue;
          const fileRe = new RegExp(matcher.source, matcher.flags);
          const original = String(file.content || "");
          let hitsInFile = 0;
          const nextContent = original.replace(fileRe, (m) => {
            hitsInFile += 1;
            return buildReplacement(m);
          });
          if (hitsInFile > 0) {
            replacedCount += hitsInFile;
            fileCount += 1;
            emit("update-file-content", { key: group.key, content: nextContent });
          }
        }
        statusMsg.value = `Replaced ${replacedCount} occurrences across ${fileCount} file(s).`;
      }

      function openSearchFileItem(item) {
        if (!item) return;
        if (!item.isDisk && item.key) {
          emit("select-file", item.key);
        } else {
          emit("open-disk-file", item.raw || item);
        }
      }

      return {
        vsIcon: (p) => vsFileIcon(p),
        query,
        replaceText,
        showReplace,
        showFilters,
        matchCase,
        wholeWord,
        useRegex,
        preserveCase,
        openEditorsOnly,
        includeGlob,
        excludeGlob,
        scopeMode,
        collapsedFiles,
        statusMsg,
        diskLoading,
        compiledMatcher,
        filePathMatches,
        mediaMatches,
        symbolMatches,
        codeFileGroups,
        extensionMatches,
        totalCodeMatches,
        refreshDiskSearch,
        openSearchFileItem,
        formatSizeLabel,
        toggleGroup,
        collapseAll,
        expandAll,
        clearSearch,
        replaceSingleMatch,
        replaceAllMatches
      };
    },
    template: `
      <aside class="sidebar-page search-view" :class="{ 'open-drawer': isDrawerOpen }">
        <div class="explorer-header">
          <span class="explorer-title">SEARCH</span>
          <div class="explorer-mini-actions">
            <button type="button" class="mini-icon-btn" title="Refresh" aria-label="Refresh" @click="statusMsg = ''; refreshDiskSearch()"><span class="ico-emoji" aria-hidden="true">↻</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
            <button type="button" class="mini-icon-btn" title="Collapse All" aria-label="Collapse All" @click="collapseAll"><span class="ico-emoji" aria-hidden="true">⊟</span><i class="ico-code codicon codicon-collapse-all" aria-hidden="true"></i></button>
            <button type="button" class="mini-icon-btn" title="Expand All" aria-label="Expand All" @click="expandAll"><span class="ico-emoji" aria-hidden="true">⊞</span><i class="ico-code codicon codicon-expand-all" aria-hidden="true"></i></button>
            <button type="button" class="mini-icon-btn" title="Clear Search Results" aria-label="Clear Search Results" @click="clearSearch"><span class="ico-emoji" aria-hidden="true">✕</span><i class="ico-code codicon codicon-clear-all" aria-hidden="true"></i></button>
          </div>
        </div>

        <div class="search-panel-box">
          <div class="search-input-row">
            <button
              type="button"
              class="mini-icon-btn search-replace-toggle"
              :title="showReplace ? 'Hide Replace' : 'Toggle Replace'"
              :aria-label="showReplace ? 'Hide Replace' : 'Toggle Replace'"
              @click="showReplace = !showReplace"
            ><span class="ico-emoji" aria-hidden="true">{{ showReplace ? '▾' : '▸' }}</span><i class="ico-code codicon" :class="showReplace ? 'codicon-chevron-down' : 'codicon-chevron-right'" aria-hidden="true"></i></button>
            <input
              v-model="query"
              type="text"
              class="search-input"
              placeholder="Search"
            />
            <div class="search-flags">
              <button
                type="button"
                class="flag-btn"
                :class="{ active: matchCase }"
                title="Match Case (Alt+C)"
                aria-label="Match Case"
                @click="matchCase = !matchCase"
              ><span class="ico-emoji" aria-hidden="true">Aa</span><i class="ico-code codicon codicon-case-sensitive" aria-hidden="true"></i></button>
              <button
                type="button"
                class="flag-btn"
                :class="{ active: wholeWord }"
                title="Match Whole Word (Alt+W)"
                aria-label="Match Whole Word"
                @click="wholeWord = !wholeWord"
              ><span class="ico-emoji" aria-hidden="true">ab</span><i class="ico-code codicon codicon-whole-word" aria-hidden="true"></i></button>
              <button
                type="button"
                class="flag-btn"
                :class="{ active: useRegex }"
                title="Use Regular Expression (Alt+R)"
                aria-label="Use Regular Expression"
                @click="useRegex = !useRegex"
              ><span class="ico-emoji" aria-hidden="true">.*</span><i class="ico-code codicon codicon-regex" aria-hidden="true"></i></button>
            </div>
          </div>

          <div v-if="showReplace" class="search-input-row">
            <span class="replace-spacer" aria-hidden="true"></span>
            <input
              v-model="replaceText"
              type="text"
              class="search-input"
              placeholder="Replace"
            />
            <div class="search-flags">
              <button
                type="button"
                class="flag-btn"
                :class="{ active: preserveCase }"
                title="Preserve Case (Alt+P)"
                aria-label="Preserve Case"
                @click="preserveCase = !preserveCase"
              ><span class="ico-emoji" aria-hidden="true">AB</span><i class="ico-code codicon codicon-preserve-case" aria-hidden="true"></i></button>
              <button
                type="button"
                class="flag-btn replace-all-btn"
                title="Replace All (Ctrl+Alt+Enter)"
                aria-label="Replace All"
                :disabled="!totalCodeMatches"
                @click="replaceAllMatches"
              ><span class="ico-emoji" aria-hidden="true">All</span><i class="ico-code codicon codicon-replace-all" aria-hidden="true"></i></button>
            </div>
          </div>

          <div class="search-glob-toggle">
            <button type="button" class="tiny-link-btn search-details-toggle" :class="{ active: showFilters }" title="Toggle Search Details" aria-label="Toggle Search Details" @click="showFilters = !showFilters">
              <span class="ico-emoji" aria-hidden="true">{{ showFilters ? '▾' : '▸' }} Filters &amp; Scope</span><i class="ico-code codicon codicon-ellipsis" aria-hidden="true"></i>
            </button>
            <label class="tiny-check">
              <input v-model="openEditorsOnly" type="checkbox" />
              <span>Open Editors</span>
            </label>
          </div>

          <div v-if="showFilters" class="search-filters-area">
            <input
              v-model="includeGlob"
              type="text"
              class="search-subinput"
              placeholder="files to include (e.g. *.js, src/**)"
            />
            <input
              v-model="excludeGlob"
              type="text"
              class="search-subinput"
              placeholder="files to exclude (e.g. *.c, node_modules)"
            />
          </div>

          <div class="scope-chips">
            <button
              v-for="m in [
                { id: 'all', label: 'All' },
                { id: 'code', label: 'Code' },
                { id: 'files', label: 'Files' },
                { id: 'media', label: 'Media' },
                { id: 'symbols', label: 'Symbols' },
                { id: 'extensions', label: 'Exts' }
              ]"
              :key="m.id"
              type="button"
              class="scope-chip"
              :class="{ active: scopeMode === m.id }"
              @click="scopeMode = m.id"
            >{{ m.label }}</button>
          </div>
        </div>

        <div v-if="compiledMatcher.error" class="search-error-banner">
          {{ compiledMatcher.error }}
        </div>
        <div v-if="statusMsg" class="search-status-banner">
          {{ statusMsg }}
        </div>

        <div class="sidebar-scroll">
          <div
            class="search-summary-line"
            v-if="query.trim() || scopeMode === 'files' || scopeMode === 'media' || scopeMode === 'extensions'"
          >
            {{ totalCodeMatches }} code · {{ filePathMatches.length }} files · {{ mediaMatches.length }} media · {{ symbolMatches.length }} symbols · {{ extensionMatches.length }} exts
            <span v-if="diskLoading"> · scanning disk...</span>
          </div>
          <div v-else class="search-empty-hint">
            Type to search across all files (code, images/audio/video media, docs, configs), symbols &amp; extensions — or tap <strong>Files</strong> / <strong>Media</strong> to list all.
          </div>

          <div v-if="mediaMatches.length && (scopeMode === 'media' || scopeMode === 'all')" class="search-section">
            <div class="search-section-title">MEDIA FILES ({{ mediaMatches.length }})</div>
            <button
              v-for="item in mediaMatches"
              :key="'media:' + item.path"
              type="button"
              class="search-hit-row"
              @click="openSearchFileItem(item)"
            >
              <span class="file-badge-tiny">{{ item.badge }}</span>
              <span class="search-hit-path">{{ item.path }}</span>
              <span v-if="item.sizeBytes" class="search-hit-meta">{{ formatSizeLabel(item.sizeBytes) }}</span>
            </button>
          </div>

          <div v-if="filePathMatches.length" class="search-section">
            <div class="search-section-title">FILES MATCHED ({{ filePathMatches.length }})</div>
            <button
              v-for="item in filePathMatches"
              :key="'file:' + item.path"
              type="button"
              class="search-hit-row"
              @click="openSearchFileItem(item)"
            >
              <span class="file-badge-tiny">{{ item.badge }}</span>
              <span class="search-hit-path">{{ item.path }}</span>
              <span v-if="item.isDisk" class="search-hit-meta">{{ formatSizeLabel(item.sizeBytes) || 'disk' }}</span>
            </button>
          </div>

          <div v-if="symbolMatches.length" class="search-section">
            <div class="search-section-title">SYMBOLS ({{ symbolMatches.length }})</div>
            <button
              v-for="sym in symbolMatches"
              :key="sym.key + ':' + sym.line + ':' + sym.name"
              type="button"
              class="search-hit-row"
              @click="$emit('jump-result', sym)"
            >
              <span class="sym-badge">λ</span>
              <span class="search-hit-sym">{{ sym.name }}</span>
              <span class="search-hit-meta">{{ sym.path }}:{{ sym.line }}</span>
            </button>
          </div>

          <div v-if="codeFileGroups.length" class="search-section">
            <div class="search-section-title">CODE MATCHES ({{ totalCodeMatches }})</div>
            <div v-for="group in codeFileGroups" :key="group.key" class="search-file-group">
              <button type="button" class="search-file-header" @click="toggleGroup(group.key)">
                <span class="search-file-head-left"><span class="ico-emoji" aria-hidden="true">{{ collapsedFiles[group.key] ? '▸' : '▾' }}</span><i class="ico-code codicon" :class="collapsedFiles[group.key] ? 'codicon-chevron-right' : 'codicon-chevron-down'" aria-hidden="true"></i><i class="ico-code codicon search-file-icon" :class="'codicon-' + vsIcon(group.path).icon" :style="vsIcon(group.path).color ? { color: vsIcon(group.path).color } : null" aria-hidden="true"></i><span class="search-file-name">{{ String(group.path).split('/').pop() }}</span><span class="search-file-dir">{{ String(group.path).includes('/') ? String(group.path).slice(0, String(group.path).lastIndexOf('/')) : '' }}</span></span>
                <span class="folder-count">{{ group.matches.length }}</span>
              </button>
              <div v-show="!collapsedFiles[group.key]" class="search-match-list">
                <div v-for="m in group.matches" :key="m.id" class="search-code-row-wrap">
                  <button
                    type="button"
                    class="search-code-row"
                    @click="$emit('jump-result', m)"
                  >
                    <span class="line-pill">{{ m.line }}</span>
                    <span class="code-snippet">
                      <span class="snip-dim">{{ m.before }}</span><mark class="snip-hit">{{ m.hit }}</mark><span class="snip-dim">{{ m.after }}</span>
                    </span>
                  </button>
                  <button
                    v-if="showReplace"
                    type="button"
                    class="mini-icon-btn"
                    title="Replace"
                    aria-label="Replace"
                    @click="replaceSingleMatch(m)"
                  ><span class="ico-emoji" aria-hidden="true">↳</span><i class="ico-code codicon codicon-replace" aria-hidden="true"></i></button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="extensionMatches.length" class="search-section">
            <div class="search-section-title">EXTENSIONS ({{ extensionMatches.length }})</div>
            <button
              v-for="ext in extensionMatches"
              :key="ext.id"
              type="button"
              class="search-hit-row"
              @click="$emit('open-extension', ext.id)"
            >
              <img
                v-if="ext.iconUrl"
                :src="ext.iconUrl"
                :alt="ext.name"
                class="ext-icon-img"
                style="width:16px;height:16px"
                @error="ext.iconUrl = ''"
              />
              <span v-else>📦</span>
              <span class="search-hit-sym">{{ ext.name }}</span>
              <span class="search-hit-meta">{{ ext.installed ? 'Installed' : 'Install' }}</span>
            </button>
          </div>
        </div>
      </aside>
    `
  });
});
