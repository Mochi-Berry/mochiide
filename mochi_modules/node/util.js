// node:util for MochiBerry.
import types from "./util/types.js";
import { TextEncoder, TextDecoder } from "./buffer.js";
import { codeError } from "./_internal/errors.js";

export { types, TextEncoder, TextDecoder };

const customInspect = Symbol.for("nodejs.util.inspect.custom");
const customPromisify = Symbol.for("nodejs.util.promisify.custom");

const STYLES = {
    bold: [1, 22], italic: [3, 23], underline: [4, 24], inverse: [7, 27], white: [37, 39], grey: [90, 39], gray: [90, 39],
    black: [30, 39], blue: [34, 39], cyan: [36, 39], green: [32, 39], magenta: [35, 39], red: [31, 39], yellow: [33, 39],
    dim: [2, 22], strikethrough: [9, 29], hidden: [8, 28], reset: [0, 0],
    blackBright: [90, 39], redBright: [91, 39], greenBright: [92, 39], yellowBright: [93, 39], blueBright: [94, 39],
    magentaBright: [95, 39], cyanBright: [96, 39], whiteBright: [97, 39],
    bgBlack: [40, 49], bgRed: [41, 49], bgGreen: [42, 49], bgYellow: [43, 49], bgBlue: [44, 49], bgMagenta: [45, 49], bgCyan: [46, 49], bgWhite: [47, 49],
};
const STYLE_FOR = { special: "cyan", number: "yellow", bigint: "yellow", boolean: "yellow", undefined: "grey", null: "bold", string: "green", symbol: "green", date: "magenta", regexp: "red", module: "underline" };

