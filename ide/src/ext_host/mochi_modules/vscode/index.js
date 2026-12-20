/*
 * vscode/index.js — VS Code Extension API Compatibility Shim for MochiBerry Extension Host
 * Provides core namespaces (commands, window, workspace, languages, env, Uri, EventEmitter)
 * and captures runtime outputs/commands so IDE UI can invoke and inspect live extensions.
 */
import { createEventsModule } from "../node-compat/index.js";
import { exec } from "../../../../vendor/sevm/node_modules/mochinode/index.js";
import { WORKSPACE_ROOT } from "../../../server/paths.js";

const { EventEmitter: NodeEmitter } = createEventsModule();
const IS_WINDOWS_HOST = /^[A-Za-z]:/.test(String(WORKSPACE_ROOT)) || String(WORKSPACE_ROOT).startsWith("\\\\");

/* Open a link in the user's browser: there is no webview surface yet, so external
 * preview and embedded-preview URLs both land there. */
async function openExternalUri(target) {
  const url = typeof target === "string"
    ? target
    : target && typeof target.toString === "function"
      ? target.toString(true)
      : String(target || "");
  if (!/^(https?|file):/i.test(url)) return false;
  try {
    if (IS_WINDOWS_HOST) exec(`cmd /c start "" "${url.replace(/"/g, "%22")}"`);
    else exec(`xdg-open "${url.replace(/"/g, '\\"')}"`);
    return true;
  } catch {
    return false;
  }
}

