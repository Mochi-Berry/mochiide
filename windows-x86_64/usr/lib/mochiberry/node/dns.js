// node:dns — lookup via literal IPs, /etc/hosts, then `getent hosts` (busybox/glibc) as a fallback.
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { isIP } from "./net.js";
import { unsupported } from "./_internal/errors.js";

function hostsFile() {
    const s = std.loadFile(os.platform === "win32" ? "C:/Windows/System32/drivers/etc/hosts" : "/etc/hosts") || "";
    const map = new Map();
    for (const line of s.split(/\r?\n/)) {
        const l = line.replace(/#.*/, "").trim();
        if (!l) continue;
        const [addr, ...names] = l.split(/\s+/);
        for (const n of names) { const k = n.toLowerCase(); if (!map.has(k)) map.set(k, []); map.get(k).push(addr); }
    }
    return map;
}
function resolveSync(host, family) {
    const h = String(host || "localhost").toLowerCase();
    if (isIP(h)) return [{ address: h, family: isIP(h) }];
    let addrs = hostsFile().get(h) || [];
    if (h === "localhost" && !addrs.length) addrs = ["127.0.0.1", "::1"];
    if (!addrs.length && os.platform !== "win32") {
        const f = std.popen(`getent ahosts ${h.replace(/[^a-z0-9.\-]/g, "")} 2>/dev/null`, "r");
        if (f) { const out = f.readAsString(); f.close(); for (const l of out.split("\n")) { const a = l.split(/\s+/)[0]; if (a && isIP(a) && !addrs.includes(a)) addrs.push(a); } }
    }
    let list = addrs.map((a) => ({ address: a, family: isIP(a) }));
    if (family === 4 || family === 6) list = list.filter((x) => x.family === family);
    list.sort((a, b) => a.family - b.family);
    return list;
}
function notFound(syscall, host) { const e = new Error(`${syscall} ENOTFOUND ${host}`); e.code = "ENOTFOUND"; e.errno = -3008; e.syscall = syscall; e.hostname = host; return e; }

export function lookup(host, options, cb) {
    if (typeof options === "function") { cb = options; options = {}; }
    if (typeof options === "number") options = { family: options };
    options = options || {};
    const fam = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family;
    const list = resolveSync(host, fam);
    queueMicrotask(() => {
        if (!list.length) return cb(notFound("getaddrinfo", host));
        if (options.all) cb(null, list);
        else cb(null, list[0].address, list[0].family);
    });
}
export function lookupService(addr, port, cb) { queueMicrotask(() => cb(null, "localhost", String(port))); }
function resolveKind(rr) {
    return (host, cb) => {
        if (rr !== "A" && rr !== "AAAA") { queueMicrotask(() => cb(unsupported(`dns.resolve${rr}`))); return; }
        const list = resolveSync(host, rr === "A" ? 4 : 6);
        queueMicrotask(() => (list.length ? cb(null, list.map((x) => x.address)) : cb(notFound("query" + rr, host))));
    };
}
export const resolve4 = resolveKind("A"), resolve6 = resolveKind("AAAA"), resolveCname = resolveKind("CNAME"), resolveMx = resolveKind("MX");
export const resolveTxt = resolveKind("TXT"), resolveSrv = resolveKind("SRV"), resolveNs = resolveKind("NS"), resolvePtr = resolveKind("PTR");
export const resolveNaptr = resolveKind("NAPTR"), resolveSoa = resolveKind("SOA"), resolveCaa = resolveKind("CAA"), resolveAny = resolveKind("ANY");
export function resolve(host, rr, cb) { if (typeof rr === "function") { cb = rr; rr = "A"; } return resolveKind(rr)(host, cb); }
export function reverse(ip, cb) { queueMicrotask(() => cb(unsupported("dns.reverse"))); }
let servers = ["127.0.0.1"];
export const getServers = () => servers.slice();
export const setServers = (s) => { servers = s.slice(); };
let order = "verbatim";
export const setDefaultResultOrder = (o) => { order = o; };
export const getDefaultResultOrder = () => order;
export class Resolver { constructor() { Object.assign(this, { resolve, resolve4, resolve6, reverse, getServers, setServers }); } cancel() {} setLocalAddress() {} }
export const ADDRCONFIG = 1024, V4MAPPED = 2048, ALL = 256;
export const NODATA = "ENODATA", FORMERR = "EFORMERR", SERVFAIL = "ESERVFAIL", NOTFOUND = "ENOTFOUND", NOTIMP = "ENOTIMP", REFUSED = "EREFUSED", BADQUERY = "EBADQUERY", BADNAME = "EBADNAME", TIMEOUT = "ETIMEOUT", CONNREFUSED = "ECONNREFUSED", CANCELLED = "ECANCELLED";
const p = (fn) => (...a) => new Promise((res, rej) => fn(...a, (e, ...r) => (e ? rej(e) : res(r.length > 1 ? { address: r[0], family: r[1] } : r[0]))));
export const promises = {
    lookup: (h, o) => new Promise((res, rej) => lookup(h, o, (e, a, f) => (e ? rej(e) : res(o && (o.all || (typeof o === "object" && o.all)) ? a : { address: a, family: f })))),
    lookupService: p(lookupService), resolve: p(resolve), resolve4: p(resolve4), resolve6: p(resolve6), reverse: p(reverse),
    resolveCname: p(resolveCname), resolveMx: p(resolveMx), resolveTxt: p(resolveTxt), resolveSrv: p(resolveSrv), resolveNs: p(resolveNs),
    getServers, setServers, setDefaultResultOrder, getDefaultResultOrder, Resolver,
};
export default {
    lookup, lookupService, resolve, resolve4, resolve6, resolveCname, resolveMx, resolveTxt, resolveSrv, resolveNs, resolvePtr, resolveNaptr,
    resolveSoa, resolveCaa, resolveAny, reverse, getServers, setServers, setDefaultResultOrder, getDefaultResultOrder, Resolver, promises,
    ADDRCONFIG, V4MAPPED, ALL, NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADQUERY, BADNAME, TIMEOUT, CONNREFUSED, CANCELLED,
};
