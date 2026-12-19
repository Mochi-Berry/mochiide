window.__MBB.define("ext/mochibrowser/BrowserView", (_require, _exports, module) => {
  /*
   * MochiBrowser: the browser tab (toolbar, history, Reader / Full modes).
   *
   * Pages are fetched by the server half (server/fetch.js, GET /api/browser/fetch) and drawn by
   * the page engine (web/core.js). The tab object (props.file) is the IDE's editor tab: its
   * `url` is the page shown and its `path` is the tab label.
   *
   * Requests to the IDE (open another MochiBrowser tab, install the extension) are sent as a
   * window event "mbbide:preview" { type, value }, which the IDE handles.
   */
  const { defineComponent, ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = window.Vue;
  const { apiClient } = _require("services/apiClient");
  const builtin = _require("services/builtinExtensions");
  const core = _require("ext/mochibrowser/core");

  const MODE_KEY = "mbbide_browser_mode";
  const STYLES_KEY = "mbbide_browser_styles";

  function saveSetting(key, value) {
    try { localStorage.setItem(key, value); } catch (_e) { /* private mode */ }
  }

  module.exports = defineComponent({
    name: "MochiBrowserView",
    props: {
      file: { type: Object, required: true }
    },
    setup(props) {
      const hostRef = ref(null);
      const frameRef = ref(null);
      const ready = builtin.state;
      const address = ref(String(props.file.url || ""));
      const pageUrl = ref("");
      const loading = ref(false);
      const error = ref("");
      const mode = ref(localStorage.getItem(MODE_KEY) === "reader" ? "reader" : "full");
      const keepStyles = ref(localStorage.getItem(STYLES_KEY) !== "0");
      const history = ref([]);
      const histIndex = ref(-1);
      let lastHtml = "";
      let lastBase = "";
      let navigationSeq = 0;

      function act(type, value) {
        window.dispatchEvent(new CustomEvent("mbbide:preview", { detail: { type, value } }));
      }
      function setTitle(t) {
        props.file.path = t ? "🌐 " + t : "MochiBrowser";
      }

      async function draw() {
        await nextTick();
        if (!lastHtml && !error.value) return;
        if (mode.value === "full") {
          if (frameRef.value) frameRef.value.srcdoc = core.frameDoc(lastHtml, lastBase);
        } else {
          setTitle(core.renderNative(hostRef.value, lastHtml, lastBase, { keepStyles: keepStyles.value, onSubmit }) || pageUrl.value);
        }
      }

      async function navigate(target, { push = true, engine = 0, query = "" } = {}) {
        const url = engine ? core.searchUrl(query, engine) : core.normalizeInput(target);
        const typed = String(target || "").trim();
        const isSearch = engine > 0 || (url !== typed && core.isSearchUrl(url));
        const q = query || (isSearch ? typed : "");
        if (!url) return;
        const seq = ++navigationSeq;
        address.value = url;
        loading.value = true;
        error.value = "";
        try {
          const res = await apiClient.browserFetch(url, navigator.language || "en-US");
          if (seq !== navigationSeq) return;
          if (!res || res.ok === false) {
            error.value = (res && res.error) || "The page could not be loaded.";
            lastHtml = res && res.html ? String(res.html) : "";
          } else if (!/html|xml|text\/plain/i.test(res.contentType || "text/html")) {
            error.value = "This address is a file (" + (res.contentType || "binary") + "), not a page.";
            lastHtml = "";
          } else if (/text\/plain/i.test(res.contentType || "")) {
            lastHtml = "<pre>" + String(res.html).replace(/[&<]/g, (c) => (c === "&" ? "&amp;" : "&lt;")) + "</pre>";
          } else {
            lastHtml = String(res.html || "");
          }
          lastBase = (res && res.url) || url;
          pageUrl.value = lastBase;
          address.value = lastBase;
          props.file.url = lastBase;
          if (push) {
            history.value = history.value.slice(0, histIndex.value + 1);
            history.value.push(lastBase);
            histIndex.value = history.value.length - 1;
          }
        } catch (err) {
          if (seq !== navigationSeq) return;
          error.value = String(err && err.message ? err.message : err);
          lastHtml = "";
        } finally {
          if (seq !== navigationSeq) return;
          // a search engine that cannot be reached: try the next one
          if (error.value && isSearch && q && engine + 1 < core.SEARCH_ENGINES.length && !lastHtml) {
            loading.value = false;
            navigate(target, { push, engine: engine + 1, query: q });
            return;
          }
          loading.value = false;
          draw();
        }
      }

      const canBack = computed(() => histIndex.value > 0);
      const canForward = computed(() => histIndex.value < history.value.length - 1);
      function goBack() { if (canBack.value) { histIndex.value--; navigate(history.value[histIndex.value], { push: false }); } }
      function goForward() { if (canForward.value) { histIndex.value++; navigate(history.value[histIndex.value], { push: false }); } }
      function reload() { if (pageUrl.value) navigate(pageUrl.value, { push: false }); }
      function setMode(m) { mode.value = m; saveSetting(MODE_KEY, m); draw(); }
      function toggleStyles() { keepStyles.value = !keepStyles.value; saveSetting(STYLES_KEY, keepStyles.value ? "1" : "0"); draw(); }
      function openExternal() { if (pageUrl.value) window.open(pageUrl.value, "_blank", "noopener"); }

      /* links: http(s) -> this tab (Ctrl/middle click: a new MochiBrowser tab); # -> scroll */
      function followLink(href, newTab) {
        if (!href) return;
        href = core.unwrapTracker(href);
        if (/^#/.test(href)) { core.scrollToFragment(hostRef.value, href); return; }
        if (!/^https?:/i.test(href)) return;
        if (newTab) act("open-browser", href);
        else navigate(href);
      }
      function onHostClick(e) {
        const a = core.linkFromEvent(e);
        if (!a) return;
        e.preventDefault();
        followLink(a.getAttribute("href"), e.ctrlKey || e.metaKey || e.button === 1);
      }
      function onSubmit(e) {
        const form = (e.composedPath ? e.composedPath() : []).find((n) => n && n.tagName === "FORM");
        if (!form) return;
        e.preventDefault();
        const url = core.formUrl(form, pageUrl.value, e.submitter);
        if (url === null) { error.value = "This form sends data (POST): open the page in the system browser to use it."; return; }
        if (url) followLink(url, false);
      }
      function onMessage(e) {
        const fr = frameRef.value;
        if (!fr || e.source !== fr.contentWindow || !e.data) return;
        if (typeof e.data.mbbBrowse === "string") followLink(e.data.mbbBrowse, Boolean(e.data.mbbNewTab));
        if (typeof e.data.mbbTitle === "string") setTitle(e.data.mbbTitle);
      }
      function onAddressKey(e) {
        if (e.key === "Enter") { e.preventDefault(); navigate(address.value); e.target.blur(); }
        if (e.key === "Escape") { address.value = pageUrl.value; e.target.blur(); }
      }

      watch(() => props.file, () => {
        address.value = String(props.file.url || "");
        if (props.file.url && props.file.url !== pageUrl.value) navigate(props.file.url);
        else draw();
      });
      watch(() => ready.mochibrowser, (on) => { if (on && props.file.url && !pageUrl.value) navigate(props.file.url); });
      onMounted(() => {
        window.addEventListener("message", onMessage);
        if (props.file.url) navigate(props.file.url);
      });
      onBeforeUnmount(() => {
        navigationSeq += 1;
        window.removeEventListener("message", onMessage);
      });

      return {
        hostRef, frameRef, ready, address, pageUrl, loading, error, mode, keepStyles,
        canBack, canForward, goBack, goForward, reload, setMode, toggleStyles, openExternal,
        onAddressKey, onHostClick, act
      };
    },
    template: `
      <div v-if="!ready.mochibrowser" class="pv-empty pv-install">
        <div class="pv-install-title">MochiBrowser is not installed</div>
        <div>MochiBrowser is a built-in extension: install it from the Extensions view.</div>
        <button type="button" class="pv-install-btn" @click="act('install-browser')">Install MochiBrowser</button>
      </div>
      <template v-else>
        <div class="pv-toolbar pv-browser-bar">
          <button type="button" class="pv-btn" :disabled="!canBack" title="Back" aria-label="Back" @click="goBack"><span class="ico-emoji" aria-hidden="true">‹</span><i class="ico-code codicon codicon-arrow-left" aria-hidden="true"></i></button>
          <button type="button" class="pv-btn" :disabled="!canForward" title="Forward" aria-label="Forward" @click="goForward"><span class="ico-emoji" aria-hidden="true">›</span><i class="ico-code codicon codicon-arrow-right" aria-hidden="true"></i></button>
          <button type="button" class="pv-btn" :disabled="!pageUrl" title="Reload" aria-label="Reload" @click="reload"><span class="ico-emoji" aria-hidden="true">{{ loading ? '⏳' : '↻' }}</span><i class="ico-code codicon" :class="loading ? 'codicon-loading codicon-modifier-spin' : 'codicon-refresh'" aria-hidden="true"></i></button>
          <input v-model="address" class="pv-address" type="text" inputmode="url" spellcheck="false" placeholder="Search or type a URL" aria-label="Address" @keydown="onAddressKey" @focus="$event.target.select()" />
          <div class="pv-seg" role="group" aria-label="Render mode">
            <button type="button" class="pv-seg-btn" :class="{ on: mode === 'reader' }" title="Reader: native, light, no scripts" @click="setMode('reader')">Reader</button>
            <button type="button" class="pv-seg-btn" :class="{ on: mode === 'full' }" title="Full: page scripts run in a sandbox" @click="setMode('full')">Full</button>
          </div>
          <button v-if="mode === 'reader'" type="button" class="pv-btn" :class="{ on: keepStyles }" title="Page styles" @click="toggleStyles"><span class="ico-emoji" aria-hidden="true">🎨</span><i class="ico-code codicon codicon-symbol-color" aria-hidden="true"></i></button>
          <button type="button" class="pv-btn" :disabled="!pageUrl" title="Open in System Browser" aria-label="Open in System Browser" @click="openExternal"><span class="ico-emoji" aria-hidden="true">↗</span><i class="ico-code codicon codicon-link-external" aria-hidden="true"></i></button>
        </div>
        <div v-if="loading" class="pv-progress" aria-hidden="true"></div>
        <div v-if="error" class="pv-error">{{ error }}</div>
        <div v-if="!pageUrl && !loading && !error" class="pv-empty pv-start">
          <div class="pv-install-title">MochiBrowser</div>
          <div>Type an address or a search above. Pages open inside the IDE, without the system browser.</div>
        </div>
        <iframe v-if="mode === 'full'" v-show="pageUrl" ref="frameRef" class="pv-frame" sandbox="allow-scripts allow-forms allow-popups allow-modals" referrerpolicy="no-referrer" title="MochiBrowser page"></iframe>
        <div v-else v-show="pageUrl" class="pv-scroll"><div ref="hostRef" class="pv-host" data-i18n-skip @click="onHostClick" @auxclick="onHostClick"></div></div>
      </template>
    `
  });
});
