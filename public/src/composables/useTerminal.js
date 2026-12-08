window.__MBB.define("composables/useTerminal", (require, exports) => {
  const { apiClient } = require("services/apiClient");
  const { executeMochiCodeCommand } = require("services/mochicodeShell");
  const { createVtScreen } = require("services/vtScreen");
  const { computed, ref } = window.Vue;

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
    { id: "mbjs", label: "mbjs.exe", title: "MochiBerry Engine REPL", icon: "⚡", kind: "pty", supported: true, executable: "", reason: "" },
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
    return clean === "mbjs" ? "mbjs.exe" : clean;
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

  const isTerminalOpen = ref(true);
  const isTerminalMaximized = ref(false);
  const terminalHeight = ref(185);
  const terminals = ref([makeTerminalTab("mbjs")]);
  const activeTerminalId = ref(terminals.value[0].id);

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

    function ensureInitialTerminalSession() {
      loadShellProfiles(false);
      const first = terminals.value[0];
      if (first && first.shellMode !== "mochicode" && !first.replSessionId && !first._startingPromise) {
        initMbjsSession(first, first.launchOptions);
      }
    }

    function setMochiShellContext(ctx) {
      mochiShellContext = ctx;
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
        tab._vt.write(chunk);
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
            tab._vt.write(`\r\n\x1b[90m[Process exited with code ${tab.ptyExitedCode} — press Enter to restart]\x1b[0m\r\n`);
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
          } catch {
            /* ignore transient poll error */
          } finally {
            tab._polling = false;
          }
        }
        if (tab.shellMode !== "mochicode" && tab.replSessionId && tab.ptyAlive) {
          schedulePtyPoll(tab, 160);
        }
      }, delayMs);
    }

    async function initMbjsSession(tab, options = tab?.launchOptions || null) {
      if (!tab || tab.shellMode === "mochicode") return;
      if (tab._startingPromise) return tab._startingPromise;
      tab.launchOptions = options || null;
      stopPtyPoller(tab);
      tab._vt.resize(tab.ptyCols, tab.ptyRowsCount);
      tab._vt.clear();
      syncPtyView(tab);
      tab.ptyAlive = false;
      tab.ptyExitedCode = null;
      tab.busy = true;

      const startWork = (async () => {
        try {
          const cwd = mochiShellContext?.workspace?.projectSource?.value;
          const safeCwd = cwd && /^[A-Za-z]:[\\/]/.test(cwd) ? cwd : "E:/mochiide/ide";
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
            tab._vt.write(`\x1b[31m${res.error || `Failed to start ${profileLabelFor(tab.shellMode)}.`}\x1b[0m\r\n`);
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
          tab._vt.write(`\x1b[31m${msg}\x1b[0m\r\n`);
          if (/not found|404/i.test(msg)) {
            tab._vt.write(
              "\x1b[90m(Port 8080 is still held by an old mbjs.exe process. Restart server with: npm start)\x1b[0m\r\n"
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
            cwd: "E:/mochiide/ide",
            cols: tab.ptyCols,
            rows: tab.ptyRowsCount
          });
          if (res.sessionId) {
            tab.replSessionId = res.sessionId;
          }
          applyPtyOutput(tab, res.data, res.alive, res.exitCode);
        }
      } catch (err) {
        tab._vt.write(`\r\n\x1b[31m${err instanceof Error ? err.message : String(err)}\x1b[0m\r\n`);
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
        tab._vt.clear();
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
        tab._vt.write(header + body);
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
