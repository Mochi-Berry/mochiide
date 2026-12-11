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
      "",
      "UI Inspection:",
      "  mochi.snapshot()                        state + open modal/menu, banners, focus, viewport",
      '  mochi.dom(".tab-item", 20)              Matching elements: text, rect, visible, value',
      '  mochi.click("Git") / (".sel")           Click by CSS selector or by visible text',
      '  mochi.fill(".pastel-input", "text")     Type into an input (fires input/change)',
      "  mochi.menu() / mochi.errors(30)         Open menu items / latest problems on this page",
      "",
      "Diagnostics (.ide/logs: boot.log, ide.log, parameter.log):",
      '  mochi.logs("parameter", "GAP|FAIL")     Tail a log, filtered by a regular expression',
      "  mochi.gaps()                            Missing / broken features (GAP.*) with counts",
      '  mochi.mark("drag test")                 Separator in all three logs before a repro',
      '  mochi.trace("verbose")                  Trace level: off | normal | verbose',
      "",
      "Host, Git & Search:",
      '  mochi.exec("ls -la")                    Shell command in the project folder',
      '  mochi.git("log --oneline -5")           git in the project folder',
      '  mochi.grep("TODO") / (/re/, 50)         Search the loaded project files',
      '  mochi.ext() / ("activate", "pub.id")    Extensions: list, activate, details',
      '  mochi.api("/api/scm/status")            Call any IDE route (body => POST)',
      "  mochi.mcp()                             Connect an agent (Claude Code) over MCP",
      '  mochi.agent("pesan")                    Send a message to the connected agent',
      "  mochi.agent()                           Agent bridge status + its recent commands",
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

  const traceApi = () => {
    try { return require("services/ideTrace"); } catch { return null; }
  };
  const traceDescribe = (el) => { const t = traceApi(); return t ? t.describe(el, 3) : el && el.tagName; };
  const traceProblems = (n) => { const t = traceApi(); return t && t.recentProblems ? t.recentProblems(n) : []; };
  const flushTrace = () => { const t = traceApi(); if (t) t.flush(false); };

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
        const r = await workspace.loadProject(String(name).trim());
        if (r && r.ok === false) throw new Error(r.error);
        return `Loaded project "${workspace.projectName.value}" — ${workspace.folders.value.length} folders, ${Object.keys(workspace.files.value || {}).length} files.`;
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

      /* ---------- UI inspection (also used by agents through MCP ide_inspector) ---------- */

      snapshot() {
        const doc = document;
        const txt = (el, n = 80) => (el ? el.textContent.replace(/\s+/g, " ").trim().slice(0, n) : null);
        const menu = doc.querySelector(".pastel-popup-menu");
        const modal = doc.querySelector(".pastel-modal");
        const focus = doc.activeElement;
        return {
          ...mochi.state,
          ui: {
            viewport: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
            mobile: doc.documentElement.classList.contains("mbb-mobile"),
            modal: modal ? txt(modal.querySelector(".modal-head"), 60) : null,
            menu: menu ? [...menu.querySelectorAll(".popup-item")].map((b) => txt(b, 30)) : null,
            banners: [...doc.querySelectorAll(".search-error-banner, .search-status-banner")].map((b) => txt(b, 200)).filter(Boolean),
            focused: focus && focus !== doc.body ? traceDescribe(focus) : null,
            extraKeys: doc.documentElement.classList.contains("mbb-xkeys-on")
          },
          recentProblems: traceProblems(10)
        };
      },

      dom(selector = "body", limit = 20) {
        const els = [...document.querySelectorAll(String(selector))].slice(0, Math.max(1, Number(limit) || 20));
        return els.map((el) => {
          const r = el.getBoundingClientRect();
          const cs = window.getComputedStyle(el);
          return {
            el: traceDescribe(el),
            text: el.textContent.replace(/\s+/g, " ").trim().slice(0, 100),
            rect: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`,
            visible: r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none",
            disabled: el.disabled || undefined,
            value: "value" in el && el.type !== "password" ? String(el.value).slice(0, 100) : undefined
          };
        });
      },

      /** click a CSS selector, or the first button/link/menu item whose text contains the words */
      click(target) {
        const t = String(target || "").trim();
        if (!t) throw new Error('Usage: mochi.click(".selector") or mochi.click("Button text")');
        let el = null;
        try { el = document.querySelector(t); } catch { el = null; }
        if (!el) {
          const low = t.toLowerCase();
          el = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab], .popup-item, .tool-pill, .choice-chip, .tree-row, .tab-item")]
            .find((b) => b.offsetParent !== null && (b.textContent || b.title || "").toLowerCase().includes(low));
        }
        if (!el) throw new Error(`Nothing to click for: ${t}`);
        el.click();
        return `Clicked ${traceDescribe(el)}${el.textContent.trim() ? ` "${el.textContent.replace(/\s+/g, " ").trim().slice(0, 40)}"` : ""}`;
      },

      /** type into an input/textarea (fires input + change like the keyboard would) */
      fill(selector, value) {
        const el = document.querySelector(String(selector));
        if (!el || !("value" in el)) throw new Error(`No input for: ${selector}`);
        el.focus();
        el.value = String(value ?? "");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return `Filled ${traceDescribe(el)} (${el.value.length} chars)`;
      },

      menu() {
        const m = document.querySelector(".pastel-popup-menu");
        return m ? [...m.querySelectorAll(".popup-item")].map((b) => b.textContent.replace(/\s+/g, " ").trim()) : "No menu open.";
      },

      /** latest GAP.* / failed API / console.error lines of this page */
      errors(n = 30) {
        const list = traceProblems(n);
        return list.length ? list.join("\n") : "No problems recorded on this page.";
      },

      /* ---------- diagnostics: .ide/logs ---------- */

      async logs(file = "parameter", opts = {}) {
        const o = typeof opts === "string" ? { grep: opts } : opts || {};
        const q = new URLSearchParams({ file: String(file), tail: String(o.tail || 80), grep: o.grep || "" });
        const j = await (await fetch(`/api/debug/logs?${q}`)).json();
        if (!j.ok) throw new Error(j.error || "log not readable");
        return `${j.file} (${j.totalLines} lines)\n${j.lines.join("\n")}`;
      },

      async gaps() {
        flushTrace();
        const j = await (await fetch("/api/debug/summary")).json();
        if (!j.gaps.length) return "No feature gaps recorded since the server started.";
        return [
          `API ${j.api.total} calls · ${j.api.failed} failed · ${j.api.errors} errors · ${j.api.slow} slow`,
          ...j.gaps.map((g) => `${g.kind.padEnd(15)} ${g.detail}  ×${g.count}${g.extension ? `  [${g.extension}]` : ""}`)
        ].join("\n");
      },

      async mark(label = "reproduce") {
        flushTrace();
        const j = await (await fetch("/api/debug/mark", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: String(label) }) })).json();
        return j.line || "marked";
      },

      trace(levelName) {
        const t = require("services/ideTrace");
        if (levelName === undefined) return `trace level: ${t.getLevel()} (off | normal | verbose)`;
        return `trace level set to ${t.setLevel(levelName)} — reload the IDE to apply.`;
      },

      /* ---------- host: shell, git, search ---------- */

      async exec(command, opts = {}) {
        const cwd = opts.cwd || (workspace.projectSource && workspace.projectSource.value) || undefined;
        const j = await apiClient.execTerminalCommand({ shellMode: "sh", command: String(command), cwd, timeoutMs: opts.timeoutMs || 60000 });
        const out = String(j.output ?? j.stdout ?? "").replace(/\s+$/, "");
        if (j.ok === false && opts.throw !== false) throw new Error(`exit ${j.exitCode ?? "?"}\n${out}`);
        return out || `(exit ${j.exitCode ?? 0}, no output)`;
      },

      git(args = "status --short --branch") {
        return mochi.exec(`git ${args}`, { timeoutMs: 120000, throw: false });
      },

      /** search the text of the loaded project files: mochi.grep("TODO") or mochi.grep(/fetch\(/) */
      grep(pattern, limit = 100) {
        const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        const hits = [];
        let lazy = 0;
        for (const f of Object.values(workspace.files.value || {})) {
          if (f.lazyContent) { lazy += 1; continue; }
          const lines = String(f.content || "").split("\n");
          for (let i = 0; i < lines.length && hits.length < limit; i += 1) {
            if (re.test(lines[i])) hits.push(`${f.path}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
          }
          if (hits.length >= limit) break;
        }
        if (lazy) hits.push(`(${lazy} large/unopened files not searched — use mochi.exec("grep -rn ..."))`);
        return hits.length ? hits.join("\n") : "No match.";
      },

      /* ---------- extensions, raw API, agents ---------- */

      async ext(action = "list", id) {
        if (action === "list") {
          const j = await apiClient.getExtensions();
          const list = (j && (j.extensions || j)) || [];
          return Array.isArray(list) ? list.map((e) => `${e.id}@${e.version}${e.enabled === false ? " (disabled)" : ""}`) : j;
        }
        if (!id) throw new Error('Usage: mochi.ext("activate" | "details", "publisher.name")');
        if (action === "activate") return apiClient.activateExtension(id);
        if (action === "details") return (await fetch(`/api/extensions/details?id=${encodeURIComponent(id)}`)).json();
        throw new Error(`Unknown action: ${action}`);
      },

      /** call any IDE route: mochi.api("/api/scm/status") or mochi.api("/api/x", { a: 1 }, "POST") */
      async api(path, body, method) {
        const m = (method || (body !== undefined ? "POST" : "GET")).toUpperCase();
        const res = await fetch(String(path), {
          method: m,
          headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const raw = await res.text();
        try { return { status: res.status, body: JSON.parse(raw) }; } catch { return { status: res.status, body: raw.slice(0, 4000) }; }
      },

      /**
       * talk to the connected agent: mochi.agent("the menu is cut off at the bottom") sends a
       * message (MCP tool ide_inspector_inbox); mochi.agent() shows the agent's recent commands
       */
      async agent(message) {
        const bridgeApi = require("services/agentBridge");
        if (message !== undefined && String(message).trim()) {
          const j = await bridgeApi.say(message);
          return j.ok ? `📨 Sent to the agent (${j.unread} unread). It reads it with ide_inspector_inbox.` : `Not sent: ${j.error}`;
        }
        const h = await bridgeApi.history();
        const lines = [`agent bridge: ${h.uiConnected ? "connected" : "not connected"} · ${h.unread} unread message(s) for the agent`];
        for (const job of h.jobs) lines.push(`${job.ok ? "✓" : "✗"} ${job.at.slice(11, 19)} ${job.code}  (${job.ms} ms)`);
        if (!h.jobs.length) lines.push("(the agent has not run anything yet)");
        return lines.join("\n");
      },

      /** how to connect an agent (Claude Code ...) to this IDE over MCP */
      async mcp() {
        const j = await (await fetch("/api/agent/mcp-info")).json();
        return [
          `MCP endpoint : ${j.url}`,
          `tools        : ${j.tools.join(", ")}`,
          `UI bridge    : ${j.uiConnected ? "connected" : "not connected"}`,
          "",
          "Claude Code:",
          `  ${j.claudeCode}`,
          "Android from a PC: adb forward tcp:3001 tcp:3001 first."
        ].join("\n");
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
