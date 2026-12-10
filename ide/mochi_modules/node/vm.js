// node:vm — one realm: "contexts" are plain objects consulted through a with() scope.
import { unsupported } from "./_internal/errors.js";

const kContext = Symbol("vm.context");
const indirectEval = eval;
// sloppy-mode helper: global lookups go to the context object first
const withRunner = new Function("__mochi_ctx", "__mochi_code", "with (__mochi_ctx) { return eval(__mochi_code); }");

export function createContext(obj = {}) { if (obj && typeof obj === "object") Object.defineProperty(obj, kContext, { value: true, enumerable: false, configurable: true }); return obj; }
export function isContext(obj) { return !!(obj && obj[kContext]); }
export function runInThisContext(code) { return indirectEval(String(code)); }
export function runInContext(code, ctx) { return withRunner(ctx, String(code)); }
export function runInNewContext(code, ctx = {}) { return withRunner(createContext(ctx), String(code)); }

export class Script {
    constructor(code, options = {}) {
        this._code = String(code);
        this._filename = typeof options === "string" ? options : options.filename;
        // syntax check now, like node
        new Function(this._code.startsWith("#!") ? "//" + this._code.slice(2) : this._code);
    }
    runInThisContext() { return runInThisContext(this._code); }
    runInContext(ctx) { return runInContext(this._code, ctx); }
    runInNewContext(ctx) { return runInNewContext(this._code, ctx); }
    createCachedData() { return new Uint8Array(0); }
    get cachedDataRejected() { return false; }
    get sourceMapURL() { return undefined; }
}

export function compileFunction(code, params = [], options = {}) {
    const fn = new Function(...params, String(code));
    if (options.parsingContext) return function (...a) { return withRunner(options.parsingContext, `(${fn.toString()})`).apply(this, a); };
    return fn;
}
export class SourceTextModule { constructor() { throw unsupported("vm.SourceTextModule"); } }
export class SyntheticModule { constructor() { throw unsupported("vm.SyntheticModule"); } }
export function measureMemory() { return Promise.resolve({ total: { jsMemoryEstimate: 0, jsMemoryRange: [0, 0] } }); }
export const constants = { USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol("vm_dynamic_import_main_context_default"), DONT_CONTEXTIFY: Symbol("vm_context_no_contextify") };
export default { createContext, isContext, runInThisContext, runInContext, runInNewContext, Script, compileFunction, SourceTextModule, SyntheticModule, measureMemory, constants };
