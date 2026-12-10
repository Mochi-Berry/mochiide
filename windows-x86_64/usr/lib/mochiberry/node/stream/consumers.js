import { Buffer } from "../buffer.js";
async function chunks(stream) {
    const out = [];
    for await (const c of stream) out.push(typeof c === "string" ? Buffer.from(c) : c instanceof Uint8Array ? c : Buffer.from(c));
    return out;
}
export async function buffer(stream) { return Buffer.concat(await chunks(stream)); }
export async function arrayBuffer(stream) { const b = await buffer(stream); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
export async function text(stream) { return (await buffer(stream)).toString("utf8"); }
export async function json(stream) { return JSON.parse(await text(stream)); }
export async function blob(stream) { return new globalThis.Blob(await chunks(stream)); }
export default { buffer, arrayBuffer, text, json, blob };
