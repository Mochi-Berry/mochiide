// node:assert
import { inspect, isDeepStrictEqual, deepEqual as utilDeepEqual } from "./util.js";

export class AssertionError extends Error {
    constructor(options = {}) {
        const { message, actual, expected, operator, stackStartFn } = options;
        super(message !== undefined ? String(message)
            : `${inspect(actual)} ${operator === "fail" ? "" : operator} ${inspect(expected)}`.trim());
        this.name = "AssertionError";
        this.code = "ERR_ASSERTION";
        this.actual = actual; this.expected = expected; this.operator = operator;
        this.generatedMessage = message === undefined;
        void stackStartFn;
    }
}

function fail_(actual, expected, message, operator, defaultMsg) {
    if (message instanceof Error) throw message;
    throw new AssertionError({ actual, expected, operator, message: message !== undefined ? message : defaultMsg });
}

function ok(value, message) {
    if (!value) fail_(value, true, message, "==", message === undefined && arguments.length === 0 ? "No value argument passed to `assert.ok()`" : `The expression evaluated to a falsy value:\n\n  assert(${inspect(value)})\n`);
}
const looseDeep = (a, b) => utilDeepEqual(a, b, false, new Map());

function matchesError(err, expected, message) {
    if (expected === undefined) return;
    if (typeof expected === "function") {
        if (expected.prototype !== undefined && err instanceof expected) return;
        if (Error.isPrototypeOf(expected) || expected === Error) fail_(err, expected, message, "throws", `The error is expected to be an instance of "${expected.name}". Received "${err && err.constructor && err.constructor.name}"`);
        if (expected.call({}, err) === true) return;
        fail_(err, expected, message, "throws", "The validation function is expected to return \"true\". Received false");
    }
    if (expected instanceof RegExp) { if (expected.test(String(err))) return; fail_(err, expected, message, "throws", `The input did not match the regular expression ${expected}. Input:\n\n${inspect(String(err))}\n`); }
    if (typeof expected === "object" && expected !== null) {
        for (const k of Object.keys(expected)) {
            const e = expected[k], a = err && err[k];
            if (e instanceof RegExp && typeof a === "string" ? !e.test(a) : !isDeepStrictEqual(a, e)) fail_(err, expected, message, "throws", `Expected values to be strictly deep-equal:\n+ actual - expected\n\n  ${k}: ${inspect(a)} !== ${inspect(e)}`);
        }
    }
}

function getThrown(fn) {
    try { fn(); } catch (e) { return { threw: true, e }; }
    return { threw: false };
}

const assert = function assert(value, message) { ok.apply(null, arguments); };
Object.assign(assert, {
    AssertionError, ok,
    fail(message = "Failed") { if (message instanceof Error) throw message; throw new AssertionError({ message, operator: "fail" }); },
    equal(a, b, m) { if (!(a == b || (a !== a && b !== b))) fail_(a, b, m, "==", `${inspect(a)} == ${inspect(b)}`); },
    notEqual(a, b, m) { if (a == b || (a !== a && b !== b)) fail_(a, b, m, "!=", `${inspect(a)} != ${inspect(b)}`); },
    strictEqual(a, b, m) { if (!Object.is(a, b)) fail_(a, b, m, "strictEqual", `Expected values to be strictly equal:\n\n${inspect(a)} !== ${inspect(b)}\n`); },
    notStrictEqual(a, b, m) { if (Object.is(a, b)) fail_(a, b, m, "notStrictEqual", `Expected "actual" to be strictly unequal to: ${inspect(b)}`); },
    deepEqual(a, b, m) { if (!looseDeep(a, b)) fail_(a, b, m, "deepEqual", `Expected values to be loosely deep-equal:\n\n${inspect(a)}\n\nshould loosely deep-equal\n\n${inspect(b)}`); },
    notDeepEqual(a, b, m) { if (looseDeep(a, b)) fail_(a, b, m, "notDeepEqual", `"actual" deepEqual "expected"`); },
    deepStrictEqual(a, b, m) { if (!isDeepStrictEqual(a, b)) fail_(a, b, m, "deepStrictEqual", `Expected values to be strictly deep-equal:\n+ actual - expected\n\n+ ${inspect(a)}\n- ${inspect(b)}`); },
    notDeepStrictEqual(a, b, m) { if (isDeepStrictEqual(a, b)) fail_(a, b, m, "notDeepStrictEqual", `Expected "actual" not to be strictly deep-equal to: ${inspect(b)}`); },
    partialDeepStrictEqual(a, b, m) {
        const sub = (x, y) => (y !== null && typeof y === "object" ? x !== null && typeof x === "object" && Object.keys(y).every((k) => sub(x[k], y[k])) : Object.is(x, y));
        if (!sub(a, b)) fail_(a, b, m, "partialDeepStrictEqual", "Expected values to be partially and strictly deep-equal");
    },
    throws(fn, expected, message) {
        if (typeof expected === "string") { message = expected; expected = undefined; }
        const r = getThrown(fn);
        if (!r.threw) fail_(undefined, expected, message, "throws", "Missing expected exception" + (expected && expected.name ? ` (${expected.name}).` : "."));
        matchesError(r.e, expected, message);
    },
    doesNotThrow(fn, expected, message) {
        if (typeof expected === "string") message = expected;
        const r = getThrown(fn);
        if (r.threw) fail_(r.e, expected, message, "doesNotThrow", `Got unwanted exception.\nActual message: "${r.e && r.e.message}"`);
    },
    async rejects(p, expected, message) {
        if (typeof expected === "string") { message = expected; expected = undefined; }
        try { await (typeof p === "function" ? p() : p); }
        catch (e) { matchesError(e, expected, message); return; }
        fail_(undefined, expected, message, "rejects", "Missing expected rejection.");
    },
    async doesNotReject(p, expected, message) {
        try { await (typeof p === "function" ? p() : p); }
        catch (e) { fail_(e, expected, message, "doesNotReject", `Got unwanted rejection.\nActual message: "${e && e.message}"`); }
    },
    ifError(v) { if (v !== null && v !== undefined) { if (v instanceof Error) throw v; throw new AssertionError({ message: `ifError got unwanted exception: ${inspect(v)}`, actual: v, operator: "ifError" }); } },
    match(s, re, m) { if (!re.test(s)) fail_(s, re, m, "match", `The input did not match the regular expression ${re}. Input:\n\n${inspect(s)}\n`); },
    doesNotMatch(s, re, m) { if (re.test(s)) fail_(s, re, m, "doesNotMatch", `The input was expected to not match the regular expression ${re}. Input:\n\n${inspect(s)}\n`); },
    CallTracker: class CallTracker { calls(fn = () => {}) { return fn; } verify() {} report() { return []; } reset() {} },
});
const strict = function strict(value, message) { ok.apply(null, arguments); };
Object.assign(strict, assert, {
    equal: assert.strictEqual, notEqual: assert.notStrictEqual, deepEqual: assert.deepStrictEqual, notDeepEqual: assert.notDeepStrictEqual,
});
strict.strict = strict;
assert.strict = strict;

export const { fail, equal, notEqual, strictEqual, notStrictEqual, deepEqual, notDeepEqual, deepStrictEqual, notDeepStrictEqual,
    partialDeepStrictEqual, throws, doesNotThrow, rejects, doesNotReject, ifError, match, doesNotMatch, CallTracker } = assert;
export { ok, strict };
export default assert;
