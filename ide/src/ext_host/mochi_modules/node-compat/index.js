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
import { createBufferModule } from "./buffer.js";
import { createPunycodeModule } from "./punycode.js";
import { URLImpl, URLSearchParamsImpl } from "./url-polyfill.js";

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
    },
    /* path.parse / relative / format / toNamespacedPath — path-scurry (used by glob and by
     * redhat.vscode-xml) calls these during construction; without them activation died with
     * "not a function" inside parseRootPath. */
    parse(p) {
      const clean = normalizeSlashes(p);
      const drive = /^[A-Za-z]:/.exec(clean)?.[0] || "";
      const rest = drive ? clean.slice(drive.length) : clean;
      const idx = rest.lastIndexOf("/");
      const dir = idx >= 0 ? rest.slice(0, idx) || "/" : "";
      const base = rest.slice(idx + 1) || (drive ? "" : rest);
      const dot = base.lastIndexOf(".");
      const ext = dot > 0 ? base.slice(dot) : "";
      const name = ext ? base.slice(0, -ext.length) : base;
      const root = drive ? `${drive}/` : clean.startsWith("/") ? "/" : "";
      return { root, dir: drive && dir === "/" ? `${drive}/` : drive ? `${drive}${dir}` : dir, base, ext, name };
    },
    format(obj = {}) {
      const dir = obj.dir || obj.root || "";
      const base = obj.base || `${obj.name || ""}${obj.ext || ""}`;
      if (!dir) return base;
      return `${normalizeSlashes(dir).replace(/\/+$/, "")}/${base}`;
    },
    relative(from, to) {
      const a = pathMod.resolve(from).split("/").filter(Boolean);
      const b = pathMod.resolve(to).split("/").filter(Boolean);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      const up = new Array(a.length - i).fill("..");
      return [...up, ...b.slice(i)].join("/");
    },
    toNamespacedPath(p) {
      return String(p || "");
    }
  };
  pathMod.posix = pathMod;
  pathMod.win32 = pathMod;
  return pathMod;
}

/* fs.Dirent — what readdirSync({ withFileTypes: true }) yields. The empty placeholder
 * assigned further down used to satisfy `instanceof` only; `isFile()` / `isDirectory()`
 * are what real code actually calls. */
