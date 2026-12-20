/*
 * extensionHost.js — MochiBerry Extension Host Runner
 * Resolves:
 *   1. "vscode"        -> mochi_modules/vscode/index.js
 *   2. Node built-ins  -> mochi_modules/node-compat/index.js (fs, path, child_process, os, ...)
 *   3. Local node_modules inside the unpacked extension
 *   4. Shared mochi_modules & workspace node_modules
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { createNodeBuiltinMap, createPathModule } from "../ext_host/mochi_modules/node-compat/index.js";
import { createVscodeApiShim } from "../ext_host/mochi_modules/vscode/index.js";
import { WORKSPACE_ROOT } from "./paths.js";
import { logParam, noteGap, watchMissingApi } from "./debugLog.js";

const activeHosts = new Map();
const ACTIVATE_WAIT_MS = 8000;

function fileExists(target) {
  try {
    const st = os.stat(String(target));
    if (Array.isArray(st)) return st[0] !== null && Number(st[1] || 0) === 0;
    return Boolean(st);
  } catch {
    return false;
  }
}

function readText(target) {
  try {
    const data = std.loadFile(String(target));
    return data === null || data === undefined ? null : String(data);
  } catch {
    return null;
  }
}

function resolveFileInPackage(basePath) {
  const candidates = [
    basePath,
    `${basePath}.js`,
    `${basePath}.cjs`,
    `${basePath}.json`,
    `${basePath}/index.js`,
    `${basePath}/index.cjs`
  ];
  for (const c of candidates) {
    if (fileExists(c)) {
      try {
        const st = os.stat(c);
        const info = Array.isArray(st) ? st[0] : st;
        if (info && ((Number(info.mode || 0) & os.S_IFMT) !== os.S_IFDIR)) {
          return c;
        }
      } catch {
        return c;
      }
    }
  }
  return null;
}

function pickExportTarget(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = pickExportTarget(item);
      if (target) return target;
    }
    return "";
  }
  if (!value || typeof value !== "object") return "";
  for (const condition of ["require", "node", "default"]) {
    if (Object.prototype.hasOwnProperty.call(value, condition)) {
      const target = pickExportTarget(value[condition]);
      if (target) return target;
    }
  }
  return "";
}

function packageExportTarget(exportsField, subpath) {
  const isRoot = !subpath || subpath === ".";
  if (typeof exportsField === "string" || Array.isArray(exportsField)) {
    return isRoot ? pickExportTarget(exportsField) : "";
  }
  if (!exportsField || typeof exportsField !== "object") return "";
  const keys = Object.keys(exportsField);
  if (!keys.some((key) => key.startsWith("."))) {
    return isRoot ? pickExportTarget(exportsField) : "";
  }
  if (Object.prototype.hasOwnProperty.call(exportsField, subpath)) {
    return pickExportTarget(exportsField[subpath]);
  }
  let best = null;
  for (const key of keys) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    if (!best || prefix.length > best.prefix.length) {
      best = { prefix, suffix, target: exportsField[key] };
    }
  }
  if (!best) return "";
  const capture = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
  return pickExportTarget(best.target).replace(/\*/g, capture);
}

function resolvePackageDir(pkgDir, subpath = "") {
  const pkgJsonPath = `${pkgDir}/package.json`;
  const pkgRaw = readText(pkgJsonPath);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      if (Object.prototype.hasOwnProperty.call(pkg, "exports")) {
        const target = packageExportTarget(pkg.exports, subpath || ".");
        if (!target || !target.startsWith("./") || target.split(/[\\/]/).includes("..")) return null;
        const resolved = `${pkgDir}/${target.slice(2)}`;
        return resolveFileInPackage(resolved) || resolvePackageDir(resolved);
      }
      if (subpath) {
        const resolved = `${pkgDir}/${subpath.replace(/^\.\//, "")}`;
        return resolveFileInPackage(resolved) || resolvePackageDir(resolved);
      }
      if (pkg.main) {
        const resolved = resolveFileInPackage(`${pkgDir}/${String(pkg.main).replace(/^\.\//, "")}`);
        if (resolved) return resolved;
      }
    } catch {
      /* ignore invalid package.json */
    }
  }
  if (subpath) return null;
  return resolveFileInPackage(`${pkgDir}/index`);
}

