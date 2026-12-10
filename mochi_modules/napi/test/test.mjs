// mbjs -m mochi_modules/napi/test/test.mjs <testaddon.node> [via-dynalib]
import * as std from "mbjs:std";
import * as napi from "../index.js";

const file = scriptArgs[1];
const viaDynalib = scriptArgs[2] === "dynalib";
let fails = 0;
const check = (name, ok, got) => {
    print((ok ? "ok   " : "FAIL ") + name + (ok ? "" : "  got: " + got));
    if (!ok) fails++;
};

let b;
if (viaDynalib) {
    const { dynalib } = await import("../../../vendor/sevm/node_modules/dynalib/index.js");
    b = await dynalib.napi(file);
    check("dynalib(file.node) sync after napiLayer", dynalib(file) === b, "different exports");
} else {
    b = await napi.loadAddon(file);
}

check("add", b.add(2, 40) === 42, b.add(2, 40));
check("greet", b.greet("mochi") === "hello, mochi", b.greet("mochi"));
try { b.boom(); check("throw", false, "no throw"); }
catch (e) { check("throw", e.message === "boom from native" && e.code === "E_BOOM", e); }
const c = new b.Counter(10);
check("class+wrap", c.inc() === 11 && c.inc() === 12, "");
check("instanceof", c instanceof b.Counter, "");
try { b.Counter(1); check("class needs new", false, "no throw"); } catch (e) { check("class needs new", e instanceof TypeError, e); }
check("callback", b.callMe((x) => x + 1, 20) === 41, "");
try { b.callMe(() => { throw new Error("js-err"); }, 1); check("js exception through native", false, ""); }
catch (e) { check("js exception through native", e.message === "js-err", e); }
const rev = b.reverse(new Uint8Array([1, 2, 3, 4]));
check("buffer", Array.from(rev).join() === "4,3,2,1", Array.from(rev));
check("bigint words", b.bigDouble(0x8000000000000001n) === 0x10000000000000002n, b.bigDouble(0x8000000000000001n));
check("bigint negative", b.bigDouble(-5n) === -10n, b.bigDouble(-5n));
const o = b.tag({});
check("type tag", b.isTagged(o) && !b.isTagged({}), "");
check("external", b.extRoundtrip() === 42, b.extRoundtrip());
check("property names", b.keyCount({ a: 1, b: 2, [Symbol("s")]: 3, 5: 0 }) === 3, b.keyCount({ a: 1, b: 2, 5: 0 }));
check("symbol.for", b.sym === Symbol.for("mochi.test"), String(b.sym));

const t0 = Date.now();
const results = await Promise.all([b.later(50, "a"), b.later(10, "b"), b.later(30, "c")]);
check("threadsafe fn + promise", results.join() === "a,b,c", results);
check("ran in parallel", Date.now() - t0 < 1000, Date.now() - t0);

const st = await napi.stats();
check("no live tsfns", st.tsfns === 0 && st.pendingPromises === 0, JSON.stringify(st));
print(fails ? `${fails} FAILED` : "all napi checks passed");
std.exit(fails ? 1 : 0);
