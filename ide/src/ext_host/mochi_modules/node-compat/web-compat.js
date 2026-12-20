/*
 * web-compat.js — the small Web-platform surface the mbjs (QuickJS) runtime does not have.
 *
 * mbjs exposes console, atob/btoa, navigator, performance and queueMicrotask, but none of
 * the WHATWG classes. Modern extension bundles evaluate `class X extends TransformStream`
 * or `new TextEncoder()` while being *loaded*, so an extension such as
 * hashicorp.terraform died on activation with "parent class must be constructor".
 *
 * installWebGlobals() only fills gaps: anything the runtime already defines stays.
 */

function normalizeEncodingLabel(label) {
  const l = String(label || "utf-8").trim().toLowerCase();
  if (l === "utf8" || l === "utf-8" || l === "unicode-1-1-utf-8") return "utf-8";
  if (l === "utf-16le" || l === "utf-16") return "utf-16le";
  if (l === "utf-16be") return "utf-16be";
  if (l === "latin1" || l === "iso-8859-1" || l === "windows-1252" || l === "ascii" || l === "us-ascii") return "windows-1252";
  return l;
}

function encodeUtf8(text) {
  const s = String(text);
  const out = [];
  for (let i = 0; i < s.length; i += 1) {
    let code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(out);
}

function decodeUtf8(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length;) {
    const b0 = bytes[i];
    let cp = 0xfffd;
    let size = 1;
    if (b0 < 0x80) {
      cp = b0;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      size = 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
      size = 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
      size = 4;
    }
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      cp = 0xfffd;
      size = 1;
    }
    if (cp <= 0xffff) out.push(String.fromCharCode(cp));
    else {
      cp -= 0x10000;
      out.push(String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)));
    }
    i += size;
  }
  return out.join("");
}