function packageHasExports(pkgDir) {
  try {
    const pkg = JSON.parse(readText(`${pkgDir}/package.json`) || "null");
    return Boolean(pkg && Object.prototype.hasOwnProperty.call(pkg, "exports"));
  } catch {
    return false;
  }
}

/* Some extensions ship a real ES module (package.json has "type": "module", or the entry
 * uses top-level import/export). esbenp.prettier-vscode 12.x is one of them, and loading
 * that text through `new Function` dies with "Unexpected token '{'".
 *
 * A full ESM loader is not needed: the bundles esbuild/rollup emit only use *static*
 * `import ... from "x"` headers and a trailing `export { a, b }`. Rewriting those into
 * `require()` calls keeps the module graph identical while staying inside the CJS host.
 * Anything the transform cannot prove safe (dynamic import(), import.meta, top-level
 * await) bails out and is reported instead of producing a half-working module. */
/* Minified bundles drop the spaces JavaScript allows: `import EGt from"node:os"`,
 * `import{Worker as D}from"node:worker_threads"`, `import*as v from"vscode"` (and the same
 * for exports, which can sit mid-line after `;` or `}`). Requiring whitespace and a line
 * start left those untransformed inside the CommonJS wrapper, which then failed to parse
 * ("Unexpected identifier 'EGt'" in timonwong.shellcheck). Dynamic `import(` is still
 * excluded: it has no `from` and no quoted specifier directly after the keyword. */
const STATEMENT_START = "(^|[;\\n}])";
/* The trailing `;` is deliberately NOT consumed: it is the statement boundary that lets
 * the next import in `import A from"a";import B from"b"` match. It stays in the output
 * (a harmless extra `;;`). */
/* The clause is a closed set of shapes instead of a lazy `[\s\S]*?`: an object property
 * named `imports` used to match `import` and then swallow everything up to the next
 * `from "x"`, so the real import inside that span was never rewritten
 * (prettier/index.mjs). `\b` keeps `imports`/`imported` out. */
const IMPORT_CLAUSE = "(?:\\{[^}]*\\}|\\*\\s*as\\s+[A-Za-z_$][\\w$]*|[A-Za-z_$][\\w$]*)(?:\\s*,\\s*(?:\\{[^}]*\\}|\\*\\s*as\\s+[A-Za-z_$][\\w$]*))?";
const IMPORT_RE = new RegExp(`${STATEMENT_START}[ \\t]*import\\b\\s*(?:(${IMPORT_CLAUSE})\\s*from\\s*)?["']([^"']+)["']`, "gm");
/* The lazy clause above can run past a statement boundary when a later `from "x"` exists
 * in the file. Only rewrite clauses that actually look like an import clause. */
const IMPORT_CLAUSE_RE = /^(?:\{[^}]*\}|\*\s*as\s+[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^}]*\}|\*\s*as\s+[A-Za-z_$][\w$]*))?)$/;