class Dirent {
  constructor(name, parentPath, isDir, exists) {
    this.name = String(name);
    this.parentPath = String(parentPath || "");
    this.path = this.parentPath;
    this._isDir = Boolean(isDir);
    this._exists = exists !== false;
  }
  isFile() {
    return this._exists && !this._isDir;
  }
  isDirectory() {
    return this._exists && this._isDir;
  }
  isBlockDevice() {
    return false;
  }
  isCharacterDevice() {
    return false;
  }
  isFIFO() {
    return false;
  }
  isSocket() {
    return false;
  }
  isSymbolicLink() {
    return false;
  }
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
    /* fs-extra (pulled in by ms-python.vscode-python-envs) does
     *   typeof fs.realpath.native === "function" ? t.realpath.native = universialify(fs.realpath.native) : ...
     * and then calls it. Without `.native` the async form it captured is undefined and
     * activation dies with "not a function". Node exposes both `realpath` and
     * `realpathSync` with a `.native` alias, so mirror that here. */
    realpath: Object.assign(
      function realpath(target, optsOrCb, maybeCb) {
        const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
        const resolved = pathMod.resolve(target);
        if (cb) {
          cb(null, resolved);
          return undefined;
        }
        return Promise.resolve(resolved);
      },
      { native: (target, optsOrCb, maybeCb) => fsMod.realpath(target, optsOrCb, maybeCb) }
    ),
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
    readdirSync(target, options) {
      const res = os.readdir(normalizeSlashes(target));
      const list = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
      const names = Array.isArray(list) ? list.filter((n) => n !== "." && n !== "..") : [];
      /* Node's `{ withFileTypes: true }` returns Dirent objects; tools like nls-style
       * locale resolution call `entry.isFile()` on them. Ignoring the option made those
       * die with "not a function", so honour it with a real Dirent. */
      const withFileTypes = Boolean(options && typeof options === "object" && options.withFileTypes);
      if (!withFileTypes) return names;
      const dir = normalizeSlashes(target);
      return names.map((name) => {
        const full = `${dir.replace(/\/+$/, "")}/${name}`;
        const st = statSafe(full);
        const mode = Number((st && st.mode) || 0);
        const isDir = st ? (mode & os.S_IFMT) === os.S_IFDIR : false;
        return new Dirent(name, full, isDir, Boolean(st));
      });
    },
    readdir(target, optsOrCb, maybeCb) {
      const cb = typeof optsOrCb === "function" ? optsOrCb : maybeCb;
      const options = typeof optsOrCb === "object" && optsOrCb !== null ? optsOrCb : undefined;
      try {
        cb?.(null, fsMod.readdirSync(target, options));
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
  /* Node's EventEmitter is a plain function, not a class: plenty of packages still call
   * `EventEmitter.call(this)` inside their own constructor to inherit the behaviour
   * (image-size does exactly that, which is how this stayed hidden until extension
   * activation reached it). A class throws "class constructors must be invoked with 'new'".
   * So this stays a function, with the methods on the prototype. */
  function EventEmitter() {
    if (!(this instanceof EventEmitter)) {
      const created = Object.create(EventEmitter.prototype);
      EventEmitter.apply(created, arguments);
      return created;
    }
    this._listeners = new Map();
    this._maxListeners = undefined;
  }

  EventEmitter.prototype.on = function on(event, fn) {
    if (!this._listeners) this._listeners = new Map();
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    this._listeners.get(event).push(fn);
    return this;
  };
  EventEmitter.prototype.addListener = function addListener(event, fn) {
    return this.on(event, fn);
  };
  EventEmitter.prototype.prependListener = function prependListener(event, fn) {
    if (!this._listeners) this._listeners = new Map();
    if (!this._listeners.has(event)) this._listeners.set(event, []);
    this._listeners.get(event).unshift(fn);
    return this;
  };
  EventEmitter.prototype.once = function once(event, fn) {
    const self = this;
    function wrapped(...args) {
      self.off(event, wrapped);
      fn.apply(self, args);
    }
    wrapped.listener = fn;
    return this.on(event, wrapped);
  };
  EventEmitter.prototype.off = function off(event, fn) {
    if (!this._listeners) return this;
    const arr = this._listeners.get(event);
    if (!arr) return this;
    this._listeners.set(event, arr.filter((f) => f !== fn && f.listener !== fn));
    return this;
  };
  EventEmitter.prototype.removeListener = function removeListener(event, fn) {
    return this.off(event, fn);
  };
  EventEmitter.prototype.removeAllListeners = function removeAllListeners(event) {
    if (!this._listeners) return this;
    if (event === undefined) this._listeners.clear();
    else this._listeners.delete(event);
    return this;
  };
  EventEmitter.prototype.listeners = function listeners(event) {
    return ((this._listeners && this._listeners.get(event)) || []).slice();
  };
  EventEmitter.prototype.listenerCount = function listenerCount(event) {
    return ((this._listeners && this._listeners.get(event)) || []).length;
  };
  EventEmitter.prototype.eventNames = function eventNames() {
    return this._listeners ? [...this._listeners.keys()] : [];
  };
  EventEmitter.prototype.setMaxListeners = function setMaxListeners(n) {
    this._maxListeners = n;
    return this;
  };
  EventEmitter.prototype.getMaxListeners = function getMaxListeners() {
    return this._maxListeners === undefined ? 10 : this._maxListeners;
  };
  EventEmitter.prototype.emit = function emit(event, ...args) {
    const arr = (this._listeners && this._listeners.get(event)) || [];
    if (!arr.length && event === "error") {
      const err = args[0];
      throw err instanceof Error ? err : new Error(`Unhandled error event: ${String(err)}`);
    }
    for (const fn of [...arr]) fn.apply(this, args);
    return arr.length > 0;
  };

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
    freemem: () => 4 * 1024 * 1024 * 1024,
    /* os.constants.signals — redhat.vscode-xml does
     * `[...os.constants.signals, ...killSignals].map(...)` at load; with `constants`
     * undefined it died with "Cannot convert undefined or null to object". */
    constants: {
      signals: {
        SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6,
        SIGBUS: 7, SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12,
        SIGPIPE: 13, SIGALRM: 14, SIGTERM: 15, SIGCHLD: 17, SIGCONT: 18, SIGSTOP: 19,
        SIGTSTP: 20, SIGTTIN: 21, SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24, SIGXFSZ: 25,
        SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28, SIGIO: 29, SIGPWR: 30, SIGSYS: 31
      },
      errno: {
        EPERM: -1, ENOENT: -2, ESRCH: -3, EINTR: -4, EIO: -5, ENXIO: -6, E2BIG: -7,
        ENOEXEC: -8, EBADF: -9, ECHILD: -10, EAGAIN: -11, ENOMEM: -12, EACCES: -13,
        EFAULT: -14, EBUSY: -16, EEXIST: -17, EXDEV: -18, ENODEV: -19, ENOTDIR: -20,
        EISDIR: -21, EINVAL: -22, ENFILE: -23, EMFILE: -24, ENOTTY: -25, EFBIG: -27,
        ENOSPC: -28, ESPIPE: -29, EROFS: -30, EMLINK: -31, EPIPE: -32, ENAMETOOLONG: -38
      },
      priority: {
        PRIORITY_LOW: 19, PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0,
        PRIORITY_ABOVE_NORMAL: -7, PRIORITY_HIGH: -14, PRIORITY_HIGHEST: -20
      }
    }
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

  const bufferPolyfill = createBufferModule().Buffer;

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
      isNativeError: (v) => v instanceof Error,
      isArrayBufferView: (v) => ArrayBuffer.isView(v),
      isBoolean: (v) => typeof v === "boolean",
      isNumber: (v) => typeof v === "number",
      isString: (v) => typeof v === "string",
      isSymbol: (v) => typeof v === "symbol",
      isBigInt: (v) => typeof v === "bigint",
      isFunction: (v) => typeof v === "function",
      isNull: (v) => v === null,
      isUndefined: (v) => v === undefined,
      isNullOrUndefined: (v) => v === null || v === undefined,
      isObject: (v) => v !== null && typeof v === "object",
      isPrimitive: (v) => v === null || (typeof v !== "object" && typeof v !== "function"),
      isBoxedPrimitive: (v) => v instanceof Number || v instanceof String || v instanceof Boolean,
      isWeakMap: (v) => v instanceof WeakMap,
      isWeakSet: (v) => v instanceof WeakSet,
      isExternal: () => false,
      isModuleNamespaceObject: (v) => Boolean(v) && v[Symbol.toStringTag] === "Module",
      isArgumentsObject: (v) => Object.prototype.toString.call(v) === "[object Arguments]"
    }
  };
  utilMod.types = utilMod.types;

