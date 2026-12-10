// V8 behaviours Node code relies on that mbjs does differently. Imported first by _globals.js.

// `err.stack = anything`: V8 keeps stack as an own writable data property; mbjs's accessor
// throws for non-strings. Store non-strings as an own property instead.
{
    const d = Object.getOwnPropertyDescriptor(Error.prototype, "stack");
    if (d && typeof d.set === "function") {
        const { get, set } = d;
        Object.defineProperty(Error.prototype, "stack", {
            get,
            set(v) {
                if (typeof v === "string") { try { set.call(this, v); return; } catch (_) { /* fall through */ } }
                Object.defineProperty(this, "stack", { value: v, writable: true, configurable: true, enumerable: false });
            },
            configurable: true,
            enumerable: false,
        });
    }
}

// Engines without patch 0003: the boot prelude's RegExp legacy shim wraps test/@@replace/@@match/
// @@split and runs exec a second time, which advances lastIndex of /g and /y regexes (lexers built on
// `re.lastIndex = pos; re.test(src)` — PostCSS, acorn-style tokenizers — then skip tokens).
// The native methods already call this.exec (whose wrapper records RegExp.$1...), so restore spec
// results here.
{
    const P = RegExp.prototype;
    const wrapped = (f) => typeof f === "function" && /origExec\.call\(this/.test(Function.prototype.toString.call(f));
    if (wrapped(P.test)) {
        Object.defineProperty(P, "test", {
            value: { test(S) { return this.exec(String(S)) !== null; } }.test,
            writable: true, configurable: true, enumerable: false,
        });
    }
    for (const sym of [Symbol.replace, Symbol.match]) {
        const f = P[sym];
        if (!wrapped(f)) continue;
        Object.defineProperty(P, sym, {
            value: function (str, ...rest) {
                const sticky = this.sticky, global = this.global, li = this.lastIndex;
                const r = f.call(this, str, ...rest);
                if (global) this.lastIndex = 0;
                else if (sticky) { this.lastIndex = li; RegExp.prototype.exec.call(this, String(str)); }
                return r;
            },
            writable: true, configurable: true, enumerable: false,
        });
    }
    {
        const f = P[Symbol.split];
        if (wrapped(f)) {
            Object.defineProperty(P, Symbol.split, {
                value: function (str, limit) { const li = this.lastIndex; const r = f.call(this, str, limit); this.lastIndex = li; return r; },
                writable: true, configurable: true, enumerable: false,
            });
        }
    }
}

// Error.captureStackTrace(target[, constructorOpt]) and Error.stackTraceLimit
if (typeof Error.captureStackTrace !== "function") {
    Object.defineProperty(Error, "captureStackTrace", {
        value: function captureStackTrace(target, ctor) {
            if (target === null || (typeof target !== "object" && typeof target !== "function")) {
                throw new TypeError("Invalid argument");
            }
            let stack = String(new Error().stack || "");
            let lines = stack.split("\n");
            // drop this frame, and frames above `ctor` when given
            lines = lines.filter((l) => l.trim() !== "");
            if (lines.length && /captureStackTrace/.test(lines[0])) lines.shift();
            if (typeof ctor === "function" && ctor.name) {
                const i = lines.findIndex((l) => new RegExp(`\\b${ctor.name.replace(/[$]/g, "\\$")}\\b`).test(l));
                if (i >= 0) lines = lines.slice(i + 1);
            }
            const limit = typeof Error.stackTraceLimit === "number" ? Error.stackTraceLimit : 10;
            lines = lines.slice(0, Math.max(0, limit));
            let head;
            try { head = Object.prototype.toString.call(target) === "[object Error]" || target instanceof Error ? `${target.name || "Error"}${target.message ? ": " + target.message : ""}` : String(target); } catch (_) { head = "Error"; }
            const value = [head, ...lines].join("\n");
            Object.defineProperty(target, "stack", { value, writable: true, configurable: true, enumerable: false });
        },
        writable: true, configurable: true, enumerable: false,
    });
}
if (typeof Error.stackTraceLimit !== "number") Error.stackTraceLimit = 10;