export function isEsModuleSource(source, packageJson = null) {
  if (packageJson && packageJson.type === "module") return true;
  return /(^|[;\n}])[ \t]*(import\b\s*[^;\n]*\sfrom\s*["']|export\s+(default|const|function|class|\{))/.test(source);
}

function importClauseToRequire(clause, specifier) {
  /* Deliberately *not* named `require`: Node-style ESM bundles (prettier's index.mjs)
   * declare their own `const require = createRequire(import.meta.url)` at the top, which
   * collides with a `require` parameter and fails with "Identifier 'require' has already
   * been declared". __esmRequire is bound to the host loader in the wrapper. */
  const req = `__esmRequire(${JSON.stringify(specifier)})`;
  const text = String(clause || "").trim();
  // `import "./x"` only needs the module evaluated, not its exports.
  if (!text) return `${req};`;

  // import "./x"  |  import "x"
  const parts = [];
  let rest = text;

  // named imports: { a, b as c }
  const namedMatch = /\{([\s\S]*?)\}/.exec(rest);
  if (namedMatch) {
    const names = namedMatch[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [orig, alias] = s.split(/\s+as\s+/).map((x) => x.trim());
        return alias && alias !== orig ? `${orig}: ${alias}` : orig;
      });
    if (names.length) parts.push(`const { ${names.join(", ")} } = __esmNamespace(${req});`);
    rest = rest.replace(namedMatch[0], "").trim();
  }

  // namespace import: * as ns
  const nsMatch = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(rest);
  if (nsMatch) {
    parts.push(`const ${nsMatch[1]} = __esmNamespace(${req});`);
    rest = rest.replace(nsMatch[0], "").trim();
  }

  // default import: ident  (may coexist with named)
  const defMatch = /^([A-Za-z_$][\w$]*)\s*,?\s*$/.exec(rest);
  if (defMatch) {
    parts.push(`const ${defMatch[1]} = __esmDefault(${req});`);
  }

  if (!parts.length) return `__esmNamespace(${req});`;
  return parts.join(" ");
}

