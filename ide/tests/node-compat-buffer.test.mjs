import assert from "node:assert/strict";
import { createBufferModule } from "../src/ext_host/mochi_modules/node-compat/buffer.js";

const { Buffer, SlowBuffer } = createBufferModule();

assert.equal(typeof Buffer, "function");
assert.doesNotThrow(() => Object.create(Buffer.prototype));
assert.equal(Buffer(2).length, 2);
assert.equal(new Buffer(3).length, 3);
assert.equal(Buffer.isBuffer(Buffer.from("C3")), true);
assert.equal(Buffer.from("C3").toString(), "C3");
assert.equal(Buffer.from("4869", "hex").toString(), "Hi");
assert.equal(Buffer.from("SGk=", "base64").toString(), "Hi");
assert.equal(Buffer.from("C3").toString("hex"), "4333");

const source = Uint8Array.of(1, 2, 3);
const copy = Buffer.from(source);
copy[0] = 9;
assert.equal(source[0], 1);
assert.equal(Buffer.concat([Buffer.from("A"), Buffer.from("B")]).toString(), "AB");
assert.equal(Buffer.alloc(4, 0x2a).toString("hex"), "2a2a2a2a");
assert.equal(Buffer.byteLength("λ"), new TextEncoder().encode("λ").length);
assert.equal(SlowBuffer(2).length, 2);
assert.throws(() => Buffer.alloc(-1), RangeError);
assert.throws(() => Buffer.alloc("2"), TypeError);

console.log("Node compatibility Buffer tests passed.");
