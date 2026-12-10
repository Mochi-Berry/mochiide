// node:punycode (RFC 3492)
const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700, initialBias = 72, initialN = 128;
function adapt(delta, numPoints, first) {
    let k = 0;
    delta = first ? Math.floor(delta / damp) : delta >> 1;
    delta += Math.floor(delta / numPoints);
    for (; delta > ((base - tMin) * tMax) >> 1; k += base) delta = Math.floor(delta / (base - tMin));
    return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
}
const digit = (d) => d + 22 + 75 * (d < 26);
const basic = (cp) => (cp - 48 < 10 ? cp - 22 : cp - 65 < 26 ? cp - 65 : cp - 97 < 26 ? cp - 97 : base);

export const ucs2 = {
    decode: (s) => Array.from(s, (c) => c.codePointAt(0)),
    encode: (arr) => String.fromCodePoint(...arr),
};

export function decode(input) {
    const output = [];
    let i = 0, n = initialN, bias = initialBias;
    let b = input.lastIndexOf("-");
    if (b < 0) b = 0;
    for (let j = 0; j < b; j++) output.push(input.charCodeAt(j));
    for (let idx = b > 0 ? b + 1 : 0; idx < input.length;) {
        const oldi = i;
        for (let w = 1, k = base; ; k += base) {
            if (idx >= input.length) throw new RangeError("Invalid input");
            const d = basic(input.charCodeAt(idx++));
            if (d >= base) throw new RangeError("Invalid input");
            i += d * w;
            const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
            if (d < t) break;
            w *= base - t;
        }
        const out = output.length + 1;
        bias = adapt(i - oldi, out, oldi === 0);
        n += Math.floor(i / out);
        i %= out;
        output.splice(i++, 0, n);
    }
    return String.fromCodePoint(...output);
}

export function encode(input) {
    const cps = ucs2.decode(input);
    let n = initialN, delta = 0, bias = initialBias;
    let out = cps.filter((c) => c < 0x80).map((c) => String.fromCharCode(c)).join("");
    const basicLen = out.length;
    let h = basicLen;
    if (basicLen) out += "-";
    while (h < cps.length) {
        let m = Infinity;
        for (const c of cps) if (c >= n && c < m) m = c;
        delta += (m - n) * (h + 1);
        n = m;
        for (const c of cps) {
            if (c < n) delta++;
            if (c === n) {
                let q = delta;
                for (let k = base; ; k += base) {
                    const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
                    if (q < t) break;
                    out += String.fromCharCode(digit(t + ((q - t) % (base - t))));
                    q = Math.floor((q - t) / (base - t));
                }
                out += String.fromCharCode(digit(q));
                bias = adapt(delta, h + 1, h === basicLen);
                delta = 0;
                h++;
            }
        }
        delta++; n++;
    }
    return out;
}
const mapDomain = (d, fn) => d.split(/[.。．｡]/).map(fn).join(".");
export const toASCII = (d) => mapDomain(d, (s) => (/[^\0-\x7e]/.test(s) ? "xn--" + encode(s) : s));
export const toUnicode = (d) => mapDomain(d, (s) => (/^xn--/i.test(s) ? decode(s.slice(4).toLowerCase()) : s));
export const version = "2.1.0";
export default { version, ucs2, decode, encode, toASCII, toUnicode };
