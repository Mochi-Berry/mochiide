/*
 * honoServer.js — Hono HTTP layer for the mbjs runtime.
 *
 * Hono is web-standards first, while mbjs exposes a Node-flavoured `net` shim
 * without Request/Response/Headers. This module:
 *
 *   1. installs the small Fetch-API subset Hono needs,
 *   2. creates real Hono apps (app.fetch is the source of truth), and
 *   3. bridges SEVM's `createServer` requests into app.fetch while exposing an
 *      middleware-style registration API (get/post/use), so the IDE routes
 *      stay readable while running on Hono.
 *
 * Import this dynamically after chdir(SEVM_ROOT): the net shim resolves its
 * native `mochinode_net.dll` from the working directory at module load.
 */
import { Hono } from "../../node_modules/hono/dist/index.js";
import { createServer } from "../../vendor/sevm/node_modules/net/index.js";
import { loadNative } from "../../vendor/sevm/node_modules/mochinode/index.js";
import { parseRequest, makeResponse, wantsKeepAlive } from "../../vendor/sevm/node_modules/net/lib/http.js";
import * as hostOs from "mbjs:os";
import * as hostStd from "mbjs:std";

/* Same native plugin the net shim uses, resolved now (module load runs after chdir(SEVM_ROOT)). */
let netNative = null;
try {
  netNative = await loadNative("mochinode_net.dll");
} catch {
  netNative = null; // fall back to the shim's own serve loop
}

/*
 * Resilient serve loop. The shim's listen() is ONE async loop over a single thread; any
 * exception that escapes it (e.g. writing to a socket the browser already dropped on reload,
 * or a malformed request) ends the loop silently: the port stays bound but nothing is ever
 * accepted again, which looks like "refresh hangs forever". This copy isolates every
 * connection in try/catch and bounds each handler, so one bad request can't stop the server.
 */
const HANDLER_LIMIT_MS = 120000;
/* The buffered Mochi gateway waits for the whole provider answer (curl); the page and the
 * route already allow 300s, so this one route must outlive the default handler bound. */
const LONG_HANDLER_LIMIT_MS = 310000;
const LONG_HANDLER_PATH = /^\/api\/mochi\/chat$/;
const KEEPALIVE_IDLE_MS = 2000;
const MAX_REQ_PER_CONN = 100;
const tick = (ms) => new Promise((r) => hostOs.setTimeout(r, ms));

/* Content-Length counts UTF-8 bytes, but the socket buffer is a JS string (`buf.length`
 * is UTF-16 units). With emoji/non-ASCII in the body the old check never saw a complete
 * request and the deadline closed the connection ("Failed to fetch"); walk the body to
 * the code unit where the last needed byte ends instead. */
function bodyEnd(buf, start, need) {
  let bytes = 0;
  let i = start;
  while (i < buf.length && bytes < need) {
    const c = buf.charCodeAt(i);
    if (c < 0x80) { bytes += 1; i += 1; }
    else if (c < 0x800) { bytes += 2; i += 1; }
    else if (c >= 0xD800 && c <= 0xDBFF) { bytes += 4; i += 2; }
    else { bytes += 3; i += 1; }
  }
  return bytes < need ? -1 : i;
}

function takeRequest(buf) {
  const i = buf.indexOf("\r\n\r\n");
  if (i < 0) return null;
  const bodyStart = i + 4;
  const cl = /content-length:\s*(\d+)/i.exec(buf.slice(0, i));
  const need = cl ? parseInt(cl[1], 10) : 0;
  const end = bodyEnd(buf, bodyStart, need);
  if (end < 0) return null;
  return { req: parseRequest(buf.slice(0, end)), rest: buf.slice(end) };
}

function safeWrite(conn, data) {
  try {
    netNative.httpWrite(conn, data);
  } catch {
    /* client went away (reload / tab closed): nothing to deliver */
  }
}