function quote(s) {
    const q = !s.includes("'") ? "'" : !s.includes('"') ? '"' : !s.includes("`") ? "`" : "'";
    return q + s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(new RegExp(q, "g"), "\\" + q) + q;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

export function inspect(value, opts) {
    const ctx = {
        depth: 2, colors: false, showHidden: false, breakLength: 80, compact: 3, sorted: false,
        maxArrayLength: 100, maxStringLength: 10000, getters: false, numericSeparator: false,
        seen: [], indent: "",
    };
    if (typeof opts === "boolean") ctx.showHidden = opts;
    else if (opts) Object.assign(ctx, opts);
    if (arguments.length > 2 && arguments[2] !== undefined) ctx.depth = arguments[2];
    if (ctx.depth === null) ctx.depth = Infinity;
    ctx.stylize = ctx.colors ? (s, t) => { const st = STYLES[inspect.styles[t] || STYLE_FOR[t]]; return st ? `\x1b[${st[0]}m${s}\x1b[${st[1]}m` : s; } : (s) => s;
    return formatValue(ctx, value, 0);
}
inspect.custom = customInspect;
inspect.styles = { ...STYLE_FOR };
inspect.colors = STYLES;
inspect.defaultOptions = { depth: 2, colors: false, showHidden: false };

function formatPrimitive(ctx, v) {
    switch (typeof v) {
        case "string": {
            const s = v.length > ctx.maxStringLength ? v.slice(0, ctx.maxStringLength) + `... ${v.length - ctx.maxStringLength} more characters` : v;
            return ctx.stylize(quote(s), "string");
        }
        case "number": return ctx.stylize(Object.is(v, -0) ? "-0" : String(v), "number");
        case "bigint": return ctx.stylize(v + "n", "bigint");
        case "boolean": return ctx.stylize(String(v), "boolean");
        case "undefined": return ctx.stylize("undefined", "undefined");
        case "symbol": return ctx.stylize(v.toString(), "symbol");
    }
    return ctx.stylize("null", "null");
}

function keyString(ctx, k) {
    if (typeof k === "symbol") return `[${ctx.stylize(k.toString(), "symbol")}]`;
    return IDENT.test(k) ? k : ctx.stylize(quote(k), "string");
}

function formatValue(ctx, v, depth) {
    if (v === null || (typeof v !== "object" && typeof v !== "function")) return formatPrimitive(ctx, v);
    if (typeof v[customInspect] === "function" && v[customInspect] !== inspect) {
        const r = v[customInspect](ctx.depth - depth, { ...ctx, stylize: ctx.stylize }, inspect);
        if (r !== v) return typeof r === "string" ? r : formatValue(ctx, r, depth);
    }
    if (ctx.seen.includes(v)) return ctx.stylize("[Circular *1]", "special");

    const ctorName = (() => { try { const p = Object.getPrototypeOf(v); return p === null ? null : (p.constructor && p.constructor.name) || "Object"; } catch (_) { return "Object"; } })();

    if (typeof v === "function") {
        const name = v.name ? `: ${v.name}` : " (anonymous)";
        const kind = /^class\s/.test(Function.prototype.toString.call(v)) ? "class" : types.isAsyncFunction(v) ? "AsyncFunction" : types.isGeneratorFunction(v) ? "GeneratorFunction" : "Function";
        const base = ctx.stylize(kind === "class" ? `[class ${v.name || "(anonymous)"}]` : `[${kind}${name}]`, "special");
        const keys = Object.keys(v);
        if (keys.length === 0 || depth > ctx.depth) return base;
        return formatObjectBody(ctx, v, keys.map((k) => [k, v[k]]), base + " {", "}", depth);
    }
    if (v instanceof Error) {
        let s = v.stack ? String(v.stack) : `${v.name}: ${v.message}`;
        if (!s.startsWith(v.name) && !s.includes(v.message)) s = `${v.name}: ${v.message}\n${s}`;
        const extra = Object.keys(v).filter((k) => k !== "stack" && k !== "message");
        if (extra.length && depth <= ctx.depth) s += " " + formatObjectBody(ctx, v, extra.map((k) => [k, v[k]]), "{", "}", depth);
        if (v.cause !== undefined && depth <= ctx.depth) s += `\n${ctx.indent}  [cause]: ` + formatValue(ctx, v.cause, depth + 1);
        return s;
    }
    if (v instanceof Date) return ctx.stylize(Number.isNaN(v.getTime()) ? "Invalid Date" : v.toISOString(), "date");
    if (v instanceof RegExp) return ctx.stylize(String(v), "regexp");
    if (v instanceof Promise) return ctx.stylize("Promise { <pending> }", "special");
    if (v instanceof WeakMap || v instanceof WeakSet) return ctx.stylize(`${ctorName} { <items unknown> }`, "special");
    if (types.isBoxedPrimitive(v)) return `[${ctorName}: ${formatPrimitive(ctx, v.valueOf())}]`;
    if (types.isModuleNamespaceObject(v)) ctx.module = true;

    if (depth > ctx.depth) {
        return ctx.stylize(Array.isArray(v) ? "[Array]" : `[${ctorName || "Object"}]`, "special");
    }
    ctx.seen.push(v);
    let out;
    try {
        if (Array.isArray(v)) {
            const entries = [];
            const n = Math.min(v.length, ctx.maxArrayLength);
            let holes = 0;
            for (let i = 0; i < n; i++) {
                if (!(i in v)) { holes++; continue; }
                if (holes) { entries.push([null, ctx.stylize(`<${holes} empty item${holes > 1 ? "s" : ""}>`, "undefined"), true]); holes = 0; }
                entries.push([null, v[i]]);
            }
            if (holes) entries.push([null, ctx.stylize(`<${holes} empty item${holes > 1 ? "s" : ""}>`, "undefined"), true]);
            if (v.length > n) entries.push([null, `... ${v.length - n} more item${v.length - n > 1 ? "s" : ""}`, true]);
            for (const k of Object.keys(v)) if (!/^\d+$/.test(k)) entries.push([k, v[k]]);
            const prefix = ctorName !== "Array" && ctorName ? `${ctorName}(${v.length}) [` : "[";
            out = formatList(ctx, entries, prefix, "]", depth, true);
        } else if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
            const n = Math.min(v.length, ctx.maxArrayLength);
            const items = [];
            const isBuf = ctorName === "Buffer";
            for (let i = 0; i < n; i++) items.push([null, isBuf ? v[i].toString(16).padStart(2, "0") : v[i], isBuf]);
            if (v.length > n) items.push([null, `... ${v.length - n} more item${v.length - n > 1 ? "s" : ""}`, true]);
            if (isBuf) out = `<Buffer${items.length ? " " + items.map((x) => x[1]).join(" ") : ""}>`;
            else out = formatList(ctx, items, `${ctorName}(${v.length}) [`, "]", depth, true);
        } else if (v instanceof ArrayBuffer) {
            const u = new Uint8Array(v, 0, Math.min(v.byteLength, 50));
            out = `ArrayBuffer { [Uint8Contents]: <${Array.from(u, (b) => b.toString(16).padStart(2, "0")).join(" ")}${v.byteLength > 50 ? " ..." : ""}>, byteLength: ${v.byteLength} }`;
        } else if (v instanceof Map) {
            const entries = [];
            for (const [k, val] of v) entries.push([null, `${formatValue(ctx, k, depth + 1)} => ${formatValue(ctx, val, depth + 1)}`, true]);
            out = formatList(ctx, entries, `${ctorName}(${v.size}) {`, "}", depth, false);
        } else if (v instanceof Set) {
            const entries = [];
            for (const x of v) entries.push([null, x]);
            out = formatList(ctx, entries, `${ctorName}(${v.size}) {`, "}", depth, true);
        } else {
            const keys = ctx.showHidden ? Reflect.ownKeys(v) : [...Object.keys(v), ...Object.getOwnPropertySymbols(v).filter((s) => Object.prototype.propertyIsEnumerable.call(v, s))];
            if (ctx.sorted) keys.sort();
            const entries = keys.map((k) => {
                const d = Object.getOwnPropertyDescriptor(v, k);
                if (d && (d.get || d.set) && !ctx.getters) return [k, ctx.stylize(d.get && d.set ? "[Getter/Setter]" : d.get ? "[Getter]" : "[Setter]", "special"), true];
                let val;
                try { val = v[k]; } catch (e) { val = e; }
                return [k, val];
            });
            const isPlain = ctorName === "Object";
            const tagName = v[Symbol.toStringTag];
            let prefix = ctorName === null ? "[Object: null prototype] {" : isPlain ? "{" : `${ctorName}${tagName && tagName !== ctorName ? ` [${tagName}]` : ""} {`;
            if (types.isModuleNamespaceObject(v)) prefix = "[Module: null prototype] {";
            if (entries.length === 0) out = isPlain || ctorName === null ? (ctorName === null ? "[Object: null prototype] {}" : "{}") : `${prefix}}`;
            else out = formatObjectBody(ctx, v, entries, prefix, "}", depth);
        }
    } finally {
        ctx.seen.pop();
    }
    return out;
}

