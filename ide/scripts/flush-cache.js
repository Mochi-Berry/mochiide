#!/usr/bin/env mbjs
/*
 * npm run flush            -> flush the IDE on :8080 (or $MBBIDE_PORT / $ADMIN_PORT)
 * npm run flush -- 8090    -> flush specific ports
 * npm run flush:all        -> flush every IDE server that answers on 8080 / 8090 / 9000
 *
 * "Flush" drops the server's in-memory frontend cache and rebuilds the bundle from disk, so
 * an update is served without restarting. Hotspot device ports (9000+) share the owner's
 * build, so flushing the owner flushes them too. Open tabs notice the new build within a
 * minute (or on focus) and show "⟳ New build — reload" in the status bar.
 *
 * Runs on MochiBerry itself: no Node.js, no fetch/AbortController. HTTP is spoken directly
 * over the mochinode_net native plugin (the same plugin the IDE's HTTP layer uses), because
 * the Node layer's fetch cannot carry a POST body on Windows yet.
 */
import * as os from "mbjs:os";
import * as std from "mbjs:std";
import { loadNative } from "../vendor/sevm/node_modules/mochinode/index.js";
import { NATIVE_EXT, SEVM_ROOT, envVar } from "../src/server/paths.js";

const TIMEOUT_MS = 15000;
const MAX_RESPONSE = 1024 * 1024;

function argvTail() {
  if (typeof scriptArgs !== "undefined" && Array.isArray(scriptArgs)) return scriptArgs.slice(1);
  if (typeof process !== "undefined" && Array.isArray(process.argv)) return process.argv.slice(2);
  return [];
}

const args = argvTail();
const all = args.includes("--all");
const explicit = args.filter((a) => /^\d+$/.test(a)).map(Number);
const only = args.includes("--host")
  ? String(args[args.indexOf("--host") + 1] || "127.0.0.1")
  : "127.0.0.1";
const ports = explicit.length
  ? explicit
  : all
    ? [8080, 8090, 9000]
    : [Number(envVar("MBBIDE_PORT", envVar("ADMIN_PORT", "8080")))];

let net = null;
async function loadNet() {
  if (net) return net;
  try {
    net = await loadNative("mochinode_net" + NATIVE_EXT, SEVM_ROOT);
  } catch (err) {
    try {
      net = await loadNative("mochinode_net" + NATIVE_EXT);
    } catch {
      throw new Error(`mochinode_net${NATIVE_EXT} not found in ${SEVM_ROOT} (${err && err.message ? err.message : err})`);
    }
  }
  return net;
}

function parseResponse(raw) {
  const split = raw.indexOf("\r\n\r\n");
  const head = (split >= 0 ? raw.slice(0, split) : raw).split("\r\n");
  const status = Number((head[0] || "").split(/\s+/)[1] || 0);
  const headers = Object.create(null);
  for (let i = 1; i < head.length; i += 1) {
    const at = head[i].indexOf(":");
    if (at > 0) headers[head[i].slice(0, at).trim().toLowerCase()] = head[i].slice(at + 1).trim();
  }
  const body = split >= 0 ? raw.slice(split + 4) : "";
  let json = null;
  try {
    json = body ? JSON.parse(body) : null;
  } catch {
    json = null;
  }
  return { status, headers, body, json };
}

async function request(host, port, method, path) {
  const native = await loadNet();
  const fd = native.tcpConnect(host, port);
  if (typeof fd !== "number" || fd < 0) {
    return { ok: false, msg: "not running" };
  }
  const request =
    `${method} ${path} HTTP/1.1\r\n` +
    `Host: ${host}:${port}\r\n` +
    "Accept: application/json\r\n" +
    "Content-Length: 0\r\n" +
    "Connection: close\r\n" +
    "\r\n";
  try {
    const sent = native.httpWrite(fd, request);
    if (typeof sent === "number" && sent < 0) return { ok: false, msg: "write failed" };

    let raw = "";
    let stable = 0;
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      const chunk = native.httpRead(fd, 65536);
      if (chunk === undefined) break;
      if (chunk === -2) {
        if (Date.now() > deadline) {
          return { ok: false, msg: "timed out (server busy or hung — restart it)" };
        }
        stable += 1;
        os.sleep(stable > 50 ? 10 : 2);
        continue;
      }
      stable = 0;
      raw += chunk;
      if (raw.length > MAX_RESPONSE) break;
    }
    return parseResponse(raw);
  } finally {
    try {
      native.httpClose(fd);
    } catch {
      /* already closed */
    }
  }
}

async function flush(port) {
  const res = await request(only, port, "POST", "/api/cache/flush");
  if (res.msg) return { port, ok: false, msg: res.msg };
  if (res.status !== 200) {
    return { port, ok: false, msg: `HTTP ${res.status} (not an owner IDE server?)` };
  }
  const r = res.json || {};
  return {
    port,
    ok: !!(res.json && res.json.ok !== false),
    msg: `v${r.version} build ${r.previousBuildId} -> ${r.buildId}${r.changed ? "" : " (no changes)"} · ${r.filesDropped} files dropped · rebuilt in ${r.buildMs} ms`
  };
}

(async () => {
  console.log("🧹 Flushing build…");
  let flushed = 0;
  for (const port of ports) {
    try {
      const r = await flush(port);
      if (r.ok) flushed += 1;
      console.log(`  ${r.ok ? "✓" : "✗"} :${port}  ${r.msg}`);
    } catch (err) {
      console.log(`  ✗ :${port}  ${err && err.message ? err.message : err}`);
    }
  }
  if (!flushed) {
    console.log("Nothing flushed. Start the IDE with `npm start` (or pass the port: npm run flush -- 8090).");
    std.exit(1);
  } else {
    console.log("Done. Open tabs will offer \"⟳ New build — reload\"; or press 🧹 Delete cache in the status bar.");
  }
})();
