/*
 * node-compat/index.js — Node.js Built-in Polyfills for QuickJS-NG Extension Host
 * Bridges fs, path, os, process, events, buffer, child_process, url, util, crypto
 * onto mbjs:std, mbjs:os, and mochinode exec (backed by Windows/Linux host processes).
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { exec } from "../../../../vendor/sevm/node_modules/mochinode/index.js";
import { detectHostPlatform } from "../resolver/archGuard.js";
import { WORKSPACE_ROOT } from "../../../server/paths.js";

function normalizeSlashes(p) {
  return String(p || "").replace(/\\/g, "/");
}

function statSafe(target) {
  try {
    const res = os.stat(normalizeSlashes(target));
    if (Array.isArray(res)) {
      if (res[0] === null || res[0] === undefined || Number(res[1] || 0) !== 0) return null;
      return res[0];
    }
    return res || null;
  } catch {
    return null;
  }
}

export function createPathModule() {
  const pathMod = {
    sep: "/",
    delimiter: os.platform === "win32" ? ";" : ":",
    normalize(p) {
      return normalizeSlashes(p).replace(/\/+/g, "/");
    },
    join(...parts) {
      return parts
        .filter((p) => p !== undefined && p !== null && p !== "")
        .map((p) => normalizeSlashes(p))
        .join("/")
        .replace(/\/+/g, "/");
    },
    resolve(...parts) {
      let acc = "";
      for (const part of parts) {
        const clean = normalizeSlashes(part);
        if (!clean) continue;
        if (/^(?:[A-Za-z]:)?\//.test(clean)) {
          acc = clean;
        } else {
          acc = acc ? `${acc}/${clean}` : clean;
        }
      }
      if (!acc) {
        const c = os.getcwd();
        acc = normalizeSlashes(Array.isArray(c) ? c[0] : c);
      }
      const stack = [];
      for (const seg of acc.split("/")) {
        if (seg === "" && stack.length === 0) {
          stack.push("");
        } else if (seg === "..") {
          if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
        } else if (seg && seg !== ".") {
          stack.push(seg);
        }
      }
      return stack.join("/") || "/";
    },
    dirname(p) {
      const clean = normalizeSlashes(p).replace(/\/+$/, "");
      const idx = clean.lastIndexOf("/");
      if (idx <= 0) return idx === 0 ? "/" : ".";
      return clean.slice(0, idx);
    },
    basename(p, ext = "") {
      const clean = normalizeSlashes(p).replace(/\/+$/, "");
      const base = clean.slice(clean.lastIndexOf("/") + 1);
      if (ext && base.endsWith(ext)) {
        return base.slice(0, -ext.length);
      }
      return base;
    },
    extname(p) {
      const base = pathMod.basename(p);
      const idx = base.lastIndexOf(".");
      return idx > 0 ? base.slice(idx) : "";
    },
    isAbsolute(p) {
      return /^(?:[A-Za-z]:)?[\\/]/.test(String(p || ""));
    }
  };
  pathMod.posix = pathMod;
  pathMod.win32 = pathMod;
  return pathMod;
}

export function createFsModule() {
  const pathMod = createPathModule();

  function mkdirRecursive(dirPath) {
    const clean = normalizeSlashes(dirPath).replace(/\/+$/, "");
    if (!clean || statSafe(clean)) return;
    const parent = pathMod.dirname(clean);
    if (parent && parent !== clean) mkdirRecursive(parent);
    try {
      os.mkdir(clean, 0o755);
    } catch {
      /* ignore exists */
    }
  }

  const fdTable = new Map();
  let nextFd = 10;

  const fsConstants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 };

  const fsMod = {
    constants: fsConstants,
    existsSync(target) {
      return Boolean(statSafe(target));
    },
    accessSync(target) {
      if (!statSafe(target)) throw new Error(`ENOENT: no such file or directory, access '${target}'`);
    },
    access(target, modeOrCb, maybeCb) {
      const cb = typeof modeOrCb === "function" ? modeOrCb : maybeCb;
      try {
        fsMod.accessSync(target);
        cb?.(null);
      } catch (err) {
        cb?.(err);
      }
    },
    statSync(target) {
      const st = statSafe(target);
      if (!st) throw new Error(`ENOENT: no such file or directory, stat '${target}'`);
      const mode = Number(st.mode || 0);
      const isDir = (mode & os.S_IFMT) === os.S_IFDIR;
      return {
        size: Number(st.size || 0),
        mode,
        mtimeMs: Number(st.mtime || 0),
        isFile: () => !isDir,
        isDirectory: () => isDir,
        isSymbolicLink: () => false
      };
    },
    stat(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      try {
        cb?.(null, fsMod.statSync(target));
      } catch (err) {
        cb?.(err);
      }
    },
    lstatSync(target) {
      return fsMod.statSync(target);
    },
    lstat(target, optsOrCb, maybeCb) {
      return fsMod.stat(target, optsOrCb, maybeCb);
    },
    realpathSync: Object.assign(
      (target) => pathMod.resolve(target),
      { native: (target) => pathMod.resolve(target) }
    ),
    realpath(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      cb?.(null, pathMod.resolve(target));
    },
    readFileSync(target, options = "utf8") {
      const encoding = typeof options === "string" ? options : options?.encoding || "utf8";
      const content = std.loadFile(normalizeSlashes(target));
      if (content === null || content === undefined) {
        throw new Error(`ENOENT: cannot read '${target}'`);
      }
      return encoding ? String(content) : content;
    },
    readFile(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      const opts = typeof optsOrCb === "function" ? "utf8" : optsOrCb;
      try {
        cb?.(null, fsMod.readFileSync(target, opts));
      } catch (err) {
        cb?.(err);
      }
    },
    writeFileSync(target, data) {
      const clean = normalizeSlashes(target);
      mkdirRecursive(pathMod.dirname(clean));
      const f = std.open(clean, "w");
      if (!f) throw new Error(`EACCES: cannot write '${target}'`);
      f.puts(String(data ?? ""));
      f.close();
    },
    writeFile(target, data, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      try {
        fsMod.writeFileSync(target, data);
        cb?.(null);
      } catch (err) {
        cb?.(err);
      }
    },
    mkdirSync(target, opts) {
      if (opts && typeof opts === "object" && opts.recursive) {
        mkdirRecursive(target);
      } else {
        os.mkdir(normalizeSlashes(target), 0o755);
      }
    },
    mkdir(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      const opts = typeof optsOrCb === "object" ? optsOrCb : {};
      try {
        fsMod.mkdirSync(target, opts);
        cb?.(null);
      } catch (err) {
        cb?.(err);
      }
    },
    readdirSync(target) {
      const res = os.readdir(normalizeSlashes(target));
      const list = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
      return Array.isArray(list) ? list.filter((n) => n !== "." && n !== "..") : [];
    },
    readdir(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      try {
        cb?.(null, fsMod.readdirSync(target));
      } catch (err) {
        cb?.(err);
      }
    },
    unlinkSync(target) {
      os.remove(normalizeSlashes(target));
    },
    unlink(target, cb) {
      try {
        fsMod.unlinkSync(target);
        cb?.(null);
      } catch (err) {
        cb?.(err);
      }
    },
    rmSync(target) {
      try { os.remove(normalizeSlashes(target)); } catch { /* ignore */ }
    },
    rmdirSync(target) {
      try { os.remove(normalizeSlashes(target)); } catch { /* ignore */ }
    },
    copyFileSync(src, dest) {
      fsMod.writeFileSync(dest, fsMod.readFileSync(src, "utf8"));
    },
    openSync(target, flags = "r") {
      const f = std.open(normalizeSlashes(target), String(flags).includes("w") ? "wb" : "rb");
      if (!f) throw new Error(`ENOENT: open '${target}'`);
      const id = nextFd++;
      fdTable.set(id, { handle: f, path: normalizeSlashes(target) });
      return id;
    },
    open(target, flagsOrCb, modeOrCb, maybeCb) {
      const cb = typeof flagsOrCb === "function" ? flagsOrCb : typeof modeOrCb === "function" ? modeOrCb : maybeCb;
      const flags = typeof flagsOrCb === "string" ? flagsOrCb : "r";
      try {
        cb?.(null, fsMod.openSync(target, flags));
      } catch (err) {
        cb?.(err);
      }
    },
    closeSync(fd) {
      const entry = fdTable.get(fd);
      if (entry) {
        try { entry.handle.close(); } catch { /* ignore */ }
        fdTable.delete(fd);
      }
    },
    close(fd, cb) {
      fsMod.closeSync(fd);
      cb?.(null);
    },
    fstatSync(fd) {
      const entry = fdTable.get(fd);
      if (!entry) throw new Error(`EBADF: bad file descriptor ${fd}`);
      return fsMod.statSync(entry.path);
    },
    fstat(fd, cb) {
      try {
        cb?.(null, fsMod.fstatSync(fd));
      } catch (err) {
        cb?.(err);
      }
    },
    watch: () => ({ close: () => {}, on: () => {} }),
    watchFile: () => {},
    unwatchFile: () => {},
    promises: {
      readFile: async (t, o) => fsMod.readFileSync(t, o),
      writeFile: async (t, d) => fsMod.writeFileSync(t, d),
      readdir: async (t) => fsMod.readdirSync(t),
      stat: async (t) => fsMod.statSync(t),
      lstat: async (t) => fsMod.lstatSync(t),
      access: async (t) => fsMod.accessSync(t),
      realpath: async (t) => fsMod.realpathSync(t),
      mkdir: async (t, o) => fsMod.mkdirSync(t, o),
      unlink: async (t) => fsMod.unlinkSync(t),
      rm: async (t) => fsMod.rmSync(t),
      copyFile: async (s, d) => fsMod.copyFileSync(s, d)
    }
  };
  return fsMod;
}

