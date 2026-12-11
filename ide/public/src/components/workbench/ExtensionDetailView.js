window.__MBB.define("components/workbench/ExtensionDetailView", (_require, _exports, module) => {
  const { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  const { flags: featureFlags } = _require("services/featureFlags");

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------------- README / CHANGELOG renderer (GitHub-flavoured subset) ----------------
   * Markdown -> HTML, then every tag and attribute goes through an allowlist (DOMParser), so
   * README HTML (<p align=center>, <img width>, <a><img></a>, <details>, tables) renders like
   * VS Code's extension page while scripts, styles, frames and event handlers never survive.
   * Relative links / images resolve against `base` (the package's file URL on Open VSX). */
  const ALLOWED_TAGS = new Set([
    "a", "abbr", "b", "blockquote", "br", "code", "dd", "del", "details", "div", "dl", "dt", "em",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "kbd", "li", "ol", "p", "picture", "pre",
    "s", "samp", "small", "span", "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td",
    "tfoot", "th", "thead", "tr", "u", "ul", "source"
  ]);
  const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "noscript", "template", "form", "input", "button", "textarea", "select", "link", "meta", "svg", "math"]);
  const ALLOWED_ATTRS = new Set(["href", "src", "srcset", "alt", "title", "align", "width", "height", "colspan", "rowspan", "open", "start", "media"]);

  function resolveUrl(url, base, kind) {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (kind === "href" && raw.startsWith("#")) return raw;
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(raw)) return kind === "src" ? raw : "";
    let abs = raw;
    try {
      abs = new URL(raw, base || undefined).href;
    } catch {
      return "";
    }
    if (kind === "href") return /^(https?:|mailto:)/i.test(abs) ? abs : "";
    return /^https?:/i.test(abs) ? abs : "";
  }

  function sanitizeHtml(html, base) {
    const doc = new DOMParser().parseFromString(`<div id="mbb-md-root">${html}</div>`, "text/html");
    const root = doc.getElementById("mbb-md-root");
    if (!root) return "";
    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 8) { child.remove(); continue; } // comments
        if (child.nodeType !== 1) continue;
        const tag = child.tagName.toLowerCase();
        if (DROP_WITH_CONTENT.has(tag)) { child.remove(); continue; }
        if (!ALLOWED_TAGS.has(tag)) {
          walk(child);
          child.replaceWith(...child.childNodes); // unwrap unknown tags, keep their text
          continue;
        }
        for (const attr of [...child.attributes]) {
          const name = attr.name.toLowerCase();
          if (!ALLOWED_ATTRS.has(name)) { child.removeAttribute(attr.name); continue; }
          if (name === "href" || name === "src") {
            const v = resolveUrl(attr.value, base, name);
            if (v) child.setAttribute(name, v);
            else child.removeAttribute(attr.name);
          } else if (name === "srcset") {
            const v = attr.value.split(",").map((part) => {
              const [u, d] = part.trim().split(/\s+/);
              const r = resolveUrl(u, base, "src");
              return r ? `${r}${d ? ` ${d}` : ""}` : "";
            }).filter(Boolean).join(", ");
            if (v) child.setAttribute("srcset", v);
            else child.removeAttribute("srcset");
          } else if (name === "align" && !/^(left|right|center|justify)$/i.test(attr.value)) {
            child.removeAttribute(attr.name);
          } else if ((name === "width" || name === "height") && !/^\d{1,4}(px|%)?$/.test(attr.value.trim())) {
            child.removeAttribute(attr.name);
          }
        }
        if (tag === "a" && child.getAttribute("href") && !child.getAttribute("href").startsWith("#")) {
          child.setAttribute("target", "_blank");
          child.setAttribute("rel", "noopener noreferrer");
        }
        if (tag === "img") {
          child.setAttribute("loading", "lazy");
          child.classList.add("ext-md-img");
          if (!child.getAttribute("src")) { child.remove(); continue; }
        }
        if (tag === "source" && !child.getAttribute("srcset")) { child.remove(); continue; }
        if (tag === "table") child.classList.add("ext-md-table");
        if (tag === "pre") child.classList.add("ext-md-code");
        if (tag === "blockquote") child.classList.add("ext-md-quote");
        if (tag === "ul" || tag === "ol") child.classList.add("ext-md-list");
        walk(child);
      }
    };
    walk(root);
    return root.innerHTML;
  }

  function escapeKeepTags(text) {
    // keep inline HTML tags as written (the sanitizer decides), escape every other "<", "&"
    return String(text || "")
      .replace(/&(?![a-zA-Z]+;|#\d+;|#x[0-9a-fA-F]+;)/g, "&amp;")
      .replace(/<(?!\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^<>]*)?\/?>)/g, "&lt;");
  }

  function renderInlineMarkdown(line) {
    const tokens = [];
    const stash = (html) => `\u0000${tokens.push(html) - 1}\u0000`;
    let work = String(line || "");
    work = work.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => stash(`<code>${escapeHtml(code.trim())}</code>`));
    work = work.replace(/<(https?:\/\/[^>\s]+)>/g, (_m, url) => stash(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
    // images, then linked images, then links (any URL: relative ones resolve in the sanitizer)
    const img = (alt, src, title) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${title ? ` title="${escapeHtml(title)}"` : ""} />`;
    work = work.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)/g, (_m, alt, src, title) => stash(img(alt, src, title)));
    work = work.replace(/\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"([^"]*)")?\s*\)/g, (_m, text, href, title) =>
      `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ""}>${text}</a>`);
    let html = escapeKeepTags(work);
    html = html.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    html = html.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, "$1<em>$2</em>");
    html = html.replace(/(^|[^_\w])_([^_\s][^_]*)_(?![_\w])/g, "$1<em>$2</em>");
    html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    html = html.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '$1<a href="$2">$2</a>');
    return html.replace(/\u0000(\d+)\u0000/g, (_m, i) => tokens[Number(i)]);
  }

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  }

  function markdownToSafeHtml(mdText, base = "") {
    const raw = String(mdText || "").replace(/\r\n?/g, "\n").trim();
    if (!raw) return "";
    const lines = raw.split("\n");
    const out = [];
    let para = [];
    const flushPara = () => {
      if (para.length) out.push(`<p class="ext-md-p">${renderInlineMarkdown(para.join(" "))}</p>`);
      para = [];
    };

    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      const fence = trimmed.match(/^(```+|~~~+)\s*([\w+-]*)/);
      if (fence) {
        flushPara();
        const close = fence[1];
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(close)) { body.push(lines[i]); i += 1; }
        i += 1;
        out.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
        continue;
      }
      if (!trimmed) { flushPara(); i += 1; continue; }

      const h = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (h) {
        flushPara();
        out.push(`<h${h[1].length} class="ext-md-h${h[1].length}">${renderInlineMarkdown(h[2])}</h${h[1].length}>`);
        i += 1;
        continue;
      }
      // setext headings (Title\n=====)
      if (para.length === 0 && i + 1 < lines.length && /^(=+|-+)\s*$/.test(lines[i + 1].trim()) && !/^[-*+]\s/.test(trimmed) && !trimmed.startsWith("|")) {
        const level = lines[i + 1].trim().startsWith("=") ? 1 : 2;
        out.push(`<h${level} class="ext-md-h${level}">${renderInlineMarkdown(trimmed)}</h${level}>`);
        i += 2;
        continue;
      }
      if (/^([-*_])(\s*\1){2,}\s*$/.test(trimmed)) { flushPara(); out.push("<hr />"); i += 1; continue; }

      if (trimmed.startsWith(">")) {
        flushPara();
        const quote = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) { quote.push(lines[i].trim().replace(/^>\s?/, "")); i += 1; }
        // GitHub alerts: > [!NOTE]
        const alert = quote[0] && quote[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
        if (alert) quote[0] = `**${alert[1][0].toUpperCase()}${alert[1].slice(1).toLowerCase()}**`;
        out.push(`<blockquote>${markdownToSafeHtmlInner(quote.join("\n"))}</blockquote>`);
        continue;
      }

      // tables: header row + |---|:---:| separator
      if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        flushPara();
        const head = splitRow(trimmed);
        const aligns = splitRow(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : ""));
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) { rows.push(splitRow(lines[i])); i += 1; }
        const cell = (tag, text, idx) => `<${tag}${aligns[idx] ? ` align="${aligns[idx]}"` : ""}>${renderInlineMarkdown(text)}</${tag}>`;
        out.push(`<table><thead><tr>${head.map((c, idx) => cell("th", c, idx)).join("")}</tr></thead><tbody>${
          rows.map((r) => `<tr>${head.map((_c, idx) => cell("td", r[idx] || "", idx)).join("")}</tr>`).join("")
        }</tbody></table>`);
        continue;
      }

      // lists (nesting by indentation)
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        flushPara();
        const stack = [];
        while (i < lines.length) {
          const l = lines[i];
          const m = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (!m) {
            if (l.trim() && /^\s{2,}/.test(l) && stack.length) { // continuation line
              out.push(` ${renderInlineMarkdown(l.trim())}`);
              i += 1;
              continue;
            }
            break;
          }
          const indent = m[1].replace(/\t/g, "  ").length;
          const ordered = /\d/.test(m[2]);
          while (stack.length && indent < stack[stack.length - 1].indent) { out.push(`</li></${stack.pop().tag}>`); }
          // "1." list followed by a "-" list at the same indent: two separate lists
          if (stack.length && indent === stack[stack.length - 1].indent && stack[stack.length - 1].tag !== (ordered ? "ol" : "ul")) {
            out.push(`</li></${stack.pop().tag}>`);
          }
          const top = stack[stack.length - 1];
          if (!top || indent > top.indent) {
            const tag = ordered ? "ol" : "ul";
            const start = ordered && parseInt(m[2], 10) !== 1 ? ` start="${parseInt(m[2], 10)}"` : "";
            out.push(`<${tag}${start}>`);
            stack.push({ indent, tag });
          } else {
            out.push("</li>");
          }
          const task = m[3].match(/^\[( |x|X)\]\s+(.*)$/);
          out.push(`<li>${task ? `${task[1] === " " ? "☐" : "☑"} ${renderInlineMarkdown(task[2])}` : renderInlineMarkdown(m[3])}`);
          i += 1;
          if (i < lines.length && !lines[i].trim() && i + 1 < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i + 1])) i += 1; // loose list
        }
        while (stack.length) out.push(`</li></${stack.pop().tag}>`);
        continue;
      }

      // raw HTML block (<p align="center">, <div>, <details>, <img>, <table> ...)
      if (/^<\/?[a-zA-Z][a-zA-Z0-9-]*(\s|>|\/>|$)/.test(trimmed)) {
        flushPara();
        const block = [];
        while (i < lines.length && lines[i].trim()) { block.push(renderInlineMarkdown(lines[i])); i += 1; }
        out.push(block.join("\n"));
        continue;
      }

      para.push(trimmed);
      i += 1;
    }
    flushPara();
    return out.join("\n");
  }

  // nested markdown (blockquotes) without sanitizing twice
  function markdownToSafeHtmlInner(md) {
    return markdownToSafeHtml(md);
  }

  function renderMarkdown(mdText, base = "") {
    const html = markdownToSafeHtml(mdText, base);
    return html ? sanitizeHtml(html, base) : "";
  }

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
                  v-if="ext.enabled && hostEnabled"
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
                <section>
                  <h4>Marketplace</h4>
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
