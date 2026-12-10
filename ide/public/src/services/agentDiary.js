window.__MBB.define("services/agentDiary", (_require, exports) => {
  /*
   * Agent Diary backed by a real markdown file, diary.md (served by /api/agent/diary).
   * Hermes is told to read it: the "Guide" section holds the user's instructions for the agent
   * (instead of hard-coding behaviour in the system prompt) and the other sections are shared
   * memory written by the AI (diary_write) or the user. Each entry is a "## Title" section with
   * an invisible meta comment; sections added by hand in the file are picked up too.
   */
  const { ref } = window.Vue;
  const LEGACY_KEY = "mbbide_agent_diary_v1";
  const META_RE = /^<!--\s*diary:\s*(.*?)\s*-->\s*$/;

  const DEFAULT_GUIDE = [
    "- Greetings, small talk and general questions: answer directly, without calling tools.",
    "- Use tools only when asked to look at, run, search or change something in the workspace, or when you truly need facts from it.",
    "- When using tools: read before you edit, keep steps small, and end with a short summary of what you found or changed (not raw command output).",
    "- Write decisions or progress worth remembering with diary_write."
  ].join("\n");

  const entries = ref([]);
  const filePath = ref("");
  const loaded = ref(false);

  function makeId() {
    return `diary_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  /* ---- markdown <-> entries ---- */
  function parse(md) {
    const out = [];
    let cur = null;
    let fence = false;
    for (const line of String(md || "").replace(/\r\n/g, "\n").split("\n")) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      const h = !fence && /^## (.*)$/.exec(line);
      if (h) {
        cur = { id: "", title: h[1].trim(), body: [], author: "user", pane: "", createdAt: 0, updatedAt: 0 };
        out.push(cur);
        continue;
      }
      if (!cur) continue; // file header / preface
      const meta = !cur.id && !cur.body.length && META_RE.exec(line);
      if (meta) {
        for (const kv of meta[1].split(/\s+/)) {
          const i = kv.indexOf("=");
          if (i < 0) continue;
          const k = kv.slice(0, i);
          const v = decodeURIComponent(kv.slice(i + 1));
          if (k === "id") cur.id = v;
          else if (k === "author") cur.author = v || "user";
          else if (k === "pane") cur.pane = v;
          else if (k === "created") cur.createdAt = Date.parse(v) || 0;
          else if (k === "updated") cur.updatedAt = Date.parse(v) || 0;
        }
        continue;
      }
      cur.body.push(line);
    }
    const now = Date.now();
    return out.map((e) => ({
      ...e,
      id: e.id || (e.title.toLowerCase() === "guide" ? "guide" : makeId()),
      body: e.body.join("\n").replace(/^\n+|\s+$/g, ""),
      createdAt: e.createdAt || e.updatedAt || now,
      updatedAt: e.updatedAt || e.createdAt || now
    }));
  }

  function serialize(list) {
    const head = [
      "# Agent Diary",
      "",
      "> Shared notebook for Hermes Agent and you. Hermes is told to read this file before working",
      "> and to follow the **Guide** section. Edit anything; each entry is a `## ` section.",
      ""
    ];
    const enc = (v) => encodeURIComponent(String(v || ""));
    const blocks = list.map((e) => [
      `## ${String(e.title || "Untitled").replace(/\n/g, " ")}`,
      `<!-- diary: id=${enc(e.id)} author=${enc(e.author)} pane=${enc(e.pane)} created=${new Date(e.createdAt || Date.now()).toISOString()} updated=${new Date(e.updatedAt || Date.now()).toISOString()} -->`,
      String(e.body || "").replace(/\s+$/, ""),
      ""
    ].join("\n"));
    return head.join("\n") + "\n" + blocks.join("\n");
  }

  /* ---- persistence (debounced PUT) ---- */
  let saveTimer = null;
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fetch("/api/agent/diary", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: serialize(entries.value) })
      }).catch(() => {});
    }, 300);
  }

  async function reload() {
    try {
      const res = await fetch("/api/agent/diary");
      const data = await res.json();
      filePath.value = data.path || "";
      let list = data.exists ? parse(data.content) : [];
      if (!data.exists) {
        // First run: migrate the localStorage diary from the previous version.
        try {
          const legacy = JSON.parse(window.localStorage.getItem(LEGACY_KEY) || "[]");
          if (Array.isArray(legacy)) list = legacy.map((e) => ({ ...e, body: String(e.body || "") }));
        } catch (_e) { /* ignore */ }
      }
      if (!list.some((e) => e.id === "guide")) {
        const now = Date.now();
        list.unshift({ id: "guide", title: "Guide", body: DEFAULT_GUIDE, author: "user", pane: "", createdAt: now, updatedAt: now });
      }
      entries.value = list;
      if (!data.exists) persist();
    } catch (_e) {
      /* offline: keep whatever is in memory */
    } finally {
      loaded.value = true;
    }
  }
  const ready = reload();

  /* ---- entry operations ---- */
  function insertIndex() {
    return entries.value.length && entries.value[0].id === "guide" ? 1 : 0;
  }

  function add({ title = "", body = "", author = "user", pane = "" } = {}) {
    const now = Date.now();
    const entry = {
      id: makeId(),
      title: String(title || "").slice(0, 200) || new Date(now).toLocaleString(),
      body: String(body || ""),
      author, pane, createdAt: now, updatedAt: now
    };
    entries.value.splice(insertIndex(), 0, entry);
    persist();
    return entry;
  }

  function update(id, patch) {
    const e = entries.value.find((x) => x.id === id);
    if (!e) return null;
    Object.assign(e, patch, { updatedAt: Date.now() });
    persist();
    return e;
  }

  function remove(id) {
    const idx = entries.value.findIndex((x) => x.id === id);
    if (idx >= 0) entries.value.splice(idx, 1);
    persist();
  }

  /** Text handed to the model: the full Guide plus the newest entries (bounded). */
  function digest(limit = 6, maxChars = 2400) {
    const guide = entries.value.find((e) => e.id === "guide");
    let out = guide && guide.body.trim() ? `### Guide\n${guide.body.trim().slice(0, 1500)}\n` : "";
    for (const e of entries.value.filter((x) => x.id !== "guide").slice(0, limit)) {
      const line = `- [${new Date(e.updatedAt).toISOString().slice(0, 16).replace("T", " ")}] ${e.title}: ${e.body.replace(/\s+/g, " ").slice(0, 280)}\n`;
      if (out.length + line.length > maxChars) break;
      out += line;
    }
    return out.trim();
  }

  /** Hermes tools bound to diary.md. */
  function tools(pane) {
    return [
      {
        name: "diary_read",
        description: "Read diary.md — the user's Guide for you plus shared notes from both chats. Read it before starting work. Optional keyword filter.",
        parameters: { type: "object", properties: { query: { type: "string" } } },
        handler: async ({ query } = {}) => {
          await ready;
          const q = String(query || "").toLowerCase();
          const hits = q ? entries.value.filter((e) => e.title.toLowerCase().includes(q) || e.body.toLowerCase().includes(q)) : entries.value;
          return hits.length ? serialize(hits.slice(0, 40)) : "No matching diary entries.";
        }
      },
      {
        name: "diary_write",
        description: "Append a short note (decision, progress, something to remember) to diary.md. The user can read and edit it.",
        parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["body"] },
        handler: async ({ title, body }) => {
          await ready;
          const e = add({ title, body, author: "ai", pane });
          return `Saved "${e.title}" to diary.md.`;
        }
      }
    ];
  }

  exports.entries = entries;
  exports.filePath = filePath;
  exports.loaded = loaded;
  exports.ready = ready;
  exports.reload = reload;
  exports.add = add;
  exports.update = update;
  exports.remove = remove;
  exports.digest = digest;
  exports.tools = tools;
  exports.parse = parse;
  exports.serialize = serialize;
});
