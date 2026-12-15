#!/usr/bin/env node
/*
 * hermes-gateway — tiny CORS gateway for Hermes providers used from the IDE page.
 *
 * Why: the IDE workbench is a browser page, so POSTing to a provider with an
 * Authorization header triggers a CORS preflight. Many OpenAI-compatible servers
 * answer OPTIONS with 401 and no CORS headers, so the browser blocks the call
 * ("TypeError: Failed to fetch") even though the endpoint works from the CLI.
 * The mbjs IDE server cannot proxy for you either: the Node layer has no TLS.
 *
 * This gateway speaks plain HTTP + permissive CORS to the page and forwards to
 * the real provider over https (Node's own https). Streaming (SSE) passes through.
 *
 *   node ide/scripts/hermes-gateway.mjs --target https://ai.takashii.cv/v1 --port 4141
 *
 * Then in Hermes -> Setup providers & gateway:
 *   [x] Send every request through a gateway
 *   Gateway base URL: http://127.0.0.1:4141/v1
 *   Prefix model with provider: keep as your provider expects (e.g. on for sb-q).
 */
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

function parseArgs(argv) {
  const out = { target: "", port: 4141, host: "127.0.0.1", timeoutMs: 120000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--target" || a === "-t") out.target = argv[++i] || "";
    else if (a === "--port" || a === "-p") out.port = Number(argv[++i] || out.port);
    else if (a === "--host") out.host = argv[++i] || out.host;
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i] || out.timeoutMs);
    else if (a === "--help" || a === "-h") out.help = true;
    else if (!out.target && /^https?:\/\//i.test(a)) out.target = a;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.target) {
  console.log("usage: node ide/scripts/hermes-gateway.mjs --target <provider base URL> [--port 4141] [--host 127.0.0.1]");
  process.exit(args.help ? 0 : 1);
}

const target = new URL(args.target);
if (target.protocol !== "https:" && target.protocol !== "http:") {
  console.error(`unsupported target protocol: ${target.protocol}`);
  process.exit(1);
}
const targetBasePath = target.pathname.replace(/\/+$/, ""); // e.g. /v1
const transport = target.protocol === "https:" ? https : http;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, X-Requested-With, x-api-key, anthropic-version, anthropic-beta",
  "Access-Control-Expose-Headers": "Content-Type, X-Request-Id",
  "Access-Control-Max-Age": "86400"
};

/** Incoming /v1/chat/completions -> {targetBasePath}/chat/completions (the gateway's own /v1 is dropped). */
function forwardPath(incoming) {
  let p = incoming || "/";
  const q = p.indexOf("?");
  const query = q === -1 ? "" : p.slice(q);
  p = q === -1 ? p : p.slice(0, q);
  const m = p.match(/^\/v\d+(?=\/|$)/i);
  if (m) p = p.slice(m[0].length) || "/";
  if (!p.startsWith("/")) p = `/${p}`;
  return targetBasePath + p + query;
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  const upstream = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === "https:" ? 443 : 80),
    method: req.method,
    path: forwardPath(req.url),
    headers: {
      ...req.headers,
      host: target.host
    },
    timeout: args.timeoutMs
  }, (up) => {
    res.writeHead(up.statusCode || 502, { ...up.headers, ...CORS });
    up.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error(`upstream timeout after ${args.timeoutMs}ms`)));
  upstream.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json", ...CORS });
      res.end(JSON.stringify({ error: { message: `gateway: ${err.message}`, type: "gateway_error" } }));
    } else {
      res.end();
    }
  });
  req.on("aborted", () => upstream.destroy());
  req.pipe(upstream);
});

server.listen(args.port, args.host, () => {
  console.log(`hermes-gateway: http://${args.host}:${args.port}/v1  ->  ${target.href}`);
});