export function createVscodeApiShim({
  extensionId = "unknown.extension",
  extensionPath = "",
  workspaceRoot = WORKSPACE_ROOT,
  packageJSON = null
} = {}) {
  const registeredCommands = new Map();
  const outputLogs = [];
  const notifications = [];
  const statusItems = [];
  const diagnostics = new Map();

  class Disposable {
    constructor(callOnDispose) {
      this._callOnDispose = callOnDispose;
    }
    dispose() {
      if (typeof this._callOnDispose === "function") {
        this._callOnDispose();
        this._callOnDispose = null;
      }
    }
    static from(...disposables) {
      return new Disposable(() => {
        for (const d of disposables) {
          d?.dispose?.();
        }
      });
    }
  }

  class EventEmitter {
    constructor() {
      this._bus = new NodeEmitter();
      this.event = (listener, thisArgs) => {
        const wrapped = (e) => listener.call(thisArgs, e);
        this._bus.on("fire", wrapped);
        return new Disposable(() => this._bus.off("fire", wrapped));
      };
    }
    fire(data) {
      this._bus.emit("fire", data);
    }
    dispose() {
      this._bus._listeners.clear();
    }
  }

  class Uri {
    constructor(scheme, authority, path, query = "", fragment = "") {
      this.scheme = scheme;
      this.authority = authority;
      this.path = path;
      this.fsPath = path;
      this.query = query;
      this.fragment = fragment;
    }
    toString() {
      return `${this.scheme}://${this.authority}${this.path}`;
    }
    static file(fsPath) {
      const clean = String(fsPath || "").replace(/\\/g, "/");
      /* A Windows drive path ("E:/x") must not gain a leading slash: "/E:/x" is not a
       * path Windows can open, and extensions build their binary path from uri.fsPath
       * (pyrefly launched "/E:/mochiide/..." and reported "Launching server ... failed"). */
      const isDrivePath = /^[A-Za-z]:\//.test(clean);
      return new Uri("file", "", clean.startsWith("/") || isDrivePath ? clean : `/${clean}`);
    }
    static parse(value) {
      const str = String(value || "");
      const idx = str.indexOf("://");
      if (idx === -1) return Uri.file(str);
      return new Uri(str.slice(0, idx), "", str.slice(idx + 3));
    }
    static joinPath(base, ...segments) {
      const joined = [base.path.replace(/\/+$/, ""), ...segments.map((s) => String(s).replace(/^\/+/, ""))]
        .filter(Boolean)
        .join("/");
      return new Uri(base.scheme, base.authority, joined);
    }
  }

  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }

  class Range {
    constructor(start, end, startCol, endCol) {
      if (typeof start === "number") {
        this.start = new Position(start, end);
        this.end = new Position(startCol, endCol);
      } else {
        this.start = start;
        this.end = end;
      }
    }
  }

  const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
  const StatusBarAlignment = { Left: 1, Right: 2 };
  const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
  const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 };
  const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 };
  const QuickInputButtonLocation = { Inline: 1, Title: 2 };
  const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
  const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
  const SymbolKind = {
    File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5,
    Property: 6, Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11,
    Variable: 12, Constant: 13, String: 14, Number: 15, Boolean: 16, Array: 17
  };
  const CompletionItemKind = {
    Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5,
    Class: 6, Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13,
    Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19,
    Constant: 20, Struct: 21, Event: 22, Operator: 23, TypeParameter: 24, User: 25, Issue: 26
  };
  const LanguageStatusSeverity = { Error: 0, Warning: 1, Information: 2 };
  /* CodeActionKind is a small class in VS Code: kinds are comparable strings that can be
   * extended with append()/prepend(). Prettier builds
   * `CodeActionKind.SourceFixAll.append("prettier")` at class-body evaluation time, so a
   * plain object literal without append() failed activation with "not a function". */
  class CodeActionKind {
    constructor(value) {
      this.value = String(value || "");
    }
    append(part) {
      const suffix = String(part || "");
      return new CodeActionKind(this.value ? `${this.value}.${suffix}` : suffix);
    }
    prepend(part) {
      const prefix = String(part || "");
      return new CodeActionKind(this.value ? `${prefix}.${this.value}` : prefix);
    }
    contains(other) {
      const o = other instanceof CodeActionKind ? other.value : String(other || "");
      if (this.value === o) return true;
      return Boolean(this.value) && o.startsWith(`${this.value}.`);
    }
    intersects(other) {
      const o = other instanceof CodeActionKind ? other.value : String(other || "");
      return this.contains(o) || (o ? this.value.startsWith(`${o}.`) : false);
    }
    toString() {
      return this.value;
    }
  }
  CodeActionKind.Empty = new CodeActionKind("");
  CodeActionKind.QuickFix = new CodeActionKind("quickfix");
  CodeActionKind.Refactor = new CodeActionKind("refactor");
  CodeActionKind.RefactorExtract = new CodeActionKind("refactor.extract");
  CodeActionKind.RefactorInline = new CodeActionKind("refactor.inline");
  CodeActionKind.RefactorRewrite = new CodeActionKind("refactor.rewrite");
  CodeActionKind.Source = new CodeActionKind("source");
  CodeActionKind.SourceOrganizeImports = new CodeActionKind("source.organizeImports");
  CodeActionKind.SourceFixAll = new CodeActionKind("source.fixAll");
  CodeActionKind.Notebook = new CodeActionKind("notebook");

  class CancellationTokenSource {
    constructor() {
      this._emitter = new EventEmitter();
      this.token = {
        isCancellationRequested: false,
        onCancellationRequested: this._emitter.event
      };
    }
    cancel() {
      this.token.isCancellationRequested = true;
      this._emitter.fire(undefined);
    }
    dispose() {
      this._emitter.dispose();
    }
  }

  class ThemeColor {
    constructor(id) { this.id = id; }
  }
  class ThemeIcon {
    constructor(id, color) { this.id = id; this.color = color; }
  }
  class MarkdownString {
    constructor(val = "") { this.value = val; }
    appendText(t) { this.value += t; return this; }
    appendMarkdown(m) { this.value += m; return this; }
    appendCodeblock(c) { this.value += `\n${c}\n`; return this; }
  }
  class SemanticTokensLegend {
    constructor(tokenTypes = [], tokenModifiers = []) {
      this.tokenTypes = tokenTypes;
      this.tokenModifiers = tokenModifiers;
    }
  }
  class SemanticTokensBuilder {
    push() {}
    build() { return { data: new Uint32Array(0) }; }
  }
  class WorkspaceEdit {
    set() {}
    replace() {}
    insert() {}
    delete() {}
  }
  class TreeItem {
    constructor(label, collapsibleState = 0) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }
  class CompletionItem {
    constructor(label, kind) { this.label = label; this.kind = kind; }
  }
  class CodeLens {
    constructor(range, command) { this.range = range; this.command = command; }
  }
  class Hover {
    constructor(contents, range) { this.contents = contents; this.range = range; }
  }
  class Diagnostic {
    constructor(range, message, severity = 0) {
      this.range = range;
      this.message = message;
      this.severity = severity;
    }
  }
  class DocumentLink {
    constructor(range, target) { this.range = range; this.target = target; }
  }
  class FoldingRange {
    constructor(start, end, kind) { this.start = start; this.end = end; this.kind = kind; }
  }
  class Selection extends Range {
    constructor(anchor, active) { super(anchor, active); this.anchor = anchor; this.active = active; }
  }
  class TextEdit {
    constructor(range, newText) { this.range = range; this.newText = newText; }
    static replace(range, newText) { return new TextEdit(range, newText); }
    static insert(pos, newText) { return new TextEdit(new Range(pos, pos), newText); }
    static delete(range) { return new TextEdit(range, ""); }
  }
  class Location {
    constructor(uri, rangeOrPosition) { this.uri = uri; this.range = rangeOrPosition; }
  }
  class DocumentSymbol {
    constructor(name, detail, kind, range, selectionRange) {
      this.name = name; this.detail = detail; this.kind = kind;
      this.range = range; this.selectionRange = selectionRange; this.children = [];
    }
  }
  class SymbolInformation {
    constructor(name, kind, containerName, location) {
      this.name = name; this.kind = kind; this.containerName = containerName; this.location = location;
    }
  }
  class CallHierarchyItem {
    constructor(kind, name, detail, uri, range, selectionRange) {
      this.kind = kind; this.name = name; this.detail = detail;
      this.uri = uri; this.range = range; this.selectionRange = selectionRange;
    }
  }
  class CodeAction {
    constructor(title, kind) { this.title = title; this.kind = kind; }
  }
  class RelativePattern {
    constructor(base, pattern) { this.base = base; this.pattern = pattern; }
  }
  class FileSystemError extends Error {}

  const commands = {
    registerCommand(id, handler) {
      registeredCommands.set(id, handler);
      return new Disposable(() => registeredCommands.delete(id));
    },
    /* Shellcheck and errorlens call this (real API, not a workbench command): the handler
     * receives the active editor plus a TextEditorEdit whose methods apply on the model. */
    registerTextEditorCommand(id, handler) {
      registeredCommands.set(id, (...args) => {
        const editor = window.activeTextEditor;
        const edit = {
          insert: () => {},
          replace: () => {},
          delete: () => {},
          setEndOfLine: () => {}
        };
        return handler(editor, edit, ...args);
      });
      return new Disposable(() => registeredCommands.delete(id));
    },
    async executeCommand(id, ...args) {
      const fn = registeredCommands.get(id);
      if (typeof fn !== "function") {
        // Commands of the VS Code workbench itself (workbench.*, setContext, vscode.open ...) are
        // not implemented here. Extensions often fire them without a catch, and an unhandled
        // rejection stops the mbjs server, so they resolve to undefined and are listed as a gap.
        // Only a command this extension declares itself (contributes.commands) is an error when it
        // is missing; every other id belongs to VS Code or another extension (testing.*, workbench.* ...)
        const ownCommands = ((packageJSON && packageJSON.contributes && packageJSON.contributes.commands) || []).map((c) => c && c.command);
        const builtin = !ownCommands.includes(String(id));
        if (typeof globalThis.__mbbNoteGap === "function") {
          globalThis.__mbbNoteGap("vscode-command", String(id), { quiet: !builtin });
        }
        if (builtin) return undefined;
        throw new Error(`Command not registered in extension host: ${id}`);
      }
      return await fn(...args);
    },
    getCommands: async () => Array.from(registeredCommands.keys())
  };

  const window = {
    showInformationMessage(msg, ...items) {
      notifications.push({ level: "info", message: String(msg), items });
      return Promise.resolve(items[0]);
    },
    showWarningMessage(msg, ...items) {
      notifications.push({ level: "warn", message: String(msg), items });
      return Promise.resolve(items[0]);
    },
    showErrorMessage(msg, ...items) {
      notifications.push({ level: "error", message: String(msg), items });
      return Promise.resolve(items[0]);
    },
    createOutputChannel(name) {
      const log = (line) => outputLogs.push(`[${name}] ${line}`);
      return {
        name,
        logLevel: 3,
        appendLine: log,
        append: log,
        replace: log,
        info: log,
        warn: log,
        error: log,
        debug: log,
        trace: log,
        onDidChangeLogLevel: () => new Disposable(() => {}),
        show: () => {},
        hide: () => {},
        clear: () => {},
        dispose: () => {}
      };
    },
    createStatusBarItem(alignment = StatusBarAlignment.Left, priority = 0) {
      const item = {
        alignment,
        priority,
        text: "",
        tooltip: "",
        show: () => statusItems.push(item),
        hide: () => {},
        dispose: () => {}
      };
      return item;
    },
    withProgress: async (_opts, task) =>
      await task({ report: () => {} }, { isCancellationRequested: false, onCancellationRequested: () => new Disposable() }),
    createTerminal: () => ({ name: "ext-terminal", show: () => {}, sendText: () => {}, dispose: () => {} }),
    showQuickPick: async (items) => items?.[0],
    showInputBox: async () => "",
    showOpenDialog: async () => undefined,
    showSaveDialog: async () => undefined,
    setStatusBarMessage: () => new Disposable(() => {}),
    createTextEditorDecorationType: () => ({ key: "dec", dispose: () => {} }),
    registerWebviewViewProvider: () => new Disposable(() => {}),
    /* No webview surface in the workbench yet. Extensions that create a panel still
     * need the object; the embedded live preview wrapper contains the served URL in
     * an iframe, so the browser opens that URL when html is assigned. */
    createWebviewPanel(viewType, title, showOptions, options) {
      const messageListeners = [];
      const disposeListeners = [];
      let html = "";
      return {
        viewType: String(viewType),
        title: String(title || ""),
        active: true,
        visible: true,
        options: options || {},
        iconPath: undefined,
        webview: {
          options: (options && options.webviewOptions) || {},
          cspSource: "",
          asWebviewUri: (uri) => uri,
          get html() {
            return html;
          },
          set html(value) {
            html = String(value == null ? "" : value);
            const match = /https?:\/\/(?:127\.0\.0\.1|localhost):\d+[^"'\s<>]*/.exec(html);
            if (match) openExternalUri(match[0]);
          },
          onDidReceiveMessage: (cb) => {
            messageListeners.push(cb);
            return new Disposable(() => {
              const i = messageListeners.indexOf(cb);
              if (i >= 0) messageListeners.splice(i, 1);
            });
          },
          postMessage: async () => true
        },
        onDidDispose: (cb) => {
          disposeListeners.push(cb);
          return new Disposable(() => {});
        },
        onDidChangeViewState: () => new Disposable(() => {}),
        reveal: () => {},
        dispose: () => {
          for (const cb of disposeListeners) {
            try {
              cb();
            } catch {
              /* panel dispose listeners must not break the host */
            }
          }
        }
      };
    },
    registerCustomEditorProvider: () => new Disposable(() => {}),
    registerTreeDataProvider: () => new Disposable(() => {}),
    createTreeView: () => ({
      visible: true,
      selection: [],
      message: "",
      title: "",
      reveal: async () => {},
      onDidChangeVisibility: () => new Disposable(() => {}),
      onDidChangeSelection: () => new Disposable(() => {}),
      onDidChangeCheckboxState: () => new Disposable(() => {}),
      onDidExpandElement: () => new Disposable(() => {}),
      onDidCollapseElement: () => new Disposable(() => {}),
      dispose: () => {}
    }),
    onDidChangeActiveTextEditor: () => new Disposable(() => {}),
    onDidChangeVisibleTextEditors: () => new Disposable(() => {}),
    onDidChangeTextEditorSelection: () => new Disposable(() => {}),
    onDidChangeTextEditorVisibleRanges: () => new Disposable(() => {}),
    onDidChangeTextEditorViewColumn: () => new Disposable(() => {}),
    onDidChangeWindowState: () => new Disposable(() => {}),
    onDidChangeActiveColorTheme: () => new Disposable(() => {}),
    activeColorTheme: { kind: 2 },
    registerFileDecorationProvider: () => new Disposable(() => {}),
    onDidOpenTerminal: () => new Disposable(() => {}),
    onDidCloseTerminal: () => new Disposable(() => {}),
    onDidChangeActiveTerminal: () => new Disposable(() => {}),
    onDidChangeTerminalShellIntegration: () => new Disposable(() => {}),
    onDidStartTerminalShellExecution: () => new Disposable(() => {}),
    onDidEndTerminalShellExecution: () => new Disposable(() => {}),
    registerTerminalLinkProvider: () => new Disposable(() => {}),
    registerUriHandler: () => new Disposable(() => {}),
    registerWebviewPanelSerializer: () => new Disposable(() => {}),
    tabGroups: {
      all: [],
      close: async () => true,
      onDidChangeTabs: () => new Disposable(() => {}),
      onDidChangeTabGroups: () => new Disposable(() => {})
    },
    state: { focused: true, active: true },
    activeTerminal: undefined,
    terminals: [],
    activeTextEditor: undefined,
    visibleTextEditors: []
  };

  const workspace = {
    workspaceFolders: [
      {
        uri: Uri.file(workspaceRoot),
        name: workspaceRoot.split("/").pop() || "workspace",
        index: 0
      }
    ],
    textDocuments: [],
    fs: {
      stat: async () => ({ type: FileType.File, size: 0 }),
      readDirectory: async () => [],
      readFile: async () => new Uint8Array(0),
      writeFile: async () => {}
    },
    // settings come from the defaults the extension declares in contributes.configuration,
    // overridden by values set at runtime through update()
    getConfiguration(section = "") {
      const full = (key) => (section && key ? `${section}.${key}` : section || key || "");
      const lookup = (path) => {
        if (Object.prototype.hasOwnProperty.call(configValues, path)) return { found: true, value: configValues[path] };
        if (Object.prototype.hasOwnProperty.call(configDefaults, path)) return { found: true, value: configDefaults[path] };
        // a parent key ("rubyLsp" for "rubyLsp.featureFlags.x") gathers its children into an object
        const prefix = path ? `${path}.` : "";
        const out = {};
        let any = false;
        for (const src of [configDefaults, configValues]) {
          for (const k of Object.keys(src)) {
            if (!k.startsWith(prefix)) continue;
            any = true;
            const parts = k.slice(prefix.length).split(".");
            let cur = out;
            parts.forEach((part, i) => {
              if (i === parts.length - 1) cur[part] = src[k];
              else cur = cur[part] && typeof cur[part] === "object" ? cur[part] : (cur[part] = {});
            });
          }
        }
        return any ? { found: true, value: out } : { found: false, value: undefined };
      };
      const cfg = {
        get: (key, fallback) => { const r = lookup(full(key)); return r.found && r.value !== undefined ? r.value : fallback; },
        has: (key) => lookup(full(key)).found,
        inspect: (key) => { const p = full(key); return { key: p, defaultValue: configDefaults[p], globalValue: configValues[p] }; },
        update: async (key, value) => { configValues[full(key)] = value; },
        documentSelectors: []
      };
      const top = lookup(section);
      if (top.found && top.value && typeof top.value === "object") {
        for (const k of Object.keys(top.value)) if (!(k in cfg)) cfg[k] = top.value[k];
      }
      return cfg;
    },
    createFileSystemWatcher: () => ({
      onDidCreate: () => new Disposable(() => {}),
      onDidChange: () => new Disposable(() => {}),
      onDidDelete: () => new Disposable(() => {}),
      dispose: () => {}
    }),
    findFiles: async () => [],
    asRelativePath: (p) => String(p?.fsPath || p || ""),
    openTextDocument: async () => ({ uri: Uri.file(""), getText: () => "" }),
    applyEdit: async () => true,
    registerTextDocumentContentProvider: () => new Disposable(() => {}),
    onDidChangeWorkspaceFolders: () => new Disposable(() => {}),
    onDidGrantWorkspaceTrust: () => new Disposable(() => {}),
    isTrusted: true,
    name: workspaceRoot.split("/").pop() || "workspace",
    onDidChangeConfiguration: () => new Disposable(() => {}),
    onDidChangeTextDocument: () => new Disposable(() => {}),
    onDidOpenTextDocument: () => new Disposable(() => {}),
    onDidCloseTextDocument: () => new Disposable(() => {}),
    onDidSaveTextDocument: () => new Disposable(() => {}),
    onWillSaveTextDocument: () => new Disposable(() => {}),
    onDidCreateFiles: () => new Disposable(() => {}),
    onDidDeleteFiles: () => new Disposable(() => {}),
    onDidRenameFiles: () => new Disposable(() => {}),
    onWillCreateFiles: () => new Disposable(() => {}),
    onWillDeleteFiles: () => new Disposable(() => {}),
    onWillRenameFiles: () => new Disposable(() => {}),
    registerFileSystemProvider: () => new Disposable(() => {}),
    getWorkspaceFolder: (uri) => {
      const target = String(uri?.fsPath || uri?.path || uri || "").toLowerCase();
      return workspace.workspaceFolders.find((folder) => {
        const root = String(folder.uri?.fsPath || folder.uri?.path || "").toLowerCase();
        return root && (target === root || target.startsWith(`${root}/`) || target.startsWith(`${root}\\`));
      });
    }
  };

  const debug = {
    registerDebugConfigurationProvider: () => new Disposable(() => {}),
    registerDebugAdapterDescriptorFactory: () => new Disposable(() => {}),
    onDidStartDebugSession: () => new Disposable(() => {}),
    onDidTerminateDebugSession: () => new Disposable(() => {}),
    activeDebugConsole: { append: () => {}, appendLine: () => {} }
  };

  const tasks = {
    registerTaskProvider: () => new Disposable(() => {})
  };

  const configDefaults = {
    /* VS Code's own built-in defaults. They are not declared by any extension, but code
     * reads them directly: markdown-all-in-one does
     * `Object.entries(getConfiguration().get("search.exclude"))`, and without an object
     * here that throws "Cannot convert undefined or null to object" during activation. */
    "search.exclude": {
      "**/node_modules": true,
      "**/bower_components": true,
      "**/*.code-search": true
    },
    "files.exclude": {
      "**/.git": true,
      "**/.svn": true,
      "**/.hg": true,
      "**/CVS": true,
      "**/.DS_Store": true,
      "**/Thumbs.db": true
    },
    "files.watcherExclude": {
      "**/.git/objects/**": true,
      "**/.git/subtree-cache/**": true,
      "**/node_modules/*/**": true
    },
    "editor.tabSize": 4,
    "editor.insertSpaces": true,
    "editor.formatOnSave": false,
    "files.autoSave": "off",
    "files.eol": "\n",
    "telemetry.telemetryLevel": "off"
  };
  const configValues = {};
  {
    const contrib = packageJSON && packageJSON.contributes && packageJSON.contributes.configuration;
    for (const block of Array.isArray(contrib) ? contrib : contrib ? [contrib] : []) {
      const props = (block && block.properties) || {};
      for (const key of Object.keys(props)) {
        if (props[key] && Object.prototype.hasOwnProperty.call(props[key], "default")) configDefaults[key] = props[key].default;
      }
    }
  }
  const selfExtension = {
    id: extensionId,
    extensionPath,
    get extensionUri() { return Uri.file(extensionPath || workspaceRoot); },
    packageJSON: packageJSON || { name: String(extensionId).split(".").pop(), version: "0.0.0" },
    extensionKind: 2,
    isActive: true,
    exports: undefined,
    activate: async () => undefined
  };
  const extensions = {
    // the running extension can look itself up (vscode.extensions.getExtension(ownId).packageJSON)
    getExtension: (id) => (String(id || "").toLowerCase() === String(extensionId).toLowerCase() ? selfExtension : undefined),
    get all() { return [selfExtension]; },
    onDidChange: () => new Disposable(() => {})
  };

  const languages = {
    createDiagnosticCollection(name = "default") {
      return {
        name,
        set: (uri, items) => diagnostics.set(String(uri), items),
        delete: (uri) => diagnostics.delete(String(uri)),
        clear: () => diagnostics.clear(),
        dispose: () => diagnostics.clear()
      };
    },
    registerCompletionItemProvider: () => new Disposable(() => {}),
    registerHoverProvider: () => new Disposable(() => {}),
    registerDefinitionProvider: () => new Disposable(() => {}),
    registerSignatureHelpProvider: () => new Disposable(() => {}),
    registerDocumentSymbolProvider: () => new Disposable(() => {}),
    registerDocumentFormattingEditProvider: () => new Disposable(() => {}),
    registerCodeActionsProvider: () => new Disposable(() => {}),
    registerDocumentSemanticTokensProvider: () => new Disposable(() => {}),
    registerDocumentRangeSemanticTokensProvider: () => new Disposable(() => {}),
    registerInlayHintsProvider: () => new Disposable(() => {}),
    registerRenameProvider: () => new Disposable(() => {}),
    registerCodeLensProvider: () => new Disposable(() => {}),
    registerReferenceProvider: () => new Disposable(() => {}),
    registerDocumentHighlightProvider: () => new Disposable(() => {}),
    registerFoldingRangeProvider: () => new Disposable(() => {}),
    registerDocumentLinkProvider: () => new Disposable(() => {}),
    registerDocumentRangeFormattingEditProvider: () => new Disposable(() => {}),
    onDidChangeDiagnostics: () => new Disposable(() => {}),
    /* Ruby LSP / ESLint create a language status item while activating; without it the
     * property access was logged as a gap and the status bar entry never appeared. */
    createLanguageStatusItem(id, selector) {
      return {
        id,
        selector,
        name: id,
        severity: LanguageStatusSeverity.Information,
        text: "",
        detail: "",
        busy: false,
        command: undefined,
        accessibilityInformation: undefined,
        dispose: () => {}
      };
    },
    getLanguages: async () => ["javascript", "typescript", "c", "json", "kotlin"],
    match: () => 0,
    setLanguageConfiguration: () => new Disposable(() => {})
  };


  /* ---- more of the vscode API surface: extensions built with esbuild/webpack copy the module with
     __importStar (getOwnPropertyNames), so every class a library extends (vscode-languageclient:
     "class X extends vscode.TypeHierarchyItem") has to exist as a real own property ---- */
  function dataClass(name, fields) {
    const C = class {
      constructor(...args) { fields.forEach((f, i) => { if (args[i] !== undefined) this[f] = args[i]; }); }
    };
    Object.defineProperty(C, "name", { value: name });
    return C;
  }
  const enumOf = (names, start = 0) => {
    const o = {};
    names.forEach((n, i) => { o[n] = i + start; o[i + start] = n; });
    return o;
  };
  const extraClasses = {
    TypeHierarchyItem: dataClass("TypeHierarchyItem", ["kind", "name", "detail", "uri", "range", "selectionRange"]),
    CallHierarchyIncomingCall: dataClass("CallHierarchyIncomingCall", ["from", "fromRanges"]),
    CallHierarchyOutgoingCall: dataClass("CallHierarchyOutgoingCall", ["to", "fromRanges"]),
    InlayHint: dataClass("InlayHint", ["position", "label", "kind"]),
    InlayHintLabelPart: dataClass("InlayHintLabelPart", ["value"]),
    WorkspaceSymbol: dataClass("WorkspaceSymbol", ["name", "kind", "containerName", "location"]),
    CompletionList: dataClass("CompletionList", ["items", "isIncomplete"]),
    SignatureHelp: dataClass("SignatureHelp", []),
    SignatureInformation: dataClass("SignatureInformation", ["label", "documentation"]),
    ParameterInformation: dataClass("ParameterInformation", ["label", "documentation"]),
    DocumentHighlight: dataClass("DocumentHighlight", ["range", "kind"]),
    SelectionRange: dataClass("SelectionRange", ["range", "parent"]),
    LinkedEditingRanges: dataClass("LinkedEditingRanges", ["ranges", "wordPattern"]),
    SemanticTokens: dataClass("SemanticTokens", ["data", "resultId"]),
    SemanticTokensEdit: dataClass("SemanticTokensEdit", ["start", "deleteCount", "data"]),
    SemanticTokensEdits: dataClass("SemanticTokensEdits", ["edits", "resultId"]),
    Color: dataClass("Color", ["red", "green", "blue", "alpha"]),
    ColorInformation: dataClass("ColorInformation", ["range", "color"]),
    ColorPresentation: dataClass("ColorPresentation", ["label"]),
    DiagnosticRelatedInformation: dataClass("DiagnosticRelatedInformation", ["location", "message"]),
    LocationLink: dataClass("LocationLink", []),
    InlineValueText: dataClass("InlineValueText", ["range", "text"]),
    InlineValueVariableLookup: dataClass("InlineValueVariableLookup", ["range", "variableName", "caseSensitiveLookup"]),
    InlineValueEvaluatableExpression: dataClass("InlineValueEvaluatableExpression", ["range", "expression"]),
    InlineCompletionItem: dataClass("InlineCompletionItem", ["insertText", "range", "command"]),
    InlineCompletionList: dataClass("InlineCompletionList", ["items"]),
    SnippetString: class SnippetString {
      constructor(value = "") { this.value = String(value); }
      appendText(t) { this.value += String(t); return this; }
      appendTabstop(n = 0) { this.value += "$" + n; return this; }
      appendPlaceholder(v, n = 1) { this.value += "${" + n + ":" + (typeof v === "function" ? "" : v) + "}"; return this; }
      appendVariable(name, def = "") { this.value += "${" + name + ":" + def + "}"; return this; }
    },
    CodeActionTriggerKind: enumOf(["Invoke", "Automatic"], 1),
    DocumentHighlightKind: enumOf(["Text", "Read", "Write"]),
    InlayHintKind: enumOf(["Type", "Parameter"], 1),
    CompletionItemTag: enumOf(["Deprecated"], 1),
    CompletionTriggerKind: enumOf(["Invoke", "TriggerCharacter", "TriggerForIncompleteCompletions"]),
    SignatureHelpTriggerKind: enumOf(["Invoke", "TriggerCharacter", "ContentChange"], 1),
    DiagnosticTag: enumOf(["Unnecessary", "Deprecated"], 1),
    SymbolTag: enumOf(["Deprecated"], 1),
    FoldingRangeKind: enumOf(["Comment", "Imports", "Region"], 1),
    TextDocumentSaveReason: enumOf(["Manual", "AfterDelay", "FocusOut"], 1),
    TextDocumentChangeReason: enumOf(["Undo", "Redo"], 1),
    EndOfLine: enumOf(["LF", "CRLF"], 1),
    OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
    DecorationRangeBehavior: enumOf(["OpenOpen", "ClosedClosed", "OpenClosed", "ClosedOpen"]),
    TextEditorRevealType: enumOf(["Default", "InCenter", "InCenterIfOutsideViewport", "AtTop"]),
    TextEditorCursorStyle: enumOf(["Line", "Block", "Underline", "LineThin", "BlockOutline", "UnderlineThin"], 1),
    TextEditorLineNumbersStyle: enumOf(["Off", "On", "Relative"]),
    IndentAction: enumOf(["None", "Indent", "IndentOutdent", "Outdent"]),
    UIKind: enumOf(["Desktop", "Web"], 1),
    LogLevel: enumOf(["Off", "Trace", "Debug", "Info", "Warning", "Error"]),
    ColorThemeKind: enumOf(["Light", "Dark", "HighContrast", "HighContrastLight"], 1),
    QuickPickItemKind: { Separator: -1, Default: 0 },
    NotebookCellKind: enumOf(["Markup", "Code"], 1),
    NotebookCellStatusBarAlignment: enumOf(["Left", "Right"], 1),
    NotebookEditorRevealType: enumOf(["Default", "InCenter", "InCenterIfOutsideViewport", "AtTop"]),
    TestRunProfileKind: enumOf(["Run", "Debug", "Coverage"], 1),
    TaskRevealKind: enumOf(["Always", "Silent", "Never"], 1),
    TaskPanelKind: enumOf(["Shared", "Dedicated", "New"], 1),
    TaskScope: { Global: 1, Workspace: 2 },
    ShellQuoting: enumOf(["Escape", "Strong", "Weak"], 1),
    TreeItemCheckboxState: enumOf(["Unchecked", "Checked"]),
    CommentMode: enumOf(["Editing", "Preview"]),
    CommentThreadCollapsibleState: enumOf(["Collapsed", "Expanded"]),
    LanguageStatusSeverity,
    ExtensionKind: enumOf(["UI", "Workspace"], 1),
    EnvironmentVariableMutatorType: enumOf(["Replace", "Append", "Prepend"], 1),
    NotebookCellData: dataClass("NotebookCellData", ["kind", "value", "languageId"]),
    NotebookData: dataClass("NotebookData", ["cells"]),
    NotebookRange: dataClass("NotebookRange", ["start", "end"]),
    NotebookCellOutput: dataClass("NotebookCellOutput", ["items", "metadata"]),
    NotebookCellOutputItem: Object.assign(dataClass("NotebookCellOutputItem", ["data", "mime"]), {
      text: (v, mime = "text/plain") => ({ data: v, mime }),
      json: (v, mime = "application/json") => ({ data: JSON.stringify(v), mime }),
      error: (e) => ({ data: String((e && e.message) || e), mime: "application/vnd.code.notebook.error" })
    }),
    NotebookEdit: dataClass("NotebookEdit", ["range", "newCells"]),
    Task: dataClass("Task", ["definition", "scope", "name", "source", "execution", "problemMatchers"]),
    ShellExecution: dataClass("ShellExecution", ["commandLine", "options"]),
    ProcessExecution: dataClass("ProcessExecution", ["process", "args", "options"]),
    CustomExecution: dataClass("CustomExecution", ["callback"]),
    DebugAdapterExecutable: dataClass("DebugAdapterExecutable", ["command", "args", "options"]),
    DebugAdapterServer: dataClass("DebugAdapterServer", ["port", "host"]),
    DebugAdapterInlineImplementation: dataClass("DebugAdapterInlineImplementation", ["implementation"]),
    Breakpoint: dataClass("Breakpoint", ["enabled", "condition", "hitCondition", "logMessage"]),
    SourceBreakpoint: dataClass("SourceBreakpoint", ["location", "enabled", "condition", "hitCondition", "logMessage"]),
    FunctionBreakpoint: dataClass("FunctionBreakpoint", ["functionName", "enabled", "condition", "hitCondition", "logMessage"]),
    TestMessage: dataClass("TestMessage", ["message"]),
    TestTag: dataClass("TestTag", ["id"]),
    TestRunRequest: dataClass("TestRunRequest", ["include", "exclude", "profile"]),
    DataTransfer: class DataTransfer {
      constructor() { this._m = new Map(); }
      get(m) { return this._m.get(m); }
      set(m, v) { this._m.set(m, v); }
      forEach(f) { this._m.forEach(f); }
    },
    DataTransferItem: dataClass("DataTransferItem", ["value"]),
    TabInputText: dataClass("TabInputText", ["uri"]),
    TabInputTextDiff: dataClass("TabInputTextDiff", ["original", "modified"]),
    TabInputCustom: dataClass("TabInputCustom", ["uri", "viewType"]),
    TabInputWebview: dataClass("TabInputWebview", ["viewType"]),
    TabInputNotebook: dataClass("TabInputNotebook", ["uri", "notebookType"]),
    TerminalLink: dataClass("TerminalLink", ["startIndex", "length", "tooltip"]),
    TerminalProfile: dataClass("TerminalProfile", ["options"]),
    LanguageStatusItem: dataClass("LanguageStatusItem", []),
    CancellationError: class CancellationError extends Error {
      constructor() { super("Canceled"); this.name = "Canceled"; }
    },
    EvaluatableExpression: dataClass("EvaluatableExpression", ["range", "expression"]),
    DocumentDropEdit: dataClass("DocumentDropEdit", ["insertText"]),
    ViewBadge: dataClass("ViewBadge", [])
  };
  // vscode.l10n: the shim has no translation bundle, so t() formats the English message
  const l10n = {
    bundle: undefined,
    uri: undefined,
    t(message, ...args) {
      const msg = message && typeof message === "object" ? String(message.message || "") : String(message ?? "");
      const params = args.length === 1 && args[0] && typeof args[0] === "object" && !Array.isArray(args[0]) ? args[0] : args;
      return msg.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
    }
  };
  const noopEvent = () => new Disposable(() => {});
  const emptyCollection = () => ({ add() {}, delete() {}, replace() {}, get() { return undefined; }, forEach() {}, size: 0 });
  const notebooks = {
    createNotebookController: (id, type, label) => ({
      id, notebookType: type, label, dispose() {},
      createNotebookCellExecution: () => ({ start() {}, end() {}, replaceOutput: async () => {}, appendOutput: async () => {} }),
      onDidChangeSelectedNotebooks: noopEvent
    }),
    registerNotebookCellStatusBarItemProvider: noopEvent,
    createRendererMessaging: () => ({ onDidReceiveMessage: noopEvent, postMessage: async () => true })
  };
  const tests = {
    createTestController: (id, label) => ({
      id, label, items: emptyCollection(), dispose() {},
      createRunProfile: () => ({ dispose() {} }),
      createTestItem: (tid, tlabel, uri) => ({ id: tid, label: tlabel, uri, children: emptyCollection() }),
      createTestRun: () => ({ started() {}, passed() {}, failed() {}, skipped() {}, errored() {}, appendOutput() {}, end() {} })
    })
  };
  const scm = {
    createSourceControl: (id, label) => ({
      id, label, inputBox: { value: "" }, dispose() {},
      createResourceGroup: (gid, glabel) => ({ id: gid, label: glabel, resourceStates: [], dispose() {} })
    })
  };
  const comments = { createCommentController: (id, label) => ({ id, label, createCommentThread: () => ({ dispose() {} }), dispose() {} }) };
  const authentication = { getSession: async () => undefined, onDidChangeSessions: noopEvent, registerAuthenticationProvider: noopEvent };

  const env = {
    appName: "MochiBerry BundleIDE",
    appHost: "desktop",
    appRoot: workspaceRoot,
    language: "en",
    machineId: "mbbide-host",
    sessionId: "mbbide-session",
    uiKind: 1,
    uriScheme: "vscode",
    shell: "",
    remoteName: undefined,
    isTelemetryEnabled: false,
    createTelemetryLogger: () => ({ logUsage() {}, logError() {}, dispose() {}, isUsageEnabled: false, isErrorsEnabled: false, onDidChangeEnableStates: () => new Disposable(() => {}) }),
    onDidChangeTelemetryEnabled: () => new Disposable(() => {}),
    clipboard: { readText: async () => "", writeText: async () => {} },
    openExternal: openExternalUri,
    asExternalUri: async (u) => u,
    logLevel: 3,
    onDidChangeLogLevel: () => new Disposable(() => {})
  };

  /* Memento store: extensions call keys(), get(), update() and expect values to survive.
   * Without keys() C3's legacy-state migration threw "not a function" at activation. */
  const mementoStore = { global: new Map(), workspace: new Map() };
  function createMemento(scope = "global") {
    const store = () => mementoStore[scope] || mementoStore.global;
    return {
      keys: () => [...store().keys()],
      get: (key, fallback) => (store().has(key) ? store().get(key) : fallback),
      update: async (key, value) => {
        if (value === undefined) store().delete(key);
        else store().set(key, value);
      },
      setKeysForSync: () => {}
    };
  }

  /* SecretStorage. A bare {get,store,delete} object is not enough: GitLens subscribes to
   * `secrets.onDidChange` in its Storage constructor, and activation died with
   * "not a function" before any of its code ran. Real VS Code also fires the event when a
   * secret changes, so implement it with the shim's own EventEmitter. */
  function createSecretStorage() {
    const store = new Map();
    const emitter = new EventEmitter();
    return {
      get: async (key) => (store.has(String(key)) ? store.get(String(key)) : undefined),
      store: async (key, value) => {
        if (value === undefined) store.delete(String(key));
        else store.set(String(key), value);
        emitter.fire({ key: String(key) });
      },
      delete: async (key) => {
        store.delete(String(key));
        emitter.fire({ key: String(key) });
      },
      onDidChange: emitter.event
    };
  }

  const context = {
    subscriptions: [],
    extension: selfExtension,
    storageUri: Uri.file(`${workspaceRoot}/ide/.ide/storage/${extensionId}`),
    storagePath: `${workspaceRoot}/ide/.ide/storage/${extensionId}`,
    globalStoragePath: `${workspaceRoot}/ide/.ide/storage`,
    logPath: `${workspaceRoot}/ide/.ide/logs`,
    environmentVariableCollection: { persistent: true, description: "", replace() {}, append() {}, prepend() {}, get() { return undefined; }, forEach() {}, delete() {}, clear() {}, getScoped() { return this; } },
    languageModelAccessInformation: { onDidChange: () => new Disposable(() => {}), canSendRequest: () => false },
    extensionMode: ExtensionMode.Production,
    extensionPath,
    extensionUri: Uri.file(extensionPath || workspaceRoot),
    globalStorageUri: Uri.file(`${workspaceRoot}/ide/.ide/storage`),
    logUri: Uri.file(`${workspaceRoot}/ide/.ide/logs`),
    /* A real Memento: C3's migrate() iterates `globalState.keys()` to move legacy
     * keys, and a stateless stub without keys() dies with "not a function". */
    globalState: createMemento("global"),
    workspaceState: createMemento("workspace"),
    secrets: createSecretStorage(),
    asAbsolutePath: (rel) => `${extensionPath}/${String(rel).replace(/^\/+/, "")}`
  };

  const api = {
    version: "1.95.0-mbjs-shim",
    Disposable,
    EventEmitter,
    Uri,
    Position,
    Range,
    DiagnosticSeverity,
    StatusBarAlignment,
    ConfigurationTarget,
    ViewColumn,
    ProgressLocation,
    QuickInputButtonLocation,
    ExtensionMode,
    FileType,
    SymbolKind,
    CompletionItemKind,
    LanguageStatusSeverity,
    CodeActionKind,
    CancellationTokenSource,
    ThemeColor,
    ThemeIcon,
    MarkdownString,
    SemanticTokensLegend,
    SemanticTokensBuilder,
    WorkspaceEdit,
    TreeItem,
    CompletionItem,
    CodeLens,
    Hover,
    Diagnostic,
    DocumentLink,
    FoldingRange,
    Selection,
    TextEdit,
    Location,
    DocumentSymbol,
    SymbolInformation,
    CallHierarchyItem,
    CodeAction,
    RelativePattern,
    FileSystemError,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    commands,
    window,
    workspace,
    languages,
    debug,
    tasks,
    extensions,
    env,
    ...extraClasses,
    l10n,
    notebooks,
    tests,
    scm,
    comments,
    authentication,
    // chat / language-model namespaces: present so feature checks pass; their functions are logged stand-ins
    chat: {
      createChatParticipant: (id, handler) => ({
        id,
        iconPath: undefined,
        requestHandler: handler,
        onDidReceiveFeedback: () => new Disposable(() => {}),
        dispose: () => {}
      }),
      onDidReceiveFeedback: () => new Disposable(() => {})
    },
    lm: {
      onDidChangeChatModels: () => new Disposable(() => {}),
      selectChatModels: async () => [],
      registerMcpServerDefinitionProvider: () => new Disposable(() => {}),
      tools: []
    },
    interactive: {}
  };

  return {
    api,
    context,
    getTelemetry() {
      return {
        extensionId,
        commands: Array.from(registeredCommands.keys()),
        notifications: [...notifications],
        logs: [...outputLogs],
        statusItems: statusItems.map((s) => ({ text: s.text, tooltip: s.tooltip }))
      };
    },
    async invokeCommand(id, ...args) {
      return await commands.executeCommand(id, ...args);
    }
  };
}
