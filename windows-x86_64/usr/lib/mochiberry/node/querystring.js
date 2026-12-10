// node:querystring
const NOESC = /[A-Za-z0-9\-_.!~*'()]/;
export function escape(str) {
    let out = "";
    for (const ch of String(str)) out += NOESC.test(ch) ? ch : encodeURIComponent(ch);
    return out;
}
export function unescape(s) {
    s = String(s);
    try { return decodeURIComponent(s); }
    catch (_) { return s.replace(/%([0-9a-fA-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))); }
}
export const unescapeBuffer = (s) => new TextEncoder().encode(unescape(s));

function strVal(v) {
    if (typeof v === "string") return v;
    if (typeof v === "number" && isFinite(v)) return "" + v;
    if (typeof v === "bigint") return "" + v;
    if (typeof v === "boolean") return v ? "true" : "false";
    return "";
}

export function stringify(obj, sep = "&", eq = "=", options) {
    const enc = (options && options.encodeURIComponent) || escape;
    if (obj === null || typeof obj !== "object") return "";
    const parts = [];
    for (const k of Object.keys(obj)) {
        const v = obj[k];
        const ks = enc(strVal(k)) + eq;
        if (Array.isArray(v)) for (const x of v) parts.push(ks + enc(strVal(x)));
        else parts.push(ks + enc(strVal(v)));
    }
    return parts.join(sep);
}

export function parse(qs, sep = "&", eq = "=", options = {}) {
    const obj = Object.create(null);
    if (typeof qs !== "string" || qs.length === 0) return obj;
    const dec = options.decodeURIComponent || unescape;
    let maxKeys = options.maxKeys === undefined ? 1000 : options.maxKeys;
    let pieces = qs.split(sep);
    if (maxKeys > 0) pieces = pieces.slice(0, maxKeys);
    for (const p of pieces) {
        if (!p) continue;
        const i = p.indexOf(eq);
        const kRaw = i >= 0 ? p.slice(0, i) : p, vRaw = i >= 0 ? p.slice(i + eq.length) : "";
        const k = dec(kRaw.replace(/\+/g, " ")), v = dec(vRaw.replace(/\+/g, " "));
        if (!(k in obj)) obj[k] = v;
        else if (Array.isArray(obj[k])) obj[k].push(v);
        else obj[k] = [obj[k], v];
    }
    return obj;
}
export const encode = stringify, decode = parse;
export default { escape, unescape, unescapeBuffer, stringify, parse, encode, decode };
