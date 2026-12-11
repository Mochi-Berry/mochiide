window.__MBB.define("services/ideTrace", (_require, exports) => {
  /**
   * Workbench diagnostics -> server .ide/logs (POST /api/debug/ide-log, every 1.5 s):
   *
    *   ide.log   DOM interaction trace: touch / pointer / mouse / click (with the button's label) /
    *             contextmenu decisions / key / input / focus / selection / menus (open, select) /
    *             modals / banners / API calls (api.call -> api.done with a trace id that is also in
    *             parameter.log) / console.warn+error / Vue errors+warnings / JS errors / long tasks.
    *   boot.log  the workbench boot: page timing, every module's first load time, App mount, fonts,
    *             first workspace, settings snapshot ("client[...]" lines).
    *
    *   feature usage + failures are counted (ui:<label> on every click, api:METHOD path on every
    *   call, reportFeature(name, "fail") from components) and flushed with each batch; the server
    *   folds them into /api/debug/features (blocked / failing / used) and journals state changes
    *   to gaps.log. GAP.* lines mark missing or broken features (GAP.js-error, GAP.vue-warn,
    *   GAP.vue-error, GAP.module-missing, GAP.asset-missing, GAP.api-missing, GAP.feature-fail);
    *   the server collects them in GET /api/debug/summary.
   *
   * Level (localStorage "mbbide.trace", Settings > Debug):
   *   "off"      nothing is recorded
   *   "normal"   everything except finger/pointer moves, scroll and wheel (default)
   *   "verbose"  everything, plus every terminal poll and a memory sample each minute
   * Password fields never log their text.
   */
  const ENDPOINT = "/api/debug/ide-log";
  const FLUSH_MS = 1500;
  const MAX_QUEUE = 3000;
  const session = Math.random().toString(36).slice(2, 8);
  const t0 = Date.now();
  const perf0 = typeof performance !== "undefined" ? performance.now() : 0;
  let queue = [];
  let bootQueue = [];
  let installed = false;
  let level = "normal";
  let apiSeq = 0;
  /* feature usage counters (flushed to the server, shown in /api/debug/features) and
   * the feature failures we just saw (ui label -> failing api call, or explicit report) */
  const usage = {};
  const sentUsage = {};
  let featureEvents = [];
  let lastUiLabel = null;
  let lastUiAt = 0;
  const trackUsage = (key) => { usage[key] = (usage[key] || 0) + 1; };
  const noteFeatureFail = (name, state, error) => {
    if (!name) return;
    featureEvents.push({ name: String(name).slice(0, 80), state: state || "fail", error: error ? String(error).slice(0, 200) : undefined });
    if (featureEvents.length > 50) featureEvents = featureEvents.slice(-50);
  };
  const lastUiFeature = () => (lastUiLabel && Date.now() - lastUiAt < 120000 ? lastUiLabel : null);

  function readLevel() {
    try {
      const v = window.localStorage.getItem("mbbide.trace");
      return v === "off" || v === "verbose" ? v : "normal";
    } catch {
      return "normal";
    }
  }
  level = readLevel();

  function clock() {
    const d = new Date();
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)} +${Date.now() - t0}`;
  }

  /** short CSS-ish path: tag#id.class1.class2 > ... (3 levels) */
  function describe(el, depth = 3) {
    if (!el) return "-";
    if (el.nodeType === 3) el = el.parentElement;
    if (!el || el.nodeType !== 1) return String(el && el.nodeName);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < depth) {
      let s = cur.tagName.toLowerCase();
      if (cur.id) s += `#${cur.id}`;
      const cls = typeof cur.className === "string" ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
      if (cls.length) s += `.${cls.join(".")}`;
      const zone = cur.getAttribute && cur.getAttribute("data-mbb-zone");
      if (zone) s += `[zone=${zone}]`;
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(">");
  }

  /** what the user would call the thing they tapped: button text, title or aria-label */
  const ACTIONABLE = "button, a, [role=menuitem], [role=tab], [role=button], summary, label, .tool-pill, .choice-chip, .popup-item, .tree-row, .file-row, .tab-item";
  function labelOf(el) {
    const a = el && el.nodeType === 1 && el.closest ? el.closest(ACTIONABLE) : null;
    if (!a) return undefined;
    const text = (a.getAttribute("aria-label") || a.getAttribute("title") || a.textContent || "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 48) : undefined;
  }

  function fmt(value) {
    if (value === undefined) return undefined;
    if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}…` : value;
    if (value instanceof Error) return `${value.name}: ${value.message}`.slice(0, 300);
    try {
      const s = JSON.stringify(value);
      return s && s.length > 400 ? `${s.slice(0, 400)}…` : s;
    } catch {
      return String(value);
    }
  }

  function line(kind, data) {
    let out = `${clock()} ${kind}`;
    if (data && typeof data === "object" && !(data instanceof Error)) {
      for (const [k, v] of Object.entries(data)) {
        if (v === undefined || v === null || v === "") continue;
        out += ` ${k}=${fmt(v)}`;
      }
    } else if (data !== undefined) {
      out += ` ${fmt(data)}`;
    }
    return out;
  }

  /* last problems, for mochi.errors() in the MochiCode Inspector and the agent bridge */
  const problems = [];
  const PROBLEM = /^(GAP\.|api\.(FAIL|NETWORK)|console\.error|ui\.error|ext\.)/;
  function trace(kind, data) {
    if (level === "off") return;
    const l = line(kind, data);
    if (PROBLEM.test(kind)) {
      problems.push(l);
      if (problems.length > 200) problems.shift();
    }
    queue.push(l);
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  }

  /** a workbench boot stage -> boot.log (ms since this script ran) */
  function bootMark(stage, data) {
    if (level === "off") return;
    const ms = typeof performance !== "undefined" ? Math.round(performance.now() - perf0) : Date.now() - t0;
    bootQueue.push(line(`${stage} @${ms}ms`, data));
  }

  /* repeated warnings (a Vue warning inside a v-for) are logged a few times, then counted */
  const seen = new Map();
  function once(key, max = 3) {
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (seen.size > 500) seen.delete(seen.keys().next().value);
    return n <= max || n % 50 === 0 ? n : 0;
  }

  const realFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  function flush(useBeacon) {
    const usageDelta = {};
    for (const key of Object.keys(usage)) {
      const delta = usage[key] - (sentUsage[key] || 0);
      if (delta > 0) {
        usageDelta[key] = delta;
        sentUsage[key] = usage[key];
      }
    }
    const features = featureEvents;
    featureEvents = [];
    if (!queue.length && !bootQueue.length && !Object.keys(usageDelta).length && !features.length) return;
    const lines = queue;
    const boot = bootQueue;
    queue = [];
    bootQueue = [];
    const extra = Object.keys(usageDelta).length || features.length
      ? { usage: usageDelta, features: features.map((f) => ({ ...f })) }
      : {};
    const body = JSON.stringify({
      session,
      ua: navigator.userAgent.replace(/^Mozilla\/5\.0 /, "").slice(0, 40),
      lines,
      boot,
      ...extra
    });
    try {
      if (useBeacon && navigator.sendBeacon) {
        navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
        return;
      }
      if (!realFetch) return;
      realFetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 60000 }).catch(() => {
        queue = lines.concat(queue).slice(-MAX_QUEUE); // server busy: retry next flush
        bootQueue = boot.concat(bootQueue).slice(-500);
        /* keep the usage counters: they will be re-sent with the next flush */
        for (const [key, n] of Object.entries(usageDelta)) {
          sentUsage[key] = (sentUsage[key] || 0) - n;
          if (sentUsage[key] <= 0) delete sentUsage[key];
        }
        featureEvents = features.concat(featureEvents).slice(-50);
      });
    } catch {
      /* ignore */
    }
  }

  const isPassword = (el) => !!el && el.tagName === "INPUT" && String(el.type).toLowerCase() === "password";
  const xy = (ev) => (ev && typeof ev.clientX === "number" ? `${Math.round(ev.clientX)},${Math.round(ev.clientY)}` : undefined);
  const caps = (ev) => (ev.sourceCapabilities ? (ev.sourceCapabilities.firesTouchEvents ? "touch" : "mouse") : "none");
  const mods = (ev) => [ev.ctrlKey && "C", ev.altKey && "A", ev.shiftKey && "S", ev.metaKey && "M"].filter(Boolean).join("") || undefined;
  const argText = (args) => args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.name}: ${a.message}` : fmt(a))).join(" ").slice(0, 600);

  function fieldSelection(el) {
    try {
      if (el && typeof el.selectionStart === "number") return `${el.selectionStart}-${el.selectionEnd}/${(el.value || "").length}`;
    } catch {
      /* type without selection API */
    }
    return undefined;
  }

  /* ---------------- module loader: load times + missing modules ---------------- */
  function watchModules(root) {
    const mbb = root.__MBB;
    if (!mbb || typeof mbb.require !== "function" || mbb.__traced) return;
    const orig = mbb.require;
    const loaded = new Set();
    mbb.require = function tracedRequire(id) {
      if (loaded.has(id)) return orig(id);
      const start = performance.now();
      try {
        const out = orig(id);
        loaded.add(id);
        const ms = Math.round(performance.now() - start);
        if (ms >= 5 || level === "verbose") bootMark("module", { id, ms });
        return out;
      } catch (err) {
        if (/module not found/i.test(String(err && err.message))) trace("GAP.module-missing", { id });
        else trace("GAP.js-error", { where: `require(${id})`, error: err });
        throw err;
      }
    };
    mbb.__traced = true;
  }

  /* ---------------- fetch: every /api call with a trace id ---------------- */
  function watchFetch(root) {
    if (!realFetch || root.fetch.__traced) return;
    const quiet = /^\/api\/(debug\/|agent\/bridge\/poll)/;
    const pollish = /\/(poll|status)(\?|$)/;
    const traced = function tracedFetch(input, init = {}) {
      const url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
      let path = url;
      try {
        const u = new URL(url, root.location.href);
        if (u.origin !== root.location.origin) return realFetch(input, init);
        path = u.pathname + u.search;
      } catch {
        return realFetch(input, init);
      }
      if (!path.startsWith("/api/") || quiet.test(path) || level === "off") return realFetch(input, init);
      const id = `${session}:${++apiSeq}`;
      const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
      const headers = new Headers((init && init.headers) || (input && input.headers) || {});
      headers.set("x-mbb-trace", id);
      const isPoll = pollish.test(path);
      const bodyLen = init && typeof init.body === "string" ? init.body.length : undefined;
      trackUsage(`api:${method} ${String(path).replace(/\/[?].*$/, "").slice(0, 160)}`);
      if (!isPoll || level === "verbose") trace("api.call", { id, req: `${method} ${path.slice(0, 160)}`, bytes: bodyLen });
      const start = performance.now();
      return realFetch(input, { ...init, headers }).then(
        (res) => {
          const ms = Math.round(performance.now() - start);
          if (!res.ok) {
            res.clone().json().catch(() => ({})).then((j) => {
              const missing = res.status === 404 && /API endpoint not found/i.test(String(j && j.error));
              trace(missing ? "GAP.api-missing" : "api.FAIL", { id, req: `${method} ${path.slice(0, 160)}`, status: res.status, ms, error: j && (j.error || j.stderr) });
              noteFeatureFail(lastUiFeature() || `api ${method} ${String(path).replace(/\/[?].*$/, "").slice(0, 120)}`, "fail", (j && (j.error || j.stderr)) || `HTTP ${res.status}`);
            });
          } else if (!isPoll || level === "verbose" || ms > 2000) {
            trace("api.done", { id, status: res.status, ms, slow: ms > 2000 ? "yes" : undefined });
          }
          return res;
        },
        (err) => {
          trace("api.NETWORK", { id, req: `${method} ${path.slice(0, 160)}`, ms: Math.round(performance.now() - start), error: err });
          noteFeatureFail(lastUiFeature() || `api ${method} ${String(path).replace(/\/[?].*$/, "").slice(0, 120)}`, "fail", err);
          throw err;
        }
      );
    };
    traced.__traced = true;
    root.fetch = traced;
  }

  /* ---------------- console / Vue ---------------- */
  function watchConsole(root) {
    const c = root.console;
    if (!c || c.__traced) return;
    for (const lvl of ["warn", "error"]) {
      const orig = c[lvl] ? c[lvl].bind(c) : null;
      if (!orig) continue;
      c[lvl] = (...args) => {
        try {
          const msg = argText(args);
          // Vue dev warnings come through console.warn as "[Vue warn]: ..."
          const vue = /^\[Vue warn\]/.test(msg);
          if (once(msg)) trace(vue ? "GAP.vue-warn" : `console.${lvl}`, { msg });
        } catch {
          /* ignore */
        }
        return orig(...args);
      };
    }
    c.__traced = true;
  }

  /** called from main.js with the Vue app before mount */
  function attachVue(app) {
    if (!app || !app.config) return;
    const prevErr = app.config.errorHandler;
    app.config.errorHandler = (err, instance, info) => {
      const comp = instance && instance.$options && (instance.$options.name || instance.$options.__name);
      trace("GAP.vue-error", { comp, info, error: err, stack: err && err.stack ? String(err.stack).split("\n").slice(0, 3).join(" <- ") : undefined });
      if (typeof prevErr === "function") prevErr(err, instance, info);
      else if (window.console && console.error) console.error(err);
    };
    app.config.warnHandler = (msg, instance, traceText) => {
      const comp = instance && instance.$options && (instance.$options.name || instance.$options.__name);
      if (once(`vue:${msg}`)) trace("GAP.vue-warn", { comp, msg, at: String(traceText || "").split("\n").slice(0, 2).join(" ").slice(0, 200) });
    };
  }

  /* ---------------- boot timeline ---------------- */
  function watchBoot(root) {
    const doc = root.document;
    bootMark("script.start", {
      url: root.location.pathname + root.location.search,
      viewport: `${root.innerWidth}x${root.innerHeight}@${root.devicePixelRatio}`,
      html: doc.documentElement.className,
      coarse: root.matchMedia ? root.matchMedia("(pointer: coarse)").matches : undefined,
      online: navigator.onLine,
      lang: navigator.language,
      cores: navigator.hardwareConcurrency,
      deviceMemoryGB: navigator.deviceMemory
    });
    try {
      const settings = {};
      for (let i = 0; i < root.localStorage.length; i += 1) {
        const k = root.localStorage.key(i);
        if (!k || !/^mbbide\./.test(k)) continue;
        settings[k] = /token|secret|password|passwd|api[._-]?key|auth/i.test(k) ? "<redacted>" : String(root.localStorage.getItem(k)).slice(0, 60);
      }
      bootMark("settings", settings);
    } catch {
      /* storage blocked */
    }
    const onLoad = () => {
      try {
        const nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
        if (nav) {
          bootMark("page.timing", {
            dns: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
            ttfb: Math.round(nav.responseStart - nav.requestStart),
            html: Math.round(nav.responseEnd - nav.responseStart),
            domInteractive: Math.round(nav.domInteractive),
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
            load: Math.round(nav.loadEventStart),
            transferKB: Math.round((nav.transferSize || 0) / 1024)
          });
        }
        const paints = performance.getEntriesByType ? performance.getEntriesByType("paint") : [];
        for (const p of paints) bootMark(`paint.${p.name}`, { at: Math.round(p.startTime) });
        const res = performance.getEntriesByType ? performance.getEntriesByType("resource") : [];
        const slow = res.filter((r) => r.duration > 300).sort((a, b) => b.duration - a.duration).slice(0, 8);
        if (slow.length) bootMark("resources.slow", slow.map((r) => `${String(r.name).split("/").slice(-2).join("/")}:${Math.round(r.duration)}ms`).join(", "));
        bootMark("resources", { count: res.length, totalKB: Math.round(res.reduce((n, r) => n + (r.transferSize || 0), 0) / 1024) });
        if (performance.memory) bootMark("memory", { usedMB: Math.round(performance.memory.usedJSHeapSize / 1048576), limitMB: Math.round(performance.memory.jsHeapSizeLimit / 1048576) });
      } catch (err) {
        bootMark("page.timing.FAIL", { error: err });
      }
      flush(false);
    };
    if (doc.readyState === "complete") root.setTimeout(onLoad, 0);
    else root.addEventListener("load", () => root.setTimeout(onLoad, 0), { once: true });
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => bootMark("fonts.ready", { count: doc.fonts.size })).catch(() => {});
    // the workbench is "booted" when the first workspace has arrived (useWorkspace) or after 15 s
    root.setTimeout(() => { if (!bootDone) { bootMark("boot.timeout", { note: "no workspace.loaded within 15 s" }); bootDone = true; flush(false); } }, 15000);
  }
  let bootDone = false;

  /** useWorkspace / main.js report their milestones here */
  function bootStage(stage, data) {
    bootMark(stage, data);
    if (stage === "workspace.loaded" && !bootDone) {
      bootDone = true;
      bootMark("boot.done", { totalMs: Math.round(performance.now() - perf0) });
      flush(false);
    }
  }

  function install(root = window) {
    if (installed) return;
    installed = true;
    level = readLevel();
    if (level === "off") return;
    watchModules(root);
    watchFetch(root);
    watchConsole(root);
    watchBoot(root);

    const doc = root.document;
    const verbose = level === "verbose";
    const opt = { capture: true, passive: true };
    const lastMove = {};
    const throttled = (key) => {
      const now = Date.now();
      if (now - (lastMove[key] || 0) < 120) return true;
      lastMove[key] = now;
      return false;
    };

    trace("session.start", {
      level,
      url: root.location.pathname,
      viewport: `${root.innerWidth}x${root.innerHeight}@${root.devicePixelRatio}`,
      html: doc.documentElement.className,
      coarse: root.matchMedia ? root.matchMedia("(pointer: coarse)").matches : undefined,
      anyFine: root.matchMedia ? root.matchMedia("(any-pointer: fine)").matches : undefined
    });

    const touchInfo = (ev) => {
      const t = ev.changedTouches && ev.changedTouches[0];
      return {
        target: describe(ev.target),
        at: t ? `${Math.round(t.clientX)},${Math.round(t.clientY)}` : undefined,
        fingers: ev.touches ? ev.touches.length : undefined,
        cancelable: ev.cancelable
      };
    };
    root.addEventListener("touchstart", (ev) => trace("touchstart", touchInfo(ev)), opt);
    if (verbose) root.addEventListener("touchmove", (ev) => { if (!throttled("touchmove")) trace("touchmove", touchInfo(ev)); }, opt);
    root.addEventListener("touchend", (ev) => trace("touchend", touchInfo(ev)), opt);
    root.addEventListener("touchcancel", (ev) => trace("touchcancel", touchInfo(ev)), opt);

    const pointerInfo = (ev) => ({ type: ev.pointerType, id: ev.pointerId, btn: ev.button, at: xy(ev), target: describe(ev.target) });
    for (const type of ["pointerdown", "pointerup", "pointercancel"]) {
      root.addEventListener(type, (ev) => trace(type, pointerInfo(ev)), opt);
    }
    if (verbose) {
      root.addEventListener("pointermove", (ev) => {
        if (ev.buttons && !throttled(`pm${ev.pointerId}`)) trace("pointermove", pointerInfo(ev));
      }, opt);
    }
    for (const type of ["mousedown", "mouseup", "dblclick", "auxclick"]) {
      root.addEventListener(type, (ev) => trace(type, { btn: ev.button, at: xy(ev), src: caps(ev), trusted: ev.isTrusted, target: describe(ev.target) }), opt);
    }
    // clicks carry the label of what was pressed ("ui=Git Clone URL...") to follow a feature
    root.addEventListener("click", (ev) => {
      const ui = labelOf(ev.target);
      if (ui) {
        trackUsage(`ui:${ui}`);
        lastUiLabel = ui;
        lastUiAt = Date.now();
      }
      trace("click", { ui, btn: ev.button, at: xy(ev), src: caps(ev), trusted: ev.isTrusted, target: describe(ev.target) });
    }, opt);

    // contextmenu: first at window capture (before anyone), then at the end of the bubble phase
    root.addEventListener("contextmenu", (ev) => {
      trace("contextmenu.in", {
        target: describe(ev.target, 5), at: xy(ev), btn: ev.button, src: caps(ev), trusted: ev.isTrusted,
        flagged: ev.__mochiHoldMenu || undefined
      });
    }, { capture: true });
    root.addEventListener("contextmenu", (ev) => {
      trace("contextmenu.out", { target: describe(ev.target), prevented: ev.defaultPrevented, reached: "window-bubble" });
    }, false);

    root.addEventListener("keydown", (ev) => {
      const secret = isPassword(ev.target);
      trace("keydown", { key: secret && ev.key.length === 1 ? "•" : ev.key, code: ev.code, mods: mods(ev), trusted: ev.isTrusted, composing: ev.isComposing || undefined, target: describe(ev.target, 2) });
    }, opt);
    if (verbose) {
      root.addEventListener("beforeinput", (ev) => {
        trace("beforeinput", { type: ev.inputType, data: isPassword(ev.target) ? "•" : ev.data, target: describe(ev.target, 2) });
      }, opt);
    }
    root.addEventListener("input", (ev) => trace("input", { type: ev.inputType, sel: fieldSelection(ev.target), target: describe(ev.target, 2) }), opt);
    root.addEventListener("change", (ev) => {
      const t = ev.target;
      const value = t && (t.type === "checkbox" || t.type === "radio") ? String(t.checked) : t && t.tagName === "SELECT" ? t.value : undefined;
      trace("change", { ui: labelOf(t) || (t && (t.name || t.id)), value, target: describe(t, 2) });
    }, opt);
    root.addEventListener("focusin", (ev) => trace("focusin", { target: describe(ev.target), sel: fieldSelection(ev.target) }), opt);
    root.addEventListener("focusout", (ev) => trace("focusout", { target: describe(ev.target), to: describe(ev.relatedTarget, 2) }), opt);
    root.addEventListener("copy", (ev) => trace("copy", { target: describe(ev.target, 2) }), opt);
    root.addEventListener("paste", (ev) => trace("paste", { target: describe(ev.target, 2) }), opt);
    root.addEventListener("cut", (ev) => trace("cut", { target: describe(ev.target, 2) }), opt);

    // selection: one line per burst (when it settles 250 ms), plus the first change of a burst
    let selTimer = 0;
    let selBurst = 0;
    doc.addEventListener("selectionchange", () => {
      const active = doc.activeElement;
      if (!selBurst) trace("selection.start", { in: describe(active, 2), sel: fieldSelection(active) });
      selBurst += 1;
      root.clearTimeout(selTimer);
      selTimer = root.setTimeout(() => {
        const a = doc.activeElement;
        const s = root.getSelection ? String(root.getSelection() || "") : "";
        trace("selection.end", { in: describe(a, 2), sel: fieldSelection(a), changes: selBurst, domText: s ? s.length : undefined });
        selBurst = 0;
      }, 250);
    }, true);

    if (verbose) {
      // scroll / wheel: coalesced per element
      const scrollTimers = new Map();
      root.addEventListener("scroll", (ev) => {
        const el = ev.target === doc ? doc.documentElement : ev.target;
        if (scrollTimers.has(el)) return;
        scrollTimers.set(el, root.setTimeout(() => {
          scrollTimers.delete(el);
          trace("scroll", { target: describe(el, 2), top: Math.round(el.scrollTop || 0), left: Math.round(el.scrollLeft || 0) });
        }, 200));
      }, opt);
      root.addEventListener("wheel", (ev) => { if (!throttled("wheel")) trace("wheel", { dy: Math.round(ev.deltaY), at: xy(ev), target: describe(ev.target, 2) }); }, opt);
      root.setInterval(() => {
        if (performance.memory) trace("memory", { usedMB: Math.round(performance.memory.usedJSHeapSize / 1048576) });
      }, 60000);
    }

    doc.addEventListener("visibilitychange", () => { trace("visibility", doc.visibilityState); flush(doc.visibilityState === "hidden"); }, true);
    root.addEventListener("resize", () => { if (!throttled("resize")) trace("resize", `${root.innerWidth}x${root.innerHeight}`); }, opt);
    root.addEventListener("online", () => trace("network", "online"));
    root.addEventListener("offline", () => trace("network", "offline"));

    // JS errors, and resources (script / img / css) that failed to load
    root.addEventListener("error", (ev) => {
      const el = ev.target;
      if (el && el !== root && el.nodeType === 1) {
        trace("GAP.asset-missing", { tag: el.tagName.toLowerCase(), src: String(el.src || el.href || "").slice(0, 200) });
        return;
      }
      trace("GAP.js-error", {
        msg: ev.message,
        at: ev.filename ? `${String(ev.filename).split("/").pop()}:${ev.lineno}:${ev.colno}` : undefined,
        stack: ev.error && ev.error.stack ? String(ev.error.stack).split("\n").slice(0, 3).join(" <- ") : undefined
      });
    }, true);
    root.addEventListener("unhandledrejection", (ev) => {
      const r = ev.reason;
      trace("GAP.js-error", { kind: "unhandledrejection", reason: String(r && r.message ? r.message : r), stack: r && r.stack ? String(r.stack).split("\n").slice(0, 3).join(" <- ") : undefined });
    });

    // long tasks: the UI froze for > 200 ms (slow handler, huge render)
    try {
      if (root.PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.duration > 200) trace("perf.longtask", { ms: Math.round(e.duration), at: Math.round(e.startTime) });
        }).observe({ entryTypes: ["longtask"] });
      }
    } catch {
      /* not supported */
    }

    // IDE popup menus, modals and banners appearing / disappearing
    let menuOpen = null;
    let modalOpen = null;
    const bannerSeen = new WeakSet();
    new root.MutationObserver(() => {
      const m = doc.querySelector(".pastel-popup-menu");
      if (m && m !== menuOpen) {
        menuOpen = m;
        const items = [...m.querySelectorAll(".popup-item")].map((b) => b.textContent.replace(/\s+/g, " ").trim().slice(0, 24));
        trace("MENU.open", { at: `${m.style.left},${m.style.top}`, count: items.length, items: items.slice(0, 12).join("|") });
      } else if (!m && menuOpen) {
        menuOpen = null;
        trace("MENU.close");
      }
      const modal = doc.querySelector(".pastel-modal");
      if (modal && modal !== modalOpen) {
        modalOpen = modal;
        const head = modal.querySelector(".modal-head");
        trace("MODAL.open", { title: head ? head.textContent.replace(/\s+/g, " ").replace(/×$/, "").trim().slice(0, 60) : undefined });
      } else if (!modal && modalOpen) {
        modalOpen = null;
        trace("MODAL.close");
      }
      for (const b of doc.querySelectorAll(".search-error-banner, .search-status-banner")) {
        if (bannerSeen.has(b) || !b.textContent.trim()) continue;
        bannerSeen.add(b);
        trace(b.classList.contains("search-error-banner") ? "ui.error" : "ui.status", { text: b.textContent.replace(/\s+/g, " ").trim().slice(0, 200) });
      }
    }).observe(doc.body, { childList: true, subtree: true });

    root.setInterval(() => flush(false), FLUSH_MS);
    root.addEventListener("pagehide", () => flush(true));
  }

  function setLevel(next) {
    const v = next === "off" || next === "verbose" ? next : "normal";
    try {
      window.localStorage.setItem("mbbide.trace", v);
    } catch {
      /* private mode */
    }
    return v; // listeners are attached at startup: a reload applies the new level
  }

  /**
   * Report a feature from the UI: state "used" (counted) or "fail" (journalled as
   * GAP.feature-fail in gaps.log, visible in /api/debug/features and the MCP tool
   * ide_missing_features). Components can call this when a button does not work yet.
   */
  function reportFeature(name, state = "used", error) {
    if (!name) return;
    if (state === "fail") {
      noteFeatureFail(name, "fail", error);
      trace("GAP.feature-fail", { feature: name, error });
    } else {
      trackUsage(`feature:${name}`);
    }
  }

  Object.assign(exports, {
    install, trace, describe, labelOf, flush, session, attachVue, bootStage, setLevel,
    reportFeature,
    usage: () => ({ ...usage }),
    recentProblems: (n = 30) => problems.slice(-n),
    getLevel: () => level
  });
});
