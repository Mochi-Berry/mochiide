/*
 * rspack_compat/util.js — UTF-8 helpers.
 *
 * mbjs does not define TextEncoder/TextDecoder globals on a bare engine (SEVM's
 * mochiglobals installs them, a plain `mbjs -m` does not), so the shims carry
 * their own conversion instead of assuming either way.
 */
export function utf8Encode(str) {
  const text = String(str ?? "");
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

export function utf8Decode(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  let out = "";
  for (let i = 0; i < input.length; ) {
    const b0 = input[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if (b0 < 0xe0) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (input[i + 1] & 0x3f));
      i += 2;
    } else if (b0 < 0xf0) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((input[i + 1] & 0x3f) << 6) | (input[i + 2] & 0x3f));
      i += 3;
    } else {
      const cp =
        ((b0 & 0x07) << 18) |
        ((input[i + 1] & 0x3f) << 12) |
        ((input[i + 2] & 0x3f) << 6) |
        (input[i + 3] & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
      i += 4;
    }
  }
  return out;
}

export function toBytes(data) {
  if (typeof data === "string") return utf8Encode(data);
  if (data instanceof Uint8Array) return data;
  if (data && data.buffer instanceof ArrayBuffer) {
    return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
  }
  if (Array.isArray(data)) return Uint8Array.from(data);
  return utf8Encode(String(data ?? ""));
}
