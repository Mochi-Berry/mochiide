(function (root, factory) {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.__MBB && typeof root.__MBB.define === "function") {
    root.__MBB.define("services/hermesProviders", (_require, exports) => Object.assign(exports, api));
  }
})(typeof window !== "undefined" ? window : globalThis, function hermesProvidersFactory(root) {
  /*
   * Provider + gateway settings for hermesjs (Agent panel "Hermes" mode).
   * Providers are OpenAI-compatible endpoints; their model lists come from GET {api}/models.
   * The optional gateway (LiteLLM / OpenRouter-style proxy, or any OpenAI-compatible router)
   * receives every request instead of the provider, optionally with "provider/model" names.
   *
   * Everything that used to be fixed is resolved dynamically:
   *   - storage: localStorage in the IDE, an in-memory map in Node/tests;
   *   - API root: /models is probed at {base} and {base}/v1 (or {base} without /v1);
   *     the winner is remembered and reused for chat completions;
   *   - model list: fetched through the same endpoint resolution the agent uses
   *     (gateway + provider prefix), so menu ids always match what is sent;
   *   - settings: deep-merged over the defaults, so partial/old payloads never leave holes.
   */
  const PROVIDERS_KEY = "mbbide_hermes_providers_v1";
  const SETTINGS_KEY = "mbbide_hermes_settings_v1";
  const MODELS_CACHE_KEY = "mbbide_hermes_models_cache_v1";
  const RESOLVED_BASE_KEY = "mbbide_hermes_resolved_base_v1";
  const MODELS_TTL_MS = 10 * 60 * 1000;
  const MODELS_TIMEOUT_MS = 20000;

  const PRESETS = [
    { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", slug: "openrouter" },
    { name: "Nous Portal", baseUrl: "https://inference-api.nousresearch.com/v1", slug: "nous" },
    { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", slug: "deepseek" },
    { name: "OpenAI", baseUrl: "https://api.openai.com/v1", slug: "openai" },
    { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", slug: "groq" },
    { name: "Ollama (local)", baseUrl: "http://127.0.0.1:11434/v1", slug: "ollama" },
    { name: "LM Studio (local)", baseUrl: "http://127.0.0.1:1234/v1", slug: "lmstudio" },
    { name: "Custom", baseUrl: "", slug: "custom" }
  ];

  const LEGACY_SYSTEM_PROMPT =
    "You are Hermes Agent running inside MochiBerry BundleIDE. You can run shell commands " +
    "and read/write files in the user's open workspace with the provided tools. Prefer small, " +
    "verifiable steps; read before you edit; report what you changed.";

  // Previous built-in prompt (v2): behaviour now lives in diary.md's Guide, not here.
  const V2_SYSTEM_PROMPT =
    "You are Hermes Agent, a friendly assistant inside MochiBerry BundleIDE.\n" +
    "Talk naturally and reply in the user's language.\n" +
    "Tool policy: greetings, small talk, opinions and general questions are answered directly in text — " +
    "do NOT call any tool for them. Use tools only when the user asks you to look at, run, search or change " +
    "something in their workspace (files, commands, git), or when you truly need facts from it.\n" +
    "When you use tools: read before you edit, keep steps small, and finish with a short plain-language " +
    "summary of what you found or changed — never paste raw command output as your whole answer.\n" +
    "Use diary_write for decisions or progress worth remembering across chats.";

  // Neutral on purpose: the prompt itself lives in the IDE (Settings > Hermes, or diary.md's
  // Guide) so nothing is hardcoded here. This is only the empty default.
  const DEFAULT_SYSTEM_PROMPT = "";

  /* ---------------- dynamic storage (localStorage, else memory) ---------------- */
  const memStore = new Map();
  function localStorageRef() {
    try {
      if (root && root.localStorage) return root.localStorage;
    } catch (_e) {
      /* not available */
    }
    return null;
  }
  function storageGet(key) {
    try {
      const ls = localStorageRef();
      if (ls) return ls.getItem(key);
    } catch (_e) {
      /* private mode / denied */
    }
    return memStore.has(key) ? memStore.get(key) : null;
  }
  function storageSet(key, value) {
    try {
      const ls = localStorageRef();
      if (ls) {
        ls.setItem(key, value);
        return;
      }
    } catch (_e) {
      /* quota / denied */
    }
    memStore.set(key, value);
  }

  function readJson(key, fallback) {
    try {
      const raw = storageGet(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_e) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try {
      storageSet(key, JSON.stringify(value));
    } catch (_e) {
      /* not serializable: keep memory copy */
    }
  }

  /** Deep merge: objects merge, arrays/scalars from `extra` win. */
  function deepMerge(base, extra) {
    if (Array.isArray(base) || Array.isArray(extra)) return extra !== undefined ? extra : base;
    if (base && extra && typeof base === "object" && typeof extra === "object") {
      const out = { ...base };
      for (const k of Object.keys(extra)) out[k] = deepMerge(base[k], extra[k]);
      return out;
    }
    return extra !== undefined ? extra : base;
  }

  function makeId() {
    return `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  /* ---------------- dynamic URL / endpoint resolution ---------------- */
  function normalizeUrl(url) {
    return String(url || "").trim().replace(/\/+$/, "");
  }

  function slugFromUrl(url) {
    const m = normalizeUrl(url).match(/^https?:\/\/([^/:]+)/i);
    if (!m) return "";
    const host = m[1].toLowerCase();
    const parts = host.split(".").filter(Boolean);
    const core = parts.find((p) => !["api", "www", "com", "net", "org", "io", "ai", "dev"].includes(p));
    return (core || parts[0] || "").replace(/[^a-z0-9_-]/g, "");
  }

  /** Candidate API roots for a base URL: as typed, then with /v1 appended or stripped. */
  function apiCandidates(baseUrl) {
    const u = normalizeUrl(baseUrl);
    if (!u) return [];
    const out = [u];
    const m = u.match(/\/v(\d+)$/i);
    if (m) out.push(u.slice(0, -m[0].length));
    else out.push(`${u}/v1`);
    return Array.from(new Set(out.filter(Boolean)));
  }

  const resolvedBase = readJson(RESOLVED_BASE_KEY, {}) || {};
  function rememberBase(rawUrl, apiBase) {
    const key = normalizeUrl(rawUrl);
    if (!key || !apiBase || apiBase === key) return;
    resolvedBase[key] = normalizeUrl(apiBase);
    writeJson(RESOLVED_BASE_KEY, resolvedBase);
  }
  /** Best API root for a base URL: the probed winner, else the URL exactly as typed. */
  function resolveApiBase(baseUrl) {
    const u = normalizeUrl(baseUrl);
    return resolvedBase[u] || u;
  }

  /* ---------------- dynamic fetch ---------------- */
  async function doFetch(url, { headers = {}, timeoutMs = MODELS_TIMEOUT_MS } = {}) {
    const f = (root && typeof root.fetch === "function" ? root.fetch : typeof fetch === "function" ? fetch : null);
    if (!f) throw new Error("fetch is not available in this environment");
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      return await f(url, { headers, ...(ctl ? { signal: ctl.signal } : {}) });
    } catch (err) {
      if (ctl && ctl.signal.aborted) throw new Error(`timeout after ${timeoutMs}ms`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ---------------- same-origin gateway (IDE server + curl) ---------------- */
  /** True when a page can borrow the IDE server's curl: no CORS, works on Android. */
  function canUseLocalGateway() {
    try {
      return typeof window !== "undefined" && typeof window.fetch === "function" &&
        Boolean(window.location && /^https?:$/i.test(window.location.protocol));
    } catch (_e) {
      return false;
    }
  }
  async function gatewayPost(path, payload, timeoutMs = MODELS_TIMEOUT_MS) {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      return await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        ...(ctl ? { signal: ctl.signal } : {})
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ---------------- providers ---------------- */
  function normalizeProvider(p) {
    if (!p || typeof p !== "object") return null;
    const baseUrl = normalizeUrl(p.baseUrl || "");
    const slug = String(p.slug || slugFromUrl(baseUrl) || "custom");
    return {
      id: String(p.id || makeId()),
      name: String(p.name || slug),
      baseUrl,
      apiKey: String(p.apiKey || ""),
      slug,
      enabled: p.enabled !== false
    };
  }

  function loadProviders() {
    const list = readJson(PROVIDERS_KEY, null);
    if (Array.isArray(list)) return list.map(normalizeProvider).filter(Boolean);
    // Migrate the single-endpoint config from the first Hermes version.
    const legacy = readJson("mbbide_hermes_cfg_v1", null);
    if (legacy && legacy.baseUrl) {
      return [normalizeProvider({ id: makeId(), name: "My endpoint", baseUrl: legacy.baseUrl, apiKey: legacy.apiKey || "", slug: "custom", enabled: true })];
    }
    return [];
  }
  function saveProviders(list) {
    writeJson(PROVIDERS_KEY, (Array.isArray(list) ? list : []).map(normalizeProvider).filter(Boolean));
  }

  const DEFAULT_SETTINGS = {
    providerId: "",
    model: "",
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    gateway: { enabled: false, url: "", apiKey: "", prefixProvider: true },
    think: "default",
    side: { mode: "host", providerId: "", model: "", think: "default" }
  };

  function loadSettings() {
    const legacy = readJson("mbbide_hermes_cfg_v1", {}) || {};
    const stored = readJson(SETTINGS_KEY, {}) || {};
    const merged = deepMerge(deepMerge(DEFAULT_SETTINGS, { model: legacy.model || "", systemPrompt: legacy.systemPrompt || DEFAULT_SYSTEM_PROMPT }), stored);
    // Untouched old default prompt -> new default (tool policy for small talk).
    // Untouched built-in prompts from earlier versions -> the neutral default (guide lives in diary.md).
    const p = (merged.systemPrompt || "").trim();
    if (!p || p === LEGACY_SYSTEM_PROMPT || p === V2_SYSTEM_PROMPT) merged.systemPrompt = DEFAULT_SYSTEM_PROMPT;
    if (!merged.side) merged.side = { ...DEFAULT_SETTINGS.side };
    return merged;
  }
  function saveSettings(settings) {
    writeJson(SETTINGS_KEY, settings);
  }

  function newProviderFromPreset(preset) {
    const p = typeof preset === "string"
      ? (PRESETS.find((x) => x.name === preset || x.slug === preset) || { name: preset, baseUrl: "", slug: "custom" })
      : (preset || {});
    return normalizeProvider({ id: makeId(), name: p.name || "Provider", baseUrl: p.baseUrl || "", apiKey: "", slug: p.slug || slugFromUrl(p.baseUrl), enabled: true });
  }

  /* ---------------- model lists ---------------- */
  const memCache = readJson(MODELS_CACHE_KEY, {}) || {};

  function modelIdOf(m) {
    if (typeof m === "string") return m;
    if (!m || typeof m !== "object") return "";
    if (typeof m.id === "string" && m.id) return m.id;
    if (typeof m.name === "string" && m.name) return m.name;
    if (typeof m.model === "string" && m.model) return m.model;
    if (m.model && typeof m.model === "object") return modelIdOf(m.model);
    return "";
  }

  function normalizeModels(payload) {
    const raw = Array.isArray(payload) ? payload
      : payload && Array.isArray(payload.data) ? payload.data
        : payload && Array.isArray(payload.models) ? payload.models
          : payload && payload.data && Array.isArray(payload.data.models) ? payload.data.models
            : [];
    return raw
      .map((m) => {
        const id = String(modelIdOf(m) || "");
        const name = String((m && typeof m === "object" && (m.name || m.display_name || m.id)) || id);
        return { id, name };
      })
      .filter((m) => m.id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Effective endpoint parts for (settings, provider): base, key, model prefix. */
  function endpointParts(settings, provider) {
    const gw = (settings && settings.gateway) || {};
    const viaGateway = Boolean(gw.enabled && gw.url);
    const rawBase = viaGateway ? gw.url : ((provider && provider.baseUrl) || "");
    const apiKey = viaGateway ? (gw.apiKey || (provider && provider.apiKey) || "") : ((provider && provider.apiKey) || "");
    const prefix = viaGateway && gw.prefixProvider && provider && provider.slug && provider.slug !== "custom" ? `${provider.slug}/` : "";
    return { viaGateway, rawBase, apiKey, prefix };
  }

  async function fetchModels(provider, { force = false, settings = null, timeoutMs = MODELS_TIMEOUT_MS } = {}) {
    const { viaGateway, rawBase, apiKey, prefix } = endpointParts(settings, provider);
    const key = `${normalizeUrl(rawBase)}|${viaGateway ? "gw" : "direct"}|${apiKey ? "k" : ""}`;
    const hit = memCache[key];
    if (!force && hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.models;

    const candidates = apiCandidates(rawBase);
    if (!candidates.length) throw new Error("No base URL configured");
    const errors = [];
    for (const base of candidates) {
      const url = `${base}/models`;
      let payload = null;
      let directError = "";
      try {
        const res = await doFetch(url, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, timeoutMs });
        if (res.ok) payload = await res.json().catch(() => null);
        else directError = `${url}: HTTP ${res.status}`;
      } catch (err) {
        directError = `${url}: ${err && err.message ? err.message : err}`;
      }
      /* The WebView blocks the CORS preflight many providers refuse: retry through the
       * IDE server (curl on this machine, same origin), exactly like MochiBrowser. */
      if (!payload && canUseLocalGateway()) {
        try {
          const res = await gatewayPost("/api/hermes/models", { url, apiKey }, timeoutMs + 10000);
          if (res.ok) payload = await res.json().catch(() => null);
          else {
            const detail = await res.text().catch(() => "");
            errors.push(`${url}: gateway HTTP ${res.status}${detail ? ` - ${String(detail).replace(/\s+/g, " ").slice(0, 240)}` : ""}`);
            continue;
          }
        } catch (err) {
          errors.push(`${url}: gateway ${err && err.message ? err.message : err}`);
          continue;
        }
      } else if (!payload) {
        errors.push(directError || `${url}: no response`);
        continue;
      }
      let models = normalizeModels(payload);
      if (!models.length) {
        errors.push(`${url}: empty model list`);
        continue;
      }
      if (prefix) {
        models = models.map((m) => ({
          id: m.id.startsWith(prefix) ? m.id.slice(prefix.length) : m.id,
          name: m.name,
          fullId: m.id
        }));
      }
      rememberBase(rawBase, base);
      memCache[key] = { at: Date.now(), models };
      writeJson(MODELS_CACHE_KEY, memCache);
      return models;
    }
    throw new Error(errors.join(" | "));
  }

  function clearModelsCache() {
    for (const k of Object.keys(memCache)) delete memCache[k];
    writeJson(MODELS_CACHE_KEY, memCache);
  }

  /** Endpoint the agent should call for (provider, model), honouring the gateway. */
  function resolveEndpoint(settings, provider, model) {
    const { rawBase, apiKey, prefix } = endpointParts(settings, provider);
    return {
      baseUrl: resolveApiBase(rawBase),
      apiKey,
      model: prefix + model,
      via: (settings && settings.gateway && settings.gateway.enabled && settings.gateway.url) ? "gateway" : "direct"
    };
  }

  return {
    PRESETS,
    DEFAULT_SYSTEM_PROMPT,
    DEFAULT_SETTINGS,
    loadProviders,
    saveProviders,
    loadSettings,
    saveSettings,
    newProviderFromPreset,
    normalizeProvider,
    normalizeModels,
    apiCandidates,
    resolveApiBase,
    fetchModels,
    clearModelsCache,
    resolveEndpoint
  };
});