function toBytes(input) {
  if (input === undefined || input === null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (Array.isArray(input)) return Uint8Array.from(input);
  return new Uint8Array(0);
}

export function createWebGlobals() {
  class Event {
    constructor(type, init = {}) {
      this.type = String(type);
      this.bubbles = Boolean(init && init.bubbles);
      this.cancelable = Boolean(init && init.cancelable);
      this.composed = Boolean(init && init.composed);
      this.defaultPrevented = false;
      this.target = null;
      this.currentTarget = null;
      this.timeStamp = Date.now();
      this._stopped = false;
      this._immediate = false;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this._stopped = true;
    }
    stopImmediatePropagation() {
      this._stopped = true;
      this._immediate = true;
    }
  }

  class EventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, listener, options) {
      if (!listener) return;
      const key = String(type);
      const once = Boolean(options && typeof options === "object" && options.once);
      const signal = options && typeof options === "object" ? options.signal : null;
      if (signal && signal.aborted) return;
      let list = this._listeners.get(key);
      if (!list) {
        list = [];
        this._listeners.set(key, list);
      }
      if (list.some((item) => item.listener === listener)) return;
      list.push({ listener, once });
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", () => this.removeEventListener(key, listener), { once: true });
      }
    }
    removeEventListener(type, listener) {
      const list = this._listeners.get(String(type));
      if (!list) return;
      this._listeners.set(String(type), list.filter((item) => item.listener !== listener));
    }
    dispatchEvent(event) {
      if (!event || typeof event !== "object") return true;
      event.target = this;
      event.currentTarget = this;
      const key = String(event.type);
      const list = (this._listeners.get(key) || []).slice();
      const handler = this[`on${key}`];
      if (typeof handler === "function") {
        try {
          handler.call(this, event);
        } catch {
          /* event handler errors do not abort dispatch */
        }
      }
      for (const item of list) {
        if (event._immediate) break;
        if (item.once) this.removeEventListener(key, item.listener);
        try {
          if (typeof item.listener === "function") item.listener.call(this, event);
          else if (item.listener && typeof item.listener.handleEvent === "function") item.listener.handleEvent(event);
        } catch {
          /* a throwing listener must not stop the others */
        }
      }
      return !event.defaultPrevented;
    }
  }

  class MessageEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.data = init && init.data !== undefined ? init.data : null;
      this.origin = init && init.origin ? String(init.origin) : "";
      this.lastEventId = init && init.lastEventId ? String(init.lastEventId) : "";
      this.source = (init && init.source) || null;
      this.ports = (init && init.ports) || [];
    }
  }

  class ProgressEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.lengthComputable = Boolean(init && init.lengthComputable);
      this.loaded = Number((init && init.loaded) || 0);
      this.total = Number((init && init.total) || 0);
    }
  }

  class CloseEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.code = Number((init && init.code) || 0);
      this.reason = (init && init.reason) || "";
      this.wasClean = Boolean(init && init.wasClean);
    }
  }

  class ErrorEvent extends Event {
    constructor(type, init = {}) {
      super(type, init);
      this.message = (init && init.message) || "";
      this.filename = (init && init.filename) || "";
      this.lineno = Number((init && init.lineno) || 0);
      this.colno = Number((init && init.colno) || 0);
      this.error = init && init.error;
    }
  }

  class DOMException extends Error {
    constructor(message = "", name = "Error") {
      super(String(message));
      this.name = String(name || "Error");
      this.code = 0;
    }
  }

  class AbortSignal extends EventTarget {
    constructor() {
      super();
      this.aborted = false;
      this.reason = undefined;
      this.onabort = null;
    }
    throwIfAborted() {
      if (this.aborted) throw this.reason;
    }
    static abort(reason) {
      const signal = new AbortSignal();
      signal.aborted = true;
      signal.reason = reason !== undefined ? reason : new DOMException("This operation was aborted", "AbortError");
      return signal;
    }
    static timeout(ms) {
      const signal = new AbortSignal();
      const timer = setTimeout(() => {
        if (signal.aborted) return;
        signal.aborted = true;
        signal.reason = new DOMException("The operation timed out.", "TimeoutError");
        signal.dispatchEvent(new Event("abort"));
      }, Number(ms) || 0);
      if (timer && typeof timer.unref === "function") timer.unref();
      return signal;
    }
    static any(signals) {
      const signal = new AbortSignal();
      const list = Array.from(signals || []);
      for (const item of list) {
        if (item && item.aborted) {
          signal.aborted = true;
          signal.reason = item.reason;
          return signal;
        }
        if (item && typeof item.addEventListener === "function") {
          item.addEventListener("abort", () => {
            if (signal.aborted) return;
            signal.aborted = true;
            signal.reason = item.reason;
            signal.dispatchEvent(new Event("abort"));
          }, { once: true });
        }
      }
      return signal;
    }
  }

  class AbortController {
    constructor() {
      this.signal = new AbortSignal();
    }
    abort(reason) {
      const signal = this.signal;
      if (signal.aborted) return;
      signal.aborted = true;
      signal.reason = reason !== undefined ? reason : new DOMException("This operation was aborted", "AbortError");
      signal.dispatchEvent(new Event("abort"));
    }
  }

  class TextEncoder {
    constructor() {
      this.encoding = "utf-8";
    }
    encode(input = "") {
      return encodeUtf8(input);
    }
    encodeInto(input, destination) {
      const bytes = encodeUtf8(input);
      const written = Math.min(bytes.length, destination.length);
      destination.set(bytes.subarray(0, written));
      let read = 0;
      let codeUnits = 0;
      for (const ch of String(input)) {
        const size = encodeUtf8(ch).length;
        if (codeUnits + size > written) break;
        codeUnits += size;
        read += ch.length;
      }
      return { read, written: codeUnits };
    }
  }

  class TextDecoder {
    constructor(label = "utf-8", options = {}) {
      this.encoding = normalizeEncodingLabel(label);
      this.fatal = Boolean(options && options.fatal);
      this.ignoreBOM = Boolean(options && options.ignoreBOM);
    }
    decode(input) {
      let bytes = toBytes(input);
      if (this.encoding === "utf-16le" || this.encoding === "utf-16be") {
        const le = this.encoding === "utf-16le";
        const out = [];
        let start = 0;
        if (bytes.length >= 2) {
          const bom = le ? bytes[0] === 0xff && bytes[1] === 0xfe : bytes[0] === 0xfe && bytes[1] === 0xff;
          if (bom && !this.ignoreBOM) start = 2;
        }
        for (let i = start; i + 1 < bytes.length; i += 2) {
          const unit = le ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1];
          out.push(String.fromCharCode(unit));
        }
        return out.join("");
      }
      if (this.encoding === "windows-1252") {
        const out = [];
        for (let i = 0; i < bytes.length; i += 1) out.push(String.fromCharCode(bytes[i]));
        return out.join("");
      }
      if (
        bytes.length >= 3 &&
        bytes[0] === 0xef &&
        bytes[1] === 0xbb &&
        bytes[2] === 0xbf &&
        !this.ignoreBOM
      ) {
        bytes = bytes.subarray(3);
      }
      return decodeUtf8(bytes);
    }
  }

  /* A deliberately small WHATWG streams subset. Nothing in the extension host moves real
   * network bytes, so these only need correct plumbing: a reader pulls from the source,
   * a writer calls the sink, and a TransformStream connects them through its transformer. */
  class ReadableStream {
    constructor(source = {}, strategy = {}) {
      this._source = source || {};
      this._queue = [];
      this._closed = false;
      this._errored = null;
      this._waiters = [];
      this._pulling = false;
      this._reader = null;
      this._controller = {
        enqueue: (chunk) => {
          if (this._closed || this._errored) return;
          this._queue.push(chunk);
          this._wake();
        },
        close: () => {
          if (this._closed) return;
          this._closed = true;
          this._wake();
        },
        error: (reason) => {
          if (this._errored) return;
          this._errored = reason !== undefined ? reason : new DOMException("The stream errored", "AbortError");
          this._wake();
        },
        get desiredSize() {
          return 1;
        }
      };
      if (typeof this._source.start === "function") {
        try {
          const result = this._source.start(this._controller);
          if (result && typeof result.catch === "function") result.catch((e) => this._controller.error(e));
        } catch (e) {
          this._controller.error(e);
        }
      }
    }
    _wake() {
      const waiters = this._waiters;
      this._waiters = [];
      for (const resolve of waiters) resolve();
    }
    get locked() {
      return Boolean(this._reader);
    }
    _pull() {
      if (this._pulling || this._queue.length || this._closed || this._errored) return Promise.resolve();
      if (typeof this._source.pull !== "function") return Promise.resolve();
      this._pulling = true;
      try {
        const result = this._source.pull(this._controller);
        if (result && typeof result.then === "function") {
          return result.then(
            () => {
              this._pulling = false;
              this._wake();
            },
            (e) => {
              this._pulling = false;
              this._controller.error(e);
            }
          );
        }
        this._pulling = false;
        return Promise.resolve();
      } catch (e) {
        this._pulling = false;
        this._controller.error(e);
        return Promise.resolve();
      }
    }
    async _read() {
      for (;;) {
        if (this._queue.length) return { value: this._queue.shift(), done: false };
        if (this._errored) throw this._errored;
        if (this._closed) return { value: undefined, done: true };
        await this._pull();
        if (this._queue.length || this._closed || this._errored) continue;
        await new Promise((resolve) => this._waiters.push(resolve));
      }
    }
    getReader() {
      if (this._reader) throw new TypeError("ReadableStream is locked");
      const reader = {
        read: () => this._read(),
        cancel: (reason) => this.cancel(reason),
        releaseLock: () => {
          this._reader = null;
        },
        closed: Promise.resolve()
      };
      this._reader = reader;
      return reader;
    }
    cancel(reason) {
      if (typeof this._source.cancel === "function") {
        try {
          const result = this._source.cancel(reason);
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          /* ignore */
        }
      }
      this._closed = true;
      this._wake();
      return Promise.resolve();
    }
    pipeThrough(transform, options) {
      const readable = transform && transform.readable ? transform.readable : null;
      const writable = transform && transform.writable ? transform.writable : null;
      if (!readable || !writable) throw new TypeError("pipeThrough() requires a TransformStream");
      this.pipeTo(writable, options).catch(() => {});
      return readable;
    }
    async pipeTo(destination, options = {}) {
      if (!destination || typeof destination.getWriter !== "function") return undefined;
      const writer = destination.getWriter();
      const reader = this.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          await writer.write(value);
        }
        await writer.close();
      } catch (e) {
        try {
          await writer.abort(e);
        } catch {
          /* ignore */
        }
        throw e;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* ignore */
        }
      }
      return undefined;
    }
    tee() {
      const left = new ReadableStream();
      const right = new ReadableStream();
      const reader = this.getReader();
      (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            left._controller.enqueue(value);
            right._controller.enqueue(value);
          }
          left._controller.close();
          right._controller.close();
        } catch (e) {
          left._controller.error(e);
          right._controller.error(e);
        }
      })();
      return [left, right];
    }
    [Symbol.asyncIterator]() {
      const reader = this.getReader();
      return {
        next: () => reader.read(),
        return: async () => {
          reader.releaseLock();
          return { value: undefined, done: true };
        },
        [Symbol.asyncIterator]() {
          return this;
        }
      };
    }
  }

  class WritableStream {
    constructor(sink = {}, strategy = {}) {
      this._sink = sink || {};
      this._writer = null;
      this._closed = false;
      this._errored = null;
    }
    get locked() {
      return Boolean(this._writer);
    }
    getWriter() {
      if (this._writer) throw new TypeError("WritableStream is locked");
      const writer = {
        write: async (chunk) => {
          if (this._errored) throw this._errored;
          if (this._closed) throw new TypeError("WritableStream is closed");
          if (typeof this._sink.write === "function") {
            const result = this._sink.write(chunk);
            if (result && typeof result.then === "function") await result;
          }
        },
        close: async () => {
          if (this._closed) return undefined;
          this._closed = true;
          if (typeof this._sink.close === "function") {
            const result = this._sink.close();
            if (result && typeof result.then === "function") await result;
          }
          return undefined;
        },
        abort: async (reason) => {
          this._errored = reason !== undefined ? reason : new DOMException("The stream was aborted", "AbortError");
          this._closed = true;
          if (typeof this._sink.abort === "function") {
            try {
              const result = this._sink.abort(reason);
              if (result && typeof result.then === "function") await result;
            } catch {
              /* ignore */
            }
          }
        },
        releaseLock: () => {
          this._writer = null;
        },
        ready: Promise.resolve(),
        closed: Promise.resolve()
      };
      this._writer = writer;
      return writer;
    }
    abort(reason) {
      try {
        return this.getWriter().abort(reason);
      } catch {
        return Promise.resolve();
      }
    }
  }

  class TransformStream {
    constructor(transformer = {}, writableStrategy = {}, readableStrategy = {}) {
      const tr = transformer || {};
      let controller = null;
      this._readable = new ReadableStream({
        start(c) {
          controller = c;
        }
      });
      const transformController = {
        enqueue: (chunk) => {
          if (controller) controller.enqueue(chunk);
        },
        close: () => {
          if (controller) controller.close();
        },
        error: (reason) => {
          if (controller) controller.error(reason);
        },
        terminate: () => {
          if (controller) controller.close();
        },
        get desiredSize() {
          return 1;
        }
      };
      this._writable = new WritableStream({
        write: async (chunk) => {
          if (typeof tr.transform === "function") await tr.transform(chunk, transformController);
          else transformController.enqueue(chunk);
        },
        close: async () => {
          if (typeof tr.flush === "function") await tr.flush(transformController);
          transformController.close();
        },
        abort: async (reason) => {
          transformController.error(reason);
        }
      });
    }
    get readable() {
      return this._readable;
    }
    get writable() {
      return this._writable;
    }
  }

  class DecompressionStream extends TransformStream {
    constructor(format) {
      super({});
      this.format = String(format || "gzip");
    }
  }

  class CompressionStream extends TransformStream {
    constructor(format) {
      super({});
      this.format = String(format || "gzip");
    }
  }

  return {
    Event,
    EventTarget,
    MessageEvent,
    ProgressEvent,
    CloseEvent,
    ErrorEvent,
    DOMException,
    AbortSignal,
    AbortController,
    TextEncoder,
    TextDecoder,
    ReadableStream,
    WritableStream,
    TransformStream,
    DecompressionStream,
    CompressionStream
  };
}

/** Install every Web class the runtime is missing onto globalThis (existing ones win). */
export function installWebGlobals() {
  const globals = createWebGlobals();
  for (const key of Object.keys(globals)) {
    try {
      if (typeof globalThis[key] === "undefined") globalThis[key] = globals[key];
    } catch {
      /* frozen global object: nothing to do */
    }
  }
  return globals;
}
