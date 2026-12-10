// node:https — no TLS backend in the Node layer: servers/requests fail with ERR_MOCHI_UNSUPPORTED.
import * as http from "./http.js";
import { unsupported } from "./_internal/errors.js";

export class Agent extends http.Agent { constructor(o) { super(o); this.defaultPort = 443; this.protocol = "https:"; } }
export const globalAgent = new Agent();
export function Server() { throw unsupported("https.Server", "TLS is not available"); }
export function createServer() { throw unsupported("https.createServer", "TLS is not available"); }
export function request(input, options, cb) {
    const target = typeof input === "string" ? input : input && input.href ? input.href : input && `${input.hostname || input.host}`;
    const r = new http.ClientRequest({ host: "0.0.0.0", port: 1, path: "/" });
    if (typeof options === "function") cb = options;
    void cb;
    queueMicrotask(() => r.emit("error", unsupported(`https.request (${target})`, "TLS is not available")));
    return r;
}
export function get(input, options, cb) { const r = request(input, options, cb); r.end(); return r; }
export default { Agent, globalAgent, Server, createServer, request, get };
