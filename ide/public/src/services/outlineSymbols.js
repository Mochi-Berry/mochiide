window.__MBB.define("services/outlineSymbols", (_require, exports) => {
  /* Document symbols for the Explorer › OUTLINE view (VS Code's outline, without a language
   * server): a symbol tree per language family —
   *   brace languages (JS/TS/Vue/C/C++/C#/Java/Kotlin/Go/Rust/Swift/PHP/Dart/Mochi): brace depth,
   *   Python: indentation, Markdown: heading levels, JSON: keys by nesting, CSS: selectors / at-rules,
   *   HTML/XML: the element tree.
   * Node: { id, name, detail, kind, line, col, startIdx, length, endLine, children } (1-based lines) */

  const KIND = {
    file: { codicon: "symbol-file", emoji: "📄", label: "File" },
    module: { codicon: "symbol-module", emoji: "📦", label: "Module" },
    namespace: { codicon: "symbol-namespace", emoji: "📚", label: "Namespace" },
    class: { codicon: "symbol-class", emoji: "🏛️", label: "Class" },
    method: { codicon: "symbol-method", emoji: "🔧", label: "Method" },
    property: { codicon: "symbol-property", emoji: "🔩", label: "Property" },
    field: { codicon: "symbol-field", emoji: "🔹", label: "Field" },
    constructor: { codicon: "symbol-method", emoji: "🏗️", label: "Constructor" },
    enum: { codicon: "symbol-enum", emoji: "🧩", label: "Enum" },
    interface: { codicon: "symbol-interface", emoji: "🔷", label: "Interface" },
    function: { codicon: "symbol-method", emoji: "ƒ", label: "Function" },
    variable: { codicon: "symbol-variable", emoji: "📌", label: "Variable" },
    constant: { codicon: "symbol-constant", emoji: "🔒", label: "Constant" },
    string: { codicon: "symbol-string", emoji: "🔤", label: "String" },
    number: { codicon: "symbol-numeric", emoji: "🔢", label: "Number" },
    boolean: { codicon: "symbol-boolean", emoji: "☑️", label: "Boolean" },
    array: { codicon: "symbol-array", emoji: "🗃️", label: "Array" },
    object: { codicon: "symbol-namespace", emoji: "🧱", label: "Object" },
    key: { codicon: "symbol-key", emoji: "🔑", label: "Key" },
    struct: { codicon: "symbol-structure", emoji: "🧱", label: "Struct" },
    type: { codicon: "symbol-parameter", emoji: "🔣", label: "Type" },
    heading: { codicon: "symbol-string", emoji: "📑", label: "Heading" },
    tag: { codicon: "symbol-field", emoji: "🏷️", label: "Element" },
    selector: { codicon: "symbol-class", emoji: "🎨", label: "Selector" },
    event: { codicon: "symbol-event", emoji: "⚡", label: "Event" }
  };

  const extOf = (path) => {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(path || ""));
    return m ? m[1].toLowerCase() : "";
  };
  function family(path, lang) {
    const e = extOf(path);
    const l = String(lang || "").toLowerCase();
    if (["md", "markdown", "mdx"].includes(e) || l === "markdown") return "markdown";
    if (["py", "pyw"].includes(e) || l === "python") return "python";
    if (["json", "jsonc", "json5", "webmanifest"].includes(e) || l === "json") return "json";
    if (["css", "scss", "less", "sass"].includes(e) || l === "css") return "css";
    if (["html", "htm", "xml", "svg", "xhtml"].includes(e) || l === "html") return "html";
    if (["yml", "yaml"].includes(e)) return "yaml";
    if (["txt", "log", "csv", ""].includes(e) && !l) return "";
    return "brace";
  }

  let seq = 0;
  function node(kind, name, detail, line, col, lineStart) {
    return { id: "s" + (seq++).toString(36), kind, name, detail: detail || "", line, col: col + 1, startIdx: lineStart + Math.max(0, col), length: name.length, endLine: line, children: [] };
  }

  /* ---------- brace languages ---------- */
  const KW = new Set(["if", "for", "while", "switch", "catch", "function", "return", "else", "do", "try", "with", "typeof", "new", "await", "yield", "delete", "case", "throw", "super", "import", "export", "sizeof", "foreach", "elif", "using", "lock"]);
  function stripLine(text, st) {
    // drop comments and string/template contents so braces inside them do not count
    let out = "";
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      const n = text[i + 1];
      if (st.block) {
        if (c === "*" && n === "/") { st.block = false; i += 2; } else i += 1;
        continue;
      }
      if (st.tpl) {
        if (c === "\\") { i += 2; continue; }
        if (c === "`") { st.tpl = false; out += "``"; }
        i += 1;
        continue;
      }
      if (c === "/" && n === "*") { st.block = true; i += 2; continue; }
      if (c === "/" && n === "/") break;
      if (c === "#" && st.hashComment && (i === 0 || /\s/.test(text[i - 1]))) break;
      if (c === "`") { st.tpl = true; i += 1; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
        out += c + c;
        i = j + 1;
        continue;
      }
      out += c;
      i += 1;
    }
    return out;
  }
  const RX = {
    cls: /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:public\s+|private\s+|protected\s+|internal\s+)?(?:abstract\s+|sealed\s+|final\s+|static\s+|open\s+|data\s+)*(class|interface|enum|struct|trait|namespace|module|object|record|union)\s+([A-Za-z_$][\w$]*)/,
    impl: /^\s*impl(?:<[^>]*>)?\s+(?:([A-Za-z_][\w:<>, ]*)\s+for\s+)?([A-Za-z_][\w:]*)/,
    typeAlias: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/,
    fn: /^\s*(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:function\*?|fn|func|fun|def)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)?/,
    arrowVar: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\(([^)]*)\)\s*(?::[^=]+)?=>|([A-Za-z_$][\w$]*)\s*=>)/,
    variable: /^\s*(?:export\s+)?(const|let|var|val)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([^=;]+))?(?:=\s*(.*))?/,
    destructure: /^\s*(?:export\s+)?(?:const|let|var)\s+\{([^}]*)\}\s*=/,
    method: /^\s*(?:(?:public|private|protected|static|readonly|override|async|abstract|virtual|final|inline|get|set)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{/,
    propFn: /^\s*(?:async\s+)?["']?([A-Za-z_$][\w$-]*)["']?\s*:\s*(?:async\s+)?(?:function\b|\(([^)]*)\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
    prop: /^\s*["']?([A-Za-z_$][\w$-]*)["']?\s*:\s*(\{|\[|`|["'\d]|true|false|null|new\s)/,
    cFn: /^\s*(?:(?:static|inline|extern|virtual|public|private|protected|const|unsigned|signed|struct)\s+)*[A-Za-z_][\w:<>,*&\s]*?[\s*&]([A-Za-z_~][\w:]*)\s*\(([^;{)]*)\)\s*(?:const\s*)?(?:->\s*[\w:<>]+\s*)?\{?\s*$/,
    assign: /^\s*((?:module\.)?exports(?:\.[\w$]+)?|[A-Za-z_$][\w$]*(?:\.[\w$]+)+)\s*=(?!=)\s*(.*)/,
    mbbDefine: /window\.__MBB\.define\(\s*["']([^"']+)["']/
  };
  function braceSymbols(lines, offsets) {
    const roots = [];
    const open = []; // { node, depth }
    const st = { block: false, tpl: false, hashComment: false };
    let depth = 0;
    let pendingOwner = null; // Allman style: "class X" / "void f()" with "{" on the next line
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const wasInTpl = st.tpl;
      const code = stripLine(raw, st);
      const ds = depth;
      let sym = null;
      if (!wasInTpl && code.trim()) {
        let m;
        const parentKind = open.length ? open[open.length - 1].node.kind : "";
        const inClass = ["class", "struct", "interface", "enum", "object", "namespace", "module", "trait"].includes(parentKind);
        if ((m = RX.mbbDefine.exec(raw))) sym = node("module", m[1], "", i + 1, raw.indexOf(m[1]), offsets[i]);
        else if ((m = RX.cls.exec(code))) {
          const k = m[1] === "interface" || m[1] === "trait" ? "interface" : m[1] === "enum" ? "enum" : m[1] === "struct" || m[1] === "record" || m[1] === "union" ? "struct" : m[1] === "namespace" || m[1] === "module" ? "namespace" : "class";
          sym = node(k, m[2], "", i + 1, raw.indexOf(m[2]), offsets[i]);
        } else if ((m = RX.impl.exec(code))) sym = node("class", "impl " + (m[1] ? m[1].trim() + " for " : "") + m[2], "", i + 1, raw.indexOf("impl"), offsets[i]);
        else if ((m = RX.typeAlias.exec(code))) sym = node("type", m[1], "", i + 1, raw.indexOf(m[1]), offsets[i]);
        else if ((m = RX.fn.exec(code))) sym = node(inClass ? "method" : "function", m[1], "(" + (m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        else if ((m = RX.arrowVar.exec(code))) sym = node("function", m[1], "(" + String(m[2] || m[3] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        else if ((m = RX.assign.exec(code)) && depth >= 0) {
          // module.exports = …, exports.x = function, obj.prop = () => …
          const fnLike = /^(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(m[2]);
          sym = node(fnLike ? "function" : /^class\b/.test(m[2]) ? "class" : "variable", m[1], "", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if ((m = RX.destructure.exec(code))) {
          // const { a, b } = x  → one variable per name
          const names = m[1].split(",").map((s) => s.split(":").pop().split("=")[0].trim()).filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
          const parent = open.length ? open[open.length - 1].node : null;
          for (const nm of names) {
            const v = node("variable", nm, "", i + 1, raw.indexOf(nm), offsets[i]);
            (parent ? parent.children : roots).push(v);
          }
        } else if ((m = RX.variable.exec(code))) {
          const isConst = m[1] === "const" || m[1] === "val";
          const init = String(m[4] || "").trim();
          let kind = isConst ? "constant" : "variable";
          if (/^\{/.test(init)) kind = isConst ? "constant" : "variable";
          if (/^\[/.test(init)) kind = isConst ? "constant" : "variable";
          if (/^(?:class\b)/.test(init)) kind = "class";
          if (/^(?:defineComponent|reactive|ref|computed)\(/.test(init)) kind = "variable";
          sym = node(kind, m[2], m[3] ? m[3].trim().slice(0, 30) : "", i + 1, raw.indexOf(m[2]), offsets[i]);
        } else if (inClass && (m = RX.method.exec(code)) && !KW.has(m[1])) {
          sym = node(m[1] === "constructor" ? "constructor" : "method", m[1], "(" + (m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if ((m = RX.propFn.exec(code)) && !KW.has(m[1])) {
          sym = node("method", m[1], "(" + String(m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if (open.length && (m = RX.method.exec(code)) && !KW.has(m[1]) && /^\s*(?:async\s+)?#?[A-Za-z_$]/.test(code) && !/[=.]\s*$/.test(code.split("(")[0])) {
          // object literal shorthand method: setup(props) { … }
          sym = node("method", m[1], "(" + (m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if (open.length && (m = RX.prop.exec(code)) && ds === open[open.length - 1].depth + 1) {
          const v = m[2];
          const k = v === "{" ? "object" : v === "[" ? "array" : /^\d/.test(v) ? "number" : v === "true" || v === "false" ? "boolean" : "property";
          sym = node(k, m[1], "", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if (inClass && (m = RX.cFn.exec(code)) && !KW.has(m[1].split("::").pop())) {
          sym = node(m[1] === (open[open.length - 1].node.name) ? "constructor" : "method", m[1], "(" + (m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        } else if (!open.length || ds === 0) {
          if ((m = RX.cFn.exec(code)) && !KW.has(m[1].split("::").pop())) sym = node("function", m[1], "(" + (m[2] || "").trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
        }
      }
      for (const ch of code) {
        if (ch === "{") depth += 1;
        else if (ch === "}") depth = Math.max(0, depth - 1);
      }
      if (!sym && pendingOwner && code.trim()) {
        if (/^\s*\{/.test(code) && depth > ds) open.push({ node: pendingOwner, depth: ds });
        pendingOwner = null;
      }
      if (sym) {
        const parent = open.length ? open[open.length - 1].node : null;
        (parent ? parent.children : roots).push(sym);
        // a symbol whose line opens a block owns what follows until that block closes
        if (depth > ds) open.push({ node: sym, depth: ds });
        else pendingOwner = /[;,]\s*$/.test(code) ? null : sym;
      }
      while (open.length && depth <= open[open.length - 1].depth && !(sym && open[open.length - 1].node === sym && depth > ds)) {
        const done = open.pop();
        done.node.endLine = i + 1;
      }
    }
    for (const o of open) o.node.endLine = lines.length;
    return roots;
  }

  /* ---------- Python (indentation) ---------- */
  function pythonSymbols(lines, offsets) {
    const roots = [];
    const stack = []; // { node, indent }
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      if (!raw.trim() || /^\s*#/.test(raw)) continue;
      const indent = raw.match(/^\s*/)[0].replace(/\t/g, "    ").length;
      while (stack.length && indent <= stack[stack.length - 1].indent) {
        stack.pop().node.endLine = i;
      }
      let m;
      let sym = null;
      const parent = stack.length ? stack[stack.length - 1].node : null;
      if ((m = /^\s*class\s+([A-Za-z_]\w*)\s*(\([^)]*\))?/.exec(raw))) sym = node("class", m[1], m[2] || "", i + 1, raw.indexOf(m[1]), offsets[i]);
      else if ((m = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)/.exec(raw))) {
        sym = node(parent && parent.kind === "class" ? (m[1] === "__init__" ? "constructor" : "method") : "function", m[1], "(" + m[2].trim().slice(0, 40) + ")", i + 1, raw.indexOf(m[1]), offsets[i]);
      } else if (!parent && (m = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/.exec(raw))) {
        sym = node(/^[A-Z0-9_]+$/.test(m[1]) ? "constant" : "variable", m[1], "", i + 1, 0, offsets[i]);
      }
      if (sym) {
        (parent ? parent.children : roots).push(sym);
        if (sym.kind !== "variable" && sym.kind !== "constant") stack.push({ node: sym, indent });
      }
    }
    for (const s of stack) s.node.endLine = lines.length;
    return roots;
  }

  /* ---------- Markdown (headings) ---------- */
  function markdownSymbols(lines, offsets) {
    const roots = [];
    const stack = []; // { node, level }
    let fence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; continue; }
      if (fence) continue;
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
      let level = 0;
      let title = "";
      if (m) { level = m[1].length; title = m[2]; }
      else if (i + 1 < lines.length && raw.trim() && /^=+\s*$/.test(lines[i + 1])) { level = 1; title = raw.trim(); }
      else if (i + 1 < lines.length && raw.trim() && /^-+\s*$/.test(lines[i + 1]) && !/^\s*[-*+]\s/.test(raw)) { level = 2; title = raw.trim(); }
      if (!level) continue;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop().node.endLine = i;
      const sym = node("heading", title, "", i + 1, Math.max(0, raw.indexOf(title)), offsets[i]);
      (stack.length ? stack[stack.length - 1].node.children : roots).push(sym);
      stack.push({ node: sym, level });
    }
    for (const s of stack) s.node.endLine = lines.length;
    return roots;
  }

  /* ---------- JSON (keys by nesting) / YAML (keys by indent) ---------- */
  function jsonSymbols(lines, offsets) {
    const roots = [];
    const open = [];
    const st = { block: false, tpl: false };
    let depth = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const ds = depth;
      let sym = null;
      const m = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*(.?)/.exec(raw);
      if (m) {
        const v = m[2];
        const k = v === "{" ? "module" : v === "[" ? "array" : v === '"' ? "string" : /[\d-]/.test(v) ? "number" : v === "t" || v === "f" ? "boolean" : "key";
        let detail = "";
        if (k === "string" || k === "number" || k === "boolean" || k === "key") detail = raw.slice(raw.indexOf(":") + 1).trim().replace(/,$/, "").slice(0, 40);
        sym = node(k, m[1], detail, i + 1, raw.indexOf('"') + 1, offsets[i]);
      }
      const code = stripLine(raw, st);
      for (const ch of code) {
        if (ch === "{" || ch === "[") depth += 1;
        else if (ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
      }
      if (sym) {
        const parent = open.length ? open[open.length - 1].node : null;
        (parent ? parent.children : roots).push(sym);
        if (depth > ds) open.push({ node: sym, depth: ds });
      }
      while (open.length && depth <= open[open.length - 1].depth && !(sym && open[open.length - 1].node === sym && depth > ds)) open.pop().node.endLine = i + 1;
    }
    return roots;
  }
  function yamlSymbols(lines, offsets) {
    const roots = [];
    const stack = [];
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const m = /^(\s*)(?:-\s+)?([A-Za-z0-9_.$"'-][^:#]*?)\s*:(\s|$)/.exec(raw);
      if (!m || /^\s*#/.test(raw)) continue;
      const indent = m[1].length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop().node.endLine = i;
      const rest = raw.slice(raw.indexOf(":") + 1).trim();
      const name = m[2].replace(/^["']|["']$/g, "");
      const sym = node(rest ? "key" : "module", name, rest.slice(0, 40), i + 1, raw.indexOf(m[2]), offsets[i]);
      (stack.length ? stack[stack.length - 1].node.children : roots).push(sym);
      stack.push({ node: sym, indent });
    }
    return roots;
  }

  /* ---------- CSS (selectors, at-rules) ---------- */
  function cssSymbols(lines, offsets) {
    const roots = [];
    const open = [];
    const st = { block: false, tpl: false };
    let depth = 0;
    let pending = "";
    let pendingLine = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const raw = lines[i];
      const code = stripLine(raw, st);
      const ds = depth;
      let sym = null;
      const brace = code.indexOf("{");
      if (brace >= 0) {
        const head = (pending ? pending + " " : "") + code.slice(0, brace).trim();
        const at = pendingLine >= 0 ? pendingLine : i;
        if (head && !/:\s*$/.test(head)) {
          const kind = /^@/.test(head) ? "module" : "selector";
          const name = head.replace(/\s+/g, " ").slice(0, 80);
          sym = node(kind, name, "", at + 1, Math.max(0, lines[at].search(/\S/)), offsets[at]);
          sym.length = Math.min(name.length, lines[at].length);
        }
        pending = "";
        pendingLine = -1;
      } else if (/,\s*$/.test(code.trim()) && !/[;}]/.test(code)) {
        if (pendingLine < 0) pendingLine = i;
        pending += (pending ? " " : "") + code.trim();
      } else {
        pending = "";
        pendingLine = -1;
      }
      for (const ch of code) {
        if (ch === "{") depth += 1;
        else if (ch === "}") depth = Math.max(0, depth - 1);
      }
      if (sym) {
        const parent = open.length ? open[open.length - 1].node : null;
        (parent ? parent.children : roots).push(sym);
        if (depth > ds) open.push({ node: sym, depth: ds });
      }
      while (open.length && depth <= open[open.length - 1].depth && !(sym && open[open.length - 1].node === sym && depth > ds)) open.pop().node.endLine = i + 1;
    }
    return roots;
  }

  /* ---------- HTML / XML (element tree) ---------- */
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "!doctype"]);
  function htmlSymbols(text) {
    const roots = [];
    const stack = [];
    const lineStarts = [0];
    for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") lineStarts.push(i + 1);
    const lineOf = (idx) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1;
      }
      return lo;
    };
    const re = /<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g;
    let m;
    let count = 0;
    while ((m = re.exec(text)) && count < 4000) {
      if (m[0].startsWith("<!--")) continue;
      const tag = m[2].toLowerCase();
      if (m[1]) {
        const at = stack.map((s) => s.tag).lastIndexOf(tag);
        if (at >= 0) {
          while (stack.length > at) stack.pop().node.endLine = lineOf(m.index) + 1;
        }
        continue;
      }
      count += 1;
      const attrs = m[3] || "";
      const id = /\bid\s*=\s*["']([^"']+)/.exec(attrs);
      const cls = /\bclass\s*=\s*["']([^"']+)/.exec(attrs);
      const name = tag + (id ? "#" + id[1] : "") + (cls ? "." + cls[1].trim().split(/\s+/).slice(0, 2).join(".") : "");
      const line = lineOf(m.index);
      const sym = { id: "s" + (seq++).toString(36), kind: "tag", name, detail: "", line: line + 1, col: m.index - lineStarts[line] + 2, startIdx: m.index + 1, length: tag.length, endLine: line + 1, children: [] };
      (stack.length ? stack[stack.length - 1].node.children : roots).push(sym);
      const selfClose = m[4] === "/" || VOID.has(tag);
      if (!selfClose) {
        stack.push({ tag, node: sym });
        if (tag === "script" || tag === "style") {
          const close = text.toLowerCase().indexOf("</" + tag, re.lastIndex);
          if (close > 0) re.lastIndex = close;
        }
      }
    }
    return roots;
  }

  /** the symbol tree of one document */
  function extractSymbols(content, path, lang) {
    const text = String(content || "");
    if (!text || text.length > 2_000_000) return [];
    const fam = family(path, lang);
    if (!fam) return [];
    if (fam === "html") return htmlSymbols(text);
    const lines = text.split("\n");
    const offsets = new Array(lines.length);
    let acc = 0;
    for (let i = 0; i < lines.length; i += 1) { offsets[i] = acc; acc += lines[i].length + 1; }
    if (fam === "markdown") return markdownSymbols(lines, offsets);
    if (fam === "python") return pythonSymbols(lines, offsets);
    if (fam === "json") return jsonSymbols(lines, offsets);
    if (fam === "yaml") return yamlSymbols(lines, offsets);
    if (fam === "css") return cssSymbols(lines, offsets);
    return braceSymbols(lines, offsets);
  }

  /** the deepest symbol that contains a 1-based line (Follow Cursor) */
  function symbolAtLine(roots, line) {
    let found = null;
    const walk = (list) => {
      for (const s of list) {
        if (line >= s.line && line <= Math.max(s.line, s.endLine)) {
          found = s;
          walk(s.children);
          return;
        }
      }
    };
    walk(roots || []);
    return found;
  }

  exports.KIND = KIND;
  exports.extractSymbols = extractSymbols;
  exports.symbolAtLine = symbolAtLine;
  exports.symbolFamily = family;
});
