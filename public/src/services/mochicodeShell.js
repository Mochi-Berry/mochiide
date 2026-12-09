window.__MBB.define("services/mochicodeShell", (require, exports) => {
  const { apiClient } = require("services/apiClient");

  function flattenStrings(args) {
    const out = [];
    for (const item of args) {
      if (Array.isArray(item)) {
        out.push(...flattenStrings(item));
      } else if (item !== undefined && item !== null) {
        const clean = String(item).trim();
        if (clean) out.push(clean);
      }
    }
    return out;
  }

  function resolveFileKey(workspace, nameOrKey) {
    const target = String(nameOrKey || "").trim();
    if (!target) return workspace.activeFileKey.value || null;
    const filesMap = workspace.files.value || {};
    if (filesMap[target]) return target;

    const normalized = target.replace(/^\/+/, "");
    for (const [k, f] of Object.entries(filesMap)) {
      if (f.path === normalized || f.path.split("/").pop() === normalized) {
        return k;
      }
    }
    return null;
  }

  function formatOutputValue(val) {
    if (val === undefined) return "";
    if (val === null) return "null";
    if (typeof val === "string") return val;
    if (typeof val === "number" || typeof val === "boolean") return String(val);
    if (typeof val === "function") return `[Function: ${val.name || "anonymous"}]`;
    try {
      return JSON.stringify(val, null, 2);
    } catch {
      return String(val);
    }
  }

  function buildHelpText() {
    return [
      "MochiCode IDE Shell (mochicode >) — Commands & Live State API",
      "",
      "Files & Folders (0 args = opens dialog window, 1+ args = creates directly):",
      '  mochi.newfile()                         Open "New File" dialog window',
      '  mochi.newfile("a.js")                   Create single file immediately',
      '  mochi.newfile("f0.js", "f1.js", ...)    Create multiple files immediately',
      '  mochi.newfolder()                       Open "New Folder" dialog window',
      '  mochi.newfolder("src", "src/utils")     Create folder(s) immediately',
      '  mochi.open("main.js")                   Open file in editor tab',
      '  mochi.close() / mochi.closeall()        Close active or all editor tabs',
      '  mochi.read("main.js")                   Read file content',
      '  mochi.write("app.js", "code...")        Create or overwrite file content',
      '  mochi.edit("app.js", s => s + "\\n")     Transform file content & save',
      '  mochi.rename("old.js", "new.js")        Rename/move a file',
      '  mochi.duplicate("main.js")              Duplicate file with (0, 1, ...)',
      '  mochi.delete("f0.js", "f1.js")          Delete file(s) or folder(s)',
      '  mochi.ls()                              List workspace folders and files',
      "",
      "Projects, Engine & Modals:",
      '  mochi.newproject() / ("name", "kit")    Open modal or create project',
      '  mochi.loadproject() / ("name")          Open modal or load saved project',
      '  mochi.clone() / ("https://...", "main") Open modal or clone Git repository',
      '  mochi.setup() / ({ execMode, ... })     Open Mochi Setup or update engine config',
      '  mochi.settings() / ({ fontSize: 15 })   Open Settings or update UI settings',
      '  mochi.history() / mochi.returnmain()    Open History modal or Return Main',
      '  mochi.modal("settings" | "close")       Open any IDE modal or close it',
      "  mochi.run()                             Run active file with mbjs.exe",
      '  mochi.terminal("mochicode" | "mbjs")    Open a new terminal tab',
      "",
      "Live Config & State Inspection / Mutation:",
      "  mochi.config                            Inspect & mutate fontSize, mascotMood,",
      "                                          statusBar, execMode, targetOs, packages,",
      "                                          terminalOpen, terminalHeight, projectName",
      "  mochi.setConfig({ fontSize: 16 })       Apply multiple config updates at once",
      "  mochi.state                             Read live snapshot of IDE & workspace state",
      "  clear / cls / mochi.clear()             Clear active terminal screen"
    ].join("\n");
  }

  function normalizeModalId(raw) {
    const key = String(raw || "").trim();
    const aliases = {
      newfile: "newFile",
      newfolder: "newFolder",
      newproject: "newProject",
      loadproject: "loadProject",
      clone: "gitClone",
      gitclone: "gitClone",
      setup: "mochiSetup",
      mochisetup: "mochiSetup",
      rename: "renameFile",
      renamefile: "renameFile",
      history: "history",
      settings: "settings",
      run: "runOutput",
      runoutput: "runOutput"
    };
    return aliases[key.toLowerCase()] || key;
  }

  function createMochiApi(ctx) {
    const { tab, workspace, engine, mascots, modals, terminal, logBuffer } = ctx;
    let shouldClear = false;

    const configProxy = {};
    Object.defineProperties(configProxy, {
      fontSize: {
        enumerable: true,
        get: () => workspace.editorFontSize.value,
        set: (v) => {
          const n = Number(v);
          if (Number.isFinite(n) && n >= 10 && n <= 28) {
            workspace.editorFontSize.value = Math.round(n);
          } else {
            throw new RangeError("fontSize must be between 10 and 28");
          }
        }
      },
      mascotMood: {
        enumerable: true,
        get: () => mascots.mascotMood.value,
        set: (v) => {
          const mood = String(v || "").trim() === "calm" ? "calm" : "active";
          mascots.setMood(mood);
        }
      },
      statusBar: {
        enumerable: true,
        get: () => workspace.statusBarVisible.value,
        set: (v) => {
          workspace.statusBarVisible.value = Boolean(v);
        }
      },
      projectName: {
        enumerable: true,
        get: () => workspace.projectName.value,
        set: (v) => {
          const next = String(v || "").trim();
          if (next) workspace.projectName.value = next;
        }
      },
      execMode: {
        enumerable: true,
        get: () => workspace.setupState.execMode,
        set: (v) => {
          workspace.applyMochiSetup({
            execMode: String(v),
            targetOs: workspace.setupState.targetOs,
            packages: workspace.setupState.packages
          });
        }
      },
      targetOs: {
        enumerable: true,
        get: () => workspace.setupState.targetOs,
        set: (v) => {
          workspace.applyMochiSetup({
            execMode: workspace.setupState.execMode,
            targetOs: String(v),
            packages: workspace.setupState.packages
          });
        }
      },
      packages: {
        enumerable: true,
        get: () => [...workspace.setupState.packages],
        set: (v) => {
          const list = Array.isArray(v)
            ? v.map((x) => String(x).trim()).filter(Boolean)
            : String(v || "")
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean);
          workspace.applyMochiSetup({
            execMode: workspace.setupState.execMode,
            targetOs: workspace.setupState.targetOs,
            packages: list
          });
        }
      },
      terminalOpen: {
        enumerable: true,
        get: () => terminal.isTerminalOpen.value,
        set: (v) => {
          if (v) terminal.openTerminal();
          else terminal.closeTerminalPanel();
        }
      },
      terminalHeight: {
        enumerable: true,
        get: () => terminal.terminalHeight.value,
        set: (v) => {
          const n = Number(v);
          if (Number.isFinite(n)) {
            terminal.openTerminal();
            terminal.setTerminalHeight(n, window.innerHeight);
          }
        }
      },
      terminalMaximized: {
        enumerable: true,
        get: () => terminal.isTerminalMaximized.value,
        set: (v) => {
          terminal.isTerminalMaximized.value = Boolean(v);
        }
      },
      explorerDrawer: {
        enumerable: true,
        get: () => workspace.isExplorerDrawerOpen.value,
        set: (v) => {
          workspace.isExplorerDrawerOpen.value = Boolean(v);
        }
      }
    });

    const mochi = {
      async newfile(...args) {
        const names = flattenStrings(args);
        if (names.length === 0) {
          modals.openModal("newFile");
          return "Opened New File dialog.";
        }
        const created = [];
        for (const name of names) {
          const ok = await workspace.createNewFile(name);
          if (ok) created.push(name);
        }
        return created.length === 1
          ? `Created file: ${created[0]}`
          : `Created ${created.length} files: ${created.join(", ")}`;
      },

      async newfolder(...args) {
        const names = flattenStrings(args);
        if (names.length === 0) {
          modals.openModal("newFolder");
          return "Opened New Folder dialog.";
        }
        const created = [];
        for (const name of names) {
          const ok = await workspace.createNewFolder(name);
          if (ok) created.push(name);
        }
        return created.length === 1
          ? `Created folder: ${created[0]}/`
          : `Created ${created.length} folders: ${created.map((n) => `${n}/`).join(", ")}`;
      },

      async newproject(name, starterKit) {
        if (!name) {
          modals.openModal("newProject");
          return "Opened New Project dialog.";
        }
        await workspace.createNewProject({
          name: String(name).trim(),
          starterKit: starterKit || "Vue + Crystallium UI"
        });
        return `Created project "${workspace.projectName.value}".`;
      },

      async loadproject(name) {
        if (!name) {
          modals.openModal("loadProject");
          return "Opened Load Project dialog.";
        }
        await workspace.loadProject(String(name).trim());
        return `Loaded project "${workspace.projectName.value}".`;
      },

      async clone(repoUrl, branch = "main") {
        if (!repoUrl) {
          modals.openModal("gitClone");
          return "Opened Git Clone dialog.";
        }
        const result = await workspace.cloneRepository({
          repoUrl: String(repoUrl).trim(),
          branch: String(branch || "main")
        });
        if (result && result.ok === false) {
          throw new Error(result.error || "Clone failed.");
        }
        return `Cloned repository into "${workspace.projectName.value}" (${result && result.cloneInfo ? result.cloneInfo : "ok"}).`;
      },

      async setup(opts) {
        if (!opts || typeof opts !== "object") {
          modals.openModal("mochiSetup");
          return "Opened Mochi Setup dialog.";
        }
        await workspace.applyMochiSetup({
          execMode: opts.execMode || workspace.setupState.execMode,
          targetOs: opts.targetOs || workspace.setupState.targetOs,
          packages: Array.isArray(opts.packages)
            ? opts.packages
            : workspace.setupState.packages
        });
        return {
          execMode: workspace.setupState.execMode,
          targetOs: workspace.setupState.targetOs,
          packages: [...workspace.setupState.packages]
        };
      },

      settings(opts) {
        if (!opts || typeof opts !== "object") {
          modals.openModal("settings");
          return "Opened Settings dialog.";
        }
        mochi.setConfig(opts);
        return {
          fontSize: configProxy.fontSize,
          mascotMood: configProxy.mascotMood,
          statusBar: configProxy.statusBar
        };
      },

      history() {
        modals.openModal("history");
        return "Opened History modal.";
      },

      returnmain() {
        workspace.returnToMain();
        return "Returned to Main launcher.";
      },

      modal(name, payload = null) {
        if (!name || name === "close") {
          modals.closeModal();
          return "Closed active modal.";
        }
        const id = normalizeModalId(name);
        modals.openModal(id, payload);
        return `Opened modal "${id}".`;
      },

      open(...args) {
        const names = flattenStrings(args);
        if (names.length === 0) {
          return workspace.openTabs.value.map((t) => t.path);
        }
        const opened = [];
        for (const name of names) {
          const key = resolveFileKey(workspace, name);
          if (key) {
            workspace.selectFile(key);
            opened.push(workspace.files.value[key].path);
          }
        }
        if (opened.length === 0) {
          throw new Error(`File not found: ${names.join(", ")}`);
        }
        return `Opened: ${opened.join(", ")}`;
      },

      close(...args) {
        const names = flattenStrings(args);
        if (names.length === 0) {
          if (!workspace.activeFileKey.value) return "No active editor tab.";
          const closed = workspace.activeFile.value?.path || workspace.activeFileKey.value;
          workspace.closeTab(workspace.activeFileKey.value);
          return `Closed tab: ${closed}`;
        }
        const closed = [];
        for (const name of names) {
          const key = resolveFileKey(workspace, name);
          if (key) {
            const p = workspace.files.value[key].path;
            workspace.closeTab(key);
            closed.push(p);
          }
        }
        return closed.length ? `Closed: ${closed.join(", ")}` : "No matching open tabs.";
      },

      closeall() {
        workspace.closeAllTabs();
        return "Closed all editor tabs.";
      },

      ls(folderFilter = "") {
        const prefix = String(folderFilter || "").trim().replace(/^\/+|\/+$/g, "");
        const dirs = workspace.folders.value
          .filter((d) => !prefix || d === prefix || d.startsWith(`${prefix}/`))
          .map((d) => `${d}/`);
        const filePaths = Object.values(workspace.files.value || {})
          .map((f) => f.path)
          .filter((p) => !prefix || p.startsWith(`${prefix}/`));
        return [...dirs, ...filePaths];
      },

      read(name) {
        const key = resolveFileKey(workspace, name);
        if (!key || !workspace.files.value[key]) {
          throw new Error(`File not found: ${name || "(active)"}`);
        }
        return workspace.files.value[key].content;
      },

      async write(name, content = "") {
        const cleanName = String(name || "").trim();
        if (!cleanName) throw new Error("write(name, content) requires a file name.");
        let key = resolveFileKey(workspace, cleanName);
        if (!key) {
          await workspace.createNewFile(cleanName);
          key = resolveFileKey(workspace, cleanName);
        }
        if (!key || !workspace.files.value[key]) {
          throw new Error(`Unable to write file: ${cleanName}`);
        }
        const text = String(content);
        workspace.files.value[key].content = text;
        workspace.selectFile(key);
        apiClient.saveFileContent(key, text).catch(() => {});
        return `Saved ${workspace.files.value[key].path} (${text.length} chars).`;
      },

      async edit(name, updater) {
        let targetName = name;
        let fn = updater;
        if (typeof name === "function" && updater === undefined) {
          targetName = workspace.activeFileKey.value;
          fn = name;
        }
        const key = resolveFileKey(workspace, targetName);
        if (!key || !workspace.files.value[key]) {
          throw new Error(`File not found: ${targetName || "(active)"}`);
        }
        const prev = workspace.files.value[key].content;
        const next = typeof fn === "function" ? String(fn(prev)) : String(fn ?? "");
        workspace.files.value[key].content = next;
        workspace.selectFile(key);
        apiClient.saveFileContent(key, next).catch(() => {});
        return `Updated ${workspace.files.value[key].path} (${next.length} chars).`;
      },

      async rename(target, newPath) {
        if (!target || !newPath) {
          throw new Error('Usage: mochi.rename("oldName", "newName")');
        }
        const key = resolveFileKey(workspace, target);
        if (!key) throw new Error(`File not found: ${target}`);
        const ok = await workspace.renameWorkspaceFile(key, newPath);
        return ok ? `Renamed to ${newPath}` : "Rename failed.";
      },

      async duplicate(...args) {
        const names = flattenStrings(args);
        const targets = names.length > 0 ? names : [workspace.activeFileKey.value];
        const duplicated = [];
        for (const t of targets) {
          const key = resolveFileKey(workspace, t);
          if (key) {
            await workspace.duplicateWorkspaceFile(key);
            duplicated.push(t);
          }
        }
        return duplicated.length
          ? `Duplicated ${duplicated.length} file(s).`
          : "No matching file to duplicate.";
      },

      async delete(...args) {
        const names = flattenStrings(args);
        if (names.length === 0) {
          throw new Error('Usage: mochi.delete("file0", ...)');
        }
        const removed = [];
        for (const name of names) {
          const cleanFolder = name.replace(/^\/+|\/+$/g, "");
          if (workspace.folders.value.includes(cleanFolder)) {
            workspace.deleteFolder(cleanFolder);
            removed.push(`${cleanFolder}/`);
            continue;
          }
          const key = resolveFileKey(workspace, name);
          if (key && (await workspace.deleteWorkspaceFile(key))) {
            removed.push(name);
          }
        }
        return removed.length
          ? `Deleted: ${removed.join(", ")}`
          : "No matching files or folders deleted.";
      },

      run() {
        engine.runActiveFile({
          activeFile: workspace.activeFile.value,
          files: workspace.files.value,
          setupState: workspace.setupState
        });
        return `Running ${workspace.activeFile.value?.path || "workspace"} via mbjs.exe...`;
      },

      terminal(action = "mochicode", opts = null) {
        const act = String(action || "").trim().toLowerCase();
        if (act === "mbjs") {
          if (!opts) {
            modals.openModal("mbjsLaunch", { targetTabId: null });
            return "Opened MochiBerry REPL launcher window.";
          }
          const launchOpts = opts === "default" ? { defaultMode: true } : opts;
          const created = terminal.createTerminalTab("mbjs", launchOpts);
          return `Opened terminal tab: ${created.title}`;
        }
        if (act === "mochicode") {
          const created = terminal.createTerminalTab("mochicode");
          return `Opened terminal tab: ${created.title}`;
        }
        if (act === "toggle") {
          terminal.toggleTerminal();
          return `Terminal open: ${terminal.isTerminalOpen.value}`;
        }
        if (act === "hide" || act === "close") {
          terminal.closeTerminalPanel();
          return "Hidden terminal panel.";
        }
        if (act === "max" || act === "maximize") {
          terminal.toggleTerminalMaximize();
          return `Terminal maximized: ${terminal.isTerminalMaximized.value}`;
        }
        if (act === "clear") {
          shouldClear = true;
          return "";
        }
        const created = terminal.createTerminalTab("mochicode");
        return `Opened terminal tab: ${created.title}`;
      },

      clear() {
        shouldClear = true;
        return "";
      },

      setConfig(patch = {}) {
        if (!patch || typeof patch !== "object") {
          throw new TypeError("setConfig expects an object of settings.");
        }
        for (const [k, v] of Object.entries(patch)) {
          if (k in configProxy) {
            configProxy[k] = v;
          } else {
            throw new Error(`Unknown config key: "${k}"`);
          }
        }
        return { ...configProxy };
      },

      set(key, value) {
        return mochi.setConfig({ [key]: value });
      },

      help() {
        return buildHelpText();
      }
    };

    Object.defineProperty(mochi, "config", {
      enumerable: true,
      get: () => configProxy
    });

    Object.defineProperty(mochi, "state", {
      enumerable: true,
      get: () => ({
        projectOpen: workspace.projectOpen.value,
        projectName: workspace.projectName.value,
        activeFile: workspace.activeFile.value?.path || null,
        openTabs: workspace.openTabs.value.map((t) => t.path),
        folders: [...workspace.folders.value],
        files: Object.values(workspace.files.value || {}).map((f) => f.path),
        cursor: {
          line: workspace.cursorLine.value,
          col: workspace.cursorCol.value
        },
        setup: {
          execMode: workspace.setupState.execMode,
          targetOs: workspace.setupState.targetOs,
          packages: [...workspace.setupState.packages]
        },
        mascots: {
          mood: mascots.mascotMood.value,
          berry: mascots.bubbleBerry.value,
          chan: mascots.bubbleChan.value
        },
        terminal: {
          open: terminal.isTerminalOpen.value,
          maximized: terminal.isTerminalMaximized.value,
          height: terminal.terminalHeight.value,
          activeTab: terminal.activeTerminal.value?.title || null,
          tabCount: terminal.terminals.value.length
        },
        activeModal: modals.activeModal.value
      })
    });

    const scopeConsole = {
      log: (...items) => logBuffer.push(items.map(formatOutputValue).join(" ")),
      info: (...items) => logBuffer.push(items.map(formatOutputValue).join(" ")),
      warn: (...items) => logBuffer.push(items.map(formatOutputValue).join(" ")),
      error: (...items) => logBuffer.push(items.map(formatOutputValue).join(" "))
    };

    return {
      mochi,
      scopeConsole,
      didClear: () => shouldClear
    };
  }

  function rewriteLeadingBinding(code) {
    return code.replace(
      /^\s*(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*=/,
      "__scope__.$1 ="
    );
  }

  exports.executeMochiCodeCommand = async function executeMochiCodeCommand(rawCommand, ctx) {
    const trimmed = String(rawCommand || "").trim();
    if (!trimmed) {
      return { ok: true, output: "", clearScreen: false };
    }

    const logBuffer = [];
    const { mochi, scopeConsole, didClear } = createMochiApi({
      ...ctx,
      logBuffer
    });

    if (trimmed === "clear" || trimmed === "cls") {
      return { ok: true, output: "", clearScreen: true };
    }
    if (trimmed === "help") {
      return { ok: true, output: mochi.help(), clearScreen: false };
    }
    if (trimmed === "ls") {
      return { ok: true, output: formatOutputValue(mochi.ls()), clearScreen: false };
    }

    const tab = ctx.tab;
    if (!tab.mochiScope) {
      tab.mochiScope = Object.create(null);
    }

    const scope = tab.mochiScope;
    scope.mochi = mochi;
    scope.config = mochi.config;
    scope.state = mochi.state;
    scope.help = mochi.help;
    scope.clear = mochi.clear;
    scope.ls = mochi.ls;
    scope.console = scopeConsole;
    scope.print = scopeConsole.log;
    scope.__scope__ = scope;

    const prepared = rewriteLeadingBinding(trimmed);

    try {
      let fn;
      try {
        fn = new Function("__scope__", `with (__scope__) { return (${prepared}); }`);
      } catch {
        fn = new Function("__scope__", `with (__scope__) { ${prepared} }`);
      }

      let result = fn(scope);
      if (result && typeof result.then === "function") {
        result = await result;
      }

      if (didClear()) {
        return { ok: true, output: "", clearScreen: true };
      }

      const chunks = [...logBuffer];
      const formatted = formatOutputValue(result);
      if (formatted !== "") {
        chunks.push(formatted);
      }

      return {
        ok: true,
        output: chunks.join("\n"),
        clearScreen: false
      };
    } catch (err) {
      return {
        ok: false,
        output: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        clearScreen: false
      };
    }
  };
});