async function serveConnection(conn, handler) {
  let buf = "";
  let served = 0;
  let deadline = Date.now() + 2500;
  for (;;) {
    let taken = takeRequest(buf);
    if (!taken) {
      const chunk = netNative.httpRead(conn, 16384);
      if (chunk === undefined) return;
      if (chunk === -2) {
        if (Date.now() > deadline) return;
        await tick(1);
        continue;
      }
      buf += chunk;
      taken = takeRequest(buf);
      if (!taken) {
        if (Date.now() > deadline) return;
        continue;
      }
    }
    buf = taken.rest;
    served += 1;
    const keepAlive = wantsKeepAlive(taken.req) && served < MAX_REQ_PER_CONN;
    const res = makeResponse(safeWrite, conn, keepAlive);
    let timer = null;
    const handlerLimitMs = LONG_HANDLER_PATH.test(String(taken.req && taken.req.path || ""))
      ? LONG_HANDLER_LIMIT_MS
      : HANDLER_LIMIT_MS;
    const limit = new Promise((resolve) => {
      timer = hostOs.setTimeout(() => resolve("timeout"), handlerLimitMs);
    });
    let outcome;
    try {
      outcome = await Promise.race([Promise.resolve(handler(taken.req, res)).then(() => "ok"), limit]);
    } catch (err) {
      outcome = "error";
      console.error("[mbbide] request failed:", taken.req && taken.req.url, err && err.message ? err.message : err);
    } finally {
      try { hostOs.clearTimeout(timer); } catch { /* ignore */ }
    }
    if (outcome !== "ok") {
      if (outcome === "timeout") console.error("[mbbide] request exceeded " + handlerLimitMs + "ms:", taken.req && taken.req.url);
      try {
        res.statusCode = outcome === "timeout" ? 504 : 500;
        res.end(JSON.stringify({ ok: false, error: outcome === "timeout" ? "Request timed out" : "Internal error" }), "application/json; charset=utf-8");
      } catch { /* already ended */ }
      return; // drop the connection: a stuck handler may still write to res later
    }
    if (!keepAlive) return;
    deadline = Date.now() + KEEPALIVE_IDLE_MS;
  }
}

/* Bind address: MBBIDE_HOST (e.g. 127.0.0.1 inside the Android app), else all interfaces. */
function bindHost(explicit) {
  if (typeof explicit === "string" && explicit) return explicit;
  try {
    const v = hostStd.getenv("MBBIDE_HOST");
    return v ? String(v) : "";
  } catch {
    return "";
  }
}

function resilientListen(port, handler, onListen, host) {
  const fd = netNative.httpServer(port, bindHost(host));
  if (fd < 0) return Promise.reject(new Error("net: listen(" + port + ") failed"));
  if (onListen) onListen();
  const MAX_ACTIVE_CONNECTIONS = 32;
  let active = 0;
  return (async () => {
    for (;;) {
      let conn = -1;
      try {
        conn = netNative.httpAccept(fd);
      } catch (err) {
        console.error("[mbbide] accept failed:", err && err.message ? err.message : err);
        conn = -1;
      }
      if (conn < 0) {
        await tick(5);
        continue;
      }
      // Serve connections CONCURRENTLY (cooperatively, on the one JS thread). Serving one
      // connection to completion first let a browser's keep-alive socket (up to 100 polling
      // requests) starve every other connection — a page reload or another port's tab then
      // waited minutes. Each connection now advances at its own awaits.
      active += 1;
      serveConnection(conn, handler)
        .catch((err) => console.error("[mbbide] connection error:", err && err.message ? err.message : err))
        .finally(() => {
          active -= 1;
          try { netNative.httpClose(conn); } catch { /* already closed */ }
        });
      while (active >= MAX_ACTIVE_CONNECTIONS) await tick(2);
    }
  })();
}

/* ------------------------------------------------------------------ */
/* Fetch primitives (Headers / Request / Response)                     */
/* ------------------------------------------------------------------ */

