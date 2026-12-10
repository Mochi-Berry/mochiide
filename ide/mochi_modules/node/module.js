// node:module for MochiBerry — a synchronous CommonJS loader (require, createRequire, Module).
//   .js/.cjs  wrapped in Node's function wrapper and evaluated
//   .json     parsed
//   .node     Node-API addons through mochi_modules/napi (globalThis.__mochiNapi)
//   builtins  globalThis.__mochiBuiltin(id) (the node layer's modules, mutable default exports)
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import path from "./path.js";
import { fileURLToPath, pathToFileURL, URL } from "./url.js";
import { codeError } from "./_internal/errors.js";

const IS_WIN = os.platform === "win32";

export const builtinModules = [
    "_http_agent", "_http_client", "_http_common", "_http_incoming", "_http_outgoing", "_http_server", "_stream_duplex",
    "_stream_passthrough", "_stream_readable", "_stream_transform", "_stream_wrap", "_stream_writable", "_tls_common",
    "_tls_wrap", "assert", "assert/strict", "async_hooks", "buffer", "child_process", "cluster", "console", "constants",
    "crypto", "dgram", "diagnostics_channel", "dns", "dns/promises", "domain", "events", "fs", "fs/promises", "http",
    "http2", "https", "inspector", "inspector/promises", "module", "napi", "net", "node-api", "os", "path", "path/posix", "path/win32",
    "perf_hooks", "process", "punycode", "querystring", "readline", "readline/promises", "repl", "stream",
    "stream/consumers", "stream/promises", "stream/web", "string_decoder", "sys", "timers", "timers/promises", "tls",
    "trace_events", "tty", "url", "util", "util/types", "v8", "vm", "wasi", "worker_threads", "zlib",
];
const BUILTIN_SET = new Set(builtinModules);
const SCHEME_ONLY = new Set(["node:sea", "node:sqlite", "node:test", "node:test/reporters"]);

export function isBuiltin(id) {
    const s = String(id);
    if (SCHEME_ONLY.has(s)) return true;
    return BUILTIN_SET.has(s.startsWith("node:") ? s.slice(5) : s);
}

function loadBuiltin(id) {
    const name = id.startsWith("node:") ? id.slice(5) : id;
    const get = globalThis.__mochiBuiltin;
    const m = get ? get(name) : undefined;
    if (m === undefined) throw codeError(Error, "ERR_UNKNOWN_BUILTIN_MODULE", `No such built-in module: ${id}`);
    return m;
}

