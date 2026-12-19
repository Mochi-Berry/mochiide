window.__MBB.define("components/workbench/RightPanel", (require, _exports, module) => {
  const { defineComponent, ref, computed, watch, nextTick, onMounted, onBeforeUnmount } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const mochiAgent = require("services/mochiAgent");
  /* text the IDE writes into the chat (not model output) in the UI language; fallback English */
  const i18nT = (key, params, fallback) => {
    const I = window.__MBB_I18N;
    return I ? I.t(key, params, fallback) : String(fallback).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] !== undefined ? params[k] : m));
  };

  const hp = require("services/mochiProviders");
  const AgentModelMenu = require("components/workbench/AgentModelMenu");
  const MochiSetup = require("components/workbench/MochiSetup");
  const ThinkMenu = require("components/workbench/ThinkMenu");
  const PermMenu = require("components/workbench/PermMenu");
  const AgentJoystick = require("components/workbench/AgentJoystick");
  const AgentMembersModal = require("components/workbench/AgentMembersModal");
  const ThemeSelect = require("components/common/ThemeSelect");
  const ms = require("services/mochiSession");
  const diary = require("services/agentDiary");
  const REASONING_OPTIONS = [
    { value: "default", label: "Default" },
    { value: "off", label: "Off" },
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" }
  ];

  function clip(text, max = 12000) {
    const t = String(text == null ? "" : text);
    return t.length > max ? t.slice(0, max) + `\n…[truncated ${t.length - max} chars]` : t;
  }

  /** IDE tools exposed to Mochi (names/params follow Mochi' own tool names). */
  /**
   * ctx.gateCommand(command) -> Promise<{ ok, reason }>: the sandbox decides (and may ask the user)
   * ctx.gateWrite(path)      -> Promise<{ ok, reason }>
   * ctx.askUser({ question, choices, multi }) -> Promise<string>: an answer box inside the chat bubble
   */
  function buildIdeTools(ctx = {}) {
    const gateCommand = ctx.gateCommand || (async () => ({ ok: true }));
    const gateWrite = ctx.gateWrite || (async () => ({ ok: true }));
    async function findKeyByPath(path) {
      const ws = await apiClient.getWorkspace();
      const clean = String(path || "").replace(/\\/g, "/").replace(/^\/+/, "");
      const entry = Object.entries((ws && ws.files) || {}).find(([, file]) => file && file.path === clean);
      return entry ? entry[0] : null;
    }
    return [
      {
        name: "terminal",
        description: "Run a shell command (cmd.exe) in the workspace root and return its output.",
        parameters: { type: "object", properties: { command: { type: "string", description: "Command line to run" } }, required: ["command"] },
        handler: async ({ command }) => {
          const gate = await gateCommand(String(command || ""));
          if (!gate.ok) return `Error: command not run — ${gate.reason || "denied by the user"}`;
          const res = await apiClient.execTerminalCommand({ command: String(command || ""), shellMode: "cmd" });
          return clip(`exit_code: ${res && res.exitCode}\n${(res && (res.output || res.stderr || res.error)) || ""}`);
        }
      },
      {
        name: "read_file",
        description: "Read a text file from the workspace (path relative to the workspace root).",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        handler: async ({ path }) => {
          const res = await apiClient.readDiskWorkspaceFile(String(path || ""));
          return clip(res && typeof res.content === "string" ? res.content : JSON.stringify(res));
        }
      },
      {
        name: "write_file",
        description: "Create or overwrite a text file in the workspace with the given content.",
        parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
        handler: async ({ path, content }) => {
          const gate = await gateWrite(String(path || ""));
          if (!gate.ok) return `Error: file not written — ${gate.reason || "denied by the user"}`;
          let key = await findKeyByPath(path);
          if (!key) {
            const created = await apiClient.createWorkspaceFile(String(path || ""));
            key = created && created.key;
          }
          if (!key) return `Error: could not create ${path}`;
          await apiClient.saveFileContent(key, String(content == null ? "" : content));
          window.dispatchEvent(new CustomEvent("mbbide:workspace-reload"));
          return `Wrote ${String(content == null ? "" : content).length} chars to ${path}`;
        }
      },
      {
        name: "search_files",
        description: "Search workspace files by name or content keyword.",
        parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        handler: async ({ query }) => {
          const res = await apiClient.searchDiskFiles(String(query || ""), "all", 60);
          const files = (res && (res.files || res.results)) || [];
          return clip(files.map((x) => x.path || x.name || JSON.stringify(x)).join("\n") || "No matches.");
        }
      },
      ...(ctx.askUser ? [{
        // Mochi Agent's clarify tool (also Claude Code's AskUserQuestion / opencode's question):
        // the question shows in the chat with its choices and a free-text answer box
        name: "clarify",
        description: "Ask the user a clarifying question when the request is ambiguous or a decision is theirs. Give 2-4 short choices when they exist; the user can also type their own answer. Returns the user's answer.",
        parameters: {
          type: "object",
          properties: {
            question: { type: "string", description: "The question, one or two sentences" },
            choices: { type: "array", items: { type: "string" }, description: "Optional suggested answers (2-4)" },
            multi: { type: "boolean", description: "Allow picking several choices" }
          },
          required: ["question"]
        },
        handler: async ({ question, choices, multi }) => {
          const answer = await ctx.askUser({
            question: String(question || ""),
            choices: Array.isArray(choices) ? choices.map(String).filter(Boolean).slice(0, 6) : [],
            multi: Boolean(multi)
          });
          return answer ? `User answered: ${answer}` : "The user did not answer.";
        }
      }] : [])
    ];
  }

  /* sandbox levels for the agent's shell commands and file writes */
  const SANDBOX_KEY = "mbbide_agent_sandbox_v1";
  const SANDBOX_LEVELS = [
    { id: "strict", icon: "🔒", label: "Ask before every command", desc: "Every shell command and file write waits for your OK." },
    { id: "ask", icon: "🛡", label: "Ask for risky commands", desc: "Dangerous commands (rm -rf, format, force push…) and sensitive files need your OK." },
    { id: "full", icon: "⚡", label: "Full access", desc: "Run everything except hard-blocked commands without asking." }
  ];
  function loadSandbox() {
    try {
      const v = JSON.parse(window.localStorage.getItem(SANDBOX_KEY) || "{}");
      return { level: SANDBOX_LEVELS.some((l) => l.id === v.level) ? v.level : "ask", readOnly: Boolean(v.readOnly) };
    } catch (_e) {
      return { level: "ask", readOnly: false };
    }
  }

  /* Mochi-style slash commands (typed at the start of the composer) */
  const SLASH_COMMANDS = [
    { cmd: "/help", desc: "Show the commands" },
    { cmd: "/new", desc: "Start a new chat" },
    { cmd: "/clear", desc: "Clear this conversation" },
    { cmd: "/retry", desc: "Send the last message again" },
    { cmd: "/undo", desc: "Remove the last exchange" },
    { cmd: "/stop", desc: "Stop the running answer" },
    { cmd: "/model", desc: "Pick the model" },
    { cmd: "/provider", desc: "Set up providers & gateway" },
    { cmd: "/agent", arg: "host|mochi|assistant", desc: "Switch the agent" },
    { cmd: "/think", arg: "default|off|low|medium|high|xhigh", desc: "Set the reasoning effort" },
    { cmd: "/sandbox", arg: "strict|ask|full", desc: "Set the sandbox level" },
    { cmd: "/tools", desc: "List the agent's tools" },
    { cmd: "/todo", desc: "Show the task list" },
    { cmd: "/title", arg: "name", desc: "Rename this chat" },
    { cmd: "/history", desc: "Open the chat history" },
    { cmd: "/diary", desc: "Open the agent diary" },
    { cmd: "/scm", desc: "Show the Git working tree" },
    { cmd: "/settings", desc: "Open the agent settings" }
  ];

  const CHAT_STORAGE_KEY = "mbbide_agent_chats_v1";
  const WIDTH_STORAGE_KEY = "mbbide_right_panel_width_v1";

  function makeId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  /* Chat bubbles are skipped by the DOM translator (they are the model's voice), so fixed chat
     lines are localized when created, and the system prompt pins the reply language. */
  function trText(text) {
    try {
      const i18n = window.__MBB_I18N;
      const out = i18n && typeof i18n.translateText === "function" ? i18n.translateText(text) : null;
      return out || text;
    } catch {
      return text;
    }
  }

  function languageRule() {
    let lang = null;
    try {
      lang = window.__MBB_I18N ? window.__MBB_I18N.current() : null;
    } catch {
      lang = null;
    }
    if (!lang || !lang.id || lang.id === "en") {
      return "## Language\nReply in the same language the user writes in. Keep code, commands, file paths and identifiers unchanged.";
    }
    const name = lang.nativeName || lang.name || lang.id;
    return `## Language\nAlways reply in ${name}${lang.name && lang.name !== name ? ` (${lang.name})` : ""}, even if the user writes in another language. Keep code, commands, file paths and identifiers unchanged.`;
  }

  function createSession(title) {
    return {
      id: makeId("chat"),
      title: title || "New Mochi Agent Chat",
      updatedAt: Date.now(),
      messages: [
        {
          id: makeId("msg"),
          role: "assistant",
          text: trText("Mochi Agent ready. Type a shell command (e.g. `dir`, `git status`, `mbjs --version`) or open Side Chat on the right for a quick talk."),
          ts: Date.now()
        }
      ],
      sideMessages: [],
      members: [],
      events: [],
      turnMode: "one_by_one",
      teamReplies: false
    };
  }

  function loadSessions() {
    try {
      const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((s) => ({
            id: s.id || makeId("chat"),
            title: s.title || "Mochi Agent Chat",
            updatedAt: Number(s.updatedAt) || Date.now(),
            messages: Array.isArray(s.messages) ? s.messages : [],
            sideMessages: Array.isArray(s.sideMessages) ? s.sideMessages : [],
            members: Array.isArray(s.members) ? s.members : [],
            events: Array.isArray(s.events) ? s.events : [],
            turnMode: s.turnMode === "all_at_once" ? "all_at_once" : "one_by_one",
            teamReplies: Boolean(s.teamReplies)
          }));
        }
      }
    } catch (_e) {
      // Ignore corrupt localStorage entries
    }
    return [createSession("Mochi Agent Session")];
  }

  function formatRelTime(ts) {
    const diff = Math.max(0, Math.floor((Date.now() - (Number(ts) || Date.now())) / 1000));
    if (diff < 60) return "now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  module.exports = defineComponent({
    name: "RightPanel",
    components: { AgentModelMenu, MochiSetup, ThinkMenu, PermMenu, AgentJoystick, AgentMembersModal, ThemeSelect },
    props: {
      runOutput: { type: String, default: "" },
      isRunning: { type: Boolean, default: false }
    },
    emits: [
      "close",
      "toggle-primary-sidebar",
      "toggle-panel",
      "open-scm",
      "open-diff",
      "open-run-output"
    ],
    setup(props, { emit }) {
      const sessions = ref(loadSessions());
      const activeSessionId = ref(sessions.value[0].id);
      const activeView = ref("agent"); // 'agent' | 'problems' | 'output' | 'scm'
      const historyOpen = ref(false);
      const historySearch = ref("");
      const historySearchFocusRef = ref(null);
      const sideQuestionOpen = ref(false);
      const moreMenuOpen = ref(false);
      const moreMenuRef = ref(null);

      const composerText = ref("");
      const composerMode = ref(window.localStorage.getItem("mbbide_agent_mode_v1") || "host"); // 'host' | 'assistant' | 'mochi'
      const isSending = ref(false);
      const mochiProviders = ref(hp.loadProviders());
      const mochiSettings = ref(hp.loadSettings());
      const mochiSetupOpen = ref(false);
      const mochiAgents = new Map(); // `${sessionId}:${pane}` -> { agent, sig }
      const mochiAborts = new Map(); // `${sessionId}:${pane}` -> AbortController (a run per pane/session)
      const diaryOpen = ref(false);
      const diaryEntries = diary.entries;
      const diaryPath = diary.filePath;
      function reloadDiary() {
        diary.reload();
      }

      /* ---- @ mentions and + file attachments ---- */
      const composerInputRef = ref(null);
      const attachments = ref([]);
      const mentionOpen = ref(false);
      const mentionMode = ref("mention"); // 'mention' | 'attach'
      const mentionQuery = ref("");
      const mentionIndex = ref(0);
      const mentionStart = ref(-1);
      const workspaceFiles = ref([]);

      const MEDIA_EXTENSIONS = new Set([
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg",
        "mp3", "wav", "ogg", "flac", "aac", "m4a",
        "mp4", "webm", "mov", "mkv"
      ]);

      function fileExt(filePath) {
        const base = String(filePath || "").split("/").pop() || "";
        return base.includes(".") ? base.split(".").pop().toLowerCase() : "";
      }
      function isMediaPath(filePath) {
        return MEDIA_EXTENSIONS.has(fileExt(filePath));
      }
      function baseName(filePath) {
        return String(filePath || "").split("/").pop() || String(filePath || "");
      }

      async function loadWorkspaceFiles() {
        try {
          const ws = await apiClient.getWorkspace();
          const files = Object.values((ws && ws.files) || {})
            .map((f) => ({
              type: "file",
              path: String((f && f.path) || ""),
              isMedia: isMediaPath(f && f.path)
            }))
            .filter((f) => f.path);
          const folders = (((ws && ws.folders) || []))
            .map((p) => ({ type: "folder", path: String(p || ""), isMedia: false }))
            .filter((f) => f.path);
          workspaceFiles.value = [...folders, ...files];
        } catch (_e) {
          /* keep the previous list when offline */
        }
      }

      const mentionResults = computed(() => {
        const q = mentionQuery.value.trim().toLowerCase();
        let list = workspaceFiles.value;
        if (mentionMode.value === "attach") list = list.filter((f) => f.type === "file");
        if (q) {
          list = list.filter((f) => f.type === "folder" || f.path.toLowerCase().includes(q));
        }
        const items = list.slice(0, 50).map((f) => ({ ...f, id: f.type + ":" + f.path }));
        if (mentionMode.value === "mention") {
          const typed = mentionQuery.value.trim();
          const isUrl = /^(https?:\/\/|www\.)\S+$/i.test(typed);
          const looksPath = !isUrl && /^(~|\/|[A-Za-z]:[\\/]|\.{1,2}[\\/])|[\\/]/.test(typed);
          const head = [];
          if (isUrl) head.push({ id: "url", type: "url", path: /^www\./i.test(typed) ? "https://" + typed : typed, label: trText("Pin this URL") + ": " + typed });
          else head.push({ id: "url", type: "url", path: "", label: trText("Pin a URL… (type https://…)") });
          if (looksPath && !items.some((f) => f.path === typed.replace(/\/+$/, ""))) {
            head.push({ id: "path", type: "path", path: typed, label: trText("Pin this path") + ": " + typed });
          }
          // the folder being browsed (query ends with "/") can be pinned itself
          if (/\/$/.test(typed) && workspaceFiles.value.some((f) => f.type === "folder" && f.path === typed.replace(/\/+$/, ""))) {
            head.push({ id: "this-folder", type: "pin-folder", path: typed.replace(/\/+$/, ""), label: trText("Pin this folder") + ": " + typed });
          }
          items.unshift(...head);
        }
        return items;
      });

      watch(mentionQuery, () => {
        mentionIndex.value = 0;
      });

      function currentMentionQuery() {
        const el = composerInputRef.value;
        const text = el ? String(el.value || "") : composerText.value;
        const caret = el && typeof el.selectionStart === "number" ? el.selectionStart : text.length;
        const before = text.slice(0, caret);
        const m = /(^|\s)@([^\s]*)$/.exec(before);
        if (!m) return null;
        return { query: m[2], start: caret - m[2].length - 1 };
      }

      function onComposerInput() {
        const found = currentMentionQuery();
        if (found) {
          if (!mentionOpen.value || mentionMode.value !== "mention") loadWorkspaceFiles();
          mentionOpen.value = true;
          mentionMode.value = "mention";
          mentionQuery.value = found.query;
          mentionStart.value = found.start;
          return;
        }
        if (mentionMode.value === "mention") mentionOpen.value = false;
      }

      function replaceMentionToken(replacement) {
        const el = composerInputRef.value;
        const current = el ? String(el.value || "") : composerText.value;
        const caret = el && typeof el.selectionStart === "number" ? el.selectionStart : current.length;
        const start = mentionStart.value >= 0 ? mentionStart.value : Math.max(0, caret - (mentionQuery.value.length + 1));
        let before = current.slice(0, start);
        const after = current.slice(caret);
        if (before && !/\s$/.test(before)) before += " ";
        const insert = replacement + " ";
        composerText.value = before + insert + after;
        mentionOpen.value = false;
        mentionStart.value = -1;
        mentionQuery.value = "";
        nextTick(() => {
          if (!el) return;
          el.focus();
          const pos = before.length + insert.length;
          el.setSelectionRange(pos, pos);
        });
      }

      function addAttachment(file) {
        if (!file || file.type !== "file" || !file.path) return;
        if (attachments.value.some((a) => a.path === file.path)) return;
        attachments.value.push({
          path: file.path,
          name: baseName(file.path),
          isMedia: file.isMedia
        });
      }

      function removeAttachment(path) {
        attachments.value = attachments.value.filter((a) => a.path !== path);
      }

      function chooseMention(item) {
        if (!item) return;
        if (item.type === "url") {
          const url = String(item.path || "").trim();
          if (!/^https?:\/\//i.test(url)) {
            // no URL typed yet: put "https://" after the @ so the user types it in place
            replaceMentionToken("@https://");
            nextTick(() => {
              const el = composerInputRef.value;
              if (!el) return;
              const pos = el.value.trimEnd().length;
              composerText.value = el.value.trimEnd();
              nextTick(() => { el.setSelectionRange(pos, pos); onComposerInput(); });
            });
            return;
          }
          replaceMentionToken("@" + url);
          return;
        }
        if (item.type === "path" || item.type === "pin-folder") {
          const p = String(item.path || "").trim();
          replaceMentionToken(/[\s"]/.test(p) ? '@"' + p + '"' : "@" + p + (item.type === "pin-folder" ? "/" : ""));
          return;
        }
        if (item.type === "folder") {
          if (item.browse) {
            mentionQuery.value = String(item.path || "").replace(/\/+$/, "") + "/";
            mentionIndex.value = 0;
            return;
          }
          const p = String(item.path || "").replace(/\/+$/, "") + "/";
          replaceMentionToken(/[\s"]/.test(p) ? '@"' + p + '"' : "@" + p);
          return;
        }
        if (mentionMode.value === "attach") {
          addAttachment(item);
          mentionOpen.value = false;
          return;
        }
        replaceMentionToken(/[\s"]/.test(item.path) ? '@"' + item.path + '"' : "@" + item.path);
      }

      function openMentionPicker() {
        loadWorkspaceFiles();
        mentionMode.value = "mention";
        mentionIndex.value = 0;
        const el = composerInputRef.value;
        const current = el ? String(el.value || "") : composerText.value;
        const caret = el && typeof el.selectionStart === "number" ? el.selectionStart : current.length;
        const before = current.slice(0, caret);
        const existing = /(^|\s)@([^\s]*)$/.exec(before);
        if (existing) {
          mentionStart.value = caret - existing[2].length - 1;
          mentionQuery.value = existing[2];
        } else {
          const needsSpace = before && !/\s$/.test(before);
          const insert = (needsSpace ? " " : "") + "@";
          const after = current.slice(caret);
          composerText.value = before + insert + after;
          mentionStart.value = before.length + insert.length - 1;
          mentionQuery.value = "";
          nextTick(() => {
            if (!el) return;
            el.focus();
            const pos = before.length + insert.length;
            el.setSelectionRange(pos, pos);
          });
        }
        mentionOpen.value = true;
        nextTick(() => composerInputRef.value && composerInputRef.value.focus());
      }

      function openAttachmentPicker() {
        loadWorkspaceFiles();
        mentionMode.value = "attach";
        mentionQuery.value = "";
        mentionStart.value = -1;
        mentionIndex.value = 0;
        mentionOpen.value = true;
        nextTick(() => {
          const input = document.querySelector(".ag-mention-search");
          if (input) input.focus();
        });
      }

      function onMentionKeydown(e) {
        if (!mentionOpen.value) return;
        const items = mentionResults.value;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (items.length) mentionIndex.value = (mentionIndex.value + 1) % items.length;
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (items.length) mentionIndex.value = (mentionIndex.value - 1 + items.length) % items.length;
        } else if (e.key === "Enter") {
          e.preventDefault();
          chooseMention(items[mentionIndex.value]);
        } else if (e.key === "Escape") {
          e.preventDefault();
          mentionOpen.value = false;
        }
      }

      function stripMentionPunctuation(token) {
        return String(token || "").replace(/[),.;:!?]+$/g, "");
      }

      function collectMentions(text) {
        const tokens = [];
        const re = /(^|\s)@(?:"([^"]+)"|([^\s]+))/g;
        let m;
        while ((m = re.exec(String(text || "")))) {
          const token = stripMentionPunctuation(m[2] != null ? m[2] : m[3]);
          if (token) tokens.push(token);
        }
        return tokens;
      }

      async function readAttachmentBlock(path) {
        try {
          const res = await apiClient.readDiskWorkspaceFile(path);
          if (!res || res.ok === false) {
            throw new Error((res && res.error) || "could not read file");
          }
          if (res.mediaKind || res.dataUrl) {
            const bits = ["[media]", "path: " + path, "kind: " + (res.mediaKind || "binary")];
            if (res.sizeBytes) bits.push("size: " + res.sizeBytes + " bytes");
            if (res.mime) bits.push("mime: " + res.mime);
            return bits.join(" ");
          }
          const content = String(res.content == null ? "" : res.content);
          return '<file path="' + path + '">\n' + clip(content, 16000) + "\n</file>";
        } catch (err) {
          return "[attachment error] path: " + path + " — " + (err && err.message ? err.message : String(err));
        }
      }

      async function buildOutgoingMessage(text, fileList) {
        const blocks = [];
        const seen = new Set();
        const folders = new Set(
          workspaceFiles.value
            .filter((f) => f.type === "folder")
            .map((f) => String(f.path || "").replace(/\/+$/, ""))
        );
        for (const token of collectMentions(text)) {
          if (/^https?:\/\//i.test(token)) {
            blocks.push("<url>" + token + "</url>");
            continue;
          }
          const bare = token.replace(/\/+$/, "");
          if (seen.has(bare)) continue;
          seen.add(bare);
          // a pinned folder: its file list (the agent reads what it needs with read_file)
          const inside = workspaceFiles.value.filter((f) => f.type === "file" && f.path.startsWith(bare + "/")).map((f) => f.path);
          if (folders.has(bare) || token.endsWith("/") || inside.length) {
            blocks.push('<folder path="' + bare + '">\n' + (inside.slice(0, 200).join("\n") || "(no files known in the workspace; list it with the terminal tool)") + (inside.length > 200 ? "\n… " + (inside.length - 200) + " more" : "") + "\n</folder>");
            continue;
          }
          blocks.push(await readAttachmentBlock(token));
        }
        for (const att of fileList || []) {
          if (!att || !att.path || seen.has(att.path)) continue;
          seen.add(att.path);
          if (att.device) {
            blocks.push(att.inline != null
              ? '<file path="' + att.name + '" source="device">\n' + clip(String(att.inline), 16000) + "\n</file>"
              : "[device file] " + att.name + (att.note ? " — " + att.note : ""));
            continue;
          }
          blocks.push(await readAttachmentBlock(att.path));
        }
        if (!blocks.length) return text;
        return text + "\n\n## Attachments\n" + blocks.join("\n\n");
      }

      // Main pane choice lives in composerMode + mochiSettings.{providerId,model,think};
      // the Side Chat has its own choice in mochiSettings.side.
      const sideChoice = computed(() => mochiSettings.value.side || { mode: "host", providerId: "", model: "", think: "default" });
      const mainThink = computed({
        get: () => mochiSettings.value.think || "default",
        set: (v) => { mochiSettings.value = { ...mochiSettings.value, think: v }; hp.saveSettings(mochiSettings.value); }
      });
      const sideThink = computed({
        get: () => sideChoice.value.think || "default",
        set: (v) => patchSide({ think: v })
      });

      watch(composerMode, (m) => {
        try { window.localStorage.setItem("mbbide_agent_mode_v1", m); } catch (_e) {}
      });

      function patchSide(patch) {
        mochiSettings.value = { ...mochiSettings.value, side: { ...sideChoice.value, ...patch } };
        hp.saveSettings(mochiSettings.value);
      }
      function selectMode(mode) {
        composerMode.value = mode;
      }
      function selectModel({ providerId, model }) {
        mochiSettings.value = { ...mochiSettings.value, providerId, model };
        hp.saveSettings(mochiSettings.value);
        composerMode.value = "mochi";
      }
      function sideSelectMode(mode) {
        patchSide({ mode });
      }
      function sideSelectModel({ providerId, model }) {
        patchSide({ providerId, model, mode: "mochi" });
      }
      function saveMochiSetup({ providers, settings }) {
        mochiProviders.value = providers;
        mochiSettings.value = { ...mochiSettings.value, ...settings };
        hp.saveProviders(providers);
        hp.saveSettings(mochiSettings.value);
        mochiSetupOpen.value = false;
      }

      /* ---- todo_list (Mochi TodoStore) per chat pane, survives model switches ---- */
      const todoStores = new Map(); // `${sessionId}:${pane}` -> mochiAgent.TodoStore
      function todoStoreFor(key) {
        if (!todoStores.has(key)) todoStores.set(key, new mochiAgent.TodoStore());
        return todoStores.get(key);
      }
      /** User ticks a task: merge the new status into the store the agent reads. */
      function toggleTodo(card, item, checked) {
        const status = checked ? "completed" : "pending";
        const store = card.todoKey ? todoStores.get(card.todoKey) : null;
        if (store) {
          card.todos = store.write([{ id: item.id, status }], true);
        } else {
          // After a reload the store is gone: keep the card itself in sync.
          card.todos = card.todos.map((t) => (t.id === item.id ? { ...t, status } : t));
        }
        persistSessions();
      }

      function stopMochi(pane = "main", session = null) {
        const target = session || activeSession.value;
        const ctl = target ? mochiAborts.get(`${target.id}:${pane}`) : null;
        if (ctl) ctl.abort();
        // a question waiting for an answer in that pane is dropped too
        for (const [id, pending] of askResolvers) {
          if (target && pending.key === `${target.id}:${pane}`) answerAsk(pending.msg, "", true);
        }
      }

      /* ---- questions inside the chat bubble (clarify tool + sandbox approvals) ---- */
      const askResolvers = new Map(); // message id -> { resolve, msg, key }
      function askInPane(session, pane, { question, choices = [], multi = false, kind = "clarify", detail = "" }) {
        const list = pane === "main" ? session.messages : (session.sideMessages || (session.sideMessages = []));
        const msg = {
          id: makeId("ask"),
          role: "assistant",
          text: "",
          ask: { kind, question, detail, choices, multi, picked: [], draft: "", answer: null, skipped: false },
          ts: Date.now()
        };
        list.push(msg);
        const live = list[list.length - 1]; // the reactive copy
        persistSessions();
        scrollMessages(pane === "main" ? messagesRef : sideMessagesRef);
        return new Promise((resolve) => askResolvers.set(live.id, { resolve, msg: live, key: `${session.id}:${pane}` }));
      }
      function answerAsk(msg, answer, skipped = false) {
        if (!msg || !msg.ask || msg.ask.answer !== null) return;
        msg.ask.answer = String(answer || "");
        msg.ask.skipped = Boolean(skipped);
        const pending = askResolvers.get(msg.id);
        askResolvers.delete(msg.id);
        persistSessions();
        if (pending) pending.resolve(msg.ask.answer);
      }
      function toggleAskChoice(msg, choice) {
        if (!msg.ask || msg.ask.answer !== null) return;
        if (!msg.ask.multi) { answerAsk(msg, choice); return; }
        const i = msg.ask.picked.indexOf(choice);
        if (i >= 0) msg.ask.picked.splice(i, 1);
        else msg.ask.picked.push(choice);
      }
      function submitAsk(msg) {
        if (!msg.ask || msg.ask.answer !== null) return;
        const parts = [...(msg.ask.multi ? msg.ask.picked : []), String(msg.ask.draft || "").trim()].filter(Boolean);
        if (!parts.length) return;
        answerAsk(msg, parts.join("; "));
      }
      function onAskKeydown(e, msg) {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitAsk(msg); }
      }

      /* ---- sandbox: who decides before the agent runs a command / writes a file ---- */
      const sandbox = ref(loadSandbox());
      const sandboxMenuOpen = ref(false);
      const sessionAllowAll = new Set(); // session ids where the user chose "Allow for this chat"
      function setSandbox(patch) {
        sandbox.value = { ...sandbox.value, ...patch };
        try { window.localStorage.setItem(SANDBOX_KEY, JSON.stringify(sandbox.value)); } catch (_e) { /* private mode */ }
      }
      const sandboxLevel = computed(() => SANDBOX_LEVELS.find((l) => l.id === sandbox.value.level) || SANDBOX_LEVELS[1]);
      const ALLOW_ONCE = "Allow once";
      const ALLOW_CHAT = "Allow for this chat";
      const DENY = "Deny";
      async function approve(session, pane, question, detail) {
        if (sessionAllowAll.has(session.id)) return { ok: true };
        const answer = await askInPane(session, pane, { kind: "approval", question, detail, choices: [ALLOW_ONCE, ALLOW_CHAT, DENY] });
        if (answer === ALLOW_CHAT) { sessionAllowAll.add(session.id); return { ok: true }; }
        if (answer === ALLOW_ONCE) return { ok: true };
        if (!answer) return { ok: false, reason: "the user did not answer" };
        if (answer === DENY) return { ok: false, reason: "denied by the user" };
        return { ok: false, reason: "the user said: " + answer };
      }
      function agentToolCtx(session, pane) {
        return {
          gateCommand: async (command) => {
            const verdict = mochiAgent.assessCommand(command, { sandboxed: sandbox.value.level === "strict" });
            if (verdict.tier === "hardline") return { ok: false, reason: "blocked (" + (verdict.description || verdict.patternKey) + ")" };
            if (sandbox.value.level === "full") return { ok: true };
            if (verdict.tier === "safe") return { ok: true };
            return approve(session, pane, trText("Run this command?"), command + (verdict.description && sandbox.value.level !== "strict" ? "\n⚠ " + verdict.description : ""));
          },
          gateWrite: async (path) => {
            if (sandbox.value.readOnly) return { ok: false, reason: "the sandbox is read-only" };
            const sensitive = mochiAgent.isSensitiveWritePath(path);
            if (sandbox.value.level === "full" && !sensitive) return { ok: true };
            if (sandbox.value.level === "ask" && !sensitive) return { ok: true };
            return approve(session, pane, trText("Write this file?"), path + (sensitive ? "\n⚠ sensitive file" : ""));
          },
          askUser: ({ question, choices, multi }) => askInPane(session, pane, { question, choices, multi })
        };
      }

      /* ---- agent picker + agent settings (top bar) ---- */
      const agentMenuOpen = ref(false);
      const joystickOpen = ref(false);
      const membersModalOpen = ref(false);
      const settingsMenuOpen = ref(false);
      const AGENTS = [
        { id: "mochi", icon: "🍡", label: "Mochi Agent", desc: "LLM agent with tools (terminal, files, search, todo, clarify)" },
        { id: "host", icon: "⌘", label: "Host Exec", desc: "Run shell commands on this machine" },
        { id: "assistant", icon: "✦", label: "Assistant", desc: "Tips and quick commands, no model" }
      ];
      const currentAgent = computed(() => AGENTS.find((a) => a.id === composerMode.value) || AGENTS[1]);
      function pickAgent(id) {
        selectMode(id);
        agentMenuOpen.value = false;
      }
      function closeTopMenus() {
        agentMenuOpen.value = false;
        settingsMenuOpen.value = false;
        sandboxMenuOpen.value = false;
      }
      // the pop-ups are fixed to the viewport (the panel clips anything that leaves it)
      const topPopStyle = ref({});
      function toggleTopMenu(which, ev) {
        const cur = { agent: agentMenuOpen, settings: settingsMenuOpen, sandbox: sandboxMenuOpen }[which];
        const next = !cur.value;
        const btn = ev && ev.currentTarget && ev.currentTarget.getBoundingClientRect ? ev.currentTarget : document.querySelector(".ag-" + which + "-btn");
        if (next && btn) {
          const r = btn.getBoundingClientRect();
          const width = Math.min(280, window.innerWidth - 16);
          const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
          topPopStyle.value = { position: "fixed", left: left + "px", top: r.bottom + 4 + "px", right: "auto", width: width + "px", maxHeight: Math.max(160, window.innerHeight - r.bottom - 16) + "px" };
        }
        closeTopMenus();
        moreMenuOpen.value = false;
        cur.value = next;
      }
      function openIdeSettings(section) {
        closeTopMenus();
        window.dispatchEvent(new CustomEvent("mbbide:open-settings", { detail: section || "" }));
      }

      /* ---- + : attach from the workspace (Explorer) or from the device (Files / DocumentsUI) ---- */
      const plusMenuOpen = ref(false);
      const deviceFileRef = ref(null);
      const TEXT_LIMIT = 512 * 1024;
      function openDevicePicker() {
        plusMenuOpen.value = false;
        const el = deviceFileRef.value;
        if (el) { el.value = ""; el.click(); }
      }
      function readFileAs(file, how) {
        return new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = () => reject(r.error || new Error("read failed"));
          if (how === "text") r.readAsText(file);
          else r.readAsDataURL(file);
        });
      }
      async function onDeviceFiles(e) {
        const files = Array.from((e.target && e.target.files) || []);
        for (const f of files) {
          const name = f.name || "file";
          const media = isMediaPath(name) || /^(image|audio|video)\//.test(f.type || "");
          const path = "device://" + name;
          if (attachments.value.some((a) => a.path === path)) continue;
          let inline = null;
          let note = "";
          try {
            if (!media && f.size <= TEXT_LIMIT) inline = await readFileAs(f, "text");
            else if (media && f.size <= 4 * 1024 * 1024 && /^image\//.test(f.type || "")) note = "image " + (f.type || "") + ", " + f.size + " bytes";
            else note = (f.type || "binary") + ", " + f.size + " bytes (content not sent)";
          } catch (err) {
            note = "could not read: " + (err && err.message ? err.message : String(err));
          }
          attachments.value.push({ path, name, isMedia: media, inline, note, device: true });
        }
        nextTick(() => composerInputRef.value && composerInputRef.value.focus());
      }
      function attachFromWorkspace() {
        plusMenuOpen.value = false;
        openAttachmentPicker();
      }

      /* ---- / : Mochi-style slash commands ---- */
      const slashIndex = ref(0);
      const slashResults = computed(() => {
        const text = composerText.value;
        if (!/^\/\S*$/.test(text)) return [];
        const q = text.toLowerCase();
        return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
      });
      const slashOpen = computed(() => slashResults.value.length > 0 && !mentionOpen.value);
      watch(() => composerText.value, () => { slashIndex.value = 0; });
      function chooseSlash(c) {
        if (!c) return;
        composerText.value = c.arg ? c.cmd + " " : c.cmd;
        nextTick(() => {
          const el = composerInputRef.value;
          if (!el) return;
          el.focus();
          el.setSelectionRange(composerText.value.length, composerText.value.length);
          if (!c.arg) sendMainMessage();
        });
      }
      function openSlashMenu() {
        if (!composerText.value.startsWith("/")) composerText.value = "/";
        nextTick(() => composerInputRef.value && composerInputRef.value.focus());
      }
      /** the slash commands the panel itself handles; false = not one of them */
      function runSlashCommand(text, session, targetMessages) {
        const [head, ...rest] = String(text || "").trim().split(/\s+/);
        const arg = rest.join(" ").trim();
        const say = (t, ui = true) => targetMessages.push({ id: makeId("msg"), role: "assistant", text: t, ui, ts: Date.now() });
        switch (head) {
          case "/help":
            say(trText("Commands:") + "\n" + SLASH_COMMANDS.map((c) => `${c.cmd}${c.arg ? " <" + c.arg + ">" : ""} — ${trText(c.desc)}`).join("\n") + "\n\n" + trText("@ mentions a file, folder, path or URL · + attaches from the workspace or the device."));
            return true;
          case "/new":
            createNewChat();
            return true;
          case "/retry": {
            const lastUser = [...targetMessages].reverse().find((m) => m.role === "user" && !String(m.text || "").startsWith("/"));
            if (!lastUser) { say(trText("Nothing to retry.")); return true; }
            composerText.value = lastUser.text === "(attachments)" ? "" : lastUser.text;
            attachments.value = (lastUser.attachments || []).filter((a) => !String(a.path).startsWith("device://"));
            nextTick(sendMainMessage);
            return true;
          }
          case "/undo": {
            let i = targetMessages.length - 1;
            while (i >= 0 && targetMessages[i].role !== "user") i--;
            if (i < 0) { say(trText("Nothing to undo.")); return true; }
            targetMessages.splice(i);
            const entry = mochiAgents.get(`${session.id}:main`);
            if (entry) {
              const msgs = entry.agent.messages;
              let j = msgs.length - 1;
              while (j >= 0 && msgs[j].role !== "user") j--;
              if (j >= 0) msgs.splice(j);
            }
            return true;
          }
          case "/stop":
            stopMochi("main", session);
            return true;
          case "/model":
          case "/provider":
            mochiSetupOpen.value = true;
            return true;
          case "/agent":
          case "/mode": {
            const id = arg.toLowerCase();
            if (AGENTS.some((a) => a.id === id)) { selectMode(id); say(trText("Agent:") + " " + currentAgent.value.label); }
            else agentMenuOpen.value = true;
            return true;
          }
          case "/think": {
            const v = arg.toLowerCase();
            if (["default", "off", "low", "medium", "high", "xhigh"].includes(v)) { mainThink.value = v; say(trText("Reasoning effort:") + " " + v); }
            else say(trText("Reasoning effort:") + " " + mainThink.value + "  (default|off|low|medium|high|xhigh)");
            return true;
          }
          case "/sandbox": {
            const v = arg.toLowerCase();
            if (SANDBOX_LEVELS.some((l) => l.id === v)) { setSandbox({ level: v }); say(trText("Sandbox:") + " " + trText(sandboxLevel.value.label)); }
            else sandboxMenuOpen.value = true;
            return true;
          }
          case "/tools": {
            const tools = [...buildIdeTools({ askUser: () => Promise.resolve("") }), ...diary.tools("main"), mochiAgent.makeTodoTool(todoStoreFor(`${session.id}:main`))];
            say(tools.map((t) => `• ${t.name} — ${String(t.description || "").split(". ")[0]}`).join("\n"));
            return true;
          }
          case "/todo": {
            const todos = todoStoreFor(`${session.id}:main`).read ? todoStoreFor(`${session.id}:main`).read() : [];
            say(todos && todos.length ? todos.map((t) => `${t.status === "completed" ? "☑" : t.status === "in_progress" ? "▶" : "☐"} ${t.content}`).join("\n") : trText("No tasks yet."));
            return true;
          }
          case "/title":
            if (arg) { session.title = arg.slice(0, 60); say(trText("Chat renamed.")); }
            return true;
          case "/history":
            toggleHistory(true);
            return true;
          case "/diary":
            sideQuestionOpen.value = true;
            diaryOpen.value = true;
            return true;
          case "/settings":
            settingsMenuOpen.value = true;
            return true;
          default:
            return false;
        }
      }

      /* ---- diary (shared notebook, editable) ---- */
      function newDiaryEntry() {
        diary.add({ title: "", body: "", author: "user", pane: "side" });
      }
      function saveDiaryEntry(entry) {
        diary.update(entry.id, { title: entry.title, body: entry.body });
      }
      function deleteDiaryEntry(entry) {
        diary.remove(entry.id);
      }
      function formatDiaryTime(ts) {
        try { return new Date(ts).toLocaleString(); } catch (_e) { return ""; }
      }

      /* ---- smooth "typewriter" rendering for streamed text ---- */
      function makeTypewriter(target, field) {
        let pending = "";
        let raf = 0;
        let drainResolve = null;
        const step = () => {
          raf = 0;
          if (!pending) {
            if (drainResolve) { drainResolve(); drainResolve = null; }
            return;
          }
          // Adaptive: small backlog -> a few chars per frame (flowing), big backlog -> catch up fast.
          const n = Math.max(2, Math.ceil(pending.length / 18));
          target[field] += pending.slice(0, n);
          pending = pending.slice(n);
          raf = requestAnimationFrame(step);
        };
        return {
          push(text) {
            pending += text;
            if (!raf) raf = requestAnimationFrame(step);
          },
          drain() {
            if (!pending) return Promise.resolve();
            return new Promise((resolve) => {
              drainResolve = resolve;
              if (!raf) raf = requestAnimationFrame(step);
            });
          },
          flushNow() {
            if (raf) cancelAnimationFrame(raf);
            raf = 0;
            target[field] += pending;
            pending = "";
            if (drainResolve) { drainResolve(); drainResolve = null; }
          }
        };
      }

      function transcriptOf(list, limit = 8) {
        return (list || [])
          .filter((m) => m && !m.notice && !m.tool && (m.role === "user" || m.role === "assistant") && String(m.text || "").trim())
          .slice(-limit)
          .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${String(m.text).replace(/\s+/g, " ").slice(0, 400)}`)
          .join("\n");
      }

      /**
       * Rebuild the model's conversation history from the visible chat transcript.
       * MochiAgent instances are in-memory only, so after a panel reload / session
       * switch a fresh agent would otherwise start with zero context (the model could
       * not see the previous messages). This mirrors the persistent-history gateway
       * bots (Telegram/WhatsApp/Discord). The current in-flight user turn is dropped
       * because runConversation() appends it again.
       */
      function historyForAgent(session, pane) {
        const list = (pane === "main" ? session.messages : session.sideMessages) || [];
        const out = [];
        for (const m of list) {
          if (!m || m.notice || m.tool || m.streaming || m.isError) continue;
          if (m.role !== "user" && m.role !== "assistant") continue;
          const text = String(m.text || "").trim();
          if (!text) continue;
          out.push({ role: m.role, content: text });
        }
        if (out.length && out[0].role === "assistant" && /Mochi Agent ready/i.test(out[0].content)) {
          out.shift();
        }
        while (out.length && out[out.length - 1].role === "user") out.pop();
        return out;
      }

      /** All system-prompt parts, in order, so settings can show exactly what is sent. */
      function systemPromptParts(settings, session, pane) {
        const base = String((settings && settings.systemPrompt) || "").trim();
        const other = pane === "main" ? session.sideMessages : session.messages;
        const otherName = pane === "main" ? "Side Chat" : "Main Chat";
        const parts = [];
        if (base) parts.push(base);
        parts.push(languageRule(), `You are in the ${pane === "main" ? "Main Chat" : "Side Chat"} pane. The two panes are connected: you can refer to what was said in the other one.`);
        const t = transcriptOf(other);
        if (t) parts.push(`## Recent ${otherName} messages\n${t}`);
        const d = diary.digest();
        if (d) parts.push(`## diary.md (Guide + latest notes)\n${d}`);
        return parts;
      }
      /** System prompt rebuilt on every call so each pane sees the other pane + diary live. */
      function systemPromptFor(session, pane) {
        return systemPromptParts(mochiSettings.value, session, pane).join("\n\n");
      }
      /** Live preview for Settings: every prompt part the next Mochi call would send. */
      function promptPreview(draft) {
        const session = activeSession.value;
        if (!session) return "";
        try {
          return systemPromptParts(draft || mochiSettings.value, session, "main").join("\n\n");
        } catch (_e) {
          return "";
        }
      }

      /*
       * Resume-after-reload. mochiAgent runs in the page, so a reload kills an in-flight turn.
       * The agent's exact history (incl. tool calls + results) is checkpointed to localStorage at
       * every step with an "inFlight" flag; on the next load an unfinished turn is continued from
       * the last checkpoint (continueConversation), so finished tool calls are not re-run.
       */
      const RUN_STATE_KEY = "mbbide_mochi_runs_v1";
      const RESUME_WINDOW_MS = 15 * 60 * 1000;
      // A reload aborts the in-flight fetch; its catch handler must not mark the turn finished.
      let pageUnloading = false;
      const onPageHide = () => { pageUnloading = true; };
      const onBeforeUnload = () => { pageUnloading = true; };
      // Keep the transcript up to date when the tab is hidden (the agent keeps running in the
      // background), so reopening the app shows the messages streamed while it was hidden.
      const onVisibilityChange = () => { if (document.visibilityState === "hidden") persistSessions(); };
      window.addEventListener("pagehide", onPageHide);
      window.addEventListener("beforeunload", onBeforeUnload);
      window.addEventListener("visibilitychange", onVisibilityChange);

      function readRuns() {
        try {
          const all = JSON.parse(window.localStorage.getItem(RUN_STATE_KEY) || "{}");
          return all && typeof all === "object" ? all : {};
        } catch (_e) {
          return {};
        }
      }
      function writeRun(key, messages, inFlight) {
        try {
          const all = readRuns();
          all[key] = { messages, inFlight: Boolean(inFlight), at: Date.now() };
          // Keep the store small: drop runs untouched for a day.
          for (const k of Object.keys(all)) if (Date.now() - (all[k].at || 0) > 86400000) delete all[k];
          window.localStorage.setItem(RUN_STATE_KEY, JSON.stringify(all));
        } catch (_e) {
          /* quota exceeded: resume just won't be available for this turn */
        }
      }
      function savedRun(key) {
        const r = readRuns()[key];
        return r && Array.isArray(r.messages) ? r : null;
      }

      async function runMochi(text, session, pane = "main", { resume = false } = {}) {
        const list = pane === "main" ? session.messages : session.sideMessages;
        const choice = pane === "main"
          ? { providerId: mochiSettings.value.providerId, model: mochiSettings.value.model, think: mainThink.value }
          : { providerId: sideChoice.value.providerId, model: sideChoice.value.model, think: sideThink.value };
        const provider = mochiProviders.value.find((p) => p.id === choice.providerId) || null;
        const ep = hp.resolveEndpoint(mochiSettings.value, provider, choice.model);
        const scroll = () => scrollMessages(pane === "main" ? messagesRef : sideMessagesRef);
        if (!provider || !choice.model || !ep.baseUrl) {
          mochiSetupOpen.value = !mochiProviders.value.length;
          list.push({ id: makeId("msg"), role: "assistant", text: "Pick a Mochi model from the ▴ menu, or add a provider in ⚙ Setup providers & gateway.", isError: true, ui: true, ts: Date.now() });
          return;
        }
        const key = `${session.id}:${pane}`;
        const sig = [ep.baseUrl, ep.model, ep.apiKey ? 1 : 0, choice.think].join("|");
        let entry = mochiAgents.get(key);
        if (!entry || entry.sig !== sig) {
          const agent = new mochiAgent.MochiAgent({
            baseUrl: ep.baseUrl, apiKey: ep.apiKey, model: ep.model,
            reasoningEffort: choice.think,
            providerLabel: provider.name,
            systemPrompt: () => systemPromptFor(session, pane),
            tools: [...buildIdeTools(agentToolCtx(session, pane)), ...diary.tools(pane), mochiAgent.makeTodoTool(todoStoreFor(key))]
          });
          if (entry) {
            agent.messages = entry.agent.messages; // keep the conversation across model switches
          } else {
            // Fresh instance (first send after reload / session switch): prefer the exact
            // checkpointed history (tool calls + results); else seed from the visible transcript.
            const saved = savedRun(key);
            agent.messages = saved && saved.messages.length ? saved.messages : historyForAgent(session, pane);
          }
          entry = { agent, sig };
          mochiAgents.set(key, entry);
        }

        // One bubble per streamed segment; a tool call or notice closes the current one.
        let bubble = null;
        let tw = null;
        let twThink = null;
        const bubbles = [];
        const ensureBubble = () => {
          if (!bubble) {
            list.push({ id: makeId("msg"), role: "assistant", text: "", thinking: "", ts: Date.now(), streaming: true });
            bubble = list[list.length - 1];
            bubbles.push(bubble);
            tw = makeTypewriter(bubble, "text");
            twThink = makeTypewriter(bubble, "thinking");
          }
          return bubble;
        };
        const closeBubble = () => {
          if (tw) tw.flushNow();
          if (twThink) twThink.flushNow();
          if (bubble) bubble.streaming = false;
          bubble = null;
        };
        const dropEmptyBubbles = () => {
          for (const b of bubbles) {
            const idx = list.indexOf(b);
            if (idx >= 0 && !String(b.text).trim() && !String(b.thinking || "").trim()) list.splice(idx, 1);
          }
        };
        const toolCards = new Map();
        const ctl = new AbortController();
        mochiAborts.set(key, ctl);
        try {
          const runOpts = {
            signal: ctl.signal,
            // Never checkpoint during page teardown: a tool aborted by the reload would be saved as
            // "Error: Failed to fetch" instead of being re-run on resume.
            onCheckpoint: (msgs) => { if (!pageUnloading) writeRun(key, msgs, true); },
            // The connection dropped mid-answer and mochiAgent is asking again: discard the partial
            // bubble so the retried answer is not shown twice.
            onStreamRestart: () => {
              if (tw) tw.flushNow();
              if (twThink) twThink.flushNow();
              if (bubble) {
                const idx = list.indexOf(bubble);
                if (idx >= 0) list.splice(idx, 1);
                const bi = bubbles.indexOf(bubble);
                if (bi >= 0) bubbles.splice(bi, 1);
              }
              bubble = null;
              tw = null;
              twThink = null;
            },
            onDelta: (t) => { ensureBubble(); tw.push(t); scroll(); },
            onReasoning: (t) => { ensureBubble(); twThink.push(t); scroll(); },
            onNotice: (n) => {
              closeBubble();
              list.push({ id: makeId("msg"), role: "assistant", text: n, notice: true, ts: Date.now() });
              scroll();
            },
            onToolStart: ({ name, args, id }) => {
              closeBubble();
              list.push({
                id: makeId("msg"),
                role: "assistant",
                command: name + " " + JSON.stringify(args),
                text: "running…",
                tool: true,
                toolDone: false,
                toolName: name,
                toolArgs: args,
                ts: Date.now()
              });
              toolCards.set(id, list[list.length - 1]);
              scroll();
            },
            onToolEnd: ({ result, id }) => {
              // The page is reloading: this "result" is just the aborted request (Failed to fetch).
              // Leave the card as running; it is re-run when the turn resumes after the reload.
              if (pageUnloading) return;
              const card = toolCards.get(id);
              if (card) {
                card.text = clip(result, 1500);
                card.toolDone = true;
                card.toolError = /^(error|exit_code:\s*[1-9])/i.test(String(result || "").trim());
                if (card.toolName === "todo_list") {
                  // Render the Mochi task list as a checklist the user can tick.
                  try {
                    const parsed = JSON.parse(result);
                    if (Array.isArray(parsed.todos)) {
                      card.todos = parsed.todos;
                      card.todoKey = key;
                    } else if (parsed.error) card.toolError = true;
                  } catch (_e) { /* leave as text */ }
                }
              }
              persistSessions(); // tool cards survive a reload mid-turn
            }
          };
          const result = resume
            ? await entry.agent.continueConversation(runOpts)
            : await entry.agent.runConversation(text, runOpts);
          writeRun(key, entry.agent.messages, false);
          // Synchronous flush: a hidden tab never fires requestAnimationFrame, so awaiting
          // the typewriter's rAF drain would stall the run forever in the background.
          if (tw) tw.flushNow();
          if (twThink) twThink.flushNow();
          // The last streamed bubble shows the canonical final answer (think-stripped by mochiAgent).
          const final = result.finalResponse || "";
          const last = bubbles.length ? bubbles[bubbles.length - 1] : null;
          if (last && last === list[list.length - 1]) last.text = final || last.text;
          else if (final) list.push({ id: makeId("msg"), role: "assistant", text: final, ts: Date.now() });
          dropEmptyBubbles();
          if (!result.completed && list.length) list[list.length - 1].isError = true;
        } catch (err) {
          closeBubble();
          if (pageUnloading) return; // keep the checkpoint in flight: resumed after the reload
          const aborted = ctl.signal.aborted;
          writeRun(key, entry.agent.messages, false);
          if (tw) tw.flushNow();
          if (twThink) twThink.flushNow();
          dropEmptyBubbles();
          list.push({ id: makeId("msg"), role: "assistant", text: aborted ? trText("Stopped.") : trText("Mochi error:") + " " + (err && err.message ? err.message : String(err)), isError: !aborted, ts: Date.now() });
        } finally {
          closeBubble();
          for (const b of bubbles) b.streaming = false;
          if (tw) tw.flushNow();
          if (twThink) twThink.flushNow();
          if (mochiAborts.get(key) === ctl) mochiAborts.delete(key);
          session.updatedAt = Date.now();
          persistSessions();
          scroll();
        }
      }
      /* ---- group session members: agents behave like users (join/leave/subagents) ---- */
      function pushSessionEvent(session, type, text) {
        if (!session) return;
        if (!Array.isArray(session.events)) session.events = [];
        const ev = { type, text, ts: Date.now() };
        session.events.push(ev);
        session.messages.push({ id: makeId("msg"), role: "system", eventType: type, text, ts: ev.ts });
        persistSessions();
      }

      function addSessionMember(member) {
        const session = activeSession.value;
        if (!session) return;
        if (!Array.isArray(session.members)) session.members = [];
        session.members.push(member);
        pushSessionEvent(session, "join", `${member.displayName} telah ditambahkan`);
        if (member.subagents && member.subagents.length) {
          pushSessionEvent(session, "subagent_attach", `${member.displayName} membawa subagent: ${member.subagents.join(", ")}`);
        }
        scrollMessages(messagesRef);
      }

      function removeSessionMember(id) {
        const session = activeSession.value;
        if (!session || !Array.isArray(session.members)) return;
        const i = session.members.findIndex((m) => m.id === id);
        if (i < 0) return;
        const [m] = session.members.splice(i, 1);
        pushSessionEvent(session, "leave", `${m.displayName} telah keluar sesi`);
      }

      function setTeamReplies(v) {
        if (!activeSession.value) return;
        activeSession.value.teamReplies = Boolean(v);
        persistSessions();
      }

      function memberStickyNote(session, member) {
        try {
          return ms.injectStickyNote("", ms.createStickyNote(member.id, {
            pinnedRules: Array.isArray(member.rules) ? member.rules : [],
            dmSummary: member.dmSummary || "",
            groupContext: `Sesi grup "${session.title}": ` + (session.members || []).map((m) => `${m.displayName} (${m.role || "worker"})`).join(", "),
            diaryHighlights: diary.digest(2, 600)
          }));
        } catch (_e) { return ""; }
      }

      /* One-by-one team replies: after the main agent answers, each member answers
       * in turn with its own model. No tools here: members only talk.
       * ponytail: bounded autonomy - one proactive follow-up, one nonstop retry,
       * subagents inherit the member's model. A real timer/scheduler is the upgrade path. */
      function groupHistory(session) {
        const history = historyForAgent(session, "main");
        const lastUser = history.map((h) => h.role).lastIndexOf("user");
        if (lastUser >= 0) history.splice(lastUser, 1); // runConversation(text) re-adds it
        return history;
      }

      /* Speak as one agent; returns { text, isError, bubble }. silent = only post the bubble at the end. */
      async function speakAs(session, who, member, history, text, { silent = false } = {}) {
        const provider = mochiProviders.value.find((p) => p.id === member.providerId) || mochiProviders.value[0] || null;
        const ep = hp.resolveEndpoint(mochiSettings.value, provider, member.model);
        if (!ep.baseUrl) return { text: "", isError: true, bubble: null };
        const bubble = { id: makeId("msg"), role: "assistant", agentName: who, text: "", ts: Date.now(), streaming: true };
        if (!silent) { session.messages.push(bubble); persistSessions(); scrollMessages(messagesRef); }
        const agent = new mochiAgent.MochiAgent({
          baseUrl: ep.baseUrl,
          apiKey: ep.apiKey,
          model: ep.model,
          reasoningEffort: member.think || mainThink.value,
          providerLabel: provider ? provider.name : "",
          systemPrompt: [
            `You are ${who}, role ${member.role || "worker"}, in a group session with the user and other agents.`,
            "Answer briefly in your own voice, build on the others, never claim to be another agent.",
            memberStickyNote(session, member)
          ].filter(Boolean).join("\n\n")
        });
        agent.messages = history;
        try {
          await agent.runConversation(text, {
            onDelta: (d) => { bubble.text += d; if (!silent) scrollMessages(messagesRef); }
          });
        } catch (err) {
          bubble.text = bubble.text || `Error: ${err && err.message ? err.message : err}`;
          bubble.isError = true;
        } finally {
          bubble.streaming = false;
          session.updatedAt = Date.now();
          persistSessions();
        }
        return { text: bubble.text, isError: !!bubble.isError, bubble };
      }

      async function runTeamReplies(text, session) {
        const members = Array.isArray(session.members) ? session.members : [];
        for (const member of members) {
          if (!member.model) continue;
          const history = groupHistory(session);
          const who = member.displayName;
          let res = await speakAs(session, who, member, history, text);
          if (member.nonstop && (res.isError || !res.text.trim())) {
            res = await speakAs(session, who, member, history, `${text}\n\n(Jawaban sebelumnya gagal atau kosong. Coba sekali lagi.)`);
          }
          if (member.proactive && res.text.trim()) {
            const probeHistory = [...history, { role: "assistant", content: res.text }];
            const probe = await speakAs(session, who, member, probeHistory,
              "Cek percakapan sejauh ini. Kalau ada hal penting yang belum beres, tulis satu kalimat singkat. Kalau tidak ada, balas persis: SKIP",
              { silent: true });
            if (probe.text.trim() && !/^\s*SKIP[.!]?\s*$/i.test(probe.text)) {
              session.messages.push({ ...probe.bubble, id: makeId("msg"), streaming: false });
              persistSessions();
              scrollMessages(messagesRef);
            }
          }
          for (const sub of member.subagents || []) {
            await speakAs(session, `${who} › ${sub}`, member, history,
              `Kamu subagent "${sub}" milik ${who}. Kerjakan bagianmu dari permintaan berikut, ringkas hasilnya dalam beberapa kalimat:\n\n${text}`);
          }
        }
      }

      const messagesRef = ref(null);

      const sideInputText = ref("");
      const isSideSending = ref(false);
      const sideMessagesRef = ref(null);

      const scmLoading = ref(false);
      const scmItems = ref([]);
      const problemsList = ref([]);

      const storedWidth = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY) || 370);
      /* Max width follows the window (like VSCode's secondary side bar) instead
       * of a fixed 760px cap, so the panel can always be dragged wider. */
      function maxPanelWidth() {
        return Math.max(420, Math.floor((window.innerWidth || 1280) * 0.75));
      }
      const panelWidth = ref(Math.min(maxPanelWidth(), Math.max(290, Number.isFinite(storedWidth) ? storedWidth : 370)));
      const isResizing = ref(false);

      const activeSession = computed(() => {
        return sessions.value.find((s) => s.id === activeSessionId.value) || sessions.value[0];
      });

      const filteredSessions = computed(() => {
        const q = historySearch.value.trim().toLowerCase();
        const sorted = [...sessions.value].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        if (!q) return sorted;
        return sorted.filter((s) => {
          if ((s.title || "").toLowerCase().includes(q)) return true;
          return (s.messages || []).some((m) => (m.text || "").toLowerCase().includes(q));
        });
      });

      const effectiveWidth = computed(() => {
        let w = panelWidth.value;
        if (historyOpen.value && w < 440) w = 440;
        if (sideQuestionOpen.value && w < 480) w = 480;
        if (historyOpen.value && sideQuestionOpen.value && w < 580) w = 580;
        return w;
      });

      function persistSessions() {
        try {
          window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(sessions.value.slice(0, 30)));
        } catch (_e) {
          // Ignore quota errors
        }
      }

      function scrollMessages(elRef) {
        nextTick(() => {
          if (elRef.value) {
            elRef.value.scrollTop = elRef.value.scrollHeight;
          }
        });
      }

      function selectSession(id) {
        activeSessionId.value = id;
        activeView.value = "agent";
        scrollMessages(messagesRef);
      }

      function createNewChat() {
        const session = createSession("New Mochi Agent Chat");
        sessions.value.unshift(session);
        activeSessionId.value = session.id;
        activeView.value = "agent";
        persistSessions();
        scrollMessages(messagesRef);
      }

      function deleteSession(id) {
        const idx = sessions.value.findIndex((s) => s.id === id);
        if (idx === -1) return;
        sessions.value.splice(idx, 1);
        if (sessions.value.length === 0) {
          sessions.value.push(createSession("New Mochi Agent Chat"));
        }
        if (activeSessionId.value === id || !sessions.value.some((s) => s.id === activeSessionId.value)) {
          activeSessionId.value = sessions.value[0].id;
        }
        persistSessions();
      }

      function toggleHistory(focusSearch) {
        if (focusSearch) {
          historyOpen.value = true;
          nextTick(() => {
            if (historySearchFocusRef.value) historySearchFocusRef.value.focus();
          });
        } else {
          historyOpen.value = !historyOpen.value;
        }
      }

      function toggleSideQuestion() {
        sideQuestionOpen.value = !sideQuestionOpen.value;
        activeView.value = "agent";
        if (sideQuestionOpen.value) {
          scrollMessages(sideMessagesRef);
        }
      }

      function toggleMoreMenu() {
        moreMenuOpen.value = !moreMenuOpen.value;
      }

      async function runPromptText(rawText, targetMessages, mode) {
        const cmd = String(rawText || "").trim();
        if (!cmd) return;

        if (cmd === "/clear") {
          targetMessages.splice(0, targetMessages.length, {
            id: makeId("msg"),
            role: "assistant",
            text: "Conversation cleared.",
            ui: true,
            ts: Date.now()
          });
          persistSessions();
          return;
        }

        if (cmd === "/scm") {
          await refreshScm();
          targetMessages.push({
            id: makeId("msg"),
            role: "assistant",
            text: scmItems.value.length
              ? i18nT("agent.scm_changed", { count: scmItems.value.length }, `Changed files (${scmItems.value.length}):`) + "\n" + scmItems.value.map((f) => `- ${f.status || "M"} ${f.path}`).join("\n")
              : "Working tree clean — no pending SCM changes.",
            ui: !scmItems.value.length,
            ts: Date.now()
          });
          persistSessions();
          return;
        }

        if (cmd === "/help") {
          targetMessages.push({
            id: makeId("msg"),
            role: "assistant",
            text: "Quick commands:\n- `/scm` — check Git working tree\n- `/clear` — clear messages\n- Any command (e.g. `git status`, `dir`, `mbjs --version`) executes on host.",
            ui: true,
            ts: Date.now()
          });
          persistSessions();
          return;
        }

        if (mode === "assistant" && !/^(git|dir|ls|pwd|mbjs|npm|node|python|cat|type|where|echo)\b/i.test(cmd)) {
          targetMessages.push({
            id: makeId("msg"),
            role: "assistant",
            text: `Tip for "${cmd}": switch mode to Host Exec or run a shell command like \`git status\`, \`dir\`, or \`/scm\`.`,
            ui: true,
            ts: Date.now()
          });
          persistSessions();
          return;
        }

        try {
          // Shell commands go to cmd.exe; "mbjs ..." keeps the MochiBerry CLI path.
          const res = await apiClient.execTerminalCommand({ command: cmd, shellMode: /^mbjs(\.exe)?\b/i.test(cmd) ? "mbjs" : "cmd" });
          const raw = res && (res.output || res.stdout || res.stderr || res.error);
          const out = raw || "(no output)";
          targetMessages.push({
            id: makeId("msg"),
            role: "assistant",
            text: String(out).trim() || "(done)",
            ui: !raw || !String(raw).trim(),
            command: cmd,
            ts: Date.now()
          });
        } catch (err) {
          targetMessages.push({
            id: makeId("msg"),
            role: "assistant",
            text: `Error: ${err && err.message ? err.message : String(err)}`,
            isError: true,
            ui: true,
            ts: Date.now()
          });
        }
        persistSessions();
      }

      async function sendMainMessage() {
        const text = composerText.value.trim();
        const pendingAttachments = attachments.value.slice();
        // panel slash commands (/stop also while an answer is running)
        if (text.startsWith("/") && activeSession.value) {
          const s = activeSession.value;
          const head = text.split(/\s+/)[0];
          const silent = ["/new", "/stop", "/undo", "/retry", "/model", "/provider", "/history", "/diary", "/settings"].includes(head);
          if (SLASH_COMMANDS.some((c) => c.cmd === head) && head !== "/clear" && head !== "/scm" && (!isSending.value || head === "/stop")) {
            composerText.value = "";
            if (!silent) s.messages.push({ id: makeId("msg"), role: "user", text, ts: Date.now() });
            runSlashCommand(text, s, s.messages);
            persistSessions();
            scrollMessages(messagesRef);
            return;
          }
        }
        if ((!text && !pendingAttachments.length) || isSending.value) return;
        const session = activeSession.value;
        if (!session) return;

        const titleSeed = text || pendingAttachments.map((a) => a.name).join(", ");
        if (
          session.title === "New Mochi Agent Chat" ||
          session.title === "Mochi Agent Session"
        ) {
          session.title = titleSeed.length > 28 ? `${titleSeed.slice(0, 28)}...` : titleSeed;
        }
        session.updatedAt = Date.now();
        session.messages.push({
          id: makeId("msg"),
          role: "user",
          text: text || "(attachments)",
          attachments: pendingAttachments.map((a) => ({ path: a.path, name: a.name, isMedia: a.isMedia })),
          ts: Date.now()
        });
        composerText.value = "";
        attachments.value = [];
        mentionOpen.value = false;
        persistSessions();
        scrollMessages(messagesRef);

        isSending.value = true;
        try {
          const outgoing = await buildOutgoingMessage(text, pendingAttachments);
          if (composerMode.value === "mochi" && !text.startsWith("/")) {
            await runMochi(outgoing, session, "main");
            if (session.teamReplies && Array.isArray(session.members) && session.members.length) {
              await runTeamReplies(outgoing, session);
            }
          } else await runPromptText(text, session.messages, composerMode.value);
        } finally {
          isSending.value = false;
          scrollMessages(messagesRef);
        }
      }

      async function sendSideQuestion() {
        const text = sideInputText.value.trim();
        if (!text || isSideSending.value) return;
        const session = activeSession.value;
        if (!session) return;

        if (!Array.isArray(session.sideMessages)) session.sideMessages = [];
        session.sideMessages.push({
          id: makeId("smsg"),
          role: "user",
          text,
          ts: Date.now()
        });
        sideInputText.value = "";
        persistSessions();
        scrollMessages(sideMessagesRef);

        isSideSending.value = true;
        try {
          if (sideChoice.value.mode === "mochi" && !text.startsWith("/")) await runMochi(text, session, "side");
          else await runPromptText(text, session.sideMessages, sideChoice.value.mode === "assistant" ? "assistant" : "host");
        } finally {
          isSideSending.value = false;
          scrollMessages(sideMessagesRef);
        }
      }

      function clearSideQuestions() {
        if (!activeSession.value) return;
        activeSession.value.sideMessages = [];
        persistSessions();
      }

      function onComposerKeydown(e) {
        if (slashOpen.value) {
          const items = slashResults.value;
          if (e.key === "ArrowDown") { e.preventDefault(); slashIndex.value = (slashIndex.value + 1) % items.length; return; }
          if (e.key === "ArrowUp") { e.preventDefault(); slashIndex.value = (slashIndex.value - 1 + items.length) % items.length; return; }
          if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && items[slashIndex.value] && items[slashIndex.value].cmd !== composerText.value.trim())) {
            e.preventDefault();
            chooseSlash(items[slashIndex.value]);
            return;
          }
          if (e.key === "Escape") { e.preventDefault(); composerText.value = ""; return; }
        }
        if (mentionOpen.value) {
          if (["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key)) {
            onMentionKeydown(e);
            return;
          }
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          sendMainMessage();
        }
      }

      function onSideKeydown(e) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          sendSideQuestion();
        }
      }

      function insertQuickToken(token) {
        const cur = composerText.value;
        composerText.value = cur ? `${cur} ${token}` : token;
      }

      async function refreshScm() {
        scmLoading.value = true;
        try {
          const data = await apiClient.getScmStatus();
          const list = [];
          if (data && Array.isArray(data.staged)) {
            data.staged.forEach((f) => list.push({ path: f.path || f, status: "Staged" }));
          }
          if (data && Array.isArray(data.unstaged)) {
            data.unstaged.forEach((f) => list.push({ path: f.path || f, status: f.status || "M" }));
          }
          if (data && Array.isArray(data.untracked)) {
            data.untracked.forEach((f) => list.push({ path: f.path || f, status: "U" }));
          }
          if (data && Array.isArray(data.files)) {
            data.files.forEach((f) => list.push({ path: f.path || f, status: f.status || "M" }));
          }
          scmItems.value = list;
        } catch (_e) {
          scmItems.value = [];
        } finally {
          scmLoading.value = false;
        }
      }

      async function refreshProblems() {
        problemsList.value = [];
        try {
          const data = await apiClient.getScmStatus();
          if (data && Array.isArray(data.errors)) {
            problemsList.value = data.errors;
          }
        } catch (_e) {
          problemsList.value = [];
        }
      }

      function switchUtilityView(view) {
        activeView.value = view;
        moreMenuOpen.value = false;
        if (view === "scm") refreshScm();
        if (view === "problems") refreshProblems();
      }

      function copyText(txt) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(String(txt || "")).catch(() => {});
        }
      }

      function startResize(e) {
        if (e.button && e.button !== 0) return;
        e.preventDefault();
        isResizing.value = true;
        const startX = e.clientX;
        const startWidth = effectiveWidth.value;
        const prevCursor = document.body.style.cursor;
        const prevSelect = document.body.style.userSelect;
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";

        function onMove(ev) {
          const delta = startX - ev.clientX;
          const next = Math.min(maxPanelWidth(), Math.max(290, startWidth + delta));
          panelWidth.value = next;
        }

        function onUp() {
          isResizing.value = false;
          document.body.style.cursor = prevCursor;
          document.body.style.userSelect = prevSelect;
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          try {
            window.localStorage.setItem(WIDTH_STORAGE_KEY, String(panelWidth.value));
          } catch (_e) {}
        }

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      }

      function resetWidth() {
        panelWidth.value = 370;
        try { window.localStorage.setItem(WIDTH_STORAGE_KEY, "370"); } catch (_e) {}
      }

      function handleDocPointerDown(e) {
        if (moreMenuOpen.value && moreMenuRef.value && !moreMenuRef.value.contains(e.target)) {
          moreMenuOpen.value = false;
        }
        const inPop = e.target && e.target.closest && e.target.closest(".ag-pop-wrap");
        if (!inPop) {
          closeTopMenus();
          plusMenuOpen.value = false;
        }
      }
      // inspector / MCP hook: ask a question in the active chat (resolves with the answer)
      window.__mbbAgent = {
        ask: (question, choices = [], kind = "clarify", detail = "") => activeSession.value ? askInPane(activeSession.value, "main", { question, choices, kind, detail }) : Promise.resolve(""),
        slash: (text) => { composerText.value = String(text || ""); return sendMainMessage(); },
        sandbox: () => ({ ...sandbox.value })
      };
      // a question left unanswered by a page reload cannot be answered any more
      for (const s of sessions.value) {
        for (const m of [...(s.messages || []), ...(s.sideMessages || [])]) {
          if (m && m.ask && m.ask.answer === null) { m.ask.answer = ""; m.ask.skipped = true; m.ask.expired = true; }
        }
      }

      onMounted(() => {
        document.addEventListener("pointerdown", handleDocPointerDown);
        // Give the reload a moment to settle (the old page's connections are still being torn
        // down) before continuing an interrupted turn.
        const resume = () => window.setTimeout(resumeInterruptedRuns, 600);
        if (document.readyState === "complete") resume();
        else window.addEventListener("load", resume, { once: true });
      });

      /** Continue any Mochi turn that a page reload interrupted (both panes, every chat). */
      function resumeInterruptedRuns() {
        const runs = readRuns();
        for (const [key, run] of Object.entries(runs)) {
          if (!run || !run.inFlight || Date.now() - (run.at || 0) > RESUME_WINDOW_MS) continue;
          const [sessionId, pane] = key.split(":");
          const session = sessions.value.find((s) => s.id === sessionId);
          if (!session || (pane !== "main" && pane !== "side")) continue;
          const list = pane === "main" ? session.messages : (session.sideMessages || (session.sideMessages = []));
          // A bubble that was mid-stream at reload time is kept but marked as cut off.
          for (const m of list) {
            if (m && m.streaming) {
              m.streaming = false;
              if (!String(m.text || "").trim()) m.text = "(interrupted by page reload)";
              m.interrupted = true;
            }
            if (m && m.tool && !m.toolDone) {
              m.toolDone = true;
              m.toolError = false;
              m.text = "interrupted by page reload, re-run below";
            }
          }
          list.push({ id: makeId("msg"), role: "assistant", text: "↻ Continuing after page reload…", notice: true, ui: true, ts: Date.now() });
          const flag = pane === "main" ? isSending : isSideSending;
          flag.value = true;
          runMochi(null, session, pane, { resume: true }).finally(() => {
            flag.value = false;
            scrollMessages(pane === "main" ? messagesRef : sideMessagesRef);
          });
        }
      }

      onBeforeUnmount(() => {
        document.removeEventListener("pointerdown", handleDocPointerDown);
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("beforeunload", onBeforeUnload);
        window.removeEventListener("visibilitychange", onVisibilityChange);
        // The run keeps going in the background (the panel is hidden, not destroyed): flush the
        // transcript so a reopen shows everything up to this point.
        persistSessions();
      });

      watch(
        () => props.runOutput,
        () => {
          if (activeView.value === "output") {
            scrollMessages(messagesRef);
          }
        }
      );

      return {
        sessions,
        activeSessionId,
        activeSession,
        filteredSessions,
        activeView,
        historyOpen,
        historySearch,
        historySearchFocusRef,
        sideQuestionOpen,
        moreMenuOpen,
        moreMenuRef,
        composerText,
        composerMode,
        composerInputRef,
        attachments,
        mentionOpen,
        mentionMode,
        mentionQuery,
        mentionIndex,
        mentionResults,
        openMentionPicker,
        openAttachmentPicker,
        onComposerInput,
        onMentionKeydown,
        chooseMention,
        removeAttachment,
        isSending,
        mochiProviders,
        mochiSettings,
        mochiSetupOpen,
        selectMode,
        selectModel,
        saveMochiSetup,
        promptPreview,
        stopMochi,
        toggleTodo,
        sideChoice,
        mainThink,
        REASONING_OPTIONS,
        sideThink,
        sideSelectMode,
        sideSelectModel,
        diaryOpen,
        diaryEntries,
        diaryPath,
        reloadDiary,
        newDiaryEntry,
        saveDiaryEntry,
        deleteDiaryEntry,
        formatDiaryTime,
        messagesRef,
        sideInputText,
        isSideSending,
        sideMessagesRef,
        scmLoading,
        scmItems,
        problemsList,
        effectiveWidth,
        isResizing,
        formatRelTime,
        selectSession,
        createNewChat,
        deleteSession,
        toggleHistory,
        toggleSideQuestion,
        toggleMoreMenu,
        sendMainMessage,
        sendSideQuestion,
        clearSideQuestions,
        onComposerKeydown,
        onSideKeydown,
        insertQuickToken,
        refreshScm,
        refreshProblems,
        switchUtilityView,
        copyText,
        startResize,
        resetWidth,
        answerAsk,
        toggleAskChoice,
        submitAsk,
        onAskKeydown,
        sandbox,
        sandboxMenuOpen,
        sandboxLevel,
        SANDBOX_LEVELS,
        setSandbox,
        agentMenuOpen,
        joystickOpen,
        membersModalOpen,
        addSessionMember,
        removeSessionMember,
        setTeamReplies,
        settingsMenuOpen,
        AGENTS,
        currentAgent,
        pickAgent,
        toggleTopMenu,
        topPopStyle,
        openIdeSettings,
        plusMenuOpen,
        deviceFileRef,
        openDevicePicker,
        onDeviceFiles,
        attachFromWorkspace,
        slashOpen,
        slashResults,
        slashIndex,
        chooseSlash,
        openSlashMenu,
        emit
      };
    },
    template: `
      <aside
        class="right-panel ag-agent-panel"
        :class="{ resizing: isResizing, 'has-history': historyOpen, 'has-side-q': sideQuestionOpen }"
        :style="{ width: effectiveWidth + 'px' }"
        aria-label="Mochi Agent Panel"
      >
        <div
          class="rp-resizer"
          title="Drag to resize Agent panel · double-click to reset"
          @pointerdown="startResize"
          @dblclick="resetWidth"
        ></div>

        <!-- Single Antigravity-style top action bar (no stacked "Agent" banner or tab bar) -->
        <div class="ag-topbar">
          <div class="ag-topbar-left">
            <button
              type="button"
              class="ag-icon-btn"
              :class="{ active: historyOpen }"
              title="History Chat (Past Conversations)"
              @click="toggleHistory(false)"
            >
              <span class="ag-ic ag-ic-history"></span>
            </button>
            <button
              type="button"
              class="ag-icon-btn"
              title="Search Chat History"
              @click="toggleHistory(true)"
            >
              <span class="ag-ic ag-ic-search"></span>
            </button>
            <span
              class="ag-chat-title"
              :title="activeView === 'agent' ? (activeSession ? activeSession.title : 'Agent') : activeView.toUpperCase()"
              @click="activeView !== 'agent' ? (activeView = 'agent') : toggleHistory(false)"
            >
              {{ activeView === 'agent' ? (activeSession ? activeSession.title : 'New Mochi Agent Chat') : ('← Back to Agent (' + activeView + ')') }}
            </span>
          </div>

          <div class="ag-topbar-right">
            <div class="ag-pop-wrap">
              <button
                type="button"
                class="ag-icon-btn ag-agent-btn"
                :class="{ active: agentMenuOpen }"
                :title="'AI Agent: ' + currentAgent.label"
                aria-haspopup="menu"
                @click.stop="toggleTopMenu('agent', $event)"
              ><span class="ico-emoji" aria-hidden="true">🤖</span><i class="ico-code codicon codicon-copilot" aria-hidden="true"></i></button>
              <div v-if="agentMenuOpen" class="ag-more-menu ag-top-pop" :style="topPopStyle" role="menu" @click.stop>
                <div class="ag-pop-title">AI Agent</div>
                <button
                  v-for="a in AGENTS"
                  :key="a.id"
                  type="button"
                  role="menuitemradio"
                  class="ag-more-item ag-pop-row"
                  :class="{ current: composerMode === a.id }"
                  :aria-checked="composerMode === a.id ? 'true' : 'false'"
                  @click="pickAgent(a.id)"
                >
                  <span class="ag-pop-ic">{{ a.icon }}</span>
                  <span class="ag-pop-text"><span class="ag-pop-label">{{ a.label }}</span><span class="ag-pop-desc">{{ a.desc }}</span></span>
                  <span class="ag-pop-check">{{ composerMode === a.id ? '✓' : '' }}</span>
                </button>
                <div class="ag-more-sep"></div>
                <button type="button" class="ag-more-item" @click="membersModalOpen = true; toggleTopMenu('agent')"><span>👥</span><span>Kelola Pengguna Agent…</span></button>
                <button type="button" class="ag-more-item" @click="joystickOpen = true; toggleTopMenu('agent')"><span>🎮</span><span>Agent Joystick (DM privat)…</span></button>
                <button type="button" class="ag-more-item" @click="mochiSetupOpen = true; toggleTopMenu('agent')"><span>⚙</span><span>Setup providers &amp; gateway…</span></button>
              </div>
            </div>

            <div class="ag-pop-wrap">
              <button
                type="button"
                class="ag-icon-btn ag-sandbox-btn"
                :class="{ active: sandboxMenuOpen, ['sb-' + sandbox.level]: true }"
                :title="'Sandbox: ' + sandboxLevel.label"
                aria-haspopup="menu"
                @click.stop="toggleTopMenu('sandbox', $event)"
              ><span class="ico-emoji" aria-hidden="true">{{ sandboxLevel.icon }}</span><i class="ico-code codicon" :class="sandbox.level === 'full' ? 'codicon-unlock' : 'codicon-shield'" aria-hidden="true"></i></button>
              <div v-if="sandboxMenuOpen" class="ag-more-menu ag-top-pop" :style="topPopStyle" role="menu" @click.stop>
                <div class="ag-pop-title">Sandbox</div>
                <button
                  v-for="l in SANDBOX_LEVELS"
                  :key="l.id"
                  type="button"
                  role="menuitemradio"
                  class="ag-more-item ag-pop-row"
                  :class="{ current: sandbox.level === l.id }"
                  :aria-checked="sandbox.level === l.id ? 'true' : 'false'"
                  @click="setSandbox({ level: l.id })"
                >
                  <span class="ag-pop-ic">{{ l.icon }}</span>
                  <span class="ag-pop-text"><span class="ag-pop-label">{{ l.label }}</span><span class="ag-pop-desc">{{ l.desc }}</span></span>
                  <span class="ag-pop-check">{{ sandbox.level === l.id ? '✓' : '' }}</span>
                </button>
                <div class="ag-more-sep"></div>
                <label class="ag-more-item ag-pop-toggle">
                  <input type="checkbox" :checked="sandbox.readOnly" @change="setSandbox({ readOnly: $event.target.checked })" />
                  <span>Read-only workspace (block file writes)</span>
                </label>
                <div class="ag-pop-note">Hard-blocked commands (rm -rf /, disk format, fork bombs…) never run.</div>
              </div>
            </div>

            <div class="ag-pop-wrap">
              <button
                type="button"
                class="ag-icon-btn ag-settings-btn"
                :class="{ active: settingsMenuOpen }"
                title="Agent Settings"
                aria-haspopup="menu"
                @click.stop="toggleTopMenu('settings', $event)"
              ><span class="ico-emoji" aria-hidden="true">⚙</span><i class="ico-code codicon codicon-settings-gear" aria-hidden="true"></i></button>
              <div v-if="settingsMenuOpen" class="ag-more-menu ag-top-pop" :style="topPopStyle" role="menu" @click.stop>
                <div class="ag-pop-title">Agent Settings</div>
                <button type="button" class="ag-more-item" @click="mochiSetupOpen = true; toggleTopMenu('settings')"><span>🍡</span><span>Models, providers &amp; system prompt…</span></button>
                <div class="ag-more-item ag-pop-think">
                  <span>💭</span><span>Reasoning effort</span>
                  <ThemeSelect class="ag-pop-think-select" :model-value="mainThink" :options="REASONING_OPTIONS" aria-label="Reasoning effort" @update:model-value="mainThink = $event" @click.stop />
                </div>
                <button type="button" class="ag-more-item" @click="toggleTopMenu('sandbox')"><span>{{ sandboxLevel.icon }}</span><span>Sandbox: {{ sandboxLevel.label }}</span></button>
                <button type="button" class="ag-more-item" @click="sideQuestionOpen = true; diaryOpen = true; toggleTopMenu('settings')"><span>📓</span><span>Open Agent Diary</span></button>
                <div class="ag-more-sep"></div>
                <button type="button" class="ag-more-item" @click="openIdeSettings('mcp')"><span>🔌</span><span>MCP &amp; Agent Bridge…</span></button>
                <button type="button" class="ag-more-item" @click="openIdeSettings('')"><span>⚙️</span><span>Open Settings</span></button>
              </div>
            </div>

            <div ref="moreMenuRef" class="ag-more-wrap">
              <button
                type="button"
                class="ag-icon-btn"
                :class="{ active: moreMenuOpen || activeView !== 'agent' }"
                title="Panel Options & Views (Problems, Output, Source Control)"
                @click.stop="toggleMoreMenu"
              >⋮</button>
              <div v-if="moreMenuOpen" class="ag-more-menu" @click.stop>
                <button type="button" class="ag-more-item" :class="{ current: activeView === 'agent' }" @click="switchUtilityView('agent')">
                  <span>✦</span><span>Agent Chat</span>
                </button>
                <button type="button" class="ag-more-item" :class="{ current: activeView === 'problems' }" @click="switchUtilityView('problems')">
                  <span>⚠</span><span>Problems</span>
                </button>
                <button type="button" class="ag-more-item" :class="{ current: activeView === 'output' }" @click="switchUtilityView('output')">
                  <span>▤</span><span>Run Output</span>
                </button>
                <button type="button" class="ag-more-item" :class="{ current: activeView === 'scm' }" @click="switchUtilityView('scm')">
                  <span>⎇</span><span>Source Control</span>
                </button>
                <div class="ag-more-sep"></div>
                <button type="button" class="ag-more-item" @click="emit('toggle-primary-sidebar'); moreMenuOpen = false">
                  <span>◧</span><span>Toggle Primary Sidebar</span>
                </button>
                <button type="button" class="ag-more-item" @click="emit('toggle-panel'); moreMenuOpen = false">
                  <span>⬓</span><span>Toggle Bottom Terminal</span>
                </button>
              </div>
            </div>

            <button
              type="button"
              class="ag-icon-btn"
              title="New Chat"
              @click="createNewChat"
            >+</button>

            <button
              type="button"
              class="ag-icon-btn"
              :class="{ active: sideQuestionOpen }"
              title="Side Chat"
              @click="toggleSideQuestion"
            >
              <span class="ag-ic ag-ic-sidepanel"></span>
            </button>

            <button
              type="button"
              class="ag-icon-btn ag-close-btn"
              title="Close Agent Panel"
              @click="emit('close')"
            >×</button>
          </div>
        </div>

        <!-- Workspace Body: [Left History Drawer] | [Main Agent / Utility Pane] | [Right Side Chat Pane] -->
        <div class="ag-body">
          <aside v-if="historyOpen" class="ag-history-drawer" aria-label="Chat History">
            <div class="ag-history-head">
              <input
                ref="historySearchFocusRef"
                v-model="historySearch"
                type="text"
                class="ag-history-search"
                placeholder="Search history..."
              />
              <button type="button" class="ag-history-new-btn" title="New Chat" @click="createNewChat">+</button>
            </div>
            <div class="ag-history-list">
              <div
                v-for="s in filteredSessions"
                :key="s.id"
                class="ag-history-item"
                :class="{ active: s.id === activeSessionId }"
                @click="selectSession(s.id)"
              >
                <div class="ag-history-item-title">{{ s.title }}</div>
                <div class="ag-history-item-meta">
                  <span>{{ (s.messages || []).length }} msg</span>
                  <span>{{ formatRelTime(s.updatedAt) }}</span>
                </div>
                <button
                  type="button"
                  class="ag-history-del"
                  title="Delete conversation"
                  @click.stop="deleteSession(s.id)"
                >×</button>
              </div>
              <div v-if="filteredSessions.length === 0" class="ag-history-empty">
                No matching chats
              </div>
            </div>
          </aside>

          <!-- Main Pane -->
          <div class="ag-main-pane">
            <template v-if="activeView === 'agent'">
              <div v-if="activeSession && activeSession.members && activeSession.members.length" class="ag-member-strip">
                <span v-for="mb in activeSession.members" :key="mb.id" class="ag-member-chip" :title="mb.role + ' · ' + mb.model">
                  <span class="ag-member-av">🧑‍💻</span>
                  <span class="ag-member-name">{{ mb.displayName }}</span>
                  <span class="ag-member-model">{{ mb.model }}</span>
                  <span v-if="mb.subagents && mb.subagents.length" class="ag-member-sub">+{{ mb.subagents.length }}</span>
                  <button type="button" class="ag-member-x" title="Keluarkan" @click="removeSessionMember(mb.id)">✕</button>
                </span>
                <button type="button" class="ag-member-add" @click="membersModalOpen = true">+ Agent</button>
              </div>
              <div ref="messagesRef" class="ag-messages">
                <div
                  v-for="m in (activeSession ? activeSession.messages : [])"
                  :key="m.id"
                  class="ag-msg"
                  :class="[m.role, { error: m.isError, 'ag-tool': m.tool, 'ag-notice': m.notice }]"
                >
                  <div v-if="m.role === 'system'" class="ag-sys-bubble">
                    <span class="ag-sys-ic" aria-hidden="true">{{ m.eventType === 'leave' ? '👋' : m.eventType === 'subagent_attach' ? '🧩' : '👥' }}</span>
                    <span>{{ m.text }}</span>
                  </div>
                  <details v-if="m.thinking" class="ag-think" :open="m.streaming && !m.text">
                    <summary>💭 Thinking{{ m.streaming && !m.text ? '…' : '' }}</summary>
                    <pre>{{ m.thinking }}</pre>
                  </details>
                  <div v-if="m.ask" class="ag-ask-card" :class="['ask-' + m.ask.kind, { answered: m.ask.answer !== null }]">
                    <div class="ag-ask-head">
                      <span class="ag-ask-ic" aria-hidden="true">{{ m.ask.kind === 'approval' ? '🛡' : '❓' }}</span>
                      <span class="ag-ask-q" :data-i18n-skip="m.ask.kind === 'clarify' ? '' : null">{{ m.ask.question }}</span>
                    </div>
                    <pre v-if="m.ask.detail" class="ag-ask-detail">{{ m.ask.detail }}</pre>
                    <template v-if="m.ask.answer === null">
                      <div v-if="m.ask.choices.length" class="ag-ask-choices" :data-i18n-skip="m.ask.kind === 'clarify' ? '' : null">
                        <button
                          v-for="(c, ci) in m.ask.choices"
                          :key="ci"
                          type="button"
                          class="ag-ask-choice"
                          :class="{ picked: m.ask.picked.includes(c), deny: m.ask.kind === 'approval' && ci === m.ask.choices.length - 1 }"
                          @click="toggleAskChoice(m, c)"
                        ><span class="ag-ask-num">{{ ci + 1 }}</span>{{ c }}</button>
                      </div>
                      <div class="ag-ask-input-row">
                        <textarea
                          v-model="m.ask.draft"
                          rows="1"
                          class="ag-ask-input"
                          :placeholder="m.ask.kind === 'approval' ? 'Or tell the agent what to do instead…' : (m.ask.choices.length ? 'Other answer…' : 'Type your answer…')"
                          @keydown="onAskKeydown($event, m)"
                        ></textarea>
                        <button type="button" class="ag-ask-send" title="Send answer" :disabled="!String(m.ask.draft || '').trim() && !(m.ask.multi && m.ask.picked.length)" @click="submitAsk(m)">➔</button>
                      </div>
                      <button type="button" class="ag-ask-skip" @click="answerAsk(m, '', true)">Skip</button>
                    </template>
                    <div v-else class="ag-ask-answer">
                      <template v-if="m.ask.expired">⏱ Expired (page reloaded)</template>
                      <template v-else-if="m.ask.skipped">↷ Skipped</template>
                      <template v-else><span class="ag-ask-arrow">↳</span> <span data-i18n-skip>{{ m.ask.answer }}</span></template>
                    </div>
                  </div>
                  <div v-else-if="m.tool" class="ag-tool-card" :class="{ done: m.toolDone, failed: m.toolError }">
                    <div class="ag-tool-head">
                      <span class="ag-tool-check" aria-hidden="true">{{ m.toolDone ? (m.toolError ? '×' : '✓') : '' }}</span>
                      <span class="ag-tool-name">{{ m.toolName || m.command }}</span>
                      <span class="ag-tool-state">{{ m.toolDone ? (m.toolError ? 'error' : 'done') : 'running…' }}</span>
                    </div>
                    <ul v-if="m.todos" class="ag-todo-list">
                      <li v-for="t in m.todos" :key="t.id" class="ag-todo" :class="['st-' + t.status, { sub: t.parent }]">
                        <label>
                          <input type="checkbox" :checked="t.status === 'completed'" :disabled="t.status === 'cancelled'" @change="toggleTodo(m, t, $event.target.checked)" />
                          <span class="ag-todo-mark">{{ t.status === 'in_progress' ? '▶' : t.status === 'cancelled' ? '✕' : '' }}</span>
                          <span class="ag-todo-text">{{ t.content }}</span>
                        </label>
                      </li>
                    </ul>
                    <pre v-else class="ag-msg-text">{{ m.text }}</pre>
                  </div>
                  <template v-else-if="m.role !== 'system'">
                    <div v-if="m.agentName" class="ag-msg-agent">🧑‍💻 {{ m.agentName }}</div>
                    <div v-if="m.command" class="ag-msg-cmd">$ {{ m.command }}</div>
                    <pre v-if="m.text || !m.thinking" class="ag-msg-text" :class="{ 'ag-caret': m.streaming }" :data-i18n-allow="m.ui || m.notice ? '' : null">{{ m.text }}</pre>
                    <div v-if="m.attachments && m.attachments.length" class="ag-msg-attachments">
                      <span v-for="att in m.attachments" :key="att.path" class="ag-attach-chip" :title="att.path">
                        {{ att.isMedia ? '🖼' : '📎' }} {{ att.name }}
                      </span>
                    </div>
                  </template>
                  <div v-if="m.role !== 'system'" class="ag-msg-actions">
                    <button type="button" class="ag-mini-act" title="Copy" @click="copyText(m.text)">Copy</button>
                  </div>
                </div>
                <div v-if="isSending && !(activeSession && activeSession.messages.some((x) => x.streaming))" class="ag-msg assistant thinking">
                  <span class="ag-thinking-dots">{{ composerMode === 'mochi' ? 'Mochi is thinking…' : 'Working on host...' }}</span>
                </div>
              </div>

              <!-- Antigravity-style Bottom Composer -->
              <div class="ag-composer-wrap">
                <MochiSetup
                  v-if="mochiSetupOpen"
                  :providers="mochiProviders"
                  :settings="mochiSettings"
                  :prompt-preview="promptPreview"
                  @save="saveMochiSetup"
                  @close="mochiSetupOpen = false"
                />
                <div class="ag-composer">
                  <div v-if="slashOpen" class="ag-mention-pop ag-slash-pop" role="listbox" aria-label="Commands">
                    <div class="ag-mention-head"><span>Commands</span><span class="ag-slash-hint">↑↓ · Tab</span></div>
                    <div class="ag-mention-list">
                      <button
                        v-for="(c, ci) in slashResults"
                        :key="c.cmd"
                        type="button"
                        role="option"
                        class="ag-mention-item ag-slash-item"
                        :class="{ active: ci === slashIndex }"
                        @mousedown.prevent="chooseSlash(c)"
                      >
                        <span class="ag-slash-cmd">{{ c.cmd }}<span v-if="c.arg" class="ag-slash-arg"> &lt;{{ c.arg }}&gt;</span></span>
                        <span class="ag-slash-desc">{{ c.desc }}</span>
                      </button>
                    </div>
                  </div>
                  <div v-if="mentionOpen" class="ag-mention-pop">
                    <div class="ag-mention-head">
                      <span>{{ mentionMode === 'attach' ? 'Attach file from workspace' : 'Pin a file, folder, path or URL' }}</span>
                      <button type="button" class="ag-mini-act" title="Close" @click="mentionOpen = false">×</button>
                    </div>
                    <input
                      v-if="mentionMode === 'attach'"
                      v-model="mentionQuery"
                      type="text"
                      class="ag-mention-search"
                      placeholder="Search workspace files..."
                      @keydown="onMentionKeydown"
                    />
                    <div class="ag-mention-list">
                      <button
                        v-for="(item, idx) in mentionResults"
                        :key="item.id"
                        type="button"
                        class="ag-mention-item"
                        :class="{ active: idx === mentionIndex }"
                        @mousedown.prevent="chooseMention(item)"
                      >
                        <span class="ag-mention-ic">{{ item.type === 'folder' || item.type === 'pin-folder' ? '📁' : item.type === 'url' ? '🔗' : item.type === 'path' ? '📍' : (item.isMedia ? '🖼' : '📄') }}</span>
                        <span class="ag-mention-path">{{ item.label || item.path }}</span>
                        <span
                          v-if="item.type === 'folder'"
                          class="ag-mention-browse"
                          role="button"
                          title="Open folder"
                          @mousedown.prevent.stop="chooseMention({ ...item, browse: true })"
                        >›</span>
                      </button>
                      <div v-if="!mentionResults.length" class="ag-mention-empty">No matching files</div>
                    </div>
                  </div>

                  <div v-if="attachments.length" class="ag-attach-tray">
                    <span v-for="att in attachments" :key="att.path" class="ag-attach-chip" :title="att.path">
                      {{ att.device ? '📱' : att.isMedia ? '🖼' : '📎' }} {{ att.name }}
                      <button type="button" class="ag-attach-x" title="Remove attachment" @click="removeAttachment(att.path)">×</button>
                    </span>
                  </div>

                  <textarea
                    ref="composerInputRef"
                    v-model="composerText"
                    rows="2"
                    class="ag-composer-input"
                    placeholder="Ask anything, @ to mention, + to attach, / for commands..."
                    @keydown="onComposerKeydown"
                    @input="onComposerInput"
                  ></textarea>
                  <div class="ag-composer-footer">
                    <div class="ag-composer-tools">
                      <div class="ag-pop-wrap ag-plus-wrap">
                        <button type="button" class="ag-chip-btn" :class="{ active: plusMenuOpen }" title="Attach (Explorer or device Files)" aria-haspopup="menu" @click.stop="plusMenuOpen = !plusMenuOpen">+</button>
                        <div v-if="plusMenuOpen" class="ag-more-menu ag-plus-pop" role="menu" @click.stop>
                          <button type="button" class="ag-more-item" @click="attachFromWorkspace"><span>📂</span><span>From the workspace (Explorer)…</span></button>
                          <button type="button" class="ag-more-item" @click="openDevicePicker"><span>📱</span><span>From the device (Files)…</span></button>
                          <button type="button" class="ag-more-item" @click="plusMenuOpen = false; openMentionPicker()"><span>🔗</span><span>Pin a URL, folder or path…</span></button>
                        </div>
                        <input ref="deviceFileRef" type="file" multiple class="ag-device-file" tabindex="-1" aria-hidden="true" @change="onDeviceFiles" />
                      </div>
                      <button type="button" class="ag-chip-btn" title="Pin a file, folder, path or URL" @click="openMentionPicker">@</button>
                      <button type="button" class="ag-chip-btn" title="Commands" @click="openSlashMenu">/</button>
                      <AgentModelMenu
                        :mode="composerMode"
                        :providers="mochiProviders"
                        :settings="mochiSettings"
                        @select-mode="selectMode"
                        @select-model="selectModel"
                        @open-setup="mochiSetupOpen = true"
                      />
                      <ThinkMenu v-if="composerMode === 'mochi'" v-model="mainThink" />
                      <PermMenu
                        v-if="composerMode === 'mochi'"
                        :levels="SANDBOX_LEVELS"
                        :level="sandbox.level"
                        :read-only="sandbox.readOnly"
                        @update:level="(v) => setSandbox({ level: v })"
                        @update:readonly="(v) => setSandbox({ readOnly: v })"
                      />
                    </div>
                    <button
                      v-if="isSending && composerMode === 'mochi'"
                      type="button"
                      class="ag-send-btn"
                      title="Stop Mochi"
                      @click="stopMochi('main')"
                    >■</button>
                    <button
                      v-else
                      type="button"
                      class="ag-send-btn"
                      :disabled="isSending || (!composerText.trim() && !attachments.length)"
                      title="Send (Enter)"
                      @click="sendMainMessage"
                    >➔</button>
                  </div>
                </div>
              </div>
            </template>

            <template v-else-if="activeView === 'problems'">
              <div class="ag-util-pane">
                <div class="ag-util-head">
                  <span>Problems ({{ problemsList.length }})</span>
                  <button type="button" class="ag-chip-btn" @click="refreshProblems">Refresh</button>
                </div>
                <div v-if="problemsList.length === 0" class="ag-util-empty">
                  No workspace problems reported.
                </div>
                <div v-for="(p, idx) in problemsList" :key="idx" class="ag-util-row">
                  {{ p.message || p }}
                </div>
              </div>
            </template>

            <template v-else-if="activeView === 'output'">
              <div class="ag-util-pane">
                <div class="ag-util-head">
                  <span>Run Output {{ isRunning ? '(running...)' : '' }}</span>
                  <button type="button" class="ag-chip-btn" @click="emit('open-run-output')">Open Tab</button>
                </div>
                <pre class="ag-util-pre">{{ runOutput || 'No run output yet. Click Run in the toolbar.' }}</pre>
              </div>
            </template>

            <template v-else-if="activeView === 'scm'">
              <div class="ag-util-pane">
                <div class="ag-util-head">
                  <span>Source Control ({{ scmItems.length }})</span>
                  <div class="ag-util-actions">
                    <button type="button" class="ag-chip-btn" @click="refreshScm">↻</button>
                    <button type="button" class="ag-chip-btn" @click="emit('open-scm')">Open SCM</button>
                  </div>
                </div>
                <div v-if="scmLoading" class="ag-util-empty">Loading git status...</div>
                <div v-else-if="scmItems.length === 0" class="ag-util-empty">Working tree clean.</div>
                <div
                  v-for="(item, idx) in scmItems"
                  :key="idx"
                  class="ag-util-row clickable"
                  @click="emit('open-diff', item.path)"
                >
                  <span class="ag-scm-badge">{{ item.status }}</span>
                  <span class="ag-scm-path">{{ item.path }}</span>
                </div>
              </div>
            </template>
          </div>

          <!-- Right Side Chat Pane (connected to the main chat; shares the Agent Diary) -->
          <aside v-if="sideQuestionOpen" class="ag-side-pane" aria-label="Side Chat">
            <div class="ag-side-head">
              <span class="ag-side-title">{{ diaryOpen ? '📖 Agent Diary' : 'Side Chat' }}</span>
              <div class="ag-side-actions">
                <button type="button" class="ag-mini-act ag-diary-btn" :class="{ on: diaryOpen }" :title="diaryOpen ? 'Back to Side Chat' : 'Open Agent Diary'" @click="diaryOpen = !diaryOpen">📖</button>
                <button v-if="!diaryOpen" type="button" class="ag-mini-act" title="Clear Side Chat" @click="clearSideQuestions">Clear</button>
                <button v-else type="button" class="ag-mini-act" title="New diary entry" @click="newDiaryEntry">＋</button>
                <button type="button" class="ag-mini-act" title="Close Side Chat" @click="sideQuestionOpen = false">×</button>
              </div>
            </div>

            <div v-if="diaryOpen" class="ag-diary">
              <div class="ag-diary-file" :title="diaryPath">
                <span>📄 {{ diaryPath ? diaryPath.split('/').pop() : 'diary.md' }}</span>
                <button type="button" class="ag-mini-act" title="Reload diary.md from disk" @click="reloadDiary">↻</button>
              </div>
              <div v-if="!diaryEntries.length" class="ag-side-empty">
                diary.md is empty. Mochi reads it before working and adds notes with <code>diary_write</code>; you can edit everything.
              </div>
              <div v-for="e in diaryEntries" :key="e.id" class="ag-diary-entry" :class="'by-' + e.author">
                <div class="ag-diary-meta">
                  <span>{{ e.id === 'guide' ? '📌 Guide for Mochi' : (e.author === 'ai' ? '🤖 AI' : '✍️ You') }}{{ e.pane ? ' · ' + e.pane : '' }}</span>
                  <span>{{ formatDiaryTime(e.updatedAt) }}</span>
                </div>
                <input v-model="e.title" class="ag-diary-title" placeholder="Title" @change="saveDiaryEntry(e)" />
                <textarea v-model="e.body" class="ag-diary-body" rows="4" placeholder="Write…" @change="saveDiaryEntry(e)"></textarea>
                <div class="ag-diary-actions">
                  <button type="button" class="ag-mini-act" @click="saveDiaryEntry(e)">Save</button>
                  <button v-if="e.id !== 'guide'" type="button" class="ag-mini-act" @click="deleteDiaryEntry(e)">Delete</button>
                </div>
              </div>
            </div>

            <template v-else>
              <div ref="sideMessagesRef" class="ag-side-messages">
                <div v-if="!activeSession || !activeSession.sideMessages || activeSession.sideMessages.length === 0" class="ag-side-empty">
                  Side Chat is connected to the main chat: Mochi here can see what you discussed there (and the Diary). Ask a quick question, or switch to Host Exec for shell checks.
                </div>
                <div
                  v-for="sm in (activeSession && activeSession.sideMessages ? activeSession.sideMessages : [])"
                  :key="sm.id"
                  class="ag-msg"
                  :class="[sm.role, { error: sm.isError, 'ag-tool': sm.tool, 'ag-notice': sm.notice }]"
                >
                  <details v-if="sm.thinking" class="ag-think" :open="sm.streaming && !sm.text">
                    <summary>💭 Thinking{{ sm.streaming && !sm.text ? '…' : '' }}</summary>
                    <pre>{{ sm.thinking }}</pre>
                  </details>
                  <div v-if="sm.tool" class="ag-tool-card" :class="{ done: sm.toolDone, failed: sm.toolError }">
                    <div class="ag-tool-head">
                      <span class="ag-tool-check" aria-hidden="true">{{ sm.toolDone ? (sm.toolError ? '×' : '✓') : '' }}</span>
                      <span class="ag-tool-name">{{ sm.toolName || sm.command }}</span>
                      <span class="ag-tool-state">{{ sm.toolDone ? (sm.toolError ? 'error' : 'done') : 'running…' }}</span>
                    </div>
                    <ul v-if="sm.todos" class="ag-todo-list">
                      <li v-for="t in sm.todos" :key="t.id" class="ag-todo" :class="['st-' + t.status, { sub: t.parent }]">
                        <label>
                          <input type="checkbox" :checked="t.status === 'completed'" :disabled="t.status === 'cancelled'" @change="toggleTodo(sm, t, $event.target.checked)" />
                          <span class="ag-todo-mark">{{ t.status === 'in_progress' ? '▶' : t.status === 'cancelled' ? '✕' : '' }}</span>
                          <span class="ag-todo-text">{{ t.content }}</span>
                        </label>
                      </li>
                    </ul>
                    <pre v-else class="ag-msg-text">{{ sm.text }}</pre>
                  </div>
                  <pre v-else-if="sm.text || !sm.thinking" class="ag-msg-text" :class="{ 'ag-caret': sm.streaming }" :data-i18n-allow="sm.ui || sm.notice ? '' : null">{{ sm.text }}</pre>
                </div>
                <div v-if="isSideSending && !(activeSession && activeSession.sideMessages && activeSession.sideMessages.some((x) => x.streaming))" class="ag-msg assistant thinking">
                  <span class="ag-thinking-dots">{{ sideChoice.mode === 'mochi' ? 'Mochi is thinking…' : 'Checking...' }}</span>
                </div>
              </div>
              <div class="ag-side-composer-wrap">
                <div class="ag-side-composer">
                  <textarea
                    v-model="sideInputText"
                    rows="2"
                    class="ag-side-input"
                    placeholder="Side chat…"
                    @keydown="onSideKeydown"
                  ></textarea>
                  <button
                    v-if="isSideSending && sideChoice.mode === 'mochi'"
                    type="button"
                    class="ag-send-btn small"
                    title="Stop"
                    @click="stopMochi('side')"
                  >■</button>
                  <button
                    v-else
                    type="button"
                    class="ag-send-btn small"
                    :disabled="isSideSending || !sideInputText.trim()"
                    title="Send"
                    @click="sendSideQuestion"
                  >➔</button>
                </div>
                <div class="ag-side-tools">
                  <AgentModelMenu
                    :mode="sideChoice.mode"
                    :providers="mochiProviders"
                    :settings="sideChoice"
                    @select-mode="sideSelectMode"
                    @select-model="sideSelectModel"
                    @open-setup="mochiSetupOpen = true"
                  />
                  <ThinkMenu v-if="sideChoice.mode === 'mochi'" v-model="sideThink" />
                </div>
              </div>
            </template>
          </aside>
        </div>

        <AgentMembersModal
          v-if="membersModalOpen"
          :members="activeSession ? activeSession.members || [] : []"
          :providers="mochiProviders"
          :settings="mochiSettings"
          :team-replies="activeSession ? activeSession.teamReplies : false"
          @add="addSessionMember"
          @remove="removeSessionMember"
          @update-team="setTeamReplies"
          @close="membersModalOpen = false"
        />

        <AgentJoystick
          v-if="joystickOpen"
          :agent-id="composerMode + ':' + (mochiSettings.model || 'mochi')"
          :model="mochiSettings.model"
          :provider-id="mochiSettings.providerId"
          :think-level="mainThink"
          @update:think-level="mainThink = $event"
          @close="joystickOpen = false"
        />
      </aside>
    `
  });
});
