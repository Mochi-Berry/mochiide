window.__MBB.define("composables/useTerminal", (require, exports) => {
  const { apiClient } = require("services/apiClient");
  const { executeMochiCodeCommand } = require("services/mochicodeShell");
  const { createVtScreen } = require("services/vtScreen");
  const { computed, ref, watch } = window.Vue;

  /*
   * Raw PTY output fan-out (VSCode-style): the bytes coming from ConPTY go
   * straight to the tab's xterm.js instance ("sink"). Each tab also keeps a
   * capped raw replay buffer so a re-mounted xterm can restore the screen.
   * vtScreen is only used as a fallback when xterm.js is unavailable.
   */
  const ptySinks = new Map();
  const RAW_REPLAY_CAP = 400000;
  const hasXterm = () => typeof window.Terminal === "function";

  function ptyWrite(tab, chunk) {
    if (!tab || !chunk) return;
    const text = String(chunk);
    let raw = (tab._raw || "") + text;
    if (raw.length > RAW_REPLAY_CAP) raw = raw.slice(-RAW_REPLAY_CAP);
    tab._raw = raw;
    const sink = ptySinks.get(tab.id);
    if (sink) sink.write(text);
    if (!hasXterm() && tab._vt) tab._vt.write(text);
  }

  function ptyReset(tab) {
    if (!tab) return;
    tab._raw = "";
    const sink = ptySinks.get(tab.id);
    if (sink && sink.reset) sink.reset();
    if (tab._vt) tab._vt.clear();
  }

  exports.ptySinks = {
    attach(tabId, sink) {
      ptySinks.set(tabId, sink);
    },
    detach(tabId, sink) {
      if (!sink || ptySinks.get(tabId) === sink) ptySinks.delete(tabId);
    }
  };

  let nextTermNumber = 1;
  let lineSeq = 1;
  let mochiShellContext = null;

  function bootLinesFor(shellMode, label) {
    if (shellMode === "mbjs") {
      return [];
    }
    return [
      {
        id: `boot-${label}-1`,
        type: "info",
        text: `MochiCode IDE Shell — ${label} ready.`
      },
      {
        id: `boot-${label}-2`,
        type: "muted",
        text: 'Inspect/edit live IDE state, config, files & modals. Try: mochi.help(), mochi.newfile(), mochi.config'
      }
    ];
  }

  const DEFAULT_PROFILES = [
    { id: "mbjs", label: (window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs"), title: "MochiBerry Engine REPL", icon: "⚡", kind: "pty", supported: true, executable: "", reason: "" },
    { id: "mochicode", label: "mochicode", title: "MochiCode IDE Inspector Shell", icon: "🍓", kind: "ide", supported: true, executable: "mochicode", reason: "" },
    { id: "powershell", label: "powershell.exe", title: "Windows PowerShell", icon: "💠", kind: "pty", supported: true, executable: "", reason: "" },
    { id: "cmd", label: "cmd.exe", title: "Command Prompt", icon: "🪟", kind: "pty", supported: true, executable: "", reason: "" },
    { id: "gitbash", label: "git-bash", title: "Git Bash", icon: "🌿", kind: "pty", supported: false, executable: "", reason: "Checking..." },
    { id: "bash", label: "bash", title: "GNU Bash", icon: "🐚", kind: "pty", supported: false, executable: "", reason: "Checking..." },
    { id: "sh", label: "sh", title: "POSIX Shell", icon: "$_", kind: "pty", supported: false, executable: "", reason: "Checking..." },
    { id: "wsl", label: "wsl.exe", title: "Windows Subsystem for Linux", icon: "🐧", kind: "pty", supported: false, executable: "", reason: "Checking..." }
  ];

  const shellProfiles = ref([...DEFAULT_PROFILES]);

  function profileLabelFor(shellId) {
    const clean = String(shellId || "mbjs").toLowerCase();
    const found = (shellProfiles.value || DEFAULT_PROFILES).find((p) => p.id === clean);
    if (found) return found.label;
    return clean === "mbjs" ? (window.__MBBIDE_BOOTSTRAP__?.host?.binaryName || "mbjs") : clean;
  }

  function profileIconFor(shellId) {
    const clean = String(shellId || "mbjs").toLowerCase();
    const found = (shellProfiles.value || DEFAULT_PROFILES).find((p) => p.id === clean);
    return found?.icon || (clean === "mochicode" ? "🍓" : "⚡");
  }

  function makeTerminalTab(shellMode = "mbjs", options = null) {
    const mode = String(shellMode || "mbjs").toLowerCase();
    const num = nextTermNumber++;
    const appLabel = profileLabelFor(mode);
    const label = `${appLabel} (${num})`;
    const vt = createVtScreen(100, 24);
    return {
      id: `term-${num}`,
      title: label,
      shellMode: mode,
      shellLabel: appLabel,
      launchOptions: options || null,
      replSessionId: null,
      ptyAlive: false,
      ptyExitedCode: null,
      ptyCols: 100,
      ptyRowsCount: 24,
      ptyRows: [],
      ptyVersion: 0,
      _vt: vt,
      _raw: "",
      _idlePolls: 0,
      _writeQueue: "",
      _writeTimer: null,
      _writing: false,
      _startingPromise: null,
      _pollTimer: null,
      _polling: false,
      _resizeTimer: null,
      mochiScope: Object.create(null),
      busy: false,
      input: "",
      history: [],
      historyIdx: -1,
      lines: bootLinesFor(mode, label)
    };
  }

  /*
   * Terminal tabs survive a page reload (like VSCode's persistent sessions): the tab list and
   * each tab's server session id live in sessionStorage — per browser tab / per device, so
   * sessions never mix — and on load every tab re-attaches to its running shell and replays
   * its recent output instead of starting a new process.
   */
  const TERMS_KEY = "mbbide_terminals_v1";

  function loadSavedTerminals() {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(TERMS_KEY) || "null");
      if (!saved || !Array.isArray(saved.tabs) || !saved.tabs.length) return null;
      const tabs = saved.tabs.map((s) => {
        const tab = makeTerminalTab(s.shellMode || "mbjs", s.launchOptions || null);
        if (s.title) tab.title = s.title;
        if (s.shellLabel) tab.shellLabel = s.shellLabel;
        tab._attachId = s.replSessionId || null;
        return tab;
      });
      const maxNum = Math.max(0, ...saved.tabs.map((s) => Number((/\((\d+)\)\s*$/.exec(s.title || "") || [])[1]) || 0));
      if (maxNum >= nextTermNumber) nextTermNumber = maxNum + 1;
      return { tabs, activeIndex: Math.min(Math.max(0, saved.activeIndex | 0), tabs.length - 1), height: saved.height };
    } catch (_e) {
      return null;
    }
  }

  const restoredTerminals = loadSavedTerminals();
  const PANEL_OPEN_KEY = "mbbide_bottom_panel_open_v1";
  const isTerminalOpen = ref((() => {
    try { return window.localStorage.getItem(PANEL_OPEN_KEY) === "1"; } catch (_e) { return false; }
  })());
  watch(isTerminalOpen, (open) => {
    try { window.localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0"); } catch (_e) { /* storage unavailable */ }
  }, { flush: "sync" });
  const isTerminalMaximized = ref(false);
  /* Terminal height is a layout preference (like the sidebar / agent widths): kept in
   * localStorage so it survives new tabs and browser restarts, not just same-tab reloads. */
  const TERM_HEIGHT_KEY = "mbbide_terminal_height";
  const storedTermHeight = (() => {
    try { return Number(window.localStorage.getItem(TERM_HEIGHT_KEY)); } catch (_e) { return 0; }
  })();
  const terminalHeight = ref(
    restoredTerminals && Number(restoredTerminals.height) > 60 ? Number(restoredTerminals.height)
      : storedTermHeight > 60 ? storedTermHeight : 185
  );
  watch(terminalHeight, (h) => {
    if (Number(h) > 60) {
      try { window.localStorage.setItem(TERM_HEIGHT_KEY, String(Math.round(h))); } catch (_e) { /* ignore */ }
    }
  });
  const terminals = ref(restoredTerminals ? restoredTerminals.tabs : [makeTerminalTab("mbjs")]);
  const activeTerminalId = ref(terminals.value[restoredTerminals ? restoredTerminals.activeIndex : 0].id);

  function persistTerminals() {
    try {
      const tabs = terminals.value.map((t) => ({
        title: t.title,
        shellMode: t.shellMode,
        shellLabel: t.shellLabel,
        launchOptions: t.launchOptions || null,
        replSessionId: t.replSessionId || t._attachId || null
      }));
      const activeIndex = Math.max(0, terminals.value.findIndex((t) => t.id === activeTerminalId.value));
      window.sessionStorage.setItem(TERMS_KEY, JSON.stringify({ tabs, activeIndex, height: terminalHeight.value }));
    } catch (_e) {
      /* storage unavailable */
    }
  }
  window.addEventListener("pagehide", persistTerminals);

  exports.useTerminal = function useTerminal() {
    const activeTerminal = computed(
      () => terminals.value.find((t) => t.id === activeTerminalId.value) || terminals.value[0] || null
    );

    async function loadShellProfiles(force = false) {
      try {
        const res = await apiClient.getTerminalProfiles(force);
        if (Array.isArray(res?.profiles) && res.profiles.length) {
          shellProfiles.value = res.profiles;
          for (const t of terminals.value) {
            const p = res.profiles.find((item) => item.id === t.shellMode);
            if (p) {
              t.shellLabel = p.label;
              const numMatch = /\((\d+)\)/.exec(t.title);
              if (numMatch) t.title = `${p.label} (${numMatch[1]})`;
            }
          }
        }
      } catch {
        /* keep fallback profiles */
      }
    }

    /*
     * Replayed output must not contain terminal *queries*: xterm would answer them again
     * (e.g. ConPTY's startup "ESC[c" -> xterm replies "ESC[?1;2c"), and the answer would be
     * typed into the shell as garbage. Strip DA / DSR / window-report / OSC colour queries /
     * DECRQM / kitty-keyboard queries; everything that draws the screen is kept.
     */
    const REPLAY_QUERY_RE = new RegExp(
      [
        "\\x1b\\[[>=]?\\d*c",              // DA1 / DA2 / DA3
        "\\x1b\\[\\??\\d*n",               // DSR / cursor position report requests
        "\\x1b\\[\\d*(?:;\\d+)*t",         // window manipulation / size reports
        "\\x1b\\[\\??\\d+\\$p",            // DECRQM
        "\\x1b\\[\\?u",                    // kitty keyboard query
        "\\x1b\\](?:4;\\d+|1[0-9]);\\?(?:\\x07|\\x1b\\\\)" // OSC colour queries
      ].join("|"),
      "g"
    );
    function stripTerminalQueries(text) {
      return String(text || "").replace(REPLAY_QUERY_RE, "");
    }

    /** Re-attach a restored tab to its server session; start a fresh one if it is gone. */
    async function attachSession(tab) {
      const sessionId = tab._attachId;
      tab._attachId = null;
      try {
        const res = await apiClient.attachMbjsRepl(sessionId);
        if (res && res.ok && res.alive) {
          tab.replSessionId = sessionId;
          ptyReset(tab);
          ptyWrite(tab, stripTerminalQueries(res.data || ""));
          syncPtyView(tab);
          tab.ptyAlive = true;
          tab.ptyExitedCode = null;
          schedulePtyPoll(tab, 30);
          return;
        }
      } catch (_e) {
        /* fall through to a fresh session */
      }
      initMbjsSession(tab, tab.launchOptions);
    }

    let terminalsWatched = false;
    function ensureInitialTerminalSession() {
      loadShellProfiles(false);
      if (!terminalsWatched) {
        terminalsWatched = true;
        watch(
          () => [
            terminals.value.map((t) => `${t.title}|${t.shellMode}|${t.replSessionId || t._attachId || ""}`).join(","),
            activeTerminalId.value, terminalHeight.value
          ].join("#"),
          persistTerminals
        );
      }
      for (const tab of terminals.value) {
        if (tab.shellMode === "mochicode") continue;
        if (tab._attachId) attachSession(tab);
      }
      const first = terminals.value[0];
      if (first && first.shellMode !== "mochicode" && !first.replSessionId && !first._attachId && !first._startingPromise) {
        initMbjsSession(first, first.launchOptions);
      }
    }

    function setMochiShellContext(ctx) {
      mochiShellContext = ctx;
      // agents (MCP ide_inspector) run MochiCode commands in this workbench through the bridge
      // and what the agent runs is echoed into the open "mochicode" tabs, so the user sees it
      try {
        require("services/agentBridge").start(ctx, {
          echo(type, text) {
            for (const t of terminals.value) if (t.shellMode === "mochicode") appendLine(t, type, text);
          }
        });
      } catch { /* bridge unavailable */ }
    }

    function appendLine(tab, type, text) {
      if (!tab) return;
      const splitLines = String(text ?? "").split(/\r?\n/);
      for (const part of splitLines) {
        tab.lines.push({
          id: `ln-${lineSeq++}`,
          type,
          text: part
        });
      }
      if (tab.lines.length > 500) {
        tab.lines.splice(0, tab.lines.length - 500);
      }
    }

    function syncPtyView(tab) {
      if (!tab || !tab._vt) return;
      tab.ptyRows = tab._vt.getRenderRows();
      tab.ptyVersion++;
    }

    function applyPtyOutput(tab, chunk, alive, exitCode) {
      if (!tab || !tab._vt) return;
      if (chunk) {
        ptyWrite(tab, chunk);
        syncPtyView(tab);
      }
      if (typeof alive === "boolean") {
        const wasAlive = tab.ptyAlive;
        tab.ptyAlive = alive;
        if (!alive) {
          stopPtyPoller(tab);
          tab.replSessionId = null;
          tab.ptyExitedCode = exitCode ?? 0;
          if (wasAlive) {
            ptyWrite(tab, `\r\n\x1b[90m[Process exited with code ${tab.ptyExitedCode} — press Enter to restart]\x1b[0m\r\n`);
            syncPtyView(tab);
          }
        }
      }
    }

    function stopPtyPoller(tab) {
      if (!tab) return;
      if (tab._pollTimer) {
        clearTimeout(tab._pollTimer);
        tab._pollTimer = null;
      }
      if (tab._writeTimer) {
        clearTimeout(tab._writeTimer);
        tab._writeTimer = null;
      }
      if (tab._resizeTimer) {
        clearTimeout(tab._resizeTimer);
        tab._resizeTimer = null;
      }
    }

    function schedulePtyPoll(tab, delayMs = 150) {
      if (!tab || tab.shellMode === "mochicode" || !tab.replSessionId || !tab.ptyAlive) return;
      if (tab._pollTimer) clearTimeout(tab._pollTimer);
      tab._pollTimer = setTimeout(async () => {
        tab._pollTimer = null;
        if (tab.shellMode === "mochicode" || !tab.replSessionId || !tab.ptyAlive) return;
        if (!tab._polling && !tab._writing && activeTerminalId.value === tab.id && isTerminalOpen.value) {
          tab._polling = true;
          try {
            const res = await apiClient.pollMbjsRepl(tab.replSessionId, 0);
            if (tab.shellMode !== "mochicode") {
              applyPtyOutput(tab, res.data, res.alive, res.exitCode);
            }
            tab._idlePolls = res && res.data ? 0 : (tab._idlePolls || 0) + 1;
          } catch {
            /* ignore transient poll error */
          } finally {
            tab._polling = false;
          }
        }
        if (tab.shellMode !== "mochicode" && tab.replSessionId && tab.ptyAlive) {
          const idle = tab._idlePolls || 0;
          schedulePtyPoll(tab, idle === 0 ? 16 : idle < 10 ? 40 : idle < 40 ? 90 : 160);
        }
      }, delayMs);
    }

    async function initMbjsSession(tab, options = tab?.launchOptions || null) {
      if (!tab || tab.shellMode === "mochicode") return;
      if (tab._startingPromise) return tab._startingPromise;
      tab.launchOptions = options || null;
      stopPtyPoller(tab);
      tab._vt.resize(tab.ptyCols, tab.ptyRowsCount);
      ptyReset(tab);
      syncPtyView(tab);
      tab.ptyAlive = false;
      tab.ptyExitedCode = null;
      tab.busy = true;

      const startWork = (async () => {
        try {
          const cwd = mochiShellContext?.workspace?.projectSource?.value;
          const safeCwd = cwd && (/^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("/")) ? cwd : "";
          const res = await apiClient.startMbjsRepl({
            shell: tab.shellMode,
            cwd: safeCwd,
            cols: tab.ptyCols,
            rows: tab.ptyRowsCount,
            options: tab.launchOptions
          });
          if (tab.shellMode === "mochicode") return;
          tab.replSessionId = res.sessionId || null;
          if (!res.ok) {
            ptyWrite(tab, `\x1b[31m${res.error || `Failed to start ${profileLabelFor(tab.shellMode)}.`}\x1b[0m\r\n`);
            syncPtyView(tab);
            return;
          }
          tab.ptyAlive = Boolean(res.alive);
          applyPtyOutput(tab, res.data, res.alive, res.exitCode);
          if (tab.ptyAlive) {
            schedulePtyPoll(tab, 120);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ptyWrite(tab, `\x1b[31m${msg}\x1b[0m\r\n`);
          if (/not found|404/i.test(msg)) {
            ptyWrite(tab, 
              "\x1b[90m(Port 8080 is still held by an old mbjs process. Restart server with: npm start)\x1b[0m\r\n"
            );
          }
          syncPtyView(tab);
        } finally {
          tab.busy = false;
          tab._startingPromise = null;
        }
      })();

      tab._startingPromise = startWork;
      return startWork;
    }

    function stopMbjsSessionForTab(tab) {
      if (!tab) return;
      stopPtyPoller(tab);
      tab.ptyAlive = false;
      if (!tab.replSessionId) return;
      const idToStop = tab.replSessionId;
      tab.replSessionId = null;
      apiClient.stopMbjsRepl(idToStop).catch(() => {});
    }

    async function flushPtyWriteQueue(tab) {
      if (!tab || tab._writing || tab.shellMode === "mochicode") return;
      if (tab._startingPromise) {
        await tab._startingPromise;
      }
      if (!tab._writeQueue) return;

      tab._writing = true;
      try {
        while (tab._writeQueue.length > 0 && tab.shellMode !== "mochicode") {
          const payload = tab._writeQueue;
          tab._writeQueue = "";

          if (!tab.replSessionId || !tab.ptyAlive) {
            await initMbjsSession(tab, tab.launchOptions);
            if (!tab.replSessionId || !tab.ptyAlive) continue;
          }

          const res = await apiClient.sendMbjsRepl({
            sessionId: tab.replSessionId,
            shell: tab.shellMode,
            data: payload,
            cwd: "",
            cols: tab.ptyCols,
            rows: tab.ptyRowsCount
          });
          if (res.sessionId) {
            tab.replSessionId = res.sessionId;
          }
          applyPtyOutput(tab, res.data, res.alive, res.exitCode);
        }
      } catch (err) {
        ptyWrite(tab, `\r\n\x1b[31m${err instanceof Error ? err.message : String(err)}\x1b[0m\r\n`);
        syncPtyView(tab);
      } finally {
        tab._writing = false;
        if (tab.ptyAlive) {
          schedulePtyPoll(tab, 100);
        }
      }
    }

    function sendPtyData(tabId, rawData) {
      const tab = terminals.value.find((t) => t.id === tabId);
      if (!tab || tab.shellMode === "mochicode" || !rawData) return;

      tab._writeQueue += String(rawData);
      const immediate =
        rawData.includes("\r") ||
        rawData.includes("\n") ||
        rawData.includes("\x03") ||
        rawData.includes("\x04");

      if (tab._writeTimer) {
        clearTimeout(tab._writeTimer);
        tab._writeTimer = null;
      }

      if (immediate) {
        flushPtyWriteQueue(tab);
      } else {
        tab._writeTimer = setTimeout(() => {
          tab._writeTimer = null;
          flushPtyWriteQueue(tab);
        }, 10);
      }
    }

    function resizePtyTab(tabId, cols, rows) {
      const tab = terminals.value.find((t) => t.id === tabId);
      if (!tab || tab.shellMode === "mochicode") return;

      const c = Math.max(20, Math.min(300, Math.round(cols)));
      const r = Math.max(5, Math.min(120, Math.round(rows)));
      if (c === tab.ptyCols && r === tab.ptyRowsCount) return;

      tab.ptyCols = c;
      tab.ptyRowsCount = r;
      tab._vt.resize(c, r);
      syncPtyView(tab);

      if (tab._resizeTimer) clearTimeout(tab._resizeTimer);
      tab._resizeTimer = setTimeout(() => {
        tab._resizeTimer = null;
        if (tab.replSessionId && tab.ptyAlive) {
          apiClient.resizeMbjsRepl(tab.replSessionId, c, r).catch(() => {});
        }
      }, 120);
    }

    function openTerminal() {
      if (terminals.value.length === 0) {
        createTerminalTab("mbjs");
      }
      if (terminalHeight.value < 90) {
        terminalHeight.value = 185;
      }
      isTerminalOpen.value = true;
      const tab = activeTerminal.value;
      if (tab && tab.shellMode !== "mochicode" && tab.ptyAlive) {
        schedulePtyPoll(tab, 80);
      }
    }

    function closeTerminalPanel() {
      isTerminalOpen.value = false;
      isTerminalMaximized.value = false;
    }

    function toggleTerminal() {
      if (isTerminalOpen.value) {
        closeTerminalPanel();
      } else {
        openTerminal();
      }
    }

    function toggleTerminalMaximize() {
      if (!isTerminalOpen.value) {
        isTerminalOpen.value = true;
      }
      isTerminalMaximized.value = !isTerminalMaximized.value;
    }

    function setTerminalHeight(px, containerHeight = window.innerHeight) {
      const maxAvailable = Math.max(120, Math.round(containerHeight));
      const next = Math.round(px);

      if (next <= 36) {
        isTerminalOpen.value = false;
        isTerminalMaximized.value = false;
        terminalHeight.value = 185;
        return;
      }

      if (next >= maxAvailable - 24) {
        isTerminalMaximized.value = true;
        terminalHeight.value = maxAvailable;
        return;
      }

      isTerminalMaximized.value = false;
      terminalHeight.value = Math.max(0, Math.min(maxAvailable, next));
    }

    function createTerminalTab(shellMode = null, options = null) {
      const targetMode = shellMode || activeTerminal.value?.shellMode || "mbjs";
      const tab = makeTerminalTab(targetMode, options);
      terminals.value.push(tab);
      activeTerminalId.value = tab.id;
      isTerminalOpen.value = true;
      if (tab.shellMode !== "mochicode") {
        initMbjsSession(tab, options);
      }
      return tab;
    }

    function selectTerminalTab(id) {
      const target = terminals.value.find((t) => t.id === id);
      if (target) {
        activeTerminalId.value = id;
        if (target.shellMode !== "mochicode" && target.ptyAlive) {
          schedulePtyPoll(target, 60);
        }
      }
    }

    function closeTerminalTab(id) {
      const idx = terminals.value.findIndex((t) => t.id === id);
      if (idx === -1) return;
      const [removed] = terminals.value.splice(idx, 1);
      stopMbjsSessionForTab(removed);

      if (terminals.value.length === 0) {
        isTerminalOpen.value = false;
        isTerminalMaximized.value = false;
        activeTerminalId.value = null;
        return;
      }

      if (activeTerminalId.value === id) {
        const nextIdx = Math.max(0, idx - 1);
        activeTerminalId.value = terminals.value[nextIdx].id;
      }
    }

    function setTabShellMode(id = activeTerminalId.value, shellMode = "mbjs", options = null) {
      const tab = terminals.value.find((t) => t.id === id);
      if (!tab) return;
      const nextMode = String(shellMode || "mbjs").toLowerCase();
      if (tab.shellMode !== "mochicode") {
        stopMbjsSessionForTab(tab);
      }
      tab.shellMode = nextMode;
      const appLabel = profileLabelFor(nextMode);
      tab.shellLabel = appLabel;
      const numMatch = /\((\d+)\)/.exec(tab.title);
      const num = numMatch ? numMatch[1] : "";
      tab.title = `${appLabel}${num ? ` (${num})` : ""}`;

      if (nextMode !== "mochicode") {
        initMbjsSession(tab, options);
      } else {
        tab.lines = bootLinesFor("mochicode", tab.title);
      }
    }

    function toggleTabShellMode(id = activeTerminalId.value, options = null) {
      const tab = terminals.value.find((t) => t.id === id);
      if (!tab) return;
      const nextMode = tab.shellMode === "mbjs" ? "mochicode" : "mbjs";
      setTabShellMode(id, nextMode, options);
    }

    function clearTerminal(id = activeTerminalId.value) {
      const tab = terminals.value.find((t) => t.id === id);
      if (!tab) return;
      if (tab.shellMode !== "mochicode") {
        ptyReset(tab);
        syncPtyView(tab);
        if (tab.shellMode === "mbjs" && tab.ptyAlive) {
          sendPtyData(tab.id, ".clear\r");
        }
        return;
      }
      tab.lines = [];
    }

    function logExecutionResult(result, label = "Run") {
      openTerminal();
      const tab = activeTerminal.value;
      if (!tab) return;

      if (tab.shellMode !== "mochicode") {
        const header = `\r\n\x1b[35m▶ [${label}] ${result.filePath || "script.js"} (${result.mode || "mbjs"})\x1b[0m\r\n`;
        const body =
          (result.stdout ? `${result.stdout.trimEnd()}\r\n` : "") +
          (result.stderr ? `\x1b[31m${result.stderr.trimEnd()}\x1b[0m\r\n` : "") +
          `Process exited with code ${result.exitCode} in ${result.durationMs}ms.\r\n`;
        ptyWrite(tab, header + body);
        syncPtyView(tab);
        return;
      }

      appendLine(tab, "prompt", `▶ [${label}] ${result.filePath || "script.js"} (${result.mode || "mbjs"})`);
      if (result.stdout) {
        appendLine(tab, "stdout", result.stdout.trimEnd());
      }
      if (result.stderr) {
        appendLine(tab, "stderr", result.stderr.trimEnd());
      }
      if (!result.stdout && !result.stderr) {
        appendLine(tab, "muted", "(no output)");
      }
      appendLine(
        tab,
        result.ok ? "info" : "stderr",
        `Process exited with code ${result.exitCode} in ${result.durationMs}ms.`
      );
    }

    function recallHistory(direction) {
      const tab = activeTerminal.value;
      if (!tab || tab.shellMode !== "mochicode" || tab.history.length === 0) return;

      if (direction < 0) {
        tab.historyIdx = Math.min(tab.history.length - 1, tab.historyIdx + 1);
      } else {
        tab.historyIdx = Math.max(-1, tab.historyIdx - 1);
      }

      tab.input = tab.historyIdx === -1 ? "" : tab.history[tab.historyIdx];
    }

    async function submitCommand(rawInput) {
      const tab = activeTerminal.value;
      if (!tab || tab.busy) return;

      if (tab.shellMode !== "mochicode") {
        const line = String(rawInput ?? "");
        sendPtyData(tab.id, `${line}\r`);
        return;
      }

      const rawLine = String(rawInput ?? tab.input).replace(/\r?\n$/, "");
      tab.input = "";
      tab.historyIdx = -1;
      const trimmed = rawLine.trim();
      if (!trimmed) return;

      tab.history.unshift(rawLine);
      if (tab.history.length > 50) tab.history.pop();
      appendLine(tab, "prompt", `mochicode > ${rawLine}`);

      tab.busy = true;
      try {
        if (!mochiShellContext) {
          appendLine(tab, "stderr", "MochiCode IDE context is still initializing.");
          return;
        }
        const res = await executeMochiCodeCommand(trimmed, {
          ...mochiShellContext,
          tab
        });
        if (res.clearScreen) {
          clearTerminal(tab.id);
          return;
        }
        if (res.output !== undefined && res.output !== "") {
          appendLine(tab, res.ok ? "stdout" : "stderr", res.output);
        }
      } catch (err) {
        appendLine(tab, "stderr", err instanceof Error ? err.message : String(err));
      } finally {
        tab.busy = false;
      }
    }

    return {
      isTerminalOpen,
      isTerminalMaximized,
      terminalHeight,
      terminals,
      shellProfiles,
      activeTerminalId,
      activeTerminal,
      profileIconFor,
      profileLabelFor,
      loadShellProfiles,
      ensureInitialTerminalSession,
      setMochiShellContext,
      openTerminal,
      closeTerminalPanel,
      toggleTerminal,
      toggleTerminalMaximize,
      setTerminalHeight,
      createTerminalTab,
      selectTerminalTab,
      closeTerminalTab,
      setTabShellMode,
      toggleTabShellMode,
      clearTerminal,
      logExecutionResult,
      recallHistory,
      submitCommand,
      sendPtyData,
      resizePtyTab
    };
  };
});