// ---------------- file system helpers ----------------
const norm = (p) => (IS_WIN ? p.replace(/\\/g, "/") : p);
function statKind(p) {
    const [st, err] = os.stat(norm(p));
    if (err) return 0;
    const t = st.mode & 0o170000;
    return t === 0o100000 ? 1 : t === 0o040000 ? 2 : 0;
}
const isFile = (p) => statKind(p) === 1;
const isDir = (p) => statKind(p) === 2;
function realpath(p) {
    const [r, err] = os.realpath(norm(p));
    if (err) return p;
    return IS_WIN ? r.replace(/\//g, "\\") : r;
}
function readText(p) {
    const s = std.loadFile(norm(p));
    if (s === null || s === undefined) { const e = new Error(`ENOENT: no such file or directory, open '${p}'`); e.code = "ENOENT"; throw e; }
    return s;
}

const pkgCache = new Map();
function readPackage(dir) {
    const file = path.join(dir, "package.json");
    if (pkgCache.has(file)) return pkgCache.get(file);
    let pkg = null;
    if (isFile(file)) {
        try { pkg = JSON.parse(readText(file)); } catch (e) { e.message = `Error parsing ${file}: ${e.message}`; e.path = file; throw e; }
    }
    pkgCache.set(file, pkg);
    return pkg;
}
function packageScope(start) {
    let dir = start;
    for (;;) {
        if (path.basename(dir) === "node_modules") return null;
        const pkg = readPackage(dir);
        if (pkg) return { dir, pkg };
        const parent = path.dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

// ---------------- resolution ----------------
const REQUIRE_CONDITIONS = ["mbjs", "node", "require", "default"];

function resolveTarget(target, pkgDir, star, conditions) {
    if (typeof target === "string") {
        if (!target.startsWith("./")) return target.startsWith("../") || target.startsWith("/") ? null : (target ? { bare: target.replace(/\*/g, star ?? "*") } : null);
        const t = star !== undefined ? target.replace(/\*/g, star) : target;
        return path.join(pkgDir, t);
    }
    if (Array.isArray(target)) {
        for (const t of target) { const r = resolveTarget(t, pkgDir, star, conditions); if (r) return r; }
        return null;
    }
    if (target && typeof target === "object") {
        for (const k of Object.keys(target)) {
            if (conditions.includes(k)) {
                const r = resolveTarget(target[k], pkgDir, star, conditions);
                if (r !== null && r !== undefined) return r;
            }
        }
        return null;
    }
    return null;
}

function lookupMap(map, key, pkgDir, conditions) {
    if (Object.prototype.hasOwnProperty.call(map, key) && !key.includes("*")) return resolveTarget(map[key], pkgDir, undefined, conditions);
    let best = null, bestStar, bestLen = -1;
    for (const k of Object.keys(map)) {
        const i = k.indexOf("*");
        if (i < 0) {
            if (k.endsWith("/") && key.startsWith(k) && k.length > bestLen) { best = k; bestStar = key.slice(k.length); bestLen = k.length; }
            continue;
        }
        const pre = k.slice(0, i), suf = k.slice(i + 1);
        if (key.length >= k.length - 1 && key.startsWith(pre) && key.endsWith(suf) && pre.length > bestLen) {
            best = k; bestStar = key.slice(pre.length, key.length - suf.length); bestLen = pre.length;
        }
    }
    if (best === null) return null;
    if (!best.includes("*")) {
        const base = resolveTarget(map[best], pkgDir, undefined, conditions);
        return typeof base === "string" ? path.join(base, bestStar) : null;
    }
    return resolveTarget(map[best], pkgDir, bestStar, conditions);
}

function resolveExports(pkgDir, pkg, sub, conditions) {
    let exp = pkg.exports;
    const key = sub ? "./" + sub : ".";
    const isMap = exp && typeof exp === "object" && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith("."));
    if (!isMap) {
        if (key !== ".") return undefined;
        exp = { ".": exp };
    }
    const r = lookupMap(exp, key, pkgDir, conditions);
    if (r === null || r === undefined) {
        const e = new Error(sub ? `Package subpath '${key}' is not defined by "exports" in ${path.join(pkgDir, "package.json")}` : `No "exports" main defined in ${path.join(pkgDir, "package.json")}`);
        e.code = "ERR_PACKAGE_PATH_NOT_EXPORTED";
        throw e;
    }
    return r;
}

function tryExtensions(base, exts) {
    for (const ext of exts) if (isFile(base + ext)) return base + ext;
    return null;
}

function tryPackageDir(dir, exts) {
    const pkg = readPackage(dir);
    if (pkg && typeof pkg.main === "string" && pkg.main) {
        const m = path.resolve(dir, pkg.main);
        const f = (isFile(m) && m) || tryExtensions(m, exts) || (isDir(m) && tryExtensions(path.join(m, "index"), exts));
        if (f) return f;
    }
    return tryExtensions(path.join(dir, "index"), exts);
}

function resolveAsFile(p, exts) {
    if (isFile(p)) return p;
    const f = tryExtensions(p, exts);
    if (f) return f;
    if (isDir(p)) return tryPackageDir(p, exts);
    return null;
}

export function _nodeModulePaths(from) {
    from = path.resolve(from);
    const out = [];
    let dir = from;
    for (;;) {
        if (path.basename(dir) !== "node_modules") out.push(path.join(dir, "node_modules"));
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return out;
}

function splitPackage(request) {
    const parts = request.split("/");
    const n = request.startsWith("@") ? 2 : 1;
    return [parts.slice(0, n).join("/"), parts.slice(n).join("/")];
}

function resolveFilename(request, parent, isMain, options) {
    if (isBuiltin(request) && (request.startsWith("node:") || !hasLocalOverride(request))) return request;
    const exts = Object.keys(Module._extensions);
    const fromDir = parent && parent.filename ? path.dirname(parent.filename) : (parent && parent.path) || process_cwd();
    const conditions = (options && options.conditions) || REQUIRE_CONDITIONS;

    if (request.startsWith("file:")) request = fileURLToPath(request);

    // relative / absolute
    if (request === "." || request === ".." || request.startsWith("./") || request.startsWith("../") || path.isAbsolute(request) || (IS_WIN && /^\.{1,2}[\\]/.test(request))) {
        const bases = options && options.paths ? options.paths : [fromDir];
        for (const b of bases) {
            const p = path.resolve(b, request);
            const f = resolveAsFile(p, exts) || (request.endsWith("/") ? tryPackageDir(p, exts) : null);
            if (f) return realpath(f);
        }
        throw notFound(request, parent);
    }

    // package imports (#name)
    if (request.startsWith("#")) {
        const scope = packageScope(fromDir);
        if (scope && scope.pkg.imports) {
            const r = lookupMap(scope.pkg.imports, request, scope.dir, conditions);
            if (typeof r === "string") { const f = resolveAsFile(r, exts); if (f) return realpath(f); }
            if (r && r.bare) return resolveFilename(r.bare, parent, isMain, options);
        }
        const e = new Error(`Package import specifier "${request}" is not defined in package ${scope ? path.join(scope.dir, "package.json") : fromDir}`);
        e.code = "ERR_PACKAGE_IMPORT_NOT_DEFINED";
        throw e;
    }

    // bare package
    const [name, sub] = splitPackage(request);
    // self reference
    const self = packageScope(fromDir);
    if (self && self.pkg.name === name && self.pkg.exports !== undefined) {
        const r = resolveExports(self.dir, self.pkg, sub, conditions);
        if (r) { const f = resolveAsFile(r, exts); if (f) return realpath(f); }
    }
    const searchPaths = options && options.paths
        ? options.paths.flatMap((p) => _nodeModulePaths(p))
        : (parent && parent.paths) || _nodeModulePaths(fromDir);
    for (const nm of [...searchPaths, ...Module.globalPaths]) {
        const pkgDir = path.join(nm, name);
        if (!isDir(pkgDir) && !isFile(pkgDir + ".js") && !isFile(pkgDir + ".json") && !isFile(pkgDir + ".node")) continue;
        const pkg = isDir(pkgDir) ? readPackage(pkgDir) : null;
        if (pkg && pkg.exports !== undefined && pkg.exports !== null) {
            const r = resolveExports(pkgDir, pkg, sub, conditions);
            if (typeof r === "string") { const f = resolveAsFile(r, exts) || (isFile(r) ? r : null); if (f) return realpath(f); }
            if (r && r.bare) return resolveFilename(r.bare, parent, isMain, options);
            continue;
        }
        const f = resolveAsFile(sub ? path.join(pkgDir, sub) : pkgDir, exts);
        if (f) return realpath(f);
    }
    throw notFound(request, parent);
}

function hasLocalOverride() { return false; }
function process_cwd() { const [d] = os.getcwd(); return IS_WIN ? d.replace(/\//g, "\\") : d; }

function notFound(request, parent) {
    const stack = [];
    for (let m = parent; m; m = m.parent) if (m.filename) stack.push(m.filename);
    const e = new Error(`Cannot find module '${request}'${stack.length ? "\nRequire stack:\n- " + stack.join("\n- ") : ""}`);
    e.code = "MODULE_NOT_FOUND";
    e.requireStack = stack;
    return e;
}

// ---------------- Module ----------------
export function Module(id = "", parent) {
    this.id = id;
    this.path = path.dirname(id);
    this.exports = {};
    this.filename = null;
    this.loaded = false;
    this.children = [];
    this.paths = [];
    Object.defineProperty(this, "parent", { value: parent, writable: true, enumerable: false, configurable: true });
    if (parent && parent.children) parent.children.push(this);
}

Module._cache = Object.create(null);
Module._pathCache = Object.create(null);
Module.globalPaths = (() => {
    const home = std.getenv(IS_WIN ? "USERPROFILE" : "HOME");
    const out = [];
    const np = std.getenv("NODE_PATH");
    if (np) out.push(...np.split(IS_WIN ? ";" : ":").filter(Boolean));
    if (home) out.push(path.join(home, ".node_modules"), path.join(home, ".node_libraries"));
    if (!IS_WIN) out.push("/usr/lib/node", "/usr/lib/node_modules", "/usr/local/lib/node_modules");
    return out;
})();
Module.builtinModules = builtinModules;
Module.isBuiltin = isBuiltin;
Module._nodeModulePaths = _nodeModulePaths;
Module._resolveFilename = function (request, parent, isMain, options) { return resolveFilename(String(request), parent, isMain, options); };
Module.wrapper = ["(function (exports, require, module, __filename, __dirname) { ", "\n});"];
Module.wrap = (script) => Module.wrapper[0] + script + Module.wrapper[1];
Module.Module = Module;
Module.syncBuiltinESMExports = () => {};
Module.findSourceMap = () => undefined;
Module.register = () => {};
Module.enableCompileCache = () => ({ status: 3, message: "compile cache is not supported" });
Module.getCompileCacheDir = () => undefined;
Module.flushCompileCache = () => {};
Module.constants = { compileCacheStatus: { FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 } };
Module.findPackageJSON = (specifier, base) => {
    const start = base ? path.dirname(base.startsWith("file:") ? fileURLToPath(base) : base) : process_cwd();
    const s = packageScope(specifier && !String(specifier).startsWith(".") ? start : path.resolve(start, String(specifier || ".")));
    return s ? path.join(s.dir, "package.json") : undefined;
};
Module.stripTypeScriptTypes = (code) => code;
Module._initPaths = () => {};
Module._preloadModules = () => {};
Module.runMain = (main) => Module._load(main || globalThis.process.argv[1], null, true);
export class SourceMap {
    constructor(payload) { this.payload = payload; }
    findEntry() { return {}; }
    findOrigin() { return {}; }
}
Module.SourceMap = SourceMap;

Module._load = function (request, parent, isMain) {
    const filename = Module._resolveFilename(request, parent, isMain);
    if (isBuiltin(filename) && !path.isAbsolute(filename)) return loadBuiltin(filename);
    const cached = Module._cache[filename];
    if (cached !== undefined) {
        if (parent && parent.children && !parent.children.includes(cached)) parent.children.push(cached);
        return cached.exports;
    }
    const module = new Module(filename, parent);
    if (isMain) { module.id = "."; requireMain = module; }
    Module._cache[filename] = module;
    let threw = true;
    try {
        module.load(filename);
        threw = false;
    } finally {
        if (threw) {
            delete Module._cache[filename];
            if (parent && parent.children) { const i = parent.children.indexOf(module); if (i >= 0) parent.children.splice(i, 1); }
        }
    }
    return module.exports;
};

let requireMain;

Module.prototype.load = function (filename) {
    this.filename = filename;
    this.paths = _nodeModulePaths(path.dirname(filename));
    let ext = path.extname(filename);
    if (filename.endsWith(".node")) ext = ".node";
    if (!Module._extensions[ext]) ext = ".js";
    Module._extensions[ext](this, filename);
    this.loaded = true;
};

Module.prototype.require = function (id) {
    if (typeof id !== "string") throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", `The "id" argument must be of type string. Received ${typeof id}`);
    if (id === "") throw codeError(TypeError, "ERR_INVALID_ARG_VALUE", "The argument 'id' must be a non-empty string. Received ''");
    return Module._load(id, this, false);
};

function stripBOM(s) { return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s; }
function stripShebang(s) { return s.startsWith("#!") ? "//" + s.slice(2) : s; }

Module.prototype._compile = function (content, filename) {
    const wrapper = Module.wrap(stripShebang(content));
    let fn;
    try {
        fn = (0, eval)(wrapper + `\n//# sourceURL=${filename}`);
    } catch (e) {
        if (e instanceof SyntaxError) {
            if (/\b(import|export)\b/.test(content) && /^\s*(import|export)\s/m.test(content)) {
                const err = new SyntaxError(`${e.message}\n    (${filename} looks like an ES module; require() of ES modules is not supported by MochiBerry's CommonJS loader)`);
                err.code = "ERR_REQUIRE_ESM";
                throw err;
            }
            e.message = `${e.message} (in ${filename})`;
        }
        throw e;
    }
    const require = makeRequireFunction(this);
    const dirname = path.dirname(filename);
    return fn.call(this.exports, this.exports, require, this, filename, dirname);
};

function isESMFile(filename) {
    if (filename.endsWith(".mjs")) return true;
    if (filename.endsWith(".cjs")) return false;
    const scope = packageScope(path.dirname(filename));
    return !!(scope && scope.pkg.type === "module");
}

Module._extensions = Object.create(null);
Module._extensions[".js"] = function (module, filename) {
    if (isESMFile(filename)) {
        const sync = globalThis.__mochiImportSync;
        if (typeof sync === "function") {
            const ns = sync(filename);
            module.exports = ns && ns["module.exports"] !== undefined ? ns["module.exports"] : ns;
            return;
        }
        const e = new Error(`require() of ES Module ${filename} not supported.\nInstead change the require to a dynamic import() which is available in all CommonJS modules.`);
        e.code = "ERR_REQUIRE_ESM";
        throw e;
    }
    module._compile(readText(filename), filename);
};
Module._extensions[".cjs"] = function (module, filename) { module._compile(readText(filename), filename); };
Module._extensions[".mjs"] = Module._extensions[".js"];
Module._extensions[".json"] = function (module, filename) {
    const content = readText(filename);
    try { module.exports = JSON.parse(stripBOM(content)); }
    catch (e) { e.message = filename + ": " + e.message; throw e; }
};
Module._extensions[".node"] = function (module, filename) {
    const napi = globalThis.__mochiNapi;
    if (!napi) { const e = new Error(`Cannot load native addon ${filename}: MochiBerry's Node-API layer (mochi_modules/napi) is not available`); e.code = "ERR_DLOPEN_FAILED"; throw e; }
    module.exports = napi.loadAddonSync(filename);
};

function makeRequireFunction(mod) {
    const require = function require(id) { return mod.require(id); };
    require.resolve = function resolve(request, options) {
        if (isBuiltin(request) && (String(request).startsWith("node:") || BUILTIN_SET.has(String(request)))) return request;
        return Module._resolveFilename(request, mod, false, options);
    };
    require.resolve.paths = function paths(request) {
        if (isBuiltin(request)) return null;
        if (request.startsWith("./") || request.startsWith("../")) return [path.dirname(mod.filename || process_cwd())];
        return [...(mod.paths || []), ...Module.globalPaths];
    };
    Object.defineProperty(require, "main", { get: () => requireMain, enumerable: true, configurable: true });
    require.extensions = Module._extensions;
    require.cache = Module._cache;
    return require;
}

export function createRequire(filename) {
    let file = filename instanceof URL ? fileURLToPath(filename) : String(filename);
    if (file.startsWith("file:")) file = fileURLToPath(file);
    if (!path.isAbsolute(file)) {
        throw codeError(TypeError, "ERR_INVALID_ARG_VALUE", `The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received ${JSON.stringify(filename)}`);
    }
    const isDirPath = /[\\/]$/.test(file);
    const proxyPath = isDirPath ? path.join(file, "noop.js") : file;
    const m = new Module(proxyPath, null);
    m.filename = proxyPath;
    m.paths = _nodeModulePaths(path.dirname(proxyPath));
    return makeRequireFunction(m);
}
Module.createRequire = createRequire;

export const _load = Module._load;
export const _resolveFilename = Module._resolveFilename;
export const _cache = Module._cache;
export const _extensions = Module._extensions;
export const wrap = Module.wrap;
export const globalPaths = Module.globalPaths;
export const syncBuiltinESMExports = Module.syncBuiltinESMExports;
export const findSourceMap = Module.findSourceMap;
export const register = Module.register;
export const enableCompileCache = Module.enableCompileCache;
export const getCompileCacheDir = Module.getCompileCacheDir;
export const flushCompileCache = Module.flushCompileCache;
export const constants = Module.constants;
export const findPackageJSON = Module.findPackageJSON;
export const stripTypeScriptTypes = Module.stripTypeScriptTypes;
export const runMain = Module.runMain;
export { pathToFileURL as _pathToFileURL };
export default Module;