export function transpileEsModule(source, metaUrl = "") {
  /* `import.meta.url` was the only meta property bundles used to use. Now they also use
   * Bun/Deno-style `import.meta.main` (true when the file is the entry point) and Node's
   * `import.meta.dirname` / `import.meta.filename`; timonwong.shellcheck failed with
   * "ES module uses import.meta properties beyond import.meta.url". A module the host
   * loads through require() is never the entry point, so main is false. */
  const metaProps = new Set();
  for (const match of source.matchAll(/\bimport\.meta\.([A-Za-z_$][\w$]*)/g)) metaProps.add(match[1]);
  const supportedMeta = ["url", "main", "dirname", "filename", "resolve"];
  const unsupportedMeta = [...metaProps].filter((prop) => !supportedMeta.includes(prop));
  if (unsupportedMeta.length) {
    throw new Error(`ES module uses unsupported import.meta properties: ${unsupportedMeta.join(", ")}`);
  }
  // Only a genuine top-level await is unsupported. `await import("x")` inside an async
  // function is normal (prettier lazily loads its "prettier" package that way).
  if (/(^|\n)await\s/.test(source)) {
    throw new Error("ES module awaits at the top level, which the extension host cannot emulate");
  }

  let out = source.replace(IMPORT_RE, (match, lead, clause, specifier) => {
    if (clause !== undefined && !IMPORT_CLAUSE_RE.test(clause.trim())) return match;
    return `${lead}${importClauseToRequire(clause, specifier)}`;
  });

  // import.meta.url -> the module's own file URL (as a string literal)
  out = out.replace(/\bimport\.meta\.main\b/g, "false");
  if (metaUrl) {
    out = out.replace(/\bimport\.meta\.url\b/g, JSON.stringify(metaUrl));
    const metaPath = decodeURIComponent(String(metaUrl).replace(/^file:\/\/\/?/i, "")).replace(/^\/+/, "");
    out = out.replace(/\bimport\.meta\.dirname\b/g, JSON.stringify(metaPath.replace(/\/[^/]*$/, "")));
    out = out.replace(/\bimport\.meta\.filename\b/g, JSON.stringify(metaPath));
    /* import.meta.resolve(spec) is synchronous in Node: a URL string. Relative specifiers
     * are joined onto this module's URL; bare/absolute ones are returned untouched (the
     * host has no package-import map to consult). prettier/estree.mjs uses it.
     * ponytail: no node_modules resolution; add it if an extension relies on it. */
    out = out.replace(
      /\bimport\.meta\.resolve\b/g,
      `((s) => { const v = String(s); if (!v.startsWith(".")) return v; const base = ${JSON.stringify(metaUrl)}; return base.slice(0, base.lastIndexOf("/") + 1) + v; })`
    );
  }

  /* Dynamic `import("pkg")` cannot resolve bare specifiers in this runtime, but the host's
   * require can. Route every dynamic import through a helper: package names and "vscode"
   * go through require(), file URLs fall back to the runtime's own import(). */
  out = out.replace(/\bimport\s*\(/g, "__esmDynamicImport(");

  /* Exports are rewritten in two passes, the way bundlers do it: strip the `export`
   * keyword where it appears, collect the names, then append `exports.X = X` at the very
   * end. Inserting the assignment next to the declaration looks equivalent but breaks on
   * multi-line statements — `export const loaded = require("x")` became
   *   const loaded
   *   exports.loaded = loaded; = require("x")
   * which is invalid JavaScript. */
  const exportNames = new Map(); // localName -> exportedName
  const addExport = (local, alias) => exportNames.set(local, alias || local);

  /* Re-exports come first: `export { a } from "x"` also matches the plain export-brace
   * pattern below, which would strip the keyword and leave a dangling `from "x"`. The
   * bundled prettier package (prettier/index.mjs) is written this way. */
  // export * as ns from "x";
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s*\\*\\s*as\\s+([A-Za-z_$][\\w$]*)\\s*from\\s*["']([^"']+)["']`, "gm"),
    (_m, lead, name, spec) => `${lead}exports.${name} = __esmNamespace(__esmRequire(${JSON.stringify(spec)}));`);
  // export * from "x";  (Node skips default; later exports win over earlier stars)
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s*\\*\\s*from\\s*["']([^"']+)["']`, "gm"),
    (_m, lead, spec) => `${lead}((m) => { for (const k of Object.keys(m)) if (k !== "default" && k !== "__esModule" && !(k in exports)) exports[k] = m[k]; })(__esmRequire(${JSON.stringify(spec)}));`);
  // export { a, b as c } from "x";
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s*\\{([^}]*)\\}\\s*from\\s*["']([^"']+)["']`, "gm"),
    (_m, lead, names, spec) => {
      const assignments = names.split(",").map((s) => s.trim()).filter(Boolean).map((part) => {
        const [orig, alias] = part.split(/\s+as\s+/).map((x) => x.trim());
        return `exports.${alias || orig} = __esmRequire(${JSON.stringify(spec)}).${orig};`;
      });
      return lead + assignments.join(" ");
    });

  // export { a, b as c };
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s*\\{([^}]*)\\}`, "gm"), (_m, lead, names) => {
    for (const part of names.split(",").map((s) => s.trim()).filter(Boolean)) {
      const [orig, alias] = part.split(/\s+as\s+/).map((x) => x.trim());
      addExport(orig, alias);
    }
    return lead;
  });

  // export default <expr>;  ->  exports.default = <expr>;
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s+default\\s+`, "gm"), "$1exports.default = ");

  // export const/let/var/function/class Name ...  (drop only the keyword)
  out = out.replace(new RegExp(`${STATEMENT_START}[ \\t]*export\\s+((?:const|let|var|async\\s+function\\*?|function\\*?|class)\\s+([A-Za-z_$][\\w$]*))`, "gm"), (_m, lead, decl, name) => {
    addExport(name);
    return `${lead}${decl}`;
  });

  if (exportNames.size) {
    const tail = [...exportNames.entries()]
      .map(([local, exported]) => `exports.${exported} = ${local};`)
      .join(" ");
    out = `${out}\n${tail}\n`;
  }

  if (/(^|[;\n}])[ \t]*(?:import|export)\s/.test(out)) {
    throw new Error("ES module contains import/export syntax the extension host cannot rewrite");
  }
  return out;
}

export async function activateExtension(extRecord, workspaceRoot = WORKSPACE_ROOT) {
  const extId = extRecord.id;
  if (!extRecord.compatible) {
    throw new Error(extRecord.native?.reason || "Incompatible native architecture.");
  }
  if (extRecord.native?.requiresTrust && !extRecord.trusted) {
    throw new Error("Untrusted native/proprietary extension. Click 'Trust' first before activating.");
  }

  const extRoot = extRecord.extRoot;
  const entryRel = extRecord.entryPoint;
  if (!entryRel) {
    // Declarative-only extension (theme, grammar, snippets) activates immediately without JS entry
    const hostState = {
      id: extId,
      declarativeOnly: true,
      activatedAt: new Date().toISOString(),
      durationMs: 1,
      resolvedModules: [],
      commands: [],
      notifications: [],
      logs: [`Declarative extension '${extRecord.name}' loaded (no JS entry required).`]
    };
    activeHosts.set(extId, { state: hostState, shim: null });
    return hostState;
  }

  const pathMod = createPathModule();
  const rawEntryTarget = pathMod.resolve(extRoot, String(entryRel).replace(/^\.\//, ""));
  const entryFile = resolveFileInPackage(rawEntryTarget) || resolvePackageDir(rawEntryTarget);
  if (!entryFile || !fileExists(entryFile)) {
    throw new Error(`Extension entry file not found: ${rawEntryTarget}`);
  }

  const nodeCompat = createNodeBuiltinMap(workspaceRoot);
  let packageJSON = null;
  try { packageJSON = JSON.parse(readText(`${extRoot}/package.json`) || "null"); } catch { packageJSON = null; }
  const vscodeShim = createVscodeApiShim({
    extensionId: extId,
    extensionPath: extRoot,
    workspaceRoot,
    packageJSON
  });

  const resolvedModules = [];
  const moduleCache = new Map();
  // members the shim lacks are logged as GAP.vscode-api (parameter.log + /api/debug/summary)
  const vscodeApi = watchMissingApi(vscodeShim.api, { extensionId: extId });

  function resolveModulePath(request, fromDir) {
    if (request.startsWith("./") || request.startsWith("../") || pathMod.isAbsolute(request)) {
      const target = pathMod.resolve(fromDir, request);
      return resolveFileInPackage(target) || resolvePackageDir(target);
    }

    // Follow Node's nearest-first node_modules lookup from the importing file.
    const searchRoots = [];
    for (let ancestor = fromDir; ancestor; ) {
      searchRoots.push(`${ancestor}/node_modules`);
      const parent = pathMod.dirname(ancestor);
      if (!parent || parent === ancestor || parent === ".") break;
      ancestor = parent;
    }
    searchRoots.push(
      `${extRoot}/node_modules`,
      `${workspaceRoot}/ide/.ide/node_modules`,
      `${workspaceRoot}/node_modules`,
      `${workspaceRoot}/ide/.ide/mochi_modules`
    );

    const parts = request.split("/");
    const packagePartCount = request.startsWith("@") ? 2 : 1;
    const packageName = parts.slice(0, packagePartCount).join("/");
    const subpath = parts.slice(packagePartCount).join("/");
    for (const root of searchRoots) {
      const candidate = `${root}/${packageName}`;
      const packageSubpath = subpath ? `./${subpath}` : "";
      const resolved = resolvePackageDir(candidate, packageSubpath) ||
        (!packageHasExports(candidate) && resolveFileInPackage(`${candidate}${subpath ? `/${subpath}` : ""}`));
      if (resolved) return resolved;
    }
    return null;
  }

  function loadCjsModule(filePath) {
    const cleanPath = pathMod.normalize(filePath);
    if (moduleCache.has(cleanPath)) {
      return moduleCache.get(cleanPath).exports;
    }

    const raw = readText(cleanPath);
    if (raw === null) {
      throw new Error(`Cannot read module: ${cleanPath}`);
    }
    const cleanSource = raw.replace(/^\uFEFF/, "").replace(/^#![^\n]*\n/, "");

    if (cleanPath.endsWith(".json")) {
      const parsed = JSON.parse(cleanSource);
      moduleCache.set(cleanPath, { exports: parsed });
      return parsed;
    }

    const mod = { exports: {} };
    moduleCache.set(cleanPath, mod);
    const modDir = pathMod.dirname(cleanPath);

    /* A require scoped to an arbitrary directory — needed both for this module and for
     * `module.createRequire(fileUrl)`, which extensions use to resolve a package from a
     * *different* folder than the module doing the call (prettier resolves "prettier"
     * relative to the user's configured module path). */
    const makeRequireFrom = (fromDir) => {
      const scoped = (specifier) => {
        if (specifier === "vscode") {
          resolvedModules.push("vscode -> mochi_modules/vscode");
          return vscodeApi;
        }
        const builtin = nodeCompat.resolve(specifier);
        if (builtin) {
          resolvedModules.push(`${specifier} -> mochi_modules/node-compat`);
          return builtin;
        }
        const targetPath = resolveModulePath(specifier, fromDir);
        if (!targetPath) {
          noteGap("node-module", specifier, { extension: extId, from: fromDir });
          throw new Error(`Module '${specifier}' not found (checked node_modules & mochi_modules)`);
        }
        resolvedModules.push(`${specifier} -> ${targetPath}`);
        return loadCjsModule(targetPath);
      };
      scoped.resolve = (specifier) => {
        if (specifier === "vscode") return "mochi_modules/vscode";
        if (nodeCompat.resolve(specifier)) return specifier;
        const targetPath = resolveModulePath(specifier, fromDir);
        if (!targetPath) throw new Error(`Cannot resolve '${specifier}'`);
        return targetPath;
      };
      scoped.cache = Object.create(null);
      scoped.main = undefined;
      return scoped;
    };

    const localRequire = makeRequireFrom(modDir);

    /* `module.createRequire(...)` from a file URL: resolve inside that file's folder. */
    nodeCompat.setCreateRequireFactory?.((fromUrl) => {
      let dir = modDir;
      const text = String(fromUrl || "");
      if (text.startsWith("file:")) {
        try {
          dir = pathMod.dirname(nodeCompat.resolve("url").fileURLToPath(text));
        } catch {
          dir = modDir;
        }
      } else if (text) {
        dir = pathMod.dirname(text);
      }
      return makeRequireFrom(dir);
    });

    mod.require = localRequire;
    mod.filename = cleanPath;
    mod.dirname = modDir;
    mod.createRequire = () => localRequire;
    mod.createRequireFromPath = () => localRequire;

    const hostGlobal = Object.assign(Object.create(globalThis), {
      process: nodeCompat.processObj,
      Buffer: nodeCompat.Buffer,
      setImmediate: nodeCompat.setImmediate,
      clearImmediate: nodeCompat.clearImmediate,
      /* The runtime has no URL globals; extensions use `new URL(...)` freely. */
      URL: nodeCompat.resolve("url").URL,
      URLSearchParams: nodeCompat.resolve("url").URLSearchParams
    });

    /* ESM bundles: rewrite the static import/export headers into require() calls. */
    let sourceToRun = cleanSource;
    let transformedFromEsm = false;
    if (/\.(mjs|cjs|js)$/.test(cleanPath) && isEsModuleSource(cleanSource)) {
      sourceToRun = transpileEsModule(cleanSource, `file:///${cleanPath.replace(/^\/+/, "")}`);
      transformedFromEsm = true;
      resolvedModules.push(`${cleanPath} -> esm-transformed`);
    } else if (/\bimport\s*\(/.test(cleanSource)) {
      /* A CommonJS file can still contain a dynamic import(). prettier's index.cjs does
       * exactly that: `var prettierPromise = import("./index.mjs")`. Left to the runtime,
       * that specifier is resolved against the server's cwd (not the module's folder), and
       * activation died with "could not load module filename '.../ide/index.mjs'". Route it
       * through the same helper the ESM transform uses. */
      sourceToRun = cleanSource.replace(/\bimport\s*\(/g, "__esmDynamicImport(");
      resolvedModules.push(`${cleanPath} -> dynamic-import-routed`);
    }

    /* Parameter list depends on the source kind. A real ES module has no CommonJS bindings
     * at all, and Node-style bundles declare their own (`prettier/index.mjs` starts with
     * `const require = createRequire(import.meta.url)` and its own `__filename`). Passing
     * those as wrapper parameters therefore collides ("Identifier '...' has already been
     * declared"). Rewritten imports go through __esmRequire, so only the helpers and the
     * globals the runtime lacks need to be injected. */
    const alwaysParams = {
      module: mod,
      exports: mod.exports,
      process: nodeCompat.processObj,
      Buffer: nodeCompat.Buffer,
      global: hostGlobal,
      setImmediate: nodeCompat.setImmediate,
      clearImmediate: nodeCompat.clearImmediate,
      /* Node's `import * as ns` gives an object whose named exports sit on it directly and
       * which still answers `default`. Wrapping keeps both access styles working. A
       * builtin can itself be a function (the stream shim is the Stream constructor with
       * Readable/Writable/PassThrough as static properties); spreading only objects dropped
       * those, and `class X extends PassThrough` died with "parent class must be
       * constructor" in timonwong.shellcheck. */
      __esmNamespace: (ns) => {
        if (ns && (typeof ns === "object" || typeof ns === "function")) {
          const out = Object.assign(Object.create(null), ns);
          if (typeof ns === "function" && !("default" in out)) out.default = ns;
          return out;
        }
        return { default: ns };
      },
      __esmDefault: (ns) => (ns && ns.__esModule && "default" in ns ? ns.default : ns && "default" in ns ? ns.default : ns),
      __esmImportDefault: (ns) => ns,
      /* Dynamic import. Two things the runtime's own import() cannot do, and both show up
       * in real extensions: resolve bare package names ("prettier", "vscode") and resolve
       * file: URLs / relative paths against the *importing module* instead of the server's
       * cwd. prettier does `await import(pathToFileURL(entry).href)`, resolved from a
       * createRequire chain; letting the runtime handle it produced
       * "could not load module filename 'E:/mochiide/ide/index.mjs'" because "index.mjs"
       * was looked up next to the server. Routing every specifier through the host loader
       * keeps resolution (and the ESM->CJS transform for .mjs) in one place. */
      __esmDynamicImport: async (specifier) => {
        const spec = String(specifier || "");
        let target = null;
        if (/^file:/i.test(spec)) {
          target = decodeURIComponent(spec.replace(/^file:\/\/\/?/i, "")).replace(/^\/+/, "");
          if (/^[A-Za-z]:/.test(target) === false && pathMod.isAbsolute(`/${target}`)) {
            target = `/${target}`;
          }
        } else if (/^\.{0,2}\//.test(spec)) {
          target = pathMod.resolve(modDir, spec);
        }

        if (target) {
          const loaded = localRequire(target);
          if (loaded && typeof loaded === "object") {
            return { ...loaded, default: loaded.default ?? loaded };
          }
          return { default: loaded };
        }
        const loaded = localRequire(spec);
        return loaded && typeof loaded === "object" ? { ...loaded, default: loaded.default ?? loaded } : { default: loaded };
      },
      __esmRequire: localRequire
    };

    const params = { ...alwaysParams };
    if (!transformedFromEsm) {
      params.require = localRequire;
      params.__filename = cleanPath;
      params.__dirname = modDir;
    } else {
      /* An ESM file may still use __filename/__dirname (Node allows neither, but bundles do
       * emit them). Inject them only when the source does not declare its own. */
      if (!/(^|\n)\s*(?:const|let|var)\s+__filename\b/.test(sourceToRun)) params.__filename = cleanPath;
      if (!/(^|\n)\s*(?:const|let|var)\s+__dirname\b/.test(sourceToRun)) params.__dirname = modDir;
    }

    const fn = new Function(...Object.keys(params), sourceToRun);
    fn(...Object.values(params));
    return mod.exports;
  }

  const startedAt = Date.now();
  let extExports;
  let stillActivating = false;
  try {
    extExports = loadCjsModule(entryFile);
    if (typeof extExports?.activate === "function") {
      // VS Code does not hold the workbench while an extension activates. activate() may wait for
      // an outside program (a language server that is not installed ...): after ACTIVATE_WAIT_MS
      // the extension counts as active and the rest of activate() goes on in the background.
      const pending = Promise.resolve(extExports.activate(vscodeShim.context));
      let timer = null;
      const waited = await Promise.race([
        pending.then(() => "done"),
        new Promise((resolve) => { timer = os.setTimeout(() => resolve("timeout"), ACTIVATE_WAIT_MS); })
      ]);
      if (timer !== null) os.clearTimeout(timer);
      if (waited === "timeout") {
        stillActivating = true;
        pending.then(
          () => {
            const entry = activeHosts.get(extId);
            if (entry) entry.state.stillActivating = false;
            logParam("ext.activate.late", { id: extId, ms: Date.now() - startedAt });
          },
          (err) => {
            const entry = activeHosts.get(extId);
            if (entry) { entry.state.stillActivating = false; entry.state.lateError = String(err && err.message || err); }
            logParam("ext.activate.lateFAIL", { id: extId, ms: Date.now() - startedAt, error: err });
          }
        );
      }
    }
  } catch (err) {
    logParam("ext.activate.FAIL", {
      id: extId,
      entry: entryFile,
      ms: Date.now() - startedAt,
      error: err,
      modules: [...new Set(resolvedModules)].join(", ")
    });
    throw err;
  }
  const durationMs = Date.now() - startedAt;

  const telemetry = vscodeShim.getTelemetry();
  const hostState = {
    id: extId,
    declarativeOnly: false,
    activatedAt: new Date().toISOString(),
    durationMs,
    stillActivating,
    resolvedModules: [...new Set(resolvedModules)].slice(0, 24),
    commands: telemetry.commands,
    notifications: telemetry.notifications,
    logs: telemetry.logs
  };

  activeHosts.set(extId, { state: hostState, shim: vscodeShim, extExports });
  logParam("ext.activate", {
    id: extId,
    ms: durationMs,
    commands: (telemetry.commands || []).length,
    modules: hostState.resolvedModules.join(", ")
  });
  return hostState;
}

export async function executeExtensionCommand(extId, commandId, args = []) {
  const entry = activeHosts.get(extId);
  if (!entry || !entry.shim) {
    throw new Error(`Extension '${extId}' is not active in Extension Host.`);
  }
  const t0 = Date.now();
  let result;
  try {
    result = await entry.shim.invokeCommand(commandId, ...args);
  } catch (err) {
    logParam("ext.command.FAIL", { id: extId, command: commandId, ms: Date.now() - t0, error: err });
    throw err;
  }
  logParam("ext.command", { id: extId, command: commandId, ms: Date.now() - t0 });
  const telemetry = entry.shim.getTelemetry();
  entry.state.notifications = telemetry.notifications;
  entry.state.logs = telemetry.logs;
  return { result, state: entry.state };
}

export function deactivateExtension(extId) {
  const entry = activeHosts.get(extId);
  if (!entry) return false;
  try {
    entry.extExports?.deactivate?.();
  } catch {
    /* ignore deactivate errors */
  }
  activeHosts.delete(extId);
  return true;
}

export function getActiveExtensionHostState(extId) {
  return activeHosts.get(extId)?.state || null;
}
