window.__MBB.define("services/hermesProviders", (_require, exports) => {
  /*
   * Provider + gateway settings for hermesjs (Agent panel "Hermes" mode).
   * Providers are OpenAI-compatible endpoints; their model lists come from GET {baseUrl}/models.
   * The optional gateway (LiteLLM / OpenRouter-style proxy, or any OpenAI-compatible router)
   * receives every request instead of the provider, optionally with "provider/model" names.
   */
  const PROVIDERS_KEY = "mbbide_hermes_providers_v1";
  const SETTINGS_KEY = "mbbide_hermes_settings_v1";
  const MODELS_CACHE_KEY = "mbbide_hermes_models_cache_v1";
  const MODELS_TTL_MS = 10 * 60 * 1000;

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

  // Neutral on purpose: no language or behaviour rules here. The user's own instructions live in
  // diary.md (Guide section), which the agent is pointed to and which is included below.
  const DEFAULT_SYSTEM_PROMPT =
    "You are Hermes Agent inside MochiBerry BundleIDE.\n" +
    "diary.md is your guide and the memory you share with the user: read it (diary_read) and follow " +
    "its Guide section. Its latest content is included below.";

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_e) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {
      /* quota / private mode */
    }
  }

  function makeId() {
    return `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function loadProviders() {
    const list = readJson(PROVIDERS_KEY, null);
    if (Array.isArray(list)) return list;
    // Migrate the single-endpoint config from the first Hermes version.
    const legacy = readJson("mbbide_hermes_cfg_v1", null);
    if (legacy && legacy.baseUrl) {
      return [{ id: makeId(), name: "My endpoint", baseUrl: legacy.baseUrl, apiKey: legacy.apiKey || "", slug: "custom", enabled: true }];
    }
    return [];
  }
  function saveProviders(list) {
    writeJson(PROVIDERS_KEY, list);
  }

  function loadSettings() {
    const legacy = readJson("mbbide_hermes_cfg_v1", {}) || {};
    const merged = {
      providerId: "",
      model: legacy.model || "",
      systemPrompt: legacy.systemPrompt || DEFAULT_SYSTEM_PROMPT,
      gateway: { enabled: false, url: "", apiKey: "", prefixProvider: true },
      think: "default",
      side: { mode: "host", providerId: "", model: "", think: "default" },
      ...(readJson(SETTINGS_KEY, {}) || {})
    };
    // Untouched old default prompt -> new default (tool policy for small talk).
    // Untouched built-in prompts from earlier versions -> the neutral default (guide lives in diary.md).
    const p = (merged.systemPrompt || "").trim();
    if (!p || p === LEGACY_SYSTEM_PROMPT || p === V2_SYSTEM_PROMPT) merged.systemPrompt = DEFAULT_SYSTEM_PROMPT;
    if (!merged.side) merged.side = { mode: "host", providerId: "", model: "", think: "default" };
    return merged;
  }
  function saveSettings(settings) {
    writeJson(SETTINGS_KEY, settings);
  }

  function newProviderFromPreset(preset) {
    return { id: makeId(), name: preset.name, baseUrl: preset.baseUrl, apiKey: "", slug: preset.slug, enabled: true };
  }

  /* ---- model lists ---- */
  const memCache = readJson(MODELS_CACHE_KEY, {}) || {};

  function normalizeModels(payload) {
    const raw = Array.isArray(payload) ? payload : (payload && (payload.data || payload.models)) || [];
    return raw
      .map((m) => (typeof m === "string" ? { id: m, name: m } : {
        id: String(m.id || m.name || m.model || ""),
        name: String(m.name || m.display_name || m.id || m.model || "")
      }))
      .filter((m) => m.id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function fetchModels(provider, { force = false } = {}) {
    const key = `${provider.baseUrl}|${provider.apiKey ? "k" : ""}`;
    const hit = memCache[key];
    if (!force && hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.models;
    const url = String(provider.baseUrl || "").replace(/\/+$/, "") + "/models";
    const res = await fetch(url, { headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {} });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const models = normalizeModels(await res.json());
    memCache[key] = { at: Date.now(), models };
    writeJson(MODELS_CACHE_KEY, memCache);
    return models;
  }

  /** Endpoint the agent should call for (provider, model), honouring the gateway. */
  function resolveEndpoint(settings, provider, model) {
    const gw = settings.gateway || {};
    if (gw.enabled && gw.url) {
      const prefix = gw.prefixProvider && provider && provider.slug && provider.slug !== "custom" ? `${provider.slug}/` : "";
      return { baseUrl: gw.url, apiKey: gw.apiKey || (provider && provider.apiKey) || "", model: prefix + model, via: "gateway" };
    }
    return { baseUrl: provider ? provider.baseUrl : "", apiKey: provider ? provider.apiKey : "", model, via: "direct" };
  }

  exports.PRESETS = PRESETS;
  exports.DEFAULT_SYSTEM_PROMPT = DEFAULT_SYSTEM_PROMPT;
  exports.loadProviders = loadProviders;
  exports.saveProviders = saveProviders;
  exports.loadSettings = loadSettings;
  exports.saveSettings = saveSettings;
  exports.newProviderFromPreset = newProviderFromPreset;
  exports.fetchModels = fetchModels;
  exports.resolveEndpoint = resolveEndpoint;
});
