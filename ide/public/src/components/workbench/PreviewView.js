window.__MBB.define("components/workbench/PreviewView", (_require, _exports, module) => {
  /*
   * One editor for three previews, all rendered natively (no iframe, so no site can refuse it):
   *   markdown — README / .md preview of a workspace file (live: follows the editor's text)
   *   html     — .html preview of a workspace file (scripts off; "Run scripts" = sandboxed frame)
   *   browser  — MochiBrowser (built-in extension): the server fetches the page, it is cleaned and
   *              drawn in a Shadow DOM ("Reader"), or in a sandboxed srcdoc frame ("Full") for pages
   *              that need JavaScript. Neither has access to the IDE (no same-origin, no cookies).
   */
  const { defineComponent, ref, computed, watch, onMounted, onBeforeUnmount, nextTick } = window.Vue;
  const { apiClient } = _require("services/apiClient");
  const { renderMarkdown } = _require("services/markdown");
  const builtin = _require("services/builtinExtensions");

  /* search engines, tried in order when one cannot be reached (some networks block DuckDuckGo) */
  const SEARCH_ENGINES = ["https://www.bing.com/search?q=", "https://search.brave.com/search?q=", "https://html.duckduckgo.com/html/?q="];
  function searchUrl(q, i = 0) { return SEARCH_ENGINES[i % SEARCH_ENGINES.length] + encodeURIComponent(q); }
  const DROP = "script,noscript,iframe,frame,frameset,object,embed,applet,base,meta[http-equiv],portal";

  function absUrl(v, base) {
    const raw = String(v || "").trim();
    if (!raw || /^(#|data:|blob:|mailto:|tel:)/i.test(raw)) return raw;
    if (/^\s*javascript:/i.test(raw)) return "";
    if (!base) return raw;
    try { return new URL(raw, base).href; } catch (_e) { return raw; }
  }
  /** search-engine click trackers -> the real address (Bing /ck/a?u=a1<base64url>, DDG /l/?uddg=) */
  function unwrapTracker(href) {
    try {
      const u = new URL(href);
      if (/(^|\.)bing\.com$/i.test(u.hostname) && u.pathname === "/ck/a") {
        const v = u.searchParams.get("u") || "";
        if (v.startsWith("a1")) {
          const b64 = v.slice(2).replace(/-/g, "+").replace(/_/g, "/");
          const real = decodeURIComponent(escape(atob(b64 + "===".slice((b64.length + 3) % 4))));
          if (/^https?:\/\//i.test(real)) return real;
        }
      }
      if (/duckduckgo\.com$/i.test(u.hostname) && u.pathname.startsWith("/l/")) {
        const real = u.searchParams.get("uddg");
        if (real && /^https?:\/\//i.test(real)) return real;
      }
    } catch (_e) { /* not a URL */ }
    return href;
  }
  function absSrcset(v, base) {
    return String(v || "").split(",").map((part) => {
      const bits = part.trim().split(/\s+/);
      if (!bits[0]) return "";
      bits[0] = absUrl(bits[0], base);
      return bits.join(" ");
    }).filter(Boolean).join(", ");
  }
  /** page CSS was written for <html>/<body>; inside the shadow root those are :host / .mb-body */
  function scopeCss(css) {
    return String(css || "")
      .replace(/(^|[\s,{}>+~])html(?=[\s,{.:#[>+~])/g, "$1:host")
      .replace(/(^|[\s,{}>+~]):root(?=[\s,{.:#[>+~])/g, "$1:host")
      .replace(/(^|[\s,{}>+~])body(?=[\s,{.:#[>+~])/g, "$1.mb-body");
  }
  /** parse + clean a page: no scripts, frames or handlers; every link and asset absolute */
  function cleanDocument(html, base, keepStyles) {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    doc.querySelectorAll(DROP).forEach((e) => e.remove());
    if (!keepStyles) doc.querySelectorAll('style, link[rel~="stylesheet"]').forEach((e) => e.remove());
    for (const el of doc.querySelectorAll("*")) {
      for (const a of Array.from(el.attributes)) {
        const n = a.name.toLowerCase();
        if (n.startsWith("on")) { el.removeAttribute(a.name); continue; }
        if (n === "href" || n === "src" || n === "action" || n === "poster" || n === "cite") {
          const v = n === "href" ? unwrapTracker(absUrl(a.value, base)) : absUrl(a.value, base);
          if (v) el.setAttribute(a.name, v);
          else el.removeAttribute(a.name);
        } else if (n === "srcset") el.setAttribute(a.name, absSrcset(a.value, base));
        else if (n === "style" && /expression\s*\(|javascript:/i.test(a.value)) el.removeAttribute(a.name);
      }
      // lazy-loaded images keep their real address in data-*
      if (el.tagName === "IMG" && !el.getAttribute("src")) {
        const lazy = el.getAttribute("data-src") || el.getAttribute("data-original") || el.getAttribute("data-lazy-src");
        if (lazy) el.setAttribute("src", absUrl(lazy, base));
      }
      if (el.tagName === "IMG") el.setAttribute("loading", "lazy");
    }
    return doc;
  }

  module.exports = defineComponent({
    name: "PreviewView",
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
      const browserReady = builtin.state;
      /* actions go to the App (open a file, a MochiBrowser tab, install the extension) */
      function act(type, value) {
        emit(type, value);
        window.dispatchEvent(new CustomEvent("mbbide:preview", { detail: { type, value } }));
      }

      /* ---------- markdown ---------- */
      const mdHtml = computed(() => (kind.value === "markdown" ? renderMarkdown(String(source.value ? source.value.content || "" : ""), "") : ""));

      /* ---------- html file + browser page ---------- */
      const address = ref(String(props.file.url || ""));
      const pageUrl = ref("");
      const pageTitle = ref("");
      const loading = ref(false);
      const error = ref("");
      const mode = ref(localStorage.getItem("mbbide_browser_mode") === "full" ? "full" : "reader");
      const keepStyles = ref(localStorage.getItem("mbbide_browser_styles") !== "0");
      const runScripts = ref(false); // html preview: scripts run only in a sandboxed frame
      const history = ref([]);
      const histIndex = ref(-1);
      let lastHtml = "";
      let lastBase = "";

      function setTitle(t) {
        pageTitle.value = t;
        // the tab shows the page title (the preview tab object belongs to this view)
        if (kind.value === "browser") props.file.path = t ? "🌐 " + t : "MochiBrowser";
      }

      function drawNative(html, base) {
        const host = hostRef.value;
        if (!host) return;
        const root = host.shadowRoot || host.attachShadow({ mode: "open" });
        // submit does not leave a shadow root: listen inside it
        if (!root.__mbbSubmit) { root.__mbbSubmit = true; root.addEventListener("submit", onHostSubmit); }
        const doc = cleanDocument(html, base, keepStyles.value);
        root.innerHTML = "";
        const baseStyle = document.createElement("style");
        baseStyle.textContent = ":host{display:block;color-scheme:light;background:#fff;color:#111;font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}"
          + ".mb-body{margin:0;padding:12px 16px;min-height:100%;box-sizing:border-box;overflow-wrap:anywhere}"
          + "img,video,svg,canvas{max-width:100%;height:auto}table{max-width:100%}pre{overflow:auto}a{cursor:pointer}";
        root.appendChild(baseStyle);
        if (keepStyles.value) {
          for (const node of doc.querySelectorAll('style, link[rel~="stylesheet"]')) {
            if (node.tagName === "STYLE") {
              const st = document.createElement("style");
              st.textContent = scopeCss(node.textContent);
              root.appendChild(st);
            } else if (node.getAttribute("href")) {
              const ln = document.createElement("link");
              ln.rel = "stylesheet";
              ln.href = node.getAttribute("href");
              if (node.getAttribute("media")) ln.media = node.getAttribute("media");
              root.appendChild(ln);
            }
            node.remove();
          }
        }
        const body = document.createElement("div");
        body.className = "mb-body " + (doc.body.getAttribute("class") || "");
        if (doc.body.getAttribute("style")) body.setAttribute("style", doc.body.getAttribute("style"));
        body.innerHTML = doc.body.innerHTML;
        root.appendChild(body);
        setTitle(kind.value === "browser" ? (doc.title || pageUrl.value) : pageTitle.value);
      }

      function frameDoc(html, base) {
        // the page keeps its scripts, but runs in an opaque origin: no IDE cookies, no IDE API
        const inject = (base ? '<base href="' + base.replace(/"/g, "&quot;") + '">' : "")
          + "<script>(function(){document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.href;if(!/^https?:/i.test(h))return;e.preventDefault();parent.postMessage({mbbBrowse:h},'*');},true);"
          + "document.addEventListener('submit',function(e){var f=e.target;if(!f||(f.method||'get').toLowerCase()!=='get')return;e.preventDefault();var q=new URLSearchParams(new FormData(f)).toString();var u=new URL(f.action||location.href);u.search=q;parent.postMessage({mbbBrowse:u.href},'*');},true);"
          + "parent.postMessage({mbbTitle:document.title},'*');})();<\/script>";
        const cleaned = String(html || "").replace(/<meta[^>]+http-equiv=["']?content-security-policy[^>]*>/gi, "");
        if (/<head[^>]*>/i.test(cleaned)) return cleaned.replace(/<head[^>]*>/i, (h) => h + inject);
        return inject + cleaned;
      }

      async function draw() {
        await nextTick();
        if (kind.value === "markdown") return;
        if (kind.value === "html") {
          const html = String(source.value ? source.value.content || "" : "");
          lastHtml = html;
          lastBase = "";
          if (runScripts.value) {
            if (frameRef.value) frameRef.value.srcdoc = frameDoc(html, "");
          } else drawNative(html, "");
          return;
        }
        if (!lastHtml && !error.value) return;
        if (mode.value === "full") {
          if (frameRef.value) frameRef.value.srcdoc = frameDoc(lastHtml, lastBase);
        } else drawNative(lastHtml, lastBase);
      }

      function normalizeInput(text) {
        const t = String(text || "").trim();
        if (!t) return "";
        if (/^https?:\/\//i.test(t)) return t;
        if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return "http://" + t;
        if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t) && !/\s/.test(t)) return "https://" + t;
        return searchUrl(t);
      }

      async function navigate(target, { push = true, engine = 0, query = "" } = {}) {
        const url = engine ? searchUrl(query, engine) : normalizeInput(target);
        const t = String(target || "").trim();
        const isSearch = engine > 0 || (url !== t && SEARCH_ENGINES.some((e) => url.startsWith(e)));
        const q = query || (isSearch ? t : "");
        if (!url) return;
        address.value = url;
        loading.value = true;
        error.value = "";
        try {
          const res = await apiClient.browserFetch(url, navigator.language || "en-US");
          if (!res || res.ok === false) {
            error.value = (res && res.error) || "The page could not be loaded.";
            lastHtml = res && res.html ? String(res.html) : "";
          } else if (!/html|xml|text\/plain/i.test(res.contentType || "text/html")) {
            error.value = "This address is a file (" + (res.contentType || "binary") + "), not a page.";
            lastHtml = "";
          } else {
            lastHtml = /text\/plain/i.test(res.contentType || "") ? "<pre>" + String(res.html).replace(/[&<]/g, (c) => (c === "&" ? "&amp;" : "&lt;")) + "</pre>" : String(res.html || "");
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
          error.value = String(err && err.message ? err.message : err);
          lastHtml = "";
        } finally {
          if (error.value && isSearch && q && engine + 1 < SEARCH_ENGINES.length && !lastHtml) {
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
      function setMode(m) {
        mode.value = m;
        try { localStorage.setItem("mbbide_browser_mode", m); } catch (_e) { /* private mode */ }
        draw();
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
      function openExternal() {
        const u = kind.value === "browser" ? pageUrl.value : "";
        if (u) window.open(u, "_blank", "noopener");
      }

      /* links inside a native page: http(s) -> this browser (or a MochiBrowser tab); # -> scroll */
      function followLink(href, newTab) {
        if (!href) return;
        href = unwrapTracker(href);
        if (/^#/.test(href)) {
          const root = hostRef.value && hostRef.value.shadowRoot;
          const el = root && (root.getElementById(decodeURIComponent(href.slice(1))) || root.querySelector('[name="' + CSS.escape(href.slice(1)) + '"]'));
          if (el) el.scrollIntoView({ block: "start" });
          return;
        }
        if (!/^https?:/i.test(href)) {
          if (kind.value !== "browser") act("open-path", href);
          return;
        }
        if (kind.value === "browser" && !newTab) navigate(href);
        else act("open-browser", href);
      }
      function onHostClick(e) {
        const path = e.composedPath ? e.composedPath() : [];
        const a = path.find((n) => n && n.tagName === "A" && n.getAttribute && n.getAttribute("href"));
        if (!a) return;
        e.preventDefault();
        followLink(a.getAttribute("href"), e.ctrlKey || e.metaKey || e.button === 1 || (kind.value !== "browser" && a.getAttribute("target") === "_blank"));
      }
      function onHostSubmit(e) {
        const form = (e.composedPath ? e.composedPath() : []).find((n) => n && n.tagName === "FORM");
        if (!form) return;
        e.preventDefault();
        if ((form.getAttribute("method") || "get").toLowerCase() !== "get") {
          error.value = "This form sends data (POST): open the page in the system browser to use it.";
          return;
        }
        const action = form.getAttribute("action") || pageUrl.value;
        try {
          const u = new URL(action, pageUrl.value || undefined);
          u.search = new URLSearchParams(new FormData(form)).toString();
          followLink(u.href, false);
        } catch (_e) { /* bad action */ }
      }
      function onMdClick(e) {
        const a = e.target && e.target.closest && e.target.closest("a[href]");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href");
        if (/^#/.test(href)) {
          const id = decodeURIComponent(href.slice(1));
          const el = e.currentTarget.querySelector("#" + CSS.escape(id));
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
        if (typeof e.data.mbbBrowse === "string") followLink(e.data.mbbBrowse, kind.value !== "browser");
        if (typeof e.data.mbbTitle === "string" && kind.value === "browser") setTitle(e.data.mbbTitle);
      }
      function onAddressKey(e) {
        if (e.key === "Enter") { e.preventDefault(); navigate(address.value); e.target.blur(); }
        if (e.key === "Escape") { address.value = pageUrl.value; e.target.blur(); }
      }

      watch(() => source.value && source.value.content, () => { if (kind.value === "html") draw(); });
      watch(() => props.file, () => { address.value = String(props.file.url || ""); if (kind.value === "browser" && props.file.url && props.file.url !== pageUrl.value) navigate(props.file.url); else draw(); });
      onMounted(() => {
        window.addEventListener("message", onMessage);
        if (kind.value === "browser" && props.file.url) navigate(props.file.url);
        else draw();
      });
      onBeforeUnmount(() => window.removeEventListener("message", onMessage));

      return {
        hostRef, frameRef, kind, source, mdHtml, browserReady,
        address, pageUrl, pageTitle, loading, error, mode, keepStyles, runScripts,
        canBack, canForward, goBack, goForward, reload, setMode, toggleStyles, toggleScripts, openExternal,
        navigate, onAddressKey, onHostClick, onHostSubmit, onMdClick, act
      };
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

        <template v-else>
          <div v-if="!browserReady.mochibrowser" class="pv-empty pv-install">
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
        </template>
      </div>
    `
  });
});
