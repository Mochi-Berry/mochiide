const ENCODINGS = new Set(["utf8", "hex", "base64", "ascii", "latin1", "utf16le"]);
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const MAX_BUFFER_LENGTH = 0x7fffffff;

function checkedSize(size) {
  if (typeof size !== "number") throw new TypeError("Buffer size must be a number.");
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BUFFER_LENGTH) {
    throw new RangeError("Invalid buffer size.");
  }
  return size;
}

function normalizeEncoding(encoding = "utf8") {
  const value = String(encoding || "utf8").toLowerCase().replace(/[-_]/g, "");
  if (value === "utf8") return "utf8";
  if (value === "hex") return "hex";
  if (value === "base64") return "base64";
  if (value === "ascii") return "ascii";
  if (value === "latin1" || value === "binary") return "latin1";
  if (value === "utf16le" || value === "ucs2") return "utf16le";
  throw new TypeError(`Unknown encoding: ${encoding}`);
}

function encodeString(value, encoding = "utf8") {
  const text = String(value);
  const kind = normalizeEncoding(encoding);
  if (kind === "utf8") return new TextEncoder().encode(text);
  if (kind === "hex") {
    const bytes = [];
    for (let i = 0; i + 1 < text.length; i += 2) {
      const byte = Number.parseInt(text.slice(i, i + 2), 16);
      if (Number.isNaN(byte)) break;
      bytes.push(byte);
    }
    return Uint8Array.from(bytes);
  }
  if (kind === "base64") {
    const clean = text.replace(/[^A-Za-z0-9+/=_-]/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const bytes = [];
    let bits = 0;
    let bitCount = 0;
    for (const char of clean) {
      if (char === "=") break;
      const value = BASE64.indexOf(char);
      if (value < 0) continue;
      bits = (bits << 6) | value;
      bitCount += 6;
      if (bitCount >= 8) {
        bitCount -= 8;
        bytes.push((bits >> bitCount) & 0xff);
        bits &= (1 << bitCount) - 1;
      }
    }
    return Uint8Array.from(bytes);
  }
  if (kind === "utf16le") {
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      bytes[i * 2] = code & 0xff;
      bytes[i * 2 + 1] = code >> 8;
    }
    return bytes;
  }
  return Uint8Array.from(text, (char) => char.charCodeAt(0) & (kind === "ascii" ? 0x7f : 0xff));
}

function decodeBase64(bytes) {
  let output = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? bytes[i + 1] : 0;
    const c = hasC ? bytes[i + 2] : 0;
    output += BASE64[a >> 2];
    output += BASE64[((a & 3) << 4) | (b >> 4)];
    output += hasB ? BASE64[((b & 15) << 2) | (c >> 6)] : "=";
    output += hasC ? BASE64[c & 63] : "=";
  }
  return output;
}

function asBytes(value, encoding) {
  if (typeof value === "string") return encodeString(value, encoding);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (value && value.type === "Buffer" && Array.isArray(value.data)) return Uint8Array.from(value.data);
  throw new TypeError("The first argument must be a string, Buffer, ArrayBuffer, Array, or ArrayBuffer view.");
}

class CompatBuffer extends Uint8Array {
  constructor(value = 0, encodingOrOffset, length) {
    if (typeof value === "number") {
      super(checkedSize(value));
      return;
    }
    if (value instanceof ArrayBuffer) {
      super(value, Number(encodingOrOffset) || 0, length);
      return;
    }
    const bytes = asBytes(value, encodingOrOffset);
    super(bytes.length);
    this.set(bytes);
  }

  toString(encoding = "utf8", start = 0, end = this.length) {
    const kind = normalizeEncoding(encoding);
    const from = Math.max(0, Math.min(this.length, Math.trunc(Number(start) || 0)));
    const to = Math.max(from, Math.min(this.length, Math.trunc(Number(end) || 0)));
    const bytes = this.subarray(from, to);
    if (kind === "utf8") return new TextDecoder().decode(bytes);
    if (kind === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (kind === "base64") return decodeBase64(bytes);
    if (kind === "utf16le") {
      let output = "";
      for (let i = 0; i + 1 < bytes.length; i += 2) output += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
      return output;
    }
    return Array.from(bytes, (byte) => String.fromCharCode(byte & (kind === "ascii" ? 0x7f : 0xff))).join("");
  }

  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    if (!(target instanceof Uint8Array)) throw new TypeError("Target must be a Uint8Array or Buffer.");
    const from = Math.max(0, Math.min(this.length, Math.trunc(Number(sourceStart) || 0)));
    const to = Math.max(from, Math.min(this.length, Math.trunc(Number(sourceEnd) || 0)));
    const start = Math.max(0, Math.trunc(Number(targetStart) || 0));
    const count = Math.min(to - from, target.length - start);
    if (count > 0) target.set(this.subarray(from, from + count), start);
    return Math.max(0, count);
  }

  toJSON() {
    return { type: "Buffer", data: Array.from(this) };
  }

  static from(value, encodingOrOffset, length) {
    if (typeof value === "number") throw new TypeError("The first argument must not be a number.");
    if (value instanceof ArrayBuffer) return new CompatBuffer(value, encodingOrOffset, length);
    return new CompatBuffer(asBytes(value, encodingOrOffset));
  }

  static alloc(size, fill = 0, encoding) {
    const output = new CompatBuffer(checkedSize(size));
    if (fill === undefined || fill === 0 || fill === null) return output;
    const bytes = typeof fill === "number" ? Uint8Array.of(fill & 0xff) : asBytes(fill, encoding);
    if (bytes.length) {
      for (let i = 0; i < output.length; i += 1) output[i] = bytes[i % bytes.length];
    }
    return output;
  }

  static allocUnsafe(size) {
    return new CompatBuffer(checkedSize(size));
  }

  static allocUnsafeSlow(size) {
    return new CompatBuffer(checkedSize(size));
  }

  static concat(list, totalLength) {
    if (!Array.isArray(list)) throw new TypeError("The first argument must be an array of Buffers.");
    const chunks = list.map((item) => asBytes(item));
    const length = totalLength === undefined
      ? chunks.reduce((sum, item) => sum + item.length, 0)
      : checkedSize(totalLength);
    const output = new CompatBuffer(length);
    let offset = 0;
    for (const chunk of chunks) {
      if (offset >= length) break;
      const count = Math.min(chunk.length, length - offset);
      output.set(chunk.subarray(0, count), offset);
      offset += count;
    }
    return output;
  }

  static byteLength(value, encoding) {
    return asBytes(value, encoding).length;
  }

  static isBuffer(value) {
    return value instanceof CompatBuffer;
  }

  static isEncoding(encoding) {
    try {
      return ENCODINGS.has(normalizeEncoding(encoding));
    } catch {
      return false;
    }
  }
}

function BufferCompat(value, encodingOrOffset, length) {
  return new CompatBuffer(value, encodingOrOffset, length);
}
BufferCompat.prototype = CompatBuffer.prototype;
Object.setPrototypeOf(BufferCompat, CompatBuffer);
BufferCompat.SlowBuffer = (size) => CompatBuffer.alloc(size);
BufferCompat.INSPECT_MAX_BYTES = 50;
BufferCompat.kMaxLength = MAX_BUFFER_LENGTH;
BufferCompat.poolSize = 8192;

export function createBufferModule() {
  return {
    Buffer: BufferCompat,
    SlowBuffer: BufferCompat.SlowBuffer,
    INSPECT_MAX_BYTES: BufferCompat.INSPECT_MAX_BYTES,
    kMaxLength: BufferCompat.kMaxLength
  };
}