const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function headerName(name) {
  const text = String(name);
  if (!HEADER_TOKEN.test(text)) throw new TypeError(`Invalid header name: ${text}`);
  return text.toLowerCase();
}

function bodyToText(body) {
  if (body === null || body === undefined) return "";
  if (typeof body === "string") return body;
  if (typeof body === "object" && typeof body.toString === "function" && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
    return String(body);
  }
  if (body instanceof ArrayBuffer) body = new Uint8Array(body);
  if (body instanceof Uint8Array) {
    if (typeof TextDecoder === "function") return new TextDecoder().decode(body);
    let out = "";
    for (let i = 0; i < body.length; i += 1) out += String.fromCharCode(body[i]);
    return out;
  }
  return String(body);
}

function bodyToBuffer(body) {
  if (body instanceof ArrayBuffer) return body.slice(0);
  if (body instanceof Uint8Array) {
    return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  }
  const text = bodyToText(body);
  if (typeof TextEncoder === "function") {
    const bytes = new TextEncoder().encode(text);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes.buffer;
}

class HonoHeaders {
  constructor(init) {
    this._entries = [];
    if (!init) return;
    if (init instanceof HonoHeaders || (typeof init.forEach === "function" && typeof init.get === "function")) {
      init.forEach((value, name) => this.append(name, value));
      return;
    }
    if (Array.isArray(init)) {
      for (const pair of init) if (pair && pair.length >= 2) this.append(pair[0], pair[1]);
      return;
    }
    if (typeof init === "object") {
      for (const name of Object.keys(init)) {
        const value = init[name];
        if (Array.isArray(value)) for (const item of value) this.append(name, item);
        else if (value !== undefined && value !== null) this.append(name, value);
      }
    }
  }

  append(name, value) {
    this._entries.push([headerName(name), String(value)]);
  }

  set(name, value) {
    const key = headerName(name);
    this._entries = this._entries.filter((entry) => entry[0] !== key);
    this._entries.push([key, String(value)]);
  }

  get(name) {
    const key = headerName(name);
    const values = [];
    for (const entry of this._entries) if (entry[0] === key) values.push(entry[1]);
    if (values.length === 0) return null;
    return values.join(key === "set-cookie" ? ", " : ", ");
  }

  getAll(name) {
    const key = headerName(name);
    return this._entries.filter((entry) => entry[0] === key).map((entry) => entry[1]);
  }

  has(name) {
    return this.get(name) !== null;
  }

  delete(name) {
    const key = headerName(name);
    this._entries = this._entries.filter((entry) => entry[0] !== key);
  }

  forEach(callback, thisArg) {
    for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this);
  }

  *entries() {
    const seen = new Set();
    for (const [name, value] of this._entries) {
      if (name === "set-cookie") {
        yield [name, value];
        continue;
      }
      if (seen.has(name)) continue;
      seen.add(name);
      yield [name, this.get(name)];
    }
  }

  *keys() {
    for (const [name] of this.entries()) yield name;
  }

  *values() {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator]() {
    return this.entries();
  }
}

class HonoRequest {
  constructor(input, init = {}) {
    const source = input instanceof HonoRequest ? input : null;
    this.url = String(init.url || (source ? source.url : input));
    this.method = String(init.method || (source ? source.method : "GET")).toUpperCase();
    this.headers = new HonoHeaders(init.headers || (source ? source.headers : undefined));
    this._body = init.body !== undefined ? init.body : source ? source._body : null;
    this._used = false;
    this.signal = init.signal || (source ? source.signal : null);
    this._httpBody = source ? source._httpBody : undefined;
    this._net = source ? source._net : undefined;
  }

  get body() {
    return this._body;
  }

  get bodyUsed() {
    return this._used;
  }

  clone() {
    return new HonoRequest(this);
  }

  async text() {
    this._used = true;
    return bodyToText(this._body);
  }

  async json() {
    return JSON.parse(await this.text());
  }

  async arrayBuffer() {
    this._used = true;
    return bodyToBuffer(this._body);
  }

