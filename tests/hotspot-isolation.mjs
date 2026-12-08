/*
 * tests/hotspot-isolation.mjs — run with Node:
 *
 *   node tests/hotspot-isolation.mjs
 *
 * Boots the real IDE under mbjs with a throwaway state root and two admin
 * ports, then drives it over HTTP:
 *
 *   1. two devices claim a workspace in parallel and get :9101 / :9102;
 *   2. a third device skips the taken :9103 and lands on :9104;
 *   3. each device's files exist only in its own state directory;
 *   4. the owner's projects/ and .ide/ trees are byte-identical afterwards;
 *   5. a guest cannot reach owner-only endpoints;
 *   6. a second remote device is rejected from the owner workspace with 409.
 */
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const MBJS = process.env.MBJS_BIN || "E:/bcf/mochiberry/build_manual/mbjs.exe";
const IDE_DIR = process.env.MBBIDE_DIR || "E:/mochiide/ide";
const ADMIN_PORT = Number(process.env.TEST_ADMIN_PORT || 9200);
const HOTSPOT_BASE = Number(process.env.TEST_HOTSPOT_BASE || 9100);
const OWNER_ROOTS = ["E:/mochiide/projects", "E:/mochiide/ide/.ide"];

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mbbide-hotspot-"));
const logFile = path.join(os.tmpdir(), `mbbide-hotspot-server-${process.pid}.log`);

const results = [];
let failed = 0;

function check(name, condition, detail = "") {
  results.push({ name, ok: Boolean(condition), detail });
  if (!condition) failed += 1;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function hashTree(rootDir) {
  const hash = crypto.createHash("sha256");
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      hash.update(path.relative(rootDir, full).replace(/\\/g, "/"));
      if (entry.isDirectory()) walk(full);
      else {
        try {
          const st = fs.statSync(full);
          hash.update(`${st.size}:${st.mtimeMs}`);
        } catch {
          hash.update("missing");
        }
      }
    }
  };
  walk(rootDir);
  return hash.digest("hex");
}

async function get(url, { cookie = "", headers = {}, method = "GET", body = null } = {}) {
  const opts = { method, headers: { ...headers } };
  if (cookie) opts.headers.Cookie = cookie;
  if (body) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const setCookie = res.headers.get("set-cookie") || "";
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data, cookie: setCookie.split(";")[0] || "", headers: res.headers };
}

