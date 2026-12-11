/*
 * vscode/index.js — VS Code Extension API Compatibility Shim for MochiBerry Extension Host
 * Provides core namespaces (commands, window, workspace, languages, env, Uri, EventEmitter)
 * and captures runtime outputs/commands so IDE UI can invoke and inspect live extensions.
 */
import { createEventsModule } from "../node-compat/index.js";
import { WORKSPACE_ROOT } from "../../../server/paths.js";

const { EventEmitter: NodeEmitter } = createEventsModule();

export function createVscodeApiShim({
  extensionId = "unknown.extension",
  extensionPath = "",
  workspaceRoot = WORKSPACE_ROOT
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
      return new Uri("file", "", clean.startsWith("/") ? clean : `/${clean}`);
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
  const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
  const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };
  const SymbolKind = {
    File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5,
    Property: 6, Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11,
    Variable: 12, Constant: 13, String: 14, Number: 15, Boolean: 16, Array: 17
  };
  const CompletionItemKind = {
    Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5,
    Class: 6, Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13
  };
  const CodeActionKind = {
    Empty: { value: "" },
    QuickFix: { value: "quickfix" },
    Refactor: { value: "refactor" },
    Source: { value: "source" }
  };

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
    async executeCommand(id, ...args) {
      const fn = registeredCommands.get(id);
      if (typeof fn !== "function") {
        // Commands of the VS Code workbench itself (workbench.*, setContext, vscode.open ...) are
        // not implemented here. Extensions often fire them without a catch, and an unhandled
        // rejection stops the mbjs server, so they resolve to undefined and are listed as a gap.
        const builtin = /^(workbench|vscode|editor|setContext|cursor|default|notebook|search|git|github|markdown|list|explorer|terminal|debug|references-view|_)\b/.test(String(id));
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
      return {
        name,
        appendLine: (line) => outputLogs.push(`[${name}] ${line}`),
        append: (text) => outputLogs.push(`[${name}] ${text}`),
        show: () => {},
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
    registerCustomEditorProvider: () => new Disposable(() => {}),
    registerTreeDataProvider: () => new Disposable(() => {}),
    createTreeView: () => ({ dispose: () => {} }),
    onDidChangeActiveTextEditor: () => new Disposable(() => {}),
    onDidChangeVisibleTextEditors: () => new Disposable(() => {}),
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
    getConfiguration(section = "") {
      return {
        get: (_key, fallback) => fallback,
        has: () => false,
        inspect: () => undefined,
        update: async () => {}
      };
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
    onDidCloseTextDocument: () => new Disposable(() => {})
  };

  const debug = {
    registerDebugConfigurationProvider: () => new Disposable(() => {}),
    registerDebugAdapterDescriptorFactory: () => new Disposable(() => {}),
    onDidStartDebugSession: () => new Disposable(() => {}),
    onDidTerminateDebugSession: () => new Disposable(() => {})
  };

  const tasks = {
    registerTaskProvider: () => new Disposable(() => {})
  };

  const extensions = {
    getExtension: () => undefined,
    all: [],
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
    getLanguages: async () => ["javascript", "typescript", "c", "json", "kotlin"],
    match: () => 0,
    setLanguageConfiguration: () => new Disposable(() => {})
  };

  const env = {
    appName: "MochiBerry BundleIDE",
    appHost: "desktop",
    language: "en",
    machineId: "mbbide-host"
  };

  const context = {
    subscriptions: [],
    extensionMode: ExtensionMode.Production,
    extensionPath,
    extensionUri: Uri.file(extensionPath || workspaceRoot),
    globalStorageUri: Uri.file(`${workspaceRoot}/ide/.ide/storage`),
    logUri: Uri.file(`${workspaceRoot}/ide/.ide/logs`),
    globalState: { get: (_k, d) => d, update: async () => {}, setKeysForSync: () => {} },
    workspaceState: { get: (_k, d) => d, update: async () => {} },
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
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
    ExtensionMode,
    FileType,
    SymbolKind,
    CompletionItemKind,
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
    env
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
