/*
 * tests/web-compat.test.mjs — the Web-platform globals the mbjs runtime lacks.
 *
 * mbjs (QuickJS) has no TextEncoder, EventTarget, AbortController, TransformStream... so
 * extension bundles that evaluate `class X extends TransformStream` while loading died on
 * activation ("parent class must be constructor", hashicorp.terraform). web-compat.js is
 * plain JS, so it runs here directly.
 *
 *   node tests/web-compat.test.mjs
 */
import { createWebGlobals, installWebGlobals } from "../src/ext_host/mochi_modules/node-compat/web-compat.js";

let pass = 0;
let fail = 0;
function ok(name, cond, extra = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

const W = createWebGlobals();

console.log("\n=== TextEncoder / TextDecoder ===");
const enc = new W.TextEncoder();
const dec = new W.TextDecoder();
for (const text of ["héllo", "日本語", "😀 emoji", "a\u0000b", ""]) {
  const bytes = enc.encode(text);
  ok(`utf-8 round-trips ${JSON.stringify(text)}`, dec.decode(bytes) === text, JSON.stringify(dec.decode(bytes)));
}
ok("emoji uses 4 UTF-8 bytes", enc.encode("😀").length === 4, String(enc.encode("😀").length));
ok("ascii is 1 byte per char", enc.encode("abc").length === 3);
ok("BOM is stripped by default", dec.decode(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41])) === "A");
ok("ignoreBOM keeps the BOM", new W.TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41])) === "\uFEFFA");
ok("utf-16le decodes", new W.TextDecoder("utf-16le").decode(Uint8Array.from([0x68, 0x00, 0x69, 0x00])) === "hi");
const dest = new Uint8Array(3);
const into = enc.encodeInto("héllo", dest);
ok("encodeInto stops at the destination size", into.written === 3 && into.read === 2, JSON.stringify(into));
ok("decode accepts an ArrayBuffer", dec.decode(enc.encode("z").buffer) === "z");

console.log("\n=== EventTarget / Event ===");
const target = new W.EventTarget();
let hits = 0;
const listener = () => { hits += 1; };
target.addEventListener("ping", listener);
target.dispatchEvent(new W.Event("ping"));
target.dispatchEvent(new W.Event("ping"));
ok("listener fires per dispatch", hits === 2);
target.removeEventListener("ping", listener);
target.dispatchEvent(new W.Event("ping"));
ok("removed listener stops firing", hits === 2);
let onceHits = 0;
target.addEventListener("once", () => { onceHits += 1; }, { once: true });
target.dispatchEvent(new W.Event("once"));
target.dispatchEvent(new W.Event("once"));
ok("once fires exactly once", onceHits === 1);
let handlerHits = 0;
const withHandler = new W.EventTarget();
withHandler.onthing = () => { handlerHits += 1; };
withHandler.dispatchEvent(new W.Event("thing"));
ok("on<type> handler property fires", handlerHits === 1);
const cancellable = new W.Event("cancel", { cancelable: true });
const returns = target.dispatchEvent(cancellable);
ok("preventDefault marks the event", (cancellable.preventDefault(), cancellable.defaultPrevented === true));
ok("dispatchEvent returns false after preventDefault", (() => {
  const t = new W.EventTarget();
  t.addEventListener("x", (e) => e.preventDefault());
  return t.dispatchEvent(new W.Event("x", { cancelable: true })) === false;
})());
ok("throwing listener does not stop dispatch", (() => {
  const t = new W.EventTarget();
  let after = 0;
  t.addEventListener("e", () => { throw new Error("boom"); });
  t.addEventListener("e", () => { after += 1; });
  t.dispatchEvent(new W.Event("e"));
  return after === 1;
})());
void returns;

const message = new W.MessageEvent("message", { data: { a: 1 }, origin: "https://x" });
ok("MessageEvent is an Event carrying data/origin", message instanceof W.Event && message.data.a === 1 && message.origin === "https://x" && message.type === "message");
const progress = new W.ProgressEvent("progress", { lengthComputable: true, loaded: 2, total: 4 });
ok("ProgressEvent carries loaded/total", progress.loaded === 2 && progress.total === 4 && progress.lengthComputable === true);