export function createEventsModule() {
  class EventEmitter {
    constructor() {
      this._listeners = new Map();
    }
    on(event, fn) {
      if (!this._listeners.has(event)) this._listeners.set(event, []);
      this._listeners.get(event).push(fn);
      return this;
    }
    addListener(event, fn) {
      return this.on(event, fn);
    }
    once(event, fn) {
      const wrapped = (...args) => {
        this.off(event, wrapped);
        fn(...args);
      };
      return this.on(event, wrapped);
    }
    off(event, fn) {
      const arr = this._listeners.get(event);
      if (!arr) return this;
      this._listeners.set(event, arr.filter((f) => f !== fn));
      return this;
    }
    removeListener(event, fn) {
      return this.off(event, fn);
    }
    emit(event, ...args) {
      const arr = this._listeners.get(event) || [];
      for (const fn of [...arr]) fn(...args);
      return arr.length > 0;
    }
  }
  EventEmitter.EventEmitter = EventEmitter;
  EventEmitter.default = EventEmitter;
  return EventEmitter;
}

export function createNodeBuiltinMap(customCwd = WORKSPACE_ROOT) {
  const pathMod = createPathModule();
  const fsMod = createFsModule();
  const eventsMod = createEventsModule();
  const host = detectHostPlatform();

  const processObj = {
    platform: os.platform || "win32",
    arch: host.arch === "x86_64" ? "x64" : host.arch === "aarch64" ? "arm64" : host.arch,
    version: "v20.0.0-mbjs-compat",
    versions: { mbjs: "0.0.4", quickjs: "0.18.0", node: "20.0.0" },
    env: {
      OS: host.os,
      ARCH: host.arch,
      HOME: (typeof std.getenv === "function" && (std.getenv("USERPROFILE") || std.getenv("HOME"))) || "",
      PATH: (typeof std.getenv === "function" && std.getenv("PATH")) || ""
    },
    cwd: () => customCwd,
    nextTick: (fn, ...args) => Promise.resolve().then(() => fn(...args)),
    argv: ["mbjs", "extensionHost"],
    on: () => processObj,
    once: () => processObj,
    off: () => processObj,
    removeListener: () => processObj,
    emit: () => false,
    exit: () => {},
    umask: () => 0o22,
    stdout: { write: () => true, isTTY: false },
    stderr: { write: () => true, isTTY: false },
    stdin: { on: () => {}, resume: () => {}, pause: () => {} },
    hrtime: Object.assign(
      (prev) => {
        const ms = Date.now();
        const s = Math.floor(ms / 1000);
        const ns = (ms % 1000) * 1000000;
        return prev ? [s - prev[0], ns - prev[1]] : [s, ns];
      },
      { bigint: () => BigInt(Date.now()) * 1000000n }
    )
  };

  const osMod = {
    platform: () => processObj.platform,
    arch: () => processObj.arch,
    homedir: () => processObj.env.HOME || customCwd,
    tmpdir: () => (typeof std.getenv === "function" && (std.getenv("TEMP") || std.getenv("TMP"))) || "/tmp",
    EOL: host.os === "windows" ? "\r\n" : "\n",
    cpus: () => [{ model: "Host CPU", speed: 2400 }],
    release: () => "10.0",
    type: () => (host.os === "windows" ? "Windows_NT" : "Linux"),
    hostname: () => "mbbide",
    endianness: () => "LE",
    userInfo: () => ({ username: "user", homedir: processObj.env.HOME || customCwd }),
    networkInterfaces: () => ({}),
    totalmem: () => 8 * 1024 * 1024 * 1024,
    freemem: () => 4 * 1024 * 1024 * 1024
  };

  const childProcessMod = {
    execSync(command, _opts = {}) {
      const out = exec(String(command || ""), { mergeStderr: true });
      if (!out.ok) {
        const err = new Error(out.stdout || `Command failed (${out.code})`);
        err.status = out.code;
        throw err;
      }
      return String(out.stdout || "");
    },
    exec(command, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      try {
        const res = exec(String(command || ""), { mergeStderr: true });
        if (cb) {
          cb(res.ok ? null : new Error(`Exit ${res.code}`), String(res.stdout || ""), "");
        }
      } catch (err) {
        if (cb) cb(err, "", String(err));
      }
    },
    spawn() {
      const child = new eventsMod.EventEmitter();
      child.stdout = new eventsMod.EventEmitter();
      child.stderr = new eventsMod.EventEmitter();
      child.stdin = { write: () => true, end: () => {} };
      child.pid = 0;
      child.kill = () => {};
      Promise.resolve().then(() => {
        child.emit("close", 0);
      });
      return child;
    },
    fork() {
      return childProcessMod.spawn();
    }
  };

  const bufferPolyfill = {
    from(input, _enc = "utf8") {
      if (input instanceof Uint8Array) return input;
      const str = String(input ?? "");
      return {
        length: str.length,
        toString: () => str
      };
    },
    alloc: (size = 0) => new Uint8Array(size),
    concat: (list = []) => {
      const strs = list.map((x) => (typeof x?.toString === "function" ? x.toString() : ""));
      return bufferPolyfill.from(strs.join(""));
    },
    allocUnsafe: (size = 0) => new Uint8Array(size),
    isEncoding: () => true,
    byteLength: (str) => String(str ?? "").length,
    isBuffer(obj) {
      return Boolean(obj && (obj instanceof Uint8Array || (typeof obj.toString === "function" && typeof obj.length === "number")));
    }
  };

  const utilMod = {
    promisify: (fn) => (...args) =>
      new Promise((resolve, reject) => {
        fn(...args, (err, res) => (err ? reject(err) : resolve(res)));
      }),
    inherits(ctor, superCtor) {
      if (ctor && superCtor) {
        Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
      }
    },
    format: (...args) => args.map(String).join(" "),
    inspect: (v) => String(v),
    deprecate: (fn) => fn,
    debuglog: () => () => {},
    isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    types: {
      isUint8Array: (v) => v instanceof Uint8Array,
      isArrayBuffer: (v) => v instanceof ArrayBuffer,
      isAnyArrayBuffer: (v) => v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && v instanceof SharedArrayBuffer),
      isTypedArray: (v) => ArrayBuffer.isView(v) && !(v instanceof DataView),
      isDate: (v) => v instanceof Date,
      isRegExp: (v) => v instanceof RegExp,
      isPromise: (v) => v instanceof Promise,
      isMap: (v) => v instanceof Map,
      isSet: (v) => v instanceof Set,
      isNativeError: (v) => v instanceof Error
    }
  };

  const urlMod = {
    pathToFileURL: (p) => new URL(`file:///${normalizeSlashes(p).replace(/^\/+/, "")}`),
    fileURLToPath: (u) => {
      const p = decodeURIComponent(String(u).replace(/^file:\/\/\/?/, ""));
      return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/") ? p : `/${p}`;
    },
    parse: (u) => {
      try {
        const parsed = new URL(String(u));
        return { href: parsed.href, protocol: parsed.protocol, host: parsed.host, pathname: parsed.pathname, search: parsed.search };
      } catch {
        return { href: String(u), pathname: String(u) };
      }
    }
  };

  class BaseStream extends eventsMod.EventEmitter {
    pipe(dest) { return dest; }
    write() { return true; }
    end() {}
    destroy() {}
    setEncoding() { return this; }
  }

  BaseStream.Stream = BaseStream;
  BaseStream.Readable = BaseStream;
  BaseStream.Writable = BaseStream;
  BaseStream.Duplex = BaseStream;
  BaseStream.Transform = BaseStream;
  BaseStream.PassThrough = BaseStream;
  BaseStream.default = BaseStream;
  const streamMod = BaseStream;

  const assertMod = (cond, msg) => {
    if (!cond) throw new Error(msg || "Assertion failed");
  };
  assertMod.ok = assertMod;
  assertMod.strictEqual = (a, b, msg) => assertMod(a === b, msg);

  const cryptoMod = {
    randomBytes: (size = 16) => { const b = new Uint8Array(size); for (let i = 0; i < size; i++) b[i] = Math.floor(Math.random() * 256); return b; },
    randomFillSync: (buf) => { for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256); return buf; },
    randomUUID: () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = Math.floor(Math.random() * 16); return (c === "x" ? r : (r & 3) | 8).toString(16); }),
    randomInt: (a, b) => (b === undefined ? Math.floor(Math.random() * a) : a + Math.floor(Math.random() * (b - a))),
    timingSafeEqual: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
    webcrypto: globalThis.crypto,
    createHash: () => ({
      update() { return this; },
      digest: () => "0000000000000000"
    })
  };

  const isIPv4 = (s) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(String(s));
  const isIPv6 = (s) => /^[0-9a-fA-F:]+$/.test(String(s)) && String(s).includes(":");
  const netMod = {
    isIPv4,
    isIPv6,
    isIP: (s) => (isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0),
    // no real sockets in the extension host: a server "listens" on port 0 and never gets a connection
    Server: class Server extends eventsMod.EventEmitter {
      listen(...args) { const cb = args.find((x) => typeof x === "function"); this._listening = true; if (cb) setTimeout(cb, 0); setTimeout(() => this.emit("listening"), 0); return this; }
      close(cb) { this._listening = false; if (cb) setTimeout(cb, 0); return this; }
      address() { return this._listening ? { port: 0, address: "127.0.0.1", family: "IPv4" } : null; }
      unref() { return this; }
      ref() { return this; }
      get listening() { return !!this._listening; }
    },
    Socket: BaseStream,
    createServer: (...args) => { const srv = new netMod.Server(); const cb = args.find((x) => typeof x === "function"); if (cb) srv.on("connection", cb); return srv; },
    connect: () => new BaseStream()
  };

  const httpStub = {
    request: () => new BaseStream(),
    get: () => new BaseStream()
  };

  const builtins = {
    fs: fsMod,
    "fs/promises": fsMod.promises,
    path: pathMod,
    os: osMod,
    process: processObj,
    events: eventsMod,
    child_process: childProcessMod,
    buffer: { Buffer: bufferPolyfill },
    util: utilMod,
    url: urlMod,
    stream: streamMod,
    "stream/promises": {},
    assert: assertMod,
    crypto: cryptoMod,
    net: netMod,
    tls: { ...netMod, TLSSocket: BaseStream, createSecureContext: () => ({}), checkServerIdentity: () => undefined, DEFAULT_MIN_VERSION: "TLSv1.2" },
    http2: { connect: () => new BaseStream(), createServer: netMod.createServer, constants: {} },
    dns: { lookup: (_h, _o, cb) => { const f = typeof _o === "function" ? _o : cb; if (f) setTimeout(() => f(null, "127.0.0.1", 4), 0); }, promises: { lookup: async () => ({ address: "127.0.0.1", family: 4 }) } },
    worker_threads: { isMainThread: true, parentPort: null, workerData: null, threadId: 0, Worker: class Worker { constructor() { throw new Error("worker_threads are not available in the MochiBerry extension host"); } } },
    async_hooks: { AsyncLocalStorage: class AsyncLocalStorage { getStore() { return this._s; } run(s, fn, ...a) { const p = this._s; this._s = s; try { return fn(...a); } finally { this._s = p; } } enterWith(s) { this._s = s; } disable() {} }, createHook: () => ({ enable() { return this; }, disable() { return this; } }), executionAsyncId: () => 1 },
    diagnostics_channel: { channel: () => ({ hasSubscribers: false, publish() {}, subscribe() {}, unsubscribe() {} }), subscribe() {}, unsubscribe() {} },
    v8: { getHeapStatistics: () => ({ total_heap_size: 0, used_heap_size: 0, heap_size_limit: 0 }) },
    vm: { runInThisContext: (code) => (0, eval)(code), Script: class Script { constructor(c) { this.c = c; } runInThisContext() { return (0, eval)(this.c); } } },
    module: { builtinModules: [], createRequire: () => (id) => { throw new Error(`Cannot find module '${id}'`); } },
    constants: {},
    http: httpStub,
    https: httpStub,
    zlib: { createGunzip: () => new BaseStream(), createGzip: () => new BaseStream() },
    tty: { isatty: () => false },
    querystring: {
      parse: (s) => Object.fromEntries(new URLSearchParams(String(s || ""))),
      stringify: (o) => new URLSearchParams(o || {}).toString()
    },
    string_decoder: {
      StringDecoder: class { write(b) { return String(b); } end() { return ""; } }
    },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval },
    perf_hooks: { performance: { now: () => Date.now() } },
    readline: { createInterface: () => new eventsMod.EventEmitter() }
  };

  fsMod.createReadStream = () => new BaseStream();
  fsMod.createWriteStream = () => new BaseStream();
  fsMod.ReadStream = BaseStream;
  fsMod.WriteStream = BaseStream;
  fsMod.Stats = class Stats {};
  fsMod.Dirent = class Dirent {};

  const setImmediateFn = (fn, ...args) => setTimeout(() => fn(...args), 0);
  const clearImmediateFn = (id) => clearTimeout(id);

  return {
    processObj,
    Buffer: bufferPolyfill,
    setImmediate: setImmediateFn,
    clearImmediate: clearImmediateFn,
    resolve(specifier) {
      const clean = String(specifier || "").replace(/^node:/, "");
      return builtins[clean] || null;
    }
  };
}
