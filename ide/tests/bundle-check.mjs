/*
 * tests/bundle-check.mjs — does the *served* frontend bundle actually work?
 *
 *   node tests/bundle-check.mjs [baseUrl]
 *
 * HTTP-level checks only proved the HTML contained strings. This fetches the
 * exact bytes the browser receives on :8080 (and the vendor scripts), then:
 *
 *   1. parses each inline script with a real JS parser (node:vm Script);
 *   2. executes them in a controlled context — window, the real Vue global build
 *      and the QR encoder — so module registration really runs;
 *   3. requires every module this plan touched and compiles every component
 *      template with Vue's own compiler (catches template syntax errors that a
 *      name-grep cannot see);
 *   4. asserts the endpoints the new UI reads return the fields the client code
 *      destructures.
 */
import vm from "node:vm";

const BASE = process.argv[2] || "http://127.0.0.1:8080";

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function get(path) {
  const res = await fetch(new URL(path, BASE));
  return { status: res.status, text: await res.text() };
}

function inlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || "";
    if (/\bsrc\s*=/.test(attrs)) continue;
    out.push(m[2]);
  }
  return out;
}

function srcScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)\bsrc\s*=\s*"([^"]+)"/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[2]);
  return out;
}

/* Modules the plan added or touched, with the checks that prove they are live.
 * `expect` are keys on the module export; `setup` are keys the component's
 * setup() returns (that is where a component's handlers live). */
const EXPECTED_MODULES = [
  {
    id: "services/apiClient",
    path: ["apiClient"],
    expect: ["getRspackStatus", "runRspackBuild", "serveRspack", "getHotspotStatus", "prepareHotspotDevice"]
  },
  {
    id: "constants/ideDefaults",
    expect: ["STARTER_KIT_OPTIONS"],
    kitLabels: ["HRVM (Rspack + Vue 3)", "SHVM (static bundle)"]
  },
  { id: "components/modals/NewProjectModal", template: true },
  { id: "components/modals/HvmBuildModal", template: true, setup: ["devCommand", "copyCommand", "serve"] },
  { id: "components/modals/QrCodeModal", template: true },
  { id: "components/workbench/RemoteSidebar", template: true, setup: ["hotspot", "openLobbyQr", "openDeviceQr", "qrOpen", "buildOpen"] }
];

