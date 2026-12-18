/*
 * mochiSession — multi-agent session state for "Kelola Pengguna Agent".
 *
 * Pure data + helpers (no DOM): membership events for the chat bubbles, the
 * one-by-one speaker queue, the "model not found" A-E fallback, per-agent
 * sticky notes that are injected into the context, and the DM / group split
 * used by the joystick window (dm_history stays private, group_directive is
 * what the agent may carry into the group).
 *
 * Loads in the IDE (window.__MBB) and in Node (module.exports; `node mochiSession.js`
 * runs the self-check at the bottom).
 */
(function (root) {
  "use strict";

  const THINK_LEVELS = ["off", "low", "medium", "high", "xhigh", "auto"];

  function makeId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  function createSession({ id, title, turnMode = "one_by_one" } = {}) {
    return {
      sessionId: id || makeId("sesi"),
      title: title || "Mochi Agent Session",
      turnMode,
      allowCrossAgentNaming: true,
      allowSubagentHandoff: true,
      turnCursor: 0,
      members: [],
      events: [],
      dmHistory: {}, // agentId -> [{ role, text, ts }]  (private, never sent to the group)
      groupDirective: {} // agentId -> stance/directive distilled from a DM
    };
  }

  function event(session, type, text) {
    const e = { type, text, ts: Date.now() };
    session.events.push(e);
    return e;
  }

  function speakerName(session, id) {
    if (!id || id === "user" || id === "kamu") return "Kamu";
    const m = session.members.find((x) => x.id === id);
    return m ? m.displayName : id;
  }

  function normalizeMember(input) {
    const m = input || {};
    return {
      id: m.id || makeId("agent"),
      displayName: m.displayName || m.id || "Agent",
      role: m.role || "worker",
      model: m.model || "",
      providerRef: m.providerRef || "default_router",
      addedBy: m.addedBy || "user",
      subagents: Array.isArray(m.subagents) ? [...m.subagents] : [],
      proactive: Boolean(m.proactive),
      nonstop: Boolean(m.nonstop),
      channels: { dashboard: false, telegramDm: null, whatsappDm: null, ...(m.channels || {}) }
    };
  }

  function addMember(session, member, { by = "user" } = {}) {
    const m = normalizeMember(member);
    const existing = session.members.find((x) => x.id === m.id);
    if (existing) return { member: existing, event: null };
    m.addedBy = by;
    session.members.push(m);
    const ev = event(session, "join", `${m.displayName} telah dimasukkan oleh ${speakerName(session, by)}`);
    return { member: m, event: ev };
  }

  function attachSubagents(session, memberId, names, { by = null } = {}) {
    const m = session.members.find((x) => x.id === memberId);
    if (!m) return null;
    const added = (names || []).filter((n) => n && !m.subagents.includes(n));
    if (!added.length) return null;
    m.subagents.push(...added);
    const who = by && by !== memberId ? ` (oleh ${speakerName(session, by)})` : "";
    return event(session, "subagent_attach", `${m.displayName} membawa subagent: ${added.join(", ")}${who}`);
  }

  function leaveMember(session, memberId, { reason = "", by = "self" } = {}) {
    const i = session.members.findIndex((x) => x.id === memberId);
    if (i < 0) return null;
    const m = session.members.splice(i, 1)[0];
    const cause = reason ? ` karena: ${reason}` : by !== "self" ? ` (dikeluarkan oleh ${speakerName(session, by)})` : "";
    return event(session, "leave", `${m.displayName} telah keluar sesi${cause}`);
  }

  function renameMember(session, memberId, name, { by = "user" } = {}) {
    const m = session.members.find((x) => x.id === memberId);
    if (!m || !name || m.displayName === name) return null;
    const old = m.displayName;
    m.displayName = name;
    return event(session, "rename", `${speakerName(session, by)} menamai ulang ${old} menjadi "${name}"`);
  }

  /** One-by-one turn order: round-robin over the members still in the session. */
  function nextSpeaker(session) {
    const n = session.members.length;
    if (!n) return null;
    const m = session.members[session.turnCursor % n];
    session.turnCursor = (session.turnCursor + 1) % n;
    return m;
  }

  /**
   * Ask for a model: exact id or display label (case-insensitive). When the
   * router/provider does not have it, answer politely with A/B/C alternatives,
   * D = cancel and E = free text instead of failing silently.
   */
  function resolveModelRequest(requested, catalog) {
    const list = Array.isArray(catalog) ? catalog.filter(Boolean) : [];
    const want = String(requested || "").trim().toLowerCase();
    const hit = list.find(
      (m) => String(m.id || "").toLowerCase() === want || String(m.label || "").toLowerCase() === want
    );
    if (hit) return { ok: true, model: hit };
    const options = list.slice(0, 3).map((m, i) => ({
      key: "ABC"[i],
      label: m.label || m.id,
      modelId: m.id,
      providerRef: m.providerRef || "default_router"
    }));
    options.push({ key: "D", label: "Batalkan saja", action: "cancel" });
    options.push({ key: "E", label: "Jawaban teks bebas", action: "custom_input" });
    return {
      ok: false,
      reason: "model_not_found",
      requested: String(requested || ""),
      promptStyle: "multiple_choice_with_free_text",
      message: `Yah kak, maaf, di router/provider kakak belum ada model bernama "${requested}". Mau pakai gantinya apa?`,
      options
    };
  }

  /** Map the user's A-E answer back to a member model (or null for cancel). */
  function applyFallbackChoice(payload, choice, customModel = "") {
    const key = String(choice || "").trim().toUpperCase();
    if (!payload || payload.ok) return payload && payload.model ? payload.model : null;
    if (key === "E") return String(customModel || "").trim() || null;
    const opt = (payload.options || []).find((o) => o.key === key);
    if (!opt || opt.action === "cancel") return null;
    return { id: opt.modelId, label: opt.label, providerRef: opt.providerRef };
  }

  /* ---- sticky note: what an agent always remembers, kept short ---- */
  function createStickyNote(agentId, init = {}) {
    return {
      agentId,
      pinnedRules: [],
      dmSummary: "",
      groupContext: "",
      diaryHighlights: "",
      lastSyncedAt: null,
      ...init
    };
  }

  function updateStickyNote(note, patch) {
    const next = { ...note, ...patch, lastSyncedAt: new Date().toISOString() };
    if (patch.pinnedRules) next.pinnedRules = [...patch.pinnedRules];
    return next;
  }

  function renderStickyNote(note) {
    if (!note) return "";
    const lines = ["[STICKY NOTE - MOCHI AGENT]"];
    const section = (title, body) => {
      if (!body || (Array.isArray(body) && !body.length)) return;
      lines.push(`${title}:`);
      if (Array.isArray(body)) body.forEach((b) => lines.push(`- ${b}`));
      else lines.push(String(body));
      lines.push("");
    };
    section("Pinned Rules", note.pinnedRules);
    section("DM Context Summary", note.dmSummary);
    section("Group Session Context", note.groupContext);
    section("Diary Highlights (diary.md)", note.diaryHighlights);
    return lines.join("\n").trim();
  }

  function injectStickyNote(systemPrompt, note) {
    const block = renderStickyNote(note);
    return block ? `${systemPrompt ? systemPrompt + "\n\n" : ""}${block}` : systemPrompt || "";
  }

  /* ---- DM vs group: private history stays private, only the directive travels ---- */
  function recordDm(session, agentId, message) {
    const list = session.dmHistory[agentId] || (session.dmHistory[agentId] = []);
    list.push({ ...message, ts: message.ts || Date.now() });
    return list;
  }

  function promoteDirective(session, agentId, directive) {
    session.groupDirective[agentId] = directive;
    return directive;
  }

  /** Config behind the 🎮 window of one agent (chat / think level / diary tabs). */
  function joystickConfig(agent, overrides = {}) {
    return {
      agentId: (agent && agent.id) || overrides.agentId || "agent",
      displayName: (agent && agent.displayName) || overrides.displayName || "Agent",
      icon: "🎮",
      windowMode: "floating_center",
      draggable: true,
      thinkLevel: THINK_LEVELS.includes(overrides.thinkLevel) ? overrides.thinkLevel : "auto",
      availableThinkLevels: THINK_LEVELS,
      gatewayRequired: false,
      documents: {
        diaryMd: "diary.md",
        extraInstructionsMd: "instructions.md",
        systemPrompt: overrides.systemPrompt || ""
      }
    };
  }

  const api = {
    THINK_LEVELS,
    createSession,
    addMember,
    attachSubagents,
    leaveMember,
    renameMember,
    nextSpeaker,
    resolveModelRequest,
    applyFallbackChoice,
    createStickyNote,
    updateStickyNote,
    renderStickyNote,
    injectStickyNote,
    recordDm,
    promoteDirective,
    joystickConfig
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.__MBB && typeof root.__MBB.define === "function") {
    root.__MBB.define("services/mochiSession", (_require, exports) => Object.assign(exports, api));
  }

  const isMain = typeof process !== "undefined" && process.argv && /mochiSession\.js$/.test(process.argv[1] || "");
  if (isMain) {
    const assert = (cond, msg) => { if (!cond) throw new Error(msg || "assert failed"); };
    const eq = (a, b) => assert(JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
    const assertMatch = (text, re) => assert(re.test(text), `${JSON.stringify(text)} !~ ${re}`);
    const s = createSession({ id: "sesi-01" });
    addMember(s, { id: "a", displayName: "Agent A", role: "team_lead" });
    addMember(s, { id: "b", displayName: "Agent B" }, { by: "a" });
    attachSubagents(s, "b", ["B0", "B1"]);
    leaveMember(s, "b", { reason: "tugas selesai" });
    eq(s.members.length, 1);
    eq(s.events.map((e) => e.type), ["join", "join", "subagent_attach", "leave"]);
    assertMatch(s.events[3].text, /karena: tugas selesai$/);
    eq(nextSpeaker(s).id, "a");
    const miss = resolveModelRequest("GLM", [{ id: "deepseek/chat", label: "DeepSeek" }]);
    eq(miss.ok, false);
    eq(miss.options.map((o) => o.key), ["A", "D", "E"]);
    eq(applyFallbackChoice(miss, "A").id, "deepseek/chat");
    eq(applyFallbackChoice(miss, "D"), null);
    eq(applyFallbackChoice(miss, "E", "glm-4"), "glm-4");
    const note = createStickyNote("a", { pinnedRules: ["ringkas"], dmSummary: "suka jawaban langsung" });
    assertMatch(renderStickyNote(note), /^\[STICKY NOTE - MOCHI AGENT\]\nPinned Rules:\n- ringkas/);
    assertMatch(injectStickyNote("SYS", note), /^SYS\n\n\[STICKY NOTE/);
    console.log("mochiSession self-check: ok");
  }
})(typeof window !== "undefined" ? window : globalThis);
