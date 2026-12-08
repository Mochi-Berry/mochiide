/*
 * rspack_compat/path.js — node:path over mbjs (pure JS, no native code).
 *
 * Covers the surface Rspack config resolution and its JS loader pipeline use.
 * Rspack's Rust core needs none of this: it never runs under mbjs at all
 * (see ../README.md and probe.js).
 */
import * as os from "mbjs:os";

const IS_WIN = String(os.platform || "win32").toLowerCase() === "win32";

function normSlashes(p) {
  return String(p === undefined || p === null ? "" : p).replace(/\\/g, "/");
}

function isAbs(p) {
  return /^([A-Za-z]:)?\//.test(normSlashes(p));
}

function splitDrive(p) {
  const clean = normSlashes(p);
  const m = /^([A-Za-z]:)(\/.*)?$/.exec(clean);
  if (!m) return { drive: "", rest: clean };
  return { drive: m[1], rest: m[2] || "/" };
}

function chain(parts) {
  let acc = "";
  for (const part of parts) {
    const clean = normSlashes(part);
    if (!clean) continue;
    if (isAbs(clean)) acc = clean;
    else acc = acc ? `${acc}/${clean}` : clean;
  }
  return acc;
}

function squash(p) {
  const { drive, rest } = splitDrive(p);
  const stack = [];
  for (const seg of rest.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length && stack[stack.length - 1] !== "..") stack.pop();
      else if (!isAbs(p)) stack.push("..");
      continue;
    }
    stack.push(seg);
  }
  const lead = isAbs(p) ? "/" : "";
  return `${drive}${lead}${stack.join("/")}` || (drive ? `${drive}/` : ".");
}

function cwd() {
  try {
    const c = os.getcwd();
    return normSlashes(Array.isArray(c) ? c[0] : c);
  } catch {
    return ".";
  }
}

const pathMod = {
  sep: "/",
  delimiter: IS_WIN ? ";" : ":",

  normalize(p) {
    const out = squash(normSlashes(p));
    return out.length > 1 ? out.replace(/\/$/, "") : out;
  },

  join(...parts) {
    return pathMod.normalize(chain(parts.filter((p) => p !== undefined && p !== null && p !== "")));
  },

  resolve(...parts) {
    const input = parts.filter((p) => p !== undefined && p !== null && p !== "").map(normSlashes);
    let acc = "";
    for (const part of input) {
      if (isAbs(part)) acc = part;
      else acc = acc ? `${acc}/${part}` : part;
    }
    if (!isAbs(acc)) acc = `${cwd()}/${acc}`;
    return pathMod.normalize(acc);
  },

  isAbsolute: isAbs,

  dirname(p) {
    const clean = normSlashes(p).replace(/\/+$/, "");
    const idx = clean.lastIndexOf("/");
    if (idx < 0) return ".";
    if (idx === 0) return "/";
    const head = clean.slice(0, idx);
    return /^[A-Za-z]:$/.test(head) ? `${head}/` : head;
  },

  basename(p, ext) {
    const clean = normSlashes(p).replace(/\/+$/, "");
    const base = clean.slice(clean.lastIndexOf("/") + 1);
    if (ext && base.endsWith(ext) && base.length > ext.length) {
      return base.slice(0, base.length - ext.length);
    }
    return base;
  },

  extname(p) {
    const base = pathMod.basename(p);
    const idx = base.lastIndexOf(".");
    return idx > 0 ? base.slice(idx) : "";
  },

  relative(from, to) {
    const a = pathMod.resolve(from).split("/").filter(Boolean);
    const b = pathMod.resolve(to).split("/").filter(Boolean);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/") || "";
  },

  parse(p) {
    const clean = normSlashes(p);
    const ext = pathMod.extname(clean);
    const dir = pathMod.dirname(clean);
    const base = pathMod.basename(clean);
    return {
      root: isAbs(clean) ? clean.slice(0, clean.indexOf("/") + 1) : "",
      dir: dir === "." ? "" : dir,
      base,
      ext,
      name: ext ? base.slice(0, base.length - ext.length) : base
    };
  },

  toNamespacedPath(p) {
    return p;
  },

  get posix() {
    return pathMod;
  },

  get win32() {
    return pathMod;
  }
};

export default pathMod;
export const { sep, delimiter, normalize, join, resolve, isAbsolute, dirname, basename, extname } =
  pathMod;