function formatObjectBody(ctx, v, entries, open, close, depth) {
    return formatList(ctx, entries, open, close, depth, false);
}

function formatList(ctx, entries, open, close, depth, arrayLike) {
    const innerIndent = ctx.indent + "  ";
    const saved = ctx.indent;
    ctx.indent = innerIndent;
    const parts = entries.map(([k, val, preformatted]) => {
        const s = preformatted ? val : formatValue(ctx, val, depth + 1);
        return k === null ? s : `${keyString(ctx, k)}: ${s}`;
    });
    ctx.indent = saved;
    if (parts.length === 0) return `${open}${close}`;
    const total = parts.reduce((n, p) => n + p.length + 2, open.length);
    const multiline = parts.some((p) => p.includes("\n"));
    if (!multiline && total + ctx.indent.length <= ctx.breakLength) return `${open} ${parts.join(", ")} ${close}`;
    if (arrayLike && !multiline && parts.length > 6 && parts.every((p) => p.length <= 16)) {
        // group short array items in columns, as Node does
        const width = Math.max(...parts.map((p) => p.length)) + 2;
        const cols = Math.max(1, Math.min(16, Math.floor((ctx.breakLength - innerIndent.length) / width)));
        const rows = [];
        for (let i = 0; i < parts.length; i += cols) rows.push(parts.slice(i, i + cols).map((p, j, a) => (j < a.length - 1 ? (p + ",").padEnd(width) : p)).join(""));
        return `${open}\n${innerIndent}${rows.join(",\n" + innerIndent)}\n${saved}${close}`;
    }
    return `${open}\n${innerIndent}${parts.join(",\n" + innerIndent)}\n${saved}${close}`;
}