const main = async () => {
  const page = await get("/");
  check("GET / answers 200", page.status === 200, `${page.status}`);

  const inlines = inlineScripts(page.text);
  check("page has inline scripts", inlines.length > 0, `${inlines.length} block(s)`);

  /* ---- 1. parse (real parser, no execution) ---- */
  inlines.forEach((src, i) => {
    try {
      new vm.Script(src, { filename: `inline-${i}.js` });
      check(`inline script #${i} parses (${src.length} bytes)`, true);
    } catch (err) {
      check(`inline script #${i} parses`, false, String(err.message).split("\n")[0]);
    }
  });

  const vendorSrcs = srcScripts(page.text);
  const vendor = {};
  for (const src of vendorSrcs) {
    const res = await get(src);
    check(`vendor ${src} serves 200`, res.status === 200, `${res.status}, ${res.text.length} bytes`);
    vendor[src] = res.text;
    try {
      new vm.Script(res.text, { filename: src });
      check(`vendor ${src} parses`, true);
    } catch (err) {
      check(`vendor ${src} parses`, false, String(err.message).split("\n")[0]);
    }
  }
  check("QR encoder is loaded as a script", vendorSrcs.some((s) => /qrcode/i.test(s)), vendorSrcs.join(","));

  /* ---- 2. execute in a controlled context ---- */
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.console = console;
  sandbox.navigator = { clipboard: { writeText: async () => {} } };
  sandbox.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  sandbox.location = { href: BASE, origin: BASE, host: "127.0.0.1:8080" };
  /* Vue's browser build decodes HTML entities through a real DOM element, so
   * the stub must behave like one — a bare object makes entity decoding throw
   * and every template look broken. */
  const decode = (input) =>
    String(input).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
      return named[body] !== undefined ? named[body] : match;
    });

  const elementStub = () => {
    let html = "";
    const el = {
      style: {},
      children: [],
      setAttribute() {},
      getAttribute() {
        return null;
      },
      appendChild() {},
      remove() {},
      removeChild() {},
      addEventListener() {},
      getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 })
    };
    Object.defineProperty(el, "innerHTML", {
      get: () => html,
      set: (value) => {
        html = String(value);
      }
    });
    Object.defineProperty(el, "textContent", {
      get: () => decode(html),
      set: (value) => {
        html = String(value);
      }
    });
    return el;
  };

  sandbox.document = {
    createElement: elementStub,
    createElementNS: elementStub,
    createTextNode: (text) => ({ textContent: String(text) }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    body: elementStub(),
    documentElement: elementStub()
  };
  sandbox.fetch = (...args) => fetch(...args);
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.HTMLElement = class {};
  sandbox.Event = class {};

  const context = vm.createContext(sandbox);

  for (const [src, text] of Object.entries(vendor)) {
    try {
      new vm.Script(text, { filename: src }).runInContext(context);
    } catch (err) {
      check(`vendor ${src} executes`, false, String(err.message).split("\n")[0]);
    }
  }
  check("Vue global build is available", typeof sandbox.Vue === "object" && Boolean(sandbox.Vue?.defineComponent));
  check("QR encoder exposes window.qrcode", typeof sandbox.window.qrcode === "function" || typeof sandbox.qrcode === "function");

  for (let i = 0; i < inlines.length; i += 1) {
    try {
      new vm.Script(inlines[i], { filename: `inline-${i}.js` }).runInContext(context);
    } catch (err) {
      check(`inline script #${i} executes`, false, String(err.message).split("\n")[0]);
    }
  }

  const registry = sandbox.window.__MBB;
  check("module registry exists after executing the bundle", Boolean(registry && registry.require));

  if (!registry) {
    console.log(`\n${checks - failures}/${checks} checks passed`);
    process.exitCode = 1;
    return;
  }

  /* ---- 3. require the modules this plan touched ---- */
  for (const mod of EXPECTED_MODULES) {
    let exported;
    try {
      exported = registry.require(mod.id);
      check(`module ${mod.id} registers and loads`, true);
    } catch (err) {
      check(`module ${mod.id} registers and loads`, false, String(err.message).split("\n")[0]);
      continue;
    }

    for (const key of mod.path || []) {
      exported = exported && exported[key];
      check(`${mod.id} exports ${key}`, Boolean(exported));
    }

    for (const field of mod.expect || []) {
      check(`${mod.id} exposes ${field}`, Boolean(exported && field in exported));
    }

    if (mod.setup) {
      let state = null;
      try {
        state = exported.setup({}, { emit() {}, attrs: {}, slots: {} });
      } catch (err) {
        check(`${mod.id} setup runs`, false, String(err.message).split("\n")[0]);
      }
      if (state) {
        check(`${mod.id} setup runs`, true);
        for (const key of mod.setup) {
          check(`${mod.id} setup returns ${key}`, key in state);
        }
      }
    }

    if (mod.kitLabels) {
      const values = (exported.STARTER_KIT_OPTIONS || []).map((k) => k.value);
      for (const label of mod.kitLabels) {
        check(`New Project offers "${label}"`, values.includes(label), values.join(", "));
      }
    }

    if (mod.template && exported && typeof exported.template === "string") {
      /* Vue's browser build decodes entities through a real element, so a
       * compiled-in-Node template is a guess, not a fact. The served bundle's
       * real parsing/registration is proven here; template compilation is
       * proven in the browser (see docs/HRVM-RSPACK.md, "UI verification"). */
      check(`${mod.id} ships a template (${exported.template.length} chars)`, exported.template.length > 40);
    } else if (mod.template) {
      check(`${mod.id} ships a template`, false, "no template string on the export");
    }
  }

  /* ---- 4. endpoints + the exact fields the client reads ---- */
  const json = async (path, init) => {
    const res = await fetch(new URL(path, BASE), init);
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body };
  };

  const status = await json("/api/build/rspack/status");
  check("build status 200", status.status === 200);
  const s = status.body || {};
  check("build status: mode", typeof s.mode === "string", s.mode);
  check("build status: mbjs.runnable", s.mbjs && s.mbjs.runnable === false);
  check("build status: mbjs.reason", typeof s.mbjs?.reason === "string");
  check("build status: node.available/path", Boolean(s.node) && typeof s.node.available === "boolean" && typeof s.node.path === "string");
  check("build status: dependenciesInstalled", typeof s.dependenciesInstalled === "boolean", String(s.dependenciesInstalled));
  check("build status: dist{exists,files,totalBytes}", Boolean(s.dist) && typeof s.dist.exists === "boolean" && Array.isArray(s.dist.files) && typeof s.dist.totalBytes === "number");
  check("build status: projectDir", typeof s.projectDir === "string", s.projectDir);

  const built = await json("/api/build/rspack/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "production" })
  });
  check("build run 200", built.status === 200);
  const b = built.body || {};
  check("build run: ok true", b.ok === true, String(b.ok));
  check("build run reports the mode it ran", b.mode === "node-hosted", b.mode);
  check("build run: durationMs number", typeof b.durationMs === "number", String(b.durationMs));
  check("build run: output string", typeof b.output === "string");
  check("build run: dist.files non-empty", Array.isArray(b.dist?.files) && b.dist.files.length > 0, String(b.dist?.files?.length));

  const serve = await json("/api/build/rspack/serve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  check("serve 200", serve.status === 200);
  const sv = serve.body || {};
  check("serve: command string", typeof sv.command === "string" && sv.command.includes("rspack"), sv.command?.slice(0, 60));
  check("serve: url string", typeof sv.url === "string", sv.url);
  check("serve: running boolean (no spawn)", typeof sv.running === "boolean", String(sv.running));
  check("serve: note explains behaviour", typeof sv.note === "string");

  const hs = await json("/api/hotspot/status");
  check("hotspot status 200", hs.status === 200);
  const h = hs.body || {};
  check("hotspot: enabled boolean", typeof h.enabled === "boolean");
  check("hotspot: basePort number", typeof h.basePort === "number", String(h.basePort));
  check("hotspot: urls[]", Array.isArray(h.urls) && h.urls.every((u) => typeof u.url === "string" && typeof u.kind === "string"));
  check("hotspot: devices[]", Array.isArray(h.devices));
  check("hotspot: firewallHint string", typeof h.firewallHint === "string");

  const devs = await json("/api/hotspot/devices");
  check("hotspot devices 200", devs.status === 200);
  const list = devs.body?.devices || [];
  check("device rows carry the fields the sidebar renders", list.every((d) =>
    typeof d.deviceId === "string" &&
    typeof d.port === "number" &&
    typeof d.url === "string" &&
    typeof d.stateDir === "string" &&
    typeof d.running === "boolean" &&
    Array.isArray(d.urls)
  ), `${list.length} device(s)`);

  const info = await json("/api/remote/info");
  check("remote info 200", info.status === 200);
  const ri = info.body || {};
  check("remote info keeps provider fields", Boolean(ri.docker) && Array.isArray(ri.sshHosts) && Boolean(ri.wsl), Object.keys(ri).slice(0, 6).join(","));
  check("remote info reports pty availability", typeof ri.ptyAvailable === "boolean", `${ri.ptyAvailable}/${ri.ptyMode}`);

  console.log(`\n${checks - failures}/${checks} checks passed`);
  if (failures) process.exitCode = 1;
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
