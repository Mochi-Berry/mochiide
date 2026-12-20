/*
 * url-polyfill.js — minimal WHATWG URL + URLSearchParams for the MochiBerry runtime.
 *
 * The mbjs runtime has no `URL` / `URLSearchParams` globals (`typeof URL === "undefined"`).
 * That breaks real code in ways that are hard to guess from the error message:
 *   - `url.pathToFileURL(p).href` (prettier loading its own package) threw inside the shim,
 *      and the failure surfaced as "could not load module filename '.../index.mjs'".
 *   - `new URLSearchParams(...)` in querystring.stringify.
 *   - any extension doing `new URL(request.url)`.
 *
 * This implements the parts that appear in real extensions: parsing an absolute URL with a
 * scheme/authority/path/query/hash, resolving relative references against a base, the
 * common getters, and href/toString. It is not a full RFC 3986 implementation.
 */

function splitHash(input) {
  const i = input.indexOf("#");
  if (i === -1) return [input, ""];
  return [input.slice(0, i), input.slice(i)];
}

function splitQuery(input) {
  const i = input.indexOf("?");
  if (i === -1) return [input, ""];
  return [input.slice(0, i), input.slice(i + 1)];
}

function normalizePathDots(pathname) {
  const isAbsolute = pathname.startsWith("/");
  const trailing = pathname.endsWith("/") && pathname.length > 1;
  const out = [];
  for (const seg of pathname.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  let joined = out.join("/");
  if (isAbsolute) joined = `/${joined}`;
  if (trailing && !joined.endsWith("/")) joined += "/";
  return joined || (isAbsolute ? "/" : "");
}

const SPECIAL_SCHEMES = new Set(["http", "https", "ws", "wss", "ftp", "file"]);

export class URLSearchParamsImpl {
  constructor(init = "") {
    this._entries = [];
    if (typeof init === "string") {
      const raw = init.startsWith("?") ? init.slice(1) : init;
      if (raw) {
        for (const pair of raw.split("&")) {
          if (!pair) continue;
          const eq = pair.indexOf("=");
          const key = eq === -1 ? pair : pair.slice(0, eq);
          const value = eq === -1 ? "" : pair.slice(eq + 1);
          this._entries.push([decodeURIComponent(key.replace(/\+/g, " ")), decodeURIComponent(value.replace(/\+/g, " "))]);
        }
      }
    } else if (Array.isArray(init)) {
      for (const pair of init) {
        if (Array.isArray(pair) && pair.length >= 2) this._entries.push([String(pair[0]), String(pair[1])]);
      }
    } else if (init && typeof init === "object") {
      for (const key of Object.keys(init)) {
        const v = init[key];
        if (v === undefined) continue;
        this._entries.push([String(key), String(v)]);
      }
    }
  }
  append(key, value) {
    this._entries.push([String(key), String(value)]);
  }
  set(key, value) {
    const k = String(key);
    const idx = this._entries.findIndex((e) => e[0] === k);
    this._entries = this._entries.filter((e) => e[0] !== k);
    if (idx === -1) this._entries.push([k, String(value)]);
    else this._entries.splice(idx, 0, [k, String(value)]);
  }
  get(key) {
    const found = this._entries.find((e) => e[0] === String(key));
    return found ? found[1] : null;
  }
  getAll(key) {
    return this._entries.filter((e) => e[0] === String(key)).map((e) => e[1]);
  }
  has(key) {
    return this._entries.some((e) => e[0] === String(key));
  }
  delete(key) {
    this._entries = this._entries.filter((e) => e[0] !== String(key));
  }
  forEach(fn, thisArg) {
    for (const [k, v] of this._entries) fn.call(thisArg, v, k, this);
  }
  entries() {
    return this._entries[Symbol.iterator]();
  }
  keys() {
    return this._entries.map((e) => e[0])[Symbol.iterator]();
  }
  values() {
    return this._entries.map((e) => e[1])[Symbol.iterator]();
  }
  [Symbol.iterator]() {
    return this.entries();
  }
  toString() {
    return this._entries
      .map(([k, v]) => `${encodeURIComponent(k).replace(/%20/g, "+")}=${encodeURIComponent(v).replace(/%20/g, "+")}`)
      .join("&");
  }
}

export class URLImpl {
  constructor(input, base) {
    if (input instanceof URLImpl) {
      this.href = input.href;
      this._parse(this.href);
      return;
    }
    const raw = String(input === undefined || input === null ? "" : input);
    let resolved = raw;

    if (base !== undefined && base !== null) {
      const baseUrl = base instanceof URLImpl ? base.href : String(base);
      const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(raw);
      if (schemeMatch) {
        resolved = raw;
      } else if (raw.startsWith("//")) {
        resolved = `${/^([A-Za-z][A-Za-z0-9+.-]*:)/.exec(baseUrl)?.[1] || ""}${raw}`;
      } else {
        const b = new URLImpl(baseUrl);
        const [baseNoHash] = splitHash(b.href);
        const [baseNoQuery] = splitQuery(baseNoHash);
        if (raw.startsWith("/")) {
          resolved = `${b.protocol}//${b.host}${raw}`;
        } else if (raw.startsWith("?") || raw.startsWith("#")) {
          resolved = `${baseNoQuery}${raw}`;
        } else {
          const dir = baseNoQuery.slice(0, baseNoQuery.lastIndexOf("/") + 1);
          resolved = `${dir}${raw}`;
        }
      }
    }

    this.href = resolved;
    this._parse(resolved);
  }

  _parse(value) {
    const [withoutHash, hash] = splitHash(value);
    const [withoutQuery, query] = splitQuery(withoutHash);
    const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(withoutQuery);

    this.protocol = schemeMatch ? `${schemeMatch[1].toLowerCase()}:` : "";
    let rest = schemeMatch ? withoutQuery.slice(schemeMatch[0].length) : withoutQuery;

    let authority = "";
    this._hadAuthority = rest.startsWith("//");
    if (rest.startsWith("//")) {
      rest = rest.slice(2);
      const slash = rest.indexOf("/");
      authority = slash === -1 ? rest : rest.slice(0, slash);
      rest = slash === -1 ? "" : rest.slice(slash);
    }

    const at = authority.lastIndexOf("@");
    if (at !== -1) {
      const userinfo = authority.slice(0, at);
      authority = authority.slice(at + 1);
      const colon = userinfo.indexOf(":");
      this.username = colon === -1 ? userinfo : userinfo.slice(0, colon);
      this.password = colon === -1 ? "" : userinfo.slice(colon + 1);
    } else {
      this.username = "";
      this.password = "";
    }

    const portMatch = /:(\d*)$/.exec(authority);
    if (portMatch && !authority.startsWith("[")) {
      this.port = portMatch[1];
      this.hostname = authority.slice(0, portMatch.index).toLowerCase();
    } else {
      this.port = "";
      this.hostname = authority.toLowerCase();
    }
    this.host = this.port ? `${this.hostname}:${this.port}` : this.hostname;

    this.pathname = SPECIAL_SCHEMES.has(this.protocol.replace(":", ""))
      ? normalizePathDots(rest || "/")
      : rest;

    this.search = query ? `?${query}` : "";
    this.hash = hash;
    this.origin = this.protocol && this.host ? `${this.protocol}//${this.host}` : "null";
    this.searchParams = new URLSearchParamsImpl(query);
    /* Keep href consistent with the already-normalised parts: resolving "./x.mjs"
     * against a base must not leave "/./" or "/../" inside href. */
    this.href = this.toString();
  }

  toString() {
    /* A "file:" URL still carries an (empty) authority: file:///C:/x, not file:/C:/x.
     * Track whether the original had "//" so serialisation matches what callers expect. */
    const auth = this.host ? `//${this.host}` : this._hadAuthority ? "//" : "";
    return `${this.protocol}${auth}${this.pathname}${this.search}${this.hash}`;
  }

  toJSON() {
    return this.href;
  }

  static canParse(input, base) {
    try {
      new URLImpl(input, base);
      return true;
    } catch {
      return false;
    }
  }

  static createObjectURL() {
    return "blob:mochi-unsupported";
  }

  static revokeObjectURL() {}
}

export function createUrlGlobals() {
  return { URL: URLImpl, URLSearchParams: URLSearchParamsImpl };
}
