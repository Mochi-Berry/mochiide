window.__MBB.define("ext/mochibrowser/core", (_require, _exports, module) => {
  /*
   * MochiBrowser: page engine (no UI).
   *
   * A fetched page is never given a real browsing context with the IDE's origin. It is either
   *   - cleaned and drawn into a Shadow DOM ("Reader": no scripts, no frames, no handlers), or
   *   - written into a sandboxed srcdoc frame ("Full": scripts run in an opaque origin).
   * In both cases every link and asset is made absolute against the page's address, and link
   * clicks / GET forms come back to the browser instead of leaving the IDE.
   *
   * The IDE's HTML preview (.html files in the workspace) uses the same engine.
   */

  /* search engines, tried in order when one cannot be reached (some networks block DuckDuckGo) */
  const SEARCH_ENGINES = ["https://www.bing.com/search?q=", "https://search.brave.com/search?q=", "https://html.duckduckgo.com/html/?q="];
  const DROP = "script,noscript,iframe,frame,frameset,object,embed,applet,base,meta[http-equiv],portal";

  function searchUrl(q, i = 0) { return SEARCH_ENGINES[i % SEARCH_ENGINES.length] + encodeURIComponent(q); }
  function isSearchUrl(url) { return SEARCH_ENGINES.some((e) => String(url).startsWith(e)); }

  /** what the address bar typed -> a URL (an address, localhost, or a web search) */
  function normalizeInput(text) {
    const t = String(text || "").trim();
    if (!t) return "";
    if (/^https?:\/\//i.test(t)) return t;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return "http://" + t;
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t) && !/\s/.test(t)) return "https://" + t;
    return searchUrl(t);
  }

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

  const BASE_CSS = ":host{display:block;color-scheme:light;background:#fff;color:#111;font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}"
    + ".mb-body{margin:0;padding:12px 16px;min-height:100%;box-sizing:border-box;overflow-wrap:anywhere}"
    + "img,video,svg,canvas{max-width:100%;height:auto}table{max-width:100%}pre{overflow:auto}a{cursor:pointer}";

  /**
   * Reader mode: draw a cleaned page into host's shadow root. onSubmit receives submit events
   * (they do not leave a shadow root). Returns the page title.
   */
  function renderNative(host, html, base, { keepStyles = true, onSubmit = null } = {}) {
    if (!host) return "";
    const root = host.shadowRoot || host.attachShadow({ mode: "open" });
    if (onSubmit) {
      if (root.__mbbSubmit) root.removeEventListener("submit", root.__mbbSubmit);
      root.__mbbSubmit = onSubmit;
      root.addEventListener("submit", onSubmit);
    }
    const doc = cleanDocument(html, base, keepStyles);
    root.innerHTML = "";
    const baseStyle = document.createElement("style");
    baseStyle.textContent = BASE_CSS;
    root.appendChild(baseStyle);
    if (keepStyles) {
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
    return doc.title || "";
  }

  /**
   * Full mode: the page keeps its scripts but runs in a sandboxed srcdoc frame (opaque origin:
   * no IDE cookies, no IDE API). Links and GET forms are posted back as { mbbBrowse: url };
   * the title as { mbbTitle }.
   */
  function frameDoc(html, base) {
     const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
     for (const meta of doc.querySelectorAll("meta[http-equiv]")) {
       if (meta.getAttribute("http-equiv").trim().toLowerCase() === "content-security-policy") meta.remove();
     }
     let baseEl = null;
     if (base) {
       baseEl = doc.createElement("base");
       baseEl.href = String(base);
       doc.head.insertBefore(baseEl, doc.head.firstChild);
     }
     const bridge = doc.createElement("script");
     bridge.textContent = `(function(){
       var lastTitle='';function title(){var t=document.title;if(t&&t!==lastTitle){lastTitle=t;parent.postMessage({mbbTitle:t},'*');}}
       document.addEventListener('DOMContentLoaded',title,{once:true});
       new MutationObserver(title).observe(document.documentElement,{subtree:true,childList:true,characterData:true});
       function browse(e){if(e.defaultPrevented)return;var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;
         var raw=a.getAttribute('href');if(!raw||/^\\s*(?:#|javascript:|mailto:|tel:)/i.test(raw))return;var u=new URL(raw,document.baseURI);if(!/^https?:$/i.test(u.protocol))return;
         if(e.button!==0&&e.button!==1)return;e.preventDefault();parent.postMessage({mbbBrowse:u.href,mbbNewTab:e.button===1||e.ctrlKey||e.metaKey||e.shiftKey||String(a.target||'').toLowerCase()==='_blank'},'*');}
       window.addEventListener('click',browse);window.addEventListener('auxclick',browse);
       window.addEventListener('submit',function(e){var f=e.target;if(e.defaultPrevented||!f)return;
         var s=e.submitter,method=(s&&s.getAttribute('formmethod'))||f.getAttribute('method')||'get';if(method.toLowerCase()!=='get')return;
         e.preventDefault();var action=(s&&s.getAttribute('formaction'))||f.getAttribute('action')||document.baseURI;
         var u=new URL(action,document.baseURI),q=new URLSearchParams(u.search);
         new FormData(f).forEach(function(v,k){if(typeof v==='string')q.append(k,v);});
         if(s&&s.name)q.append(s.name,s.value);u.search=q.toString();
         var target=((s&&s.getAttribute('formtarget'))||f.getAttribute('target')||'').toLowerCase();
         parent.postMessage({mbbBrowse:u.href,mbbNewTab:target==='_blank'},'*');});title();})();`;
     doc.head.insertBefore(bridge, baseEl ? baseEl.nextSibling : doc.head.firstChild);
     const doctype = doc.doctype ? "<!DOCTYPE " + doc.doctype.name + ">" : "<!DOCTYPE html>";
     return doctype + doc.documentElement.outerHTML;
  }

  /** a link inside a shadow-root page: the <a> on the event's composed path, or null */
  function linkFromEvent(e) {
    const path = e.composedPath ? e.composedPath() : [];
    return path.find((n) => n && n.tagName === "A" && n.getAttribute && n.getAttribute("href")) || null;
  }

  /** a GET <form> submit -> its URL; null for POST (sends data: not supported here) */
  function formUrl(form, pageUrl, submitter = null) {
    const method = (submitter && submitter.getAttribute("formmethod")) || form.getAttribute("method") || "get";
    if (method.toLowerCase() !== "get") return null;
    const action = (submitter && submitter.getAttribute("formaction")) || form.getAttribute("action") || pageUrl;
    try {
      const u = new URL(action, pageUrl || undefined);
      const params = new URLSearchParams(u.search);
      new FormData(form).forEach((value, key) => {
        if (typeof value === "string") params.append(key, value);
      });
      if (submitter && submitter.name) params.append(submitter.name, submitter.value);
      u.search = params.toString();
      return u.href;
    } catch (_e) { return ""; }
  }

  /** scroll to #id / [name=id] inside a shadow-root page */
  function scrollToFragment(host, href) {
    const root = host && host.shadowRoot;
    const id = decodeURIComponent(String(href || "").slice(1));
    const el = root && (root.getElementById(id) || root.querySelector('[name="' + CSS.escape(id) + '"]'));
    if (el) el.scrollIntoView({ block: "start" });
  }

  module.exports = {
    SEARCH_ENGINES, searchUrl, isSearchUrl, normalizeInput,
    absUrl, unwrapTracker, scopeCss, cleanDocument,
    renderNative, frameDoc, linkFromEvent, formUrl, scrollToFragment
  };
});