console.log("\n=== AbortController / AbortSignal ===");
const ac = new W.AbortController();
ok("starts not aborted", ac.signal.aborted === false);
let abortEvents = 0;
ac.signal.addEventListener("abort", () => { abortEvents += 1; });
ac.abort("because");
ok("abort sets aborted + reason", ac.signal.aborted === true && ac.signal.reason === "because");
ok("abort dispatches one event", abortEvents === 1);
ac.abort("again");
ok("second abort is a no-op", abortEvents === 1 && ac.signal.reason === "because");
ok("aborted addEventListener is ignored", (() => {
  let called = 0;
  ac.signal.addEventListener("abort", () => { called += 1; });
  return called === 0;
})());
const staticSignal = W.AbortSignal.abort();
ok("AbortSignal.abort() is pre-aborted with a DOMException", staticSignal.aborted === true && staticSignal.reason instanceof W.DOMException && staticSignal.reason.name === "AbortError");
ok("throwIfAborted throws the reason", (() => { try { staticSignal.throwIfAborted(); return false; } catch (e) { return e === staticSignal.reason; } })());
ok("signal option removes the listener when aborted", (() => {
  const controller = new W.AbortController();
  const t = new W.EventTarget();
  let called = 0;
  t.addEventListener("z", () => { called += 1; }, { signal: controller.signal });
  controller.abort();
  t.dispatchEvent(new W.Event("z"));
  return called === 0;
})());

console.log("\n=== streams ===");
const collected = [];
const writable = new W.WritableStream({ write: (chunk) => { collected.push(chunk); } });
const writer = writable.getWriter();
await writer.write("a");
await writer.write("b");
await writer.close();
ok("writable sink receives writes and close", collected.join("") === "ab");

const transform = new W.TransformStream({
  transform(chunk, controller) { controller.enqueue(String(chunk).toUpperCase()); }
});
const trWriter = transform.writable.getWriter();
const trReader = transform.readable.getReader();
await trWriter.write("abc");
await trWriter.write("def");
await trWriter.close();
const first = await trReader.read();
const second = await trReader.read();
const end = await trReader.read();
ok("transform enqueues into readable", first.value === "ABC" && second.value === "DEF", JSON.stringify([first.value, second.value]));
ok("readable reports done after close", end.done === true);

const source = new W.ReadableStream({
  start(controller) {
    controller.enqueue(1);
    controller.enqueue(2);
    controller.close();
  }
});
const doubled = source.pipeThrough(new W.TransformStream({ transform(v, c) { c.enqueue(v * 2); } }));
const dReader = doubled.getReader();
const d1 = await dReader.read();
const d2 = await dReader.read();
const d3 = await dReader.read();
ok("pipeThrough connects source to transform", d1.value === 2 && d2.value === 4 && d3.done === true, JSON.stringify([d1.value, d2.value, d3.done]));

const passthrough = new W.DecompressionStream("gzip");
const pWriter = passthrough.writable.getWriter();
const pReader = passthrough.readable.getReader();
await pWriter.write("raw");
await pWriter.close();
ok("DecompressionStream passes data through (no compressor in runtime)", (await pReader.read()).value === "raw");

let pullCalls = 0;
const pulled = new W.ReadableStream({
  pull(controller) {
    pullCalls += 1;
    if (pullCalls <= 2) controller.enqueue(pullCalls);
    else controller.close();
  }
});
const pReader2 = pulled.getReader();
ok("reader pulls from the source when the queue is empty", (await pReader2.read()).value === 1 && (await pReader2.read()).value === 2);
ok("source close ends the stream", (await pReader2.read()).done === true);

console.log("\n=== installWebGlobals ===");
const installed = installWebGlobals();
ok("fills the missing globals", typeof globalThis.TextEncoder === "function" || typeof installed.TextEncoder === "function");
ok("returns the class table", typeof installed.TransformStream === "function" && typeof installed.EventTarget === "function");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
