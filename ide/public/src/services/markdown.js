window.__MBB.define("services/markdown", (_require, exports) => {
  /* Markdown -> sanitized HTML (extension READMEs, the README / Markdown preview editor) */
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

  exports.escapeHtml = escapeHtml;
  exports.sanitizeHtml = sanitizeHtml;
  exports.resolveUrl = resolveUrl;
  exports.renderMarkdown = renderMarkdown;
});