  async blob() {
    throw new TypeError("Request.blob() is not available on the mbjs runtime");
  }

  async formData() {
    throw new TypeError("Request.formData() is not available on the mbjs runtime");
  }
}

class HonoResponse {
  constructor(body = null, init = {}) {
    let source = null;
    if (body instanceof HonoResponse) {
      source = body;
      body = source._body;
    }
    if (body === undefined) body = null;
    const options = init || {};
    this._body = body;
    this.status = Number(options.status || (source ? source.status : 200)) || 200;
    this.statusText = String(options.statusText !== undefined ? options.statusText : source ? source.statusText : "");
    this.headers = new HonoHeaders(options.headers || (source ? source.headers : undefined));
    this._used = false;
  }

  get ok() {
    return this.status >= 200 && this.status < 300;
  }

  get body() {
    return this._body;
  }

  get bodyUsed() {
    return this._used;
  }

  clone() {
    return new HonoResponse(this._body, this);
  }

  async text() {
    this._used = true;
    return bodyToText(this._body);
  }

  async json() {
    return JSON.parse(await this.text());
  }

  async arrayBuffer() {
    this._used = true;
    return bodyToBuffer(this._body);
  }

  async blob() {
    throw new TypeError("Response.blob() is not available on the mbjs runtime");
  }

  async formData() {
    throw new TypeError("Response.formData() is not available on the mbjs runtime");
  }

  static redirect(url, status = 302) {
    const response = new HonoResponse(null, { status });
    response.headers.set("location", String(url));
    return response;
  }

  static error() {
    return new HonoResponse(null, { status: 500 });
  }

  static json(data, init = {}) {
    const headers = new HonoHeaders(init.headers);
    if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
    return new HonoResponse(JSON.stringify(data), { ...init, headers });
  }
}

globalThis.Headers = HonoHeaders;
globalThis.Request = HonoRequest;
globalThis.Response = HonoResponse;

/* ------------------------------------------------------------------ */
/* Middleware-style surface on top of a real Hono app                  */
/* ------------------------------------------------------------------ */

const HTTP_RES = Symbol("mbbide.httpRes");

function parseRequestBody(raw) {
  const contentType = String((raw.headers && raw.headers["content-type"]) || "").toLowerCase();
  const text = String(raw.body || "");
  if (!text.length) return {};
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const out = Object.create(null);
    for (const pair of text.split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      const key = eq >= 0 ? pair.slice(0, eq) : pair;
      const value = eq >= 0 ? pair.slice(eq + 1) : "";
      out[decodeURIComponent(key.replace(/\+/g, " "))] = decodeURIComponent(value.replace(/\+/g, " "));
    }
    return out;
  }
  return text;
}

function netRequestToFetch(req) {
  const net = {
    method: String(req.method || "GET").toUpperCase(),
    url: String(req.url || req.path || "/"),
    path: String(req.path || "/"),
    query: req.query || Object.create(null),
    headers: req.headers || Object.create(null),
    body: req.body === undefined || req.body === null ? "" : String(req.body)
  };
  const host = String(net.headers.host || "127.0.0.1");
  const url = net.url.startsWith("http") ? net.url : `http://${host}${net.url.startsWith("/") ? "" : "/"}${net.url}`;
  const request = new HonoRequest(url, {
    method: net.method,
    headers: new HonoHeaders(net.headers),
    body: net.body
  });
  request._net = net;
  request._httpBody = parseRequestBody(net);
  return request;
}