export function format(...args) { return formatWithOptions({}, ...args); }

export function formatWithOptions(opts, fmt, ...args) {
    if (typeof fmt !== "string") return [fmt, ...args].map((a) => (typeof a === "string" ? a : inspect(a, { ...opts, depth: opts.depth ?? 2 }))).join(" ");
    let i = 0;
    let out = "";
    let last = 0;
    for (let p = 0; p < fmt.length - 1; p++) {
        if (fmt.charCodeAt(p) !== 37) continue;   // '%'
        const c = fmt[p + 1];
        let rep;
        if (c === "%") { out += fmt.slice(last, p) + "%"; last = p + 2; p++; continue; }
        if (i >= args.length) continue;
        const a = args[i];
        switch (c) {
            case "s": rep = typeof a === "string" ? a : typeof a === "bigint" ? a + "n" : typeof a === "symbol" ? a.toString() : (typeof a === "object" && a !== null) ? inspect(a, { ...opts, depth: 0 }) : String(a); break;
            case "d": rep = typeof a === "bigint" ? a + "n" : typeof a === "symbol" ? "NaN" : String(Number(a)); break;
            case "i": rep = typeof a === "bigint" ? a + "n" : typeof a === "symbol" ? "NaN" : String(parseInt(a)); break;
            case "f": rep = typeof a === "symbol" ? "NaN" : String(parseFloat(a)); break;
            case "j": try { rep = JSON.stringify(a); } catch (_) { rep = "[Circular]"; } break;
            case "o": rep = inspect(a, { ...opts, showHidden: true, depth: 4 }); break;
            case "O": rep = inspect(a, opts); break;
            case "c": rep = ""; break;
            default: continue;
        }
        out += fmt.slice(last, p) + rep;
        last = p + 2;
        p++;
        i++;
    }
    out += fmt.slice(last);
    for (; i < args.length; i++) out += " " + (typeof args[i] === "string" ? args[i] : inspect(args[i], opts));
    return out;
}

export function promisify(fn) {
    if (typeof fn !== "function") throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "original" argument must be of type function');
    if (fn[customPromisify]) {
        const c = fn[customPromisify];
        return Object.defineProperty(c, customPromisify, { value: c, enumerable: false, writable: false, configurable: true });
    }
    function promisified(...args) {
        return new Promise((resolve, reject) => {
            fn.call(this, ...args, (err, ...values) => {
                if (err) reject(err);
                else resolve(values.length > 1 ? values : values[0]);
            });
        });
    }
    Object.setPrototypeOf(promisified, Object.getPrototypeOf(fn));
    Object.defineProperty(promisified, customPromisify, { value: promisified, enumerable: false, configurable: true });
    return Object.defineProperties(promisified, Object.getOwnPropertyDescriptors(fn));
}
promisify.custom = customPromisify;

export function callbackify(fn) {
    return function (...args) {
        const cb = args.pop();
        fn.apply(this, args).then((v) => queueMicrotask(() => cb(null, v)), (err) => {
            if (!err) { const e = new Error("Promise was rejected with a falsy value"); e.code = "ERR_FALSY_VALUE_REJECTION"; e.reason = err; err = e; }
            queueMicrotask(() => cb(err));
        });
    };
}

const warned = new Set();
export function deprecate(fn, msg, code) {
    let done = false;
    function deprecated(...args) {
        if (!done && !(globalThis.process && globalThis.process.noDeprecation)) {
            done = true;
            if (!code || !warned.has(code)) {
                if (code) warned.add(code);
                if (globalThis.process && globalThis.process.emitWarning) globalThis.process.emitWarning(msg, "DeprecationWarning", code);
            }
        }
        return new.target ? Reflect.construct(fn, args, new.target) : fn.apply(this, args);
    }
    Object.setPrototypeOf(deprecated, fn);
    if (fn.prototype) deprecated.prototype = fn.prototype;
    return deprecated;
}

