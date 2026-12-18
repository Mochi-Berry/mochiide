# Multi-agent session (Kelola Pengguna Agent)

Data helpers live in `ide/public/src/services/mochiSession.js`; `node ide/public/src/services/mochiSession.js` runs its self-check. The UI (agent member list, joystick window) is not wired yet.

## Session state

```json
{
  "sessionId": "sesi-01",
  "title": "Mochi Agent Session",
  "turnMode": "one_by_one",
  "allowCrossAgentNaming": true,
  "allowSubagentHandoff": true,
  "members": [
    {
      "id": "agent-lead",
      "displayName": "Lead",
      "role": "team_lead",
      "model": "deepseek/chat",
      "providerRef": "default_router",
      "addedBy": "user",
      "subagents": ["Sub A"],
      "proactive": false,
      "nonstop": false,
      "channels": { "dashboard": false, "telegramDm": null, "whatsappDm": null }
    }
  ],
  "events": [
    { "type": "join", "text": "Lead telah dimasukkan oleh Kamu", "ts": 0 },
    { "type": "subagent_attach", "text": "Lead membawa subagent: Sub A", "ts": 0 },
    { "type": "leave", "text": "Sub A telah keluar sesi karena: tugas selesai", "ts": 0 }
  ],
  "dmHistory": { "agent-lead": [{ "role": "user", "text": "rahasia", "ts": 0 }] },
  "groupDirective": { "agent-lead": "jawab ringkas, jangan sebut DM" }
}
```

`dmHistory` is private to the DM; only `groupDirective` (a distilled stance) may travel into the group context.

## Model fallback (A-E)

```json
{
  "ok": false,
  "reason": "model_not_found",
  "requested": "GLM",
  "promptStyle": "multiple_choice_with_free_text",
  "message": "Yah kak, maaf, di router/provider kakak belum ada model bernama \"GLM\". Mau pakai gantinya apa?",
  "options": [
    { "key": "A", "label": "DeepSeek", "modelId": "deepseek/chat", "providerRef": "default_router" },
    { "key": "B", "label": "Qwen", "modelId": "qwen/chat", "providerRef": "default_router" },
    { "key": "D", "label": "Batalkan saja", "action": "cancel" },
    { "key": "E", "label": "Jawaban teks bebas", "action": "custom_input" }
  ]
}
```

## Sticky note (injected into the context)

```text
[STICKY NOTE - MOCHI AGENT]
Pinned Rules:
- jawab ringkas

DM Context Summary:
suka jawaban langsung

Group Session Context:
topik: refactor terminal

Diary Highlights (diary.md):
- 2026-12-17: fixed ASCII spacing
```

```js
session.systemPrompt = mochiSession.injectStickyNote(session.systemPrompt, note);
```

## Joystick window (skeleton)

`joystickConfig(agent)` → `{ icon: "🎮", windowMode: "floating_center", draggable: true, thinkLevel: "auto", availableThinkLevels: ["off","low","medium","high","auto"], gatewayRequired: false, documents: { diaryMd: "diary.md", extraInstructionsMd: "instructions.md", systemPrompt: "" } }`

```html
<div class="agent-joystick" data-agent="agent-lead">
  <header class="js-head">
    <span class="js-title">🎮 Agent Lead</span>
    <nav class="js-tabs">
      <button class="js-tab is-active" data-tab="chat">Chat</button>
      <button class="js-tab" data-tab="think">Think</button>
      <button class="js-tab" data-tab="diary">Diary</button>
    </nav>
  </header>
  <section class="js-body">
    <div class="js-pane" data-pane="chat">
      <ol class="js-history"></ol>
      <textarea class="js-input" placeholder="DM ke agent ini…"></textarea>
      <button class="js-send">Kirim</button>
    </div>
    <div class="js-pane" data-pane="think" hidden>
      <select class="js-think">
        <option value="off">Off</option>
        <option value="low">Low</option>
        <option value="medium">Medium</option>
        <option value="high">High</option>
        <option value="auto" selected>Auto</option>
      </select>
    </div>
    <div class="js-pane" data-pane="diary" hidden>
      <pre class="js-diary"></pre>
      <button class="js-diary-open">Buka diary.md</button>
      <button class="js-diary-extra">Ekstra Instruksi…</button>
      <button class="js-diary-prompt">System Prompt…</button>
    </div>
  </section>
</div>
```
