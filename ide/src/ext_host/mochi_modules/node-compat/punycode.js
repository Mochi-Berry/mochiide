/*
 * punycode.js — Node's deprecated `punycode` module (RFC 3492) for the MochiBerry
 * extension host.
 *
 * Node 20+ still ships `require("punycode")` (with a deprecation warning), and
 * transitive dependencies of real extensions (whatwg-url -> tr46 -> punycode, plus
 * uri-js and markdown table tooling) require it. Without it, activation dies with
 * "Module 'punycode' not found (checked node_modules & mochi_modules)".
 *
 * Ported from the reference implementation by Mathias Bynens (MIT).
 */

const maxInt = 2147483647;
const base = 36;
const tMin = 1;
const tMax = 26;
const skew = 38;
const damp = 700;
const initialBias = 72;
const initialN = 128;
const delimiter = "-";

function basicToDigit(codePoint) {
  if (codePoint >= 48 && codePoint < 58) return codePoint - 22; // '0'..'9'
  if (codePoint >= 65 && codePoint < 91) return codePoint - 65; // 'A'..'Z'
  if (codePoint >= 97 && codePoint < 123) return codePoint - 97; // 'a'..'z'
  return base;
}

function digitToBasic(digit, flag) {
  // 0..25 -> ASCII a..z (or A..Z when flag is set); 26..35 -> ASCII 0..9
  const uppercase = flag ? 32 : 0;
  return String.fromCharCode(digit < 26 ? digit + 97 - uppercase : digit + 22);
}

function adapt(delta, numPoints, firstTime) {
  let k = 0;
  delta = firstTime ? Math.floor(delta / damp) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  for (; delta > ((base - tMin) * tMax) >> 1; k += base) {
    delta = Math.floor(delta / (base - tMin));
  }
  return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
}

function ucs2decode(string) {
  const output = [];
  const str = String(string);
  for (let i = 0; i < str.length; i++) {
    const cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        output.push(((cp - 0xd800) * 0x400 + low - 0xdc00) + 0x10000);
        i++;
        continue;
      }
    }
    output.push(cp);
  }
  return output;
}

function ucs2encode(codePoints) {
  return codePoints
    .map((cp) => {
      if (cp > 0xffff) {
        const v = cp - 0x10000;
        return String.fromCharCode((v >>> 10) + 0xd800, (v & 0x3ff) + 0xdc00);
      }
      return String.fromCharCode(cp);
    })
    .join("");
}

function decode(input) {
  const output = [];
  const inputLength = input.length;
  let i = 0;
  let n = initialN;
  let bias = initialBias;

  let basic = input.lastIndexOf(delimiter);
  if (basic < 0) basic = 0;

  for (let j = 0; j < basic; j++) {
    const c = input.charCodeAt(j);
    if (c < 0x80) output.push(c);
  }

  let index = 0;
  for (let idx = basic > 0 ? basic + 1 : 0; idx < inputLength; ) {
    const oldi = index;
    let w = 1;
    for (let k = base; ; k += base) {
      if (idx >= inputLength) throw new RangeError("Invalid input");
      const digit = basicToDigit(input.charCodeAt(idx++));
      if (digit >= base) throw new RangeError("Invalid input");
      if (digit > Math.floor((maxInt - index) / w)) throw new RangeError("Overflow");
      index += digit * w;
      const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
      if (digit < t) break;
      if (w > Math.floor(maxInt / (base - t))) throw new RangeError("Overflow");
      w *= base - t;
    }
    const out = output.length + 1;
    bias = adapt(index - oldi, out, oldi === 0);
    if (Math.floor(index / out) > maxInt - n) throw new RangeError("Overflow");
    n += Math.floor(index / out);
    index %= out;
    output.splice(index++, 0, n);
  }
  return ucs2encode(output);
}

function encode(input) {
  const codePoints = ucs2decode(input);
  const inputLength = codePoints.length;
  let n = initialN;
  let delta = 0;
  let bias = initialBias;

  let output = "";
  let basicLength = 0;
  for (const cp of codePoints) {
    if (cp < 0x80) {
      output += String.fromCharCode(cp);
      basicLength += 1;
    }
  }
  if (basicLength) output += delimiter;

  let handledCPCount = basicLength;

  while (handledCPCount < inputLength) {
    let m = maxInt;
    for (const cp of codePoints) {
      if (cp >= n && cp < m) m = cp;
    }
    if (m - n > Math.floor((maxInt - delta) / (handledCPCount + 1))) throw new RangeError("Overflow");
    delta += (m - n) * (handledCPCount + 1);
    n = m;

    for (const cp of codePoints) {
      if (cp < n) {
        delta += 1;
        if (delta > maxInt) throw new RangeError("Overflow");
      }
      if (cp === n) {
        let q = delta;
        for (let k = base; ; k += base) {
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (q < t) break;
          const qMinusT = q - t;
          const baseMinusT = base - t;
          output += digitToBasic(t + (qMinusT % baseMinusT), false);
          q = Math.floor(qMinusT / baseMinusT);
        }
        output += digitToBasic(q, false);
        bias = adapt(delta, handledCPCount + 1, handledCPCount === basicLength);
        delta = 0;
        handledCPCount += 1;
      }
    }
    delta += 1;
    n += 1;
  }

  return output;
}

function toUnicode(input) {
  const parts = String(input).split("@");
  const domain = parts.pop();
  const mapped = domain
    .split(".")
    .map((label) => (/^xn--/.test(label) ? decode(label.slice(4)) : label))
    .join(".");
  return parts.length ? `${parts.join("@")}${mapped}` : mapped;
}

function toASCII(input) {
  const parts = String(input).split("@");
  const domain = parts.pop();
  const mapped = domain
    .split(".")
    .map((label) => (/[^\x00-\x7f]/.test(label) ? `xn--${encode(label)}` : label))
    .join(".");
  return parts.length ? `${parts.join("@")}${mapped}` : mapped;
}

const punycodeModule = {
  version: "2.3.1",
  ucs2: { decode: ucs2decode, encode: ucs2encode },
  decode,
  encode,
  toASCII,
  toUnicode
};

punycodeModule.ucs2decode = ucs2decode;
punycodeModule.ucs2encode = ucs2encode;

export function createPunycodeModule() {
  return punycodeModule;
}