export function inherits(ctor, superCtor) {
    if (ctor === undefined || ctor === null) throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "ctor" argument must be of type function');
    if (superCtor === undefined || superCtor === null || superCtor.prototype === undefined)
        throw codeError(TypeError, "ERR_INVALID_ARG_TYPE", 'The "superCtor.prototype" property must be of type object');
    Object.defineProperty(ctor, "super_", { value: superCtor, writable: true, configurable: true });
    Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

export function isDeepStrictEqual(a, b) { return deepEqual(a, b, true, new Map()); }

export function deepEqual(a, b, strict, memo) {
    if (strict ? Object.is(a, b) : a == b) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
        return !strict && (a === null || typeof a !== "object") && (b === null || typeof b !== "object") ? a == b : false;
    }
    if (strict && Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    const ta = Object.prototype.toString.call(a);
    if (ta !== Object.prototype.toString.call(b)) return false;
    if (memo.get(a) === b) return true;
    memo.set(a, b);
    if (a instanceof Date) return a.getTime() === b.getTime();
    if (a instanceof RegExp) return String(a) === String(b);
    if (a instanceof Error && (a.message !== b.message || a.name !== b.name)) return false;
    if (ArrayBuffer.isView(a)) {
        if (a.byteLength !== b.byteLength) return false;
        const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
        return true;
    }
    if (a instanceof Map) {
        if (a.size !== b.size) return false;
        for (const [k, v] of a) if (!b.has(k) || !deepEqual(v, b.get(k), strict, memo)) return false;
        return true;
    }
    if (a instanceof Set) {
        if (a.size !== b.size) return false;
        outer: for (const v of a) {
            if (b.has(v)) continue;
            if (typeof v === "object" && v !== null) { for (const w of b) if (deepEqual(v, w, strict, memo)) continue outer; }
            return false;
        }
        return true;
    }
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k], strict, memo)) return false;
    if (strict) {
        const sa = Object.getOwnPropertySymbols(a).filter((s) => Object.prototype.propertyIsEnumerable.call(a, s));
        const sb = Object.getOwnPropertySymbols(b).filter((s) => Object.prototype.propertyIsEnumerable.call(b, s));
        if (sa.length !== sb.length) return false;
        for (const s of sa) if (!deepEqual(a[s], b[s], strict, memo)) return false;
    }
    return true;
}

const ANSI = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d\/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g;
export function stripVTControlCharacters(s) { return String(s).replace(ANSI, ""); }

export function styleText(format, text) {
    const list = Array.isArray(format) ? format : [format];
    let s = String(text);
    for (const f of list) {
        const st = STYLES[f];
        if (!st) throw codeError(TypeError, "ERR_INVALID_ARG_VALUE", `The argument 'format' must be one of: ${Object.keys(STYLES).join(", ")}. Received ${f}`);
        s = `\x1b[${st[0]}m${s}\x1b[${st[1]}m`;
    }
    return s;
}

export function debuglog(section) {
    const env = (globalThis.process && globalThis.process.env && globalThis.process.env.NODE_DEBUG) || "";
    const re = new RegExp("^(" + env.split(/[\s,]+/).filter(Boolean).map((x) => x.replace(/[|\\{}()[\]^$+?.]/g, "\\$&").replace(/\*/g, ".*")).join("|") + ")$", "i");
    const enabled = env !== "" && re.test(section);
    const fn = enabled ? (...a) => { globalThis.console.error("%s %d: %s", section.toUpperCase(), globalThis.process?.pid ?? 0, format(...a)); } : () => {};
    fn.enabled = enabled;
    return fn;
}
export const debug = debuglog;