function rawRequest(port, { pathName = "/healthz", host = "", cookie = "" } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathName,
        method: "GET",
        headers: { ...(host ? { Host: host } : {}), ...(cookie ? { Cookie: cookie } : {}) }
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function waitForServer(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${ADMIN_PORT}/healthz`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function readLog() {
  try {
    return fs.readFileSync(logFile, "utf8").slice(-4000);
  } catch {
    return "";
  }
}

async function main() {
  const before = Object.fromEntries(OWNER_ROOTS.map((dir) => [dir, hashTree(dir)]));

  const server = spawn(MBJS, ["-m", "src/server.js"], {
    cwd: IDE_DIR,
    env: {
      ...process.env,
      ADMIN_PORT: String(ADMIN_PORT),
      PORT: String(ADMIN_PORT),
      HOTSPOT_BASE: String(HOTSPOT_BASE),
      MBBIDE_HOTSPOT: "1",
      MBBIDE_STATE_ROOT: stateRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  const out = fs.createWriteStream(logFile);
  server.stdout.pipe(out);
  server.stderr.pipe(out);

  const cleanup = () => {
    try {
      server.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  };

  let reservedHost = null;
  try {
    const up = await waitForServer();
    check("server boots on the admin port", up, up ? `:${ADMIN_PORT}` : readLog());
    if (!up) throw new Error("server did not start");

    /* --- two devices in parallel --- */
    const [devA, devB] = await Promise.all([
      get(`http://127.0.0.1:${HOTSPOT_BASE}/join`),
      get(`http://127.0.0.1:${HOTSPOT_BASE}/join`)
    ]);

    check("device A claims a workspace", devA.status === 200 && devA.data?.ok, `${devA.status} ${devA.data?.error || ""}`);
    check("device B claims a workspace", devB.status === 200 && devB.data?.ok, `${devB.status} ${devB.data?.error || ""}`);

    const portA = devA.data?.port;
    const portB = devB.data?.port;
    check("A is on the base+1 port", portA === HOTSPOT_BASE + 1, `port ${portA}`);
    check("B gets the next port", portB === HOTSPOT_BASE + 2, `port ${portB}`);
    check("A and B have different ids", devA.data?.deviceId !== devB.data?.deviceId);
    check(
      "A and B have different state dirs",
      devA.data?.stateDir !== devB.data?.stateDir,
      `${devA.data?.stateDir} vs ${devB.data?.stateDir}`
    );
    check(
      "state dirs sit under the hotspot root",
      String(devA.data?.stateDir).startsWith(stateRoot.replace(/\\/g, "/")) &&
        String(devB.data?.stateDir).startsWith(stateRoot.replace(/\\/g, "/"))
    );

    /* --- taken port is skipped --- */
    reservedHost = net.createServer();
    await new Promise((resolve, reject) => {
      reservedHost.once("error", reject);
      reservedHost.listen(HOTSPOT_BASE + 3, "0.0.0.0", resolve);
    });
    const devC = await get(`http://127.0.0.1:${HOTSPOT_BASE}/join`);
    check(
      "a taken port is skipped (9103 -> 9104)",
      devC.data?.port === HOTSPOT_BASE + 4,
      `got ${devC.data?.port}, expected ${HOTSPOT_BASE + 4}`
    );

    /* --- parallel writes do not cross --- */
    const writeA = await get(`http://127.0.0.1:${portA}/api/workspace/files`, {
      method: "POST",
      cookie: devA.cookie,
      body: { path: "note-a.txt" }
    });
    const writeB = await get(`http://127.0.0.1:${portB}/api/workspace/files`, {
      method: "POST",
      cookie: devB.cookie,
      body: { path: "note-b.txt" }
    });
    check("A writes a file", writeA.status === 201, `${writeA.status}`);
    check("B writes a file", writeB.status === 201, `${writeB.status}`);

    const listA = await get(`http://127.0.0.1:${portA}/api/workspace`, { cookie: devA.cookie });
    const listB = await get(`http://127.0.0.1:${portB}/api/workspace`, { cookie: devB.cookie });
    const pathsA = Object.values(listA.data?.files || {}).map((f) => f.path);
    const pathsB = Object.values(listB.data?.files || {}).map((f) => f.path);
    check("A's workspace has note-a.txt", pathsA.includes("note-a.txt"), pathsA.join(","));
    check("A's workspace does not have note-b.txt", !pathsA.includes("note-b.txt"));
    check("B's workspace has note-b.txt", pathsB.includes("note-b.txt"), pathsB.join(","));
    check("B's workspace does not have note-a.txt", !pathsB.includes("note-a.txt"));

    const diskA = fs.existsSync(path.join(devA.data.stateDir, "workspace", "note-a.txt"));
    const diskAHasB = fs.existsSync(path.join(devA.data.stateDir, "workspace", "note-b.txt"));
    const diskB = fs.existsSync(path.join(devB.data.stateDir, "workspace", "note-b.txt"));
    const diskBHasA = fs.existsSync(path.join(devB.data.stateDir, "workspace", "note-a.txt"));
    check("A's file exists on disk in A's dir", diskA);
    check("B's file does not exist in A's dir", !diskAHasB);
    check("B's file exists on disk in B's dir", diskB);
    check("A's file does not exist in B's dir", !diskBHasA);

    /* --- guest cannot reach owner-only surfaces --- */
    const guestRemote = await get(`http://127.0.0.1:${portA}/api/remote/info`, { cookie: devA.cookie });
    check("guest gets 404 for owner-only /api/remote/info", guestRemote.status === 404, `${guestRemote.status}`);
    const guestExtensions = await get(`http://127.0.0.1:${portA}/api/extensions`, { cookie: devA.cookie });
    check("guest gets 404 for /api/extensions", guestExtensions.status === 404, `${guestExtensions.status}`);
    const guestMe = await get(`http://127.0.0.1:${portA}/api/hotspot/me`, { cookie: devA.cookie });
    check("guest can read its own port", guestMe.data?.port === portA, JSON.stringify(guestMe.data?.port));

    /* --- registry records the allocation --- */
    const registryFile = path.join(stateRoot, "registry.json");
    const registry = JSON.parse(fs.readFileSync(registryFile, "utf8"));
    const recorded = Object.values(registry.devices || {});
    check("registry persisted three devices", recorded.length === 3, `count ${recorded.length}`);
    check(
      "registry ports match the assignments",
      [portA, portB, devC.data?.port].every((p) => recorded.some((d) => Number(d.port) === Number(p)))
    );
    check("registry keeps a secret for signing device cookies", Boolean(registry.secret && registry.secret.length >= 24));

    /* --- owner exclusivity --- */
    const spoofHost = "192.168.100.244:9200";
    const first = await rawRequest(ADMIN_PORT, { host: spoofHost, pathName: "/api/hotspot/me" });
    check("first remote device may open the owner workspace", first.status === 200, `${first.status}`);
    const ownerCookie = String(first.headers["set-cookie"] || "").split(";")[0] || "";
    check("owner claim returns a session cookie", ownerCookie.startsWith("mbbide_owner="), ownerCookie);

    const second = await rawRequest(ADMIN_PORT, { host: spoofHost, pathName: "/api/hotspot/me" });
    check("second remote device is rejected with 409", second.status === 409, `${second.status}`);
    check(
      "the rejection names the reason",
      /already open on another device/i.test(second.text),
      second.text.slice(0, 160)
    );

    const again = await rawRequest(ADMIN_PORT, { host: spoofHost, pathName: "/api/hotspot/me", cookie: ownerCookie });
    check("the claiming device keeps access", again.status === 200, `${again.status}`);

    const loopback = await rawRequest(ADMIN_PORT, { pathName: "/api/hotspot/me" });
    check("loopback stays usable regardless of the claim", loopback.status === 200, `${loopback.status}`);

    /* --- owner state untouched --- */
    const after = Object.fromEntries(OWNER_ROOTS.map((dir) => [dir, hashTree(dir)]));
    for (const dir of OWNER_ROOTS) {
      check(`owner tree untouched: ${dir}`, before[dir] === after[dir]);
    }
  } catch (err) {
    check("test run completed without throwing", false, String(err && err.message ? err.message : err));
  } finally {
    if (reservedHost) {
      await new Promise((resolve) => reservedHost.close(resolve));
    }
    cleanup();
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(stateRoot, { recursive: true, force: true });
  }

  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) {
    console.log("\n--- server log (tail) ---\n" + readLog());
    process.exitCode = 1;
  }
}

main();