function plainHeaders(headers) {
  const out = Object.create(null);
  headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

function httpRequest(c) {
  const raw = c.req.raw;
  const net = raw._net || {};
  let params = {};
  try {
    params = c.req.param() || {};
  } catch {
    params = {};
  }
  /* One req object per HTTP request, shared by every middleware and the
   * terminal handler. Building a fresh object per call dropped fields
   * middleware attached (e.g. req.ownerAccess from the owner-lease
   * middleware), so a read-only session was reported as mode "owner"
   * and the takeover banner never appeared. */
  if (raw._httpReq) {
    raw._httpReq.params = params;
    return raw._httpReq;
  }
  const req = {
    method: String(raw.method || "GET"),
    url: String(net.url || c.req.path),
    path: String(net.path || c.req.path),
    query: net.query || {},
    headers: net.headers || plainHeaders(raw.headers),
    params,
    body: raw._httpBody === undefined ? {} : raw._httpBody,
    get(name) {
      return this.headers[String(name).toLowerCase()];
    },
    header(name) {
      return this.get(name);
    }
  };
  raw._httpReq = req;
  return req;
}

function createHttpRes() {
  const headers = new HonoHeaders();
  const state = { status: 200, body: undefined, ended: false, headers };
  let res = null;

  function end(body, contentType) {
    if (state.ended) return res;
    state.ended = true;
    if (contentType && !headers.has("content-type")) headers.set("content-type", contentType);
    state.body = body;
    return res;
  }

  res = {
    status(code) {
      state.status = Number(code) || 200;
      return res;
    },
    set(name, value) {
      headers.set(name, value);
      return res;
    },
    type(contentType) {
      headers.set("content-type", contentType);
      return res;
    },
    json(data) {
      headers.set("content-type", "application/json; charset=utf-8");
      return end(JSON.stringify(data));
    },
    send(data) {
      if (data !== null && typeof data === "object" && !(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) {
        return res.json(data);
      }
      return end(data);
    },
    redirect(statusOrUrl, maybeUrl) {
      const status = maybeUrl === undefined ? 302 : Number(statusOrUrl) || 302;
      const url = maybeUrl === undefined ? statusOrUrl : maybeUrl;
      state.status = status;
      headers.set("location", String(url));
      return end("");
    },
    end,
    get ended() {
      return state.ended;
    },
    toResponse() {
      const body = state.ended ? state.body : "";
      return new HonoResponse(body === undefined || body === null ? "" : body, {
        status: state.status,
        headers: state.headers
      });
    }
  };

  return res;
}

function httpResFor(c) {
  let res = c.get(HTTP_RES);
  if (!res) {
    res = createHttpRes();
    c.set(HTTP_RES, res);
  }
  return res;
}

function routePattern(path) {
  const text = String(path || "");
  return text || "*";
}

function middlewarePattern(path) {
  const text = String(path || "");
  if (!text || text === "/" || text === "*" || text === "/*") return "*";
  if (text.includes("*") || text.includes(":") || text.includes("?")) return text;
  const base = text.endsWith("/") ? text.slice(0, -1) : text;
  return `${base}/*`;
}

function isErrorMiddleware(fn) {
  return typeof fn === "function" && fn.length >= 4;
}

export function createHttpApp() {
  const hono = new Hono();
  let errorHandler = null;

  hono.notFound((c) => c.json({ error: "Not Found", path: c.req.path }, 404));
  hono.onError((err, c) => {
    if (errorHandler) {
      const q = createHttpRes();
      c.set(HTTP_RES, q);
      try {
        errorHandler(err, httpRequest(c), q, () => {});
      } catch (handlerError) {
        return c.json({ error: String(handlerError && handlerError.message ? handlerError.message : handlerError) }, 500);
      }
      return q.toResponse();
    }
    return c.json({ error: String(err && err.message ? err.message : err) }, 500);
  });

  function register(method, path, fns) {
    const handlers = fns.filter((fn) => typeof fn === "function");
    if (handlers.length === 0) return;
    const terminal = handlers[handlers.length - 1];
    const guards = handlers.slice(0, -1);
    const pattern = routePattern(path);
    hono[method](pattern, async (c) => {
      for (const guard of guards) {
        await new Promise((resolve, reject) => {
          let settled = false;
          const next = (err) => {
            if (settled) return;
            settled = true;
            if (err) reject(err);
            else resolve();
          };
          try {
            guard(httpRequest(c), httpResFor(c), next);
          } catch (err) {
            reject(err);
          }
        });
      }
      const res = httpResFor(c);
      await terminal(httpRequest(c), res, () => {});
      return res.toResponse();
    });
  }

  function use(arg, ...rest) {
    let path = null;
    let fns = rest;
    if (typeof arg === "string") path = arg;
    else fns = [arg, ...rest];

    for (const fn of fns) {
      if (typeof fn !== "function") continue;
      if (isErrorMiddleware(fn)) {
        errorHandler = fn;
        continue;
      }
      const pattern = middlewarePattern(path);
      hono.use(pattern, async (c, next) => {
        const res = httpResFor(c);
        let nextError = null;
        let calledNext = false;
        await new Promise((resolve) => {
          let settled = false;
          const done = (err) => {
            if (settled) return;
            settled = true;
            if (typeof err !== "undefined" && err !== null && err !== false) nextError = err;
            calledNext = true;
            resolve();
          };
          try {
            const ret = fn(httpRequest(c), res, done);
            if (ret && typeof ret.then === "function") {
              ret.then(
                () => {
                  if (settled) return;
                  settled = true;
                  resolve();
                },
                (err) => {
                  if (settled) return;
                  settled = true;
                  nextError = err;
                  resolve();
                }
              );
            } else if (!settled) {
              settled = true;
              resolve();
            }
          } catch (err) {
            if (settled) return;
            settled = true;
            nextError = err;
            resolve();
          }
        });
        if (nextError) throw nextError;
        if (!calledNext) return res.toResponse();
        await next();
        if (res.ended) return res.toResponse();
      });
    }
    return app;
  }

  const app = function app() {
    return app;
  };

  app.hono = hono;
  app.options = () => app;

  for (const method of ["get", "post", "put", "delete", "patch", "head", "options"]) {
    app[method] = (path, ...fns) => {
      register(method, path, fns);
      return app;
    };
  }

  app.use = use;

  app.listen = (port, maybeHost, maybeCallback) => {
    const callback = typeof maybeHost === "function" ? maybeHost : maybeCallback;
    const server = createServer(async (req, res) => {
      let response;
      try {
        response = await hono.fetch(netRequestToFetch(req));
      } catch (err) {
        response = HonoResponse.json(
          { error: String(err && err.message ? err.message : err) },
          { status: 500 }
        );
      }
      const status = response.status;
      for (const [name, value] of response.headers.entries()) {
        try {
          res.setHeader(name, value);
        } catch {
          /* header rejected by the net shim — skip */
        }
      }
      const text = await response.text();
      res.statusCode = status;
      res.end(text);
    });
    if (netNative) return resilientListen(Number(port), server.handler, callback, typeof maybeHost === "string" ? maybeHost : "");
    return server.listen(Number(port), callback);
  };

  app.fetch = (request) => hono.fetch(request);
  // in-process request built exactly like a network one (body parsed into req.body): used by
  // the MCP server to reuse the /api routes. net = { method, url, headers (lower-case), body }
  app.inject = (net) => {
    const [path, search = ""] = String(net.url).split("?");
    const query = Object.create(null);
    for (const pair of search.split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      const k = decodeURIComponent((eq >= 0 ? pair.slice(0, eq) : pair).replace(/\+/g, " "));
      query[k] = decodeURIComponent((eq >= 0 ? pair.slice(eq + 1) : "").replace(/\+/g, " "));
    }
    return hono.fetch(netRequestToFetch({ path, query, ...net }));
  };
  app.request = (input, init) => hono.request(input, init);

  return app;
}

createHttpApp.json = function json() {
  return function jsonMiddleware(_req, _res, next) {
    next();
  };
};

createHttpApp.urlencoded = function urlencoded() {
  return function urlencodedMiddleware(_req, _res, next) {
    next();
  };
};

createHttpApp.text = function text() {
  return function textMiddleware(_req, _res, next) {
    next();
  };
};

export default createHttpApp;
