window.__MBB.define("components/workbench/PreviewView", (_require, _exports, module) => {
  /*
   * One editor for three previews:
   *   markdown — README / .md preview of a workspace file (live: follows the editor's text)
   *   html     — .html preview of a workspace file (scripts off; "Run scripts" = sandboxed frame)
   *   browser  — MochiBrowser, a built-in extension (extensions/default/mochibrowser-extide):
   *              its tab component and page engine come from the extension's web/ folder.
   * The HTML preview draws with the MochiBrowser page engine too (Shadow DOM, no IDE origin).
   */
  const { defineComponent, ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = window.Vue;
  const { renderMarkdown } = _require("services/markdown");
  const core = _require("ext/mochibrowser/core");
  const MochiBrowserView = _require("ext/mochibrowser/BrowserView");

  module.exports = defineComponent({
    name: "PreviewView",
    components: { MochiBrowserView },
    props: {
      file: { type: Object, required: true },
      files: { type: Object, default: () => ({}) }
    },
    emits: ["open-path", "open-browser", "open-source", "install-browser"],
    setup(props, { emit }) {
      const hostRef = ref(null);
      const frameRef = ref(null);
      const kind = computed(() => props.file.previewKind || "markdown");
      const source = computed(() => (props.file.sourceKey && props.files[props.file.sourceKey]) || null);
      /* actions go to the App (open a file, a MochiBrowser tab, the source file) */
      function act(type, value) {
        emit(type, value);
        window.dispatchEvent(new CustomEvent("mbbide:preview", { detail: { type, value } }));
      }

      /* ---------- markdown ---------- */
      const mdHtml = computed(() => (kind.value === "markdown" ? renderMarkdown(String(source.value ? source.value.content || "" : ""), "") : ""));

      /* ---------- html file ---------- */
      const keepStyles = ref(localStorage.getItem("mbbide_browser_styles") !== "0");
      const runScripts = ref(false); // scripts run only in a sandboxed frame

      async function draw() {
        await nextTick();
        if (kind.value !== "html") return;
        const html = String(source.value ? source.value.content || "" : "");
        if (runScripts.value) {
          if (frameRef.value) frameRef.value.srcdoc = core.frameDoc(html, "");
        } else core.renderNative(hostRef.value, html, "", { keepStyles: keepStyles.value, onSubmit: (e) => e.preventDefault() });
      }
      function toggleStyles() {
        keepStyles.value = !keepStyles.value;
        try { localStorage.setItem("mbbide_browser_styles", keepStyles.value ? "1" : "0"); } catch (_e) { /* private mode */ }
        draw();
      }
      function toggleScripts() {
        runScripts.value = !runScripts.value;
        draw();
      }

      /* links: http(s) -> a MochiBrowser tab; relative -> the workspace file; # -> scroll */
      function followLink(href) {
        if (!href) return;
        href = core.unwrapTracker(href);
        if (/^#/.test(href)) { core.scrollToFragment(hostRef.value, href); return; }
        if (/^https?:/i.test(href)) act("open-browser", href);
        else act("open-path", href);
      }
      function onHostClick(e) {
        const a = core.linkFromEvent(e);
        if (!a) return;
        e.preventDefault();
        followLink(a.getAttribute("href"));
      }
      function onMdClick(e) {
        const a = e.target && e.target.closest && e.target.closest("a[href]");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href");
        if (/^#/.test(href)) {
          const el = e.currentTarget.querySelector("#" + CSS.escape(decodeURIComponent(href.slice(1))));
          if (el) el.scrollIntoView({ block: "start" });
          return;
        }
        if (/^https?:/i.test(href)) { act("open-browser", href); return; }
        const src = source.value ? String(source.value.path || "") : "";
        const dir = src.includes("/") ? src.slice(0, src.lastIndexOf("/") + 1) : "";
        act("open-path", (dir + href).replace(/[?#].*$/, "").replace(/\/\.\//g, "/"));
      }
      function onMessage(e) {
        const fr = frameRef.value;
        if (!fr || e.source !== fr.contentWindow || !e.data) return;
        if (typeof e.data.mbbBrowse === "string") followLink(e.data.mbbBrowse);
      }

      watch(() => source.value && source.value.content, () => draw());
      watch(() => props.file, () => draw());
      onMounted(() => { window.addEventListener("message", onMessage); draw(); });
      onBeforeUnmount(() => window.removeEventListener("message", onMessage));

      return { hostRef, frameRef, kind, source, mdHtml, keepStyles, runScripts, toggleStyles, toggleScripts, onHostClick, onMdClick, act };
    },
    template: `
      <div class="preview-view" :class="'pv-' + kind">
        <template v-if="kind === 'markdown'">
          <div class="pv-toolbar">
            <span class="pv-title"><span class="ico-emoji" aria-hidden="true">📖</span><i class="ico-code codicon codicon-open-preview" aria-hidden="true"></i> Preview {{ source ? source.path.split('/').pop() : '' }}</span>
            <button type="button" class="pv-btn" title="Open Source" aria-label="Open Source" @click="act('open-source', file.sourceKey)"><span class="ico-emoji" aria-hidden="true">📝</span><i class="ico-code codicon codicon-go-to-file" aria-hidden="true"></i></button>
          </div>
          <div v-if="!source" class="pv-empty">The source file is closed.</div>
          <div v-else class="pv-scroll"><article class="md-body markdown-body pv-markdown" data-i18n-skip @click="onMdClick" v-html="mdHtml"></article></div>
        </template>

        <template v-else-if="kind === 'html'">
          <div class="pv-toolbar">
            <span class="pv-title"><span class="ico-emoji" aria-hidden="true">🧾</span><i class="ico-code codicon codicon-preview" aria-hidden="true"></i> Preview {{ source ? source.path.split('/').pop() : '' }}</span>
            <button type="button" class="pv-btn" :class="{ on: runScripts }" :title="runScripts ? 'Scripts run in a sandbox (click to turn off)' : 'Run scripts (sandboxed)'" @click="toggleScripts"><span class="ico-emoji" aria-hidden="true">⚡</span><i class="ico-code codicon codicon-zap" aria-hidden="true"></i></button>
            <button type="button" class="pv-btn" :class="{ on: keepStyles }" title="Page styles" @click="toggleStyles"><span class="ico-emoji" aria-hidden="true">🎨</span><i class="ico-code codicon codicon-symbol-color" aria-hidden="true"></i></button>
            <button type="button" class="pv-btn" title="Open Source" aria-label="Open Source" @click="act('open-source', file.sourceKey)"><span class="ico-emoji" aria-hidden="true">📝</span><i class="ico-code codicon codicon-go-to-file" aria-hidden="true"></i></button>
          </div>
          <div v-if="!source" class="pv-empty">The source file is closed.</div>
          <iframe v-else-if="runScripts" ref="frameRef" class="pv-frame" sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerpolicy="no-referrer" title="HTML preview"></iframe>
          <div v-else class="pv-scroll"><div ref="hostRef" class="pv-host" data-i18n-skip @click="onHostClick"></div></div>
        </template>

        <MochiBrowserView v-else :file="file" />
      </div>
    `
  });
});