  const urlMod = {
    pathToFileURL: (p) => new URLImpl(`file:///${normalizeSlashes(p).replace(/^\/+/, "")}`),
    fileURLToPath: (u) => {
      const p = decodeURIComponent(String(u).replace(/^file:\/\/\/?/, ""));
      return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/") ? p : `/${p}`;
    },
    parse: (u) => {
      try {
        const parsed = new URLImpl(String(u));
        return { href: parsed.href, protocol: parsed.protocol, host: parsed.host, pathname: parsed.pathname, search: parsed.search };
      } catch {
        return { href: String(u), pathname: String(u) };
      }
    },
    URL: URLImpl,
    URLSearchParams: URLSearchParamsImpl,
    domainToASCII: (d) => String(d || ""),
    domainToUnicode: (d) => String(d || "")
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
    buffer: createBufferModule(),
    util: utilMod,
    url: urlMod,
    stream: streamMod,
    "stream/promises": {},
    /* Subpath builtins appear as their own specifiers ("util/types", "assert/strict",
     * "path/posix"). Without entries here they fell through to the node_modules search and
     * died with "Module 'util/types' not found" (ms-python.vscode-python-envs). */
    "util/types": utilMod.types,
    "assert/strict": assertMod,
    "path/posix": pathMod,
    "path/win32": pathMod,
    "dns/promises": { lookup: async () => ({ address: "127.0.0.1", family: 4 }) },
    "timers/promises": {
      setTimeout: (ms = 0, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms)),
      setImmediate: (value) => new Promise((resolve) => setTimeout(() => resolve(value), 0)),
      setInterval: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true }) }) }),
      scheduler: { wait: (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms)), yield: () => Promise.resolve() }
    },
    assert: assertMod,
    crypto: cryptoMod,
    net: netMod,
    tls: { ...netMod, TLSSocket: BaseStream, createSecureContext: () => ({}), checkServerIdentity: () => undefined, DEFAULT_MIN_VERSION: "TLSv1.2" },
    http2: { connect: () => new BaseStream(), createServer: netMod.createServer, constants: {} },
    dns: { lookup: (_h, _o, cb) => { const f = typeof _o === "function" ? _o : cb; if (f) setTimeout(() => f(null, "127.0.0.1", 4), 0); }, promises: { lookup: async () => ({ address: "127.0.0.1", family: 4 }) } },
    worker_threads: { isMainThread: true, parentPort: null, workerData: null, threadId: 0, Worker: class Worker { constructor() { throw new Error("worker_threads are not available in the MochiBerry extension host"); } } },
    async_hooks: { AsyncLocalStorage: class AsyncLocalStorage { getStore() { return this._s; } run(s, fn, ...a) { const p = this._s; this._s = s; try { return fn(...a); } finally { this._s = p; } } enterWith(s) { this._s = s; } disable() {} }, createHook: () => ({ enable() { return this; }, disable() { return this; } }), executionAsyncId: () => 1 },
    diagnostics_channel: (() => {
      /* lru-cache (pulled in by redhat.vscode-xml, C3 and python-envs) evaluates
       * `diagnostics_channel.tracingChannel("lru-cache")` at module load. With only
       * `channel()` here that call threw "not a function" and killed activation
       * before the extension's own code ran. A tracing channel is just a bundle of
       * five named channels, so hand back the real shape. */
      const makeChannel = (name) => ({
        name,
        hasSubscribers: false,
        publish() {},
        subscribe() {
          return () => {};
        },
        unsubscribe() {}
      });
      const tracingChannel = (name) => {
        const channels = {
          start: makeChannel(`${name}:start`),
          end: makeChannel(`${name}:end`),
          asyncStart: makeChannel(`${name}:asyncStart`),
          asyncEnd: makeChannel(`${name}:asyncEnd`),
          error: makeChannel(`${name}:error`)
        };
        // run the traced fn directly: nothing is subscribed, so tracing must be a no-op
        const run = (fn) => (...args) => fn(...args);
        return {
          name,
          ...channels,
          hasSubscribers: false,
          traceSync: (fn, ctx, ...args) => fn(...args),
          tracePromise: (fn, ctx, ...args) => Promise.resolve().then(() => fn(...args)),
          traceCallback: (fn, ctx, ...args) => fn(...args),
          _run: run
        };
      };
      return {
        channel: makeChannel,
        tracingChannel,
        subscribe() {},
        unsubscribe() {},
        hasSubscribers: false
      };
    })(),
    v8: { getHeapStatistics: () => ({ total_heap_size: 0, used_heap_size: 0, heap_size_limit: 0 }) },
    vm: { runInThisContext: (code) => (0, eval)(code), Script: class Script { constructor(c) { this.c = c; } runInThisContext() { return (0, eval)(this.c); } } },
    /* `createRequire(url)` must resolve inside the extension's own module graph, which only
     * the host knows. The host installs a resolver through setCreateRequireFactory() before
     * evaluating a module; the fallback keeps a bare require("module") from failing opaquely. */
    module: {
      builtinModules: [],
      createRequire: (fromUrl) => {
        const factory = createNodeBuiltinMap.createRequireFactory;
        if (typeof factory === "function") return factory(String(fromUrl || ""));
        const fail = (id) => {
          throw new Error(`Cannot find module '${id}'`);
        };
        fail.resolve = fail;
        return fail;
      }
    },
    constants: {},
    http: httpStub,
    https: httpStub,
    zlib: { createGunzip: () => new BaseStream(), createGzip: () => new BaseStream() },
    tty: { isatty: () => false },
    querystring: {
      parse: (s) => Object.fromEntries(new URLSearchParamsImpl(String(s || ""))),
      stringify: (o) => new URLSearchParamsImpl(o || {}).toString()
    },
    string_decoder: {
      StringDecoder: class { write(b) { return String(b); } end() { return ""; } }
    },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval },
    perf_hooks: { performance: { now: () => Date.now() } },
    readline: { createInterface: () => new eventsMod.EventEmitter() },
    punycode: createPunycodeModule(),
    "node:punycode": createPunycodeModule()
  };

  fsMod.createReadStream = () => new BaseStream();
  fsMod.createWriteStream = () => new BaseStream();
  fsMod.ReadStream = BaseStream;
  fsMod.WriteStream = BaseStream;
  fsMod.Stats = class Stats {};
  fsMod.Dirent = Dirent;

  const setImmediateFn = (fn, ...args) => setTimeout(() => fn(...args), 0);
  const clearImmediateFn = (id) => clearTimeout(id);

  const api = {
    processObj,
    Buffer: bufferPolyfill,
    setImmediate: setImmediateFn,
    clearImmediate: clearImmediateFn,
    resolve(specifier) {
      const clean = String(specifier || "").replace(/^node:/, "");
      return builtins[clean] || null;
    }
  };

  /* The host installs this before evaluating each module so `require("module").createRequire(url)`
   * resolves relative to that module, not to the server process. */
  api.setCreateRequireFactory = (factory) => {
    createNodeBuiltinMap.createRequireFactory = factory;
  };

  return api;
}