export function getSystemErrorName(errno) { return { [-2]: "ENOENT", [-13]: "EACCES", [-17]: "EEXIST", [-22]: "EINVAL" }[errno] || `Unknown system error ${errno}`; }
export function getSystemErrorMap() { return new Map(); }
export function toUSVString(s) { return String(s).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�"); }
export function isArray(v) { return Array.isArray(v); }
export function isBoolean(v) { return typeof v === "boolean"; }
export function isNull(v) { return v === null; }
export function isNullOrUndefined(v) { return v == null; }
export function isNumber(v) { return typeof v === "number"; }
export function isString(v) { return typeof v === "string"; }
export function isSymbol(v) { return typeof v === "symbol"; }
export function isUndefined(v) { return v === undefined; }
export function isRegExp(v) { return v instanceof RegExp; }
export function isObject(v) { return v !== null && typeof v === "object"; }
export function isDate(v) { return v instanceof Date; }
export function isError(v) { return v instanceof Error; }
export function isFunction(v) { return typeof v === "function"; }
export function isPrimitive(v) { return v === null || (typeof v !== "object" && typeof v !== "function"); }
export function log(...a) { globalThis.console.log(new Date().toTimeString().slice(0, 8) + " - " + format(...a)); }
export function aborted(signal) { return new Promise((r) => signal.aborted ? r() : signal.addEventListener("abort", () => r(), { once: true })); }
export function transferableAbortSignal(s) { return s; }
export function transferableAbortController() { return new globalThis.AbortController(); }
export function getCallSite() { return []; }
export function getCallSites() { return []; }

export class MIMEType {
    constructor(input) {
        const m = /^\s*([^\/\s;]+)\/([^;\s]+)\s*(?:;(.*))?$/.exec(String(input));
        if (!m) throw codeError(TypeError, "ERR_INVALID_MIME_SYNTAX", `The MIME syntax for a type in "${input}" is invalid`);
        this.type = m[1].toLowerCase();
        this.subtype = m[2].toLowerCase();
        this.params = new Map((m[3] || "").split(";").map((p) => p.trim()).filter(Boolean).map((p) => { const i = p.indexOf("="); return [p.slice(0, i).toLowerCase(), p.slice(i + 1)]; }));
    }
    get essence() { return `${this.type}/${this.subtype}`; }
    toString() { return this.essence + [...this.params].map(([k, v]) => `;${k}=${v}`).join(""); }
}

export function parseArgs(config = {}) {
    const args = config.args ?? (globalThis.process ? globalThis.process.argv.slice(2) : []);
    const options = config.options || {};
    const values = {}, positionals = [], tokens = [];
    const byShort = {};
    for (const [name, o] of Object.entries(options)) { if (o.short) byShort[o.short] = name; if (o.default !== undefined) values[name] = o.default; }
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--") { positionals.push(...args.slice(i + 1)); break; }
        let name, inline;
        if (a.startsWith("--")) { const eq = a.indexOf("="); name = eq > 0 ? a.slice(2, eq) : a.slice(2); inline = eq > 0 ? a.slice(eq + 1) : undefined; }
        else if (a.startsWith("-") && a.length > 1) { name = byShort[a[1]] || a[1]; inline = a.length > 2 ? a.slice(2) : undefined; }
        else { positionals.push(a); continue; }
        const o = options[name] || { type: "boolean" };
        let v = true;
        if (o.type === "string") v = inline !== undefined ? inline : args[++i];
        if (o.multiple) (values[name] ||= []).push(v); else values[name] = v;
        tokens.push({ kind: "option", name, value: v });
    }
    const r = { values, positionals };
    if (config.tokens) r.tokens = tokens;
    return r;
}

export function stripTypeScriptTypes() { throw codeError(Error, "ERR_MOCHI_UNSUPPORTED", "util.stripTypeScriptTypes is not supported"); }

const util = {
    inspect, format, formatWithOptions, promisify, callbackify, deprecate, inherits, isDeepStrictEqual, types,
    TextEncoder, TextDecoder, stripVTControlCharacters, styleText, debuglog, debug, getSystemErrorName,
    getSystemErrorMap, toUSVString, isArray, isBoolean, isNull, isNullOrUndefined, isNumber, isString, isSymbol,
    isUndefined, isRegExp, isObject, isDate, isError, isFunction, isPrimitive, log, aborted, MIMEType, parseArgs,
    transferableAbortSignal, transferableAbortController, getCallSite, getCallSites, stripTypeScriptTypes,
};
export default util;
