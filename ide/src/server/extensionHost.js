/*
 * extensionHost.js — MochiBerry Extension Host Runner
 * Resolves:
 *   1. "vscode"        -> mochi_modules/vscode/index.js
 *   2. Node built-ins  -> mochi_modules/node-compat/index.js (fs, path, child_process, os, ...)
 *   3. Local node_modules inside the unpacked extension
 *   4. Shared mochi_modules & workspace node_modules
 */
import * as std from "mbjs:std";
import * as os from "mbjs:os";
import { createNodeBuiltinMap, createPathModule } from "../ext_host/mochi_modules/node-compat/index.js";
import { createVscodeApiShim } from "../ext_host/mochi_modules/vscode/index.js";
import { WORKSPACE_ROOT } from "./paths.js";
import { logParam, noteGap, watchMissingApi } from "./debugLog.js";

const activeHosts = new Map();
const ACTIVATE_WAIT_MS = 8000;

function fileExists(target) {
  try {
    const st = os.stat(String(target));
    if (Array.isArray(st)) return st[0] !== null && Number(st[1] || 0) === 0;
    return Boolean(st);
  } catch {
    return false;
  }
}

function readText(target) {
  try {
    const data = std.loadFile(String(target));
    return data === null || data === undefined ? null : String(data);
  } catch {
    return null;
  }
}

function resolveFileInPackage(basePath) {
  const candidates = [
    basePath,
    `${basePath}.js`,
    `${basePath}.cjs`,
    `${basePath}.json`,
    `${basePath}/index.js`,
    `${basePath}/index.cjs`
  ];
  for (const c of candidates) {
    if (fileExists(c)) {
      try {
        const st = os.stat(c);
        const info = Array.isArray(st) ? st[0] : st;
        if (info && ((Number(info.mode || 0) & os.S_IFMT) !== os.S_IFDIR)) {
          return c;
        }
      } catch {
        return c;
      }
    }
  }
  return null;
}

function resolvePackageDir(pkgDir) {
  const pkgJsonPath = `${pkgDir}/package.json`;
  const pkgRaw = readText(pkgJsonPath);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      if (pkg.main) {
        const resolved = resolveFileInPackage(`${pkgDir}/${String(pkg.main).replace(/^\.\//, "")}`);
        if (resolved) return resolved;
      }
    } catch {
      /* ignore invalid package.json */
    }
  }
  return resolveFileInPackage(`${pkgDir}/index`);
}

export async function activateExtension(extRecord, workspaceRoot = WORKSPACE_ROOT) {
  const extId = extRecord.id;
  if (!extRecord.compatible) {
    throw new Error(extRecord.native?.reason || "Incompatible native architecture.");
  }
  if (extRecord.native?.requiresTrust && !extRecord.trusted) {
    throw new Error("Untrusted native/proprietary extension. Click 'Trust' first before activating.");
  }

  const extRoot = extRecord.extRoot;
  const entryRel = extRecord.entryPoint;
  if (!entryRel) {
    // Declarative-only extension (theme, grammar, snippets) activates immediately without JS entry
    const hostState = {
      id: extId,
      declarativeOnly: true,
      activatedAt: new Date().toISOString(),
      durationMs: 1,
      resolvedModules: [],
      commands: [],
      notifications: [],
      logs: [`Declarative extension '${extRecord.name}' loaded (no JS entry required).`]
    };
    activeHosts.set(extId, { state: hostState, shim: null });
    return hostState;
  }

  const pathMod = createPathModule();
  const rawEntryTarget = pathMod.resolve(extRoot, String(entryRel).replace(/^\.\//, ""));
  const entryFile = resolveFileInPackage(rawEntryTarget) || resolvePackageDir(rawEntryTarget);
  if (!entryFile || !fileExists(entryFile)) {
    throw new Error(`Extension entry file not found: ${rawEntryTarget}`);
  }

  const nodeCompat = createNodeBuiltinMap(workspaceRoot);
  let packageJSON = null;
  try { packageJSON = JSON.parse(readText(`${extRoot}/package.json`) || "null"); } catch { packageJSON = null; }
  const vscodeShim = createVscodeApiShim({
    extensionId: extId,
    extensionPath: extRoot,
    workspaceRoot,
    packageJSON
  });

  const resolvedModules = [];
  const moduleCache = new Map();
  // members the shim lacks are logged as GAP.vscode-api (parameter.log + /api/debug/summary)
  const vscodeApi = watchMissingApi(vscodeShim.api, { extensionId: extId });

  function resolveModulePath(request, fromDir) {
    if (request.startsWith("./") || request.startsWith("../") || pathMod.isAbsolute(request)) {
      const target = pathMod.resolve(fromDir, request);
      return resolveFileInPackage(target) || resolvePackageDir(target);
    }

    // Search node_modules upward inside extension root + workspace
    const searchRoots = [
      `${fromDir}/node_modules/${request}`,
      `${extRoot}/node_modules/${request}`,
      `${workspaceRoot}/ide/.ide/node_modules/${request}`,
      `${workspaceRoot}/node_modules/${request}`,
      `${workspaceRoot}/ide/.ide/mochi_modules/${request}`
    ];

    for (const candidate of searchRoots) {
      const resolved = resolvePackageDir(candidate) || resolveFileInPackage(candidate);
      if (resolved) return resolved;
    }
    return null;
  }

  function loadCjsModule(filePath) {
    const cleanPath = pathMod.normalize(filePath);
    if (moduleCache.has(cleanPath)) {
      return moduleCache.get(cleanPath).exports;
    }

    const raw = readText(cleanPath);
    if (raw === null) {
      throw new Error(`Cannot read module: ${cleanPath}`);
    }
    const cleanSource = raw.replace(/^\uFEFF/, "").replace(/^#![^\n]*\n/, "");

    if (cleanPath.endsWith(".json")) {
      const parsed = JSON.parse(cleanSource);
      moduleCache.set(cleanPath, { exports: parsed });
      return parsed;
    }

    const mod = { exports: {} };
    moduleCache.set(cleanPath, mod);
    const modDir = pathMod.dirname(cleanPath);

    const localRequire = (specifier) => {
      if (specifier === "vscode") {
        resolvedModules.push("vscode -> mochi_modules/vscode");
        return vscodeApi;
      }

      const builtin = nodeCompat.resolve(specifier);
      if (builtin) {
        resolvedModules.push(`${specifier} -> mochi_modules/node-compat`);
        return builtin;
      }

      const targetPath = resolveModulePath(specifier, modDir);
      if (!targetPath) {
        noteGap("node-module", specifier, { extension: extId, from: modDir });
        throw new Error(`Module '${specifier}' not found (checked node_modules & mochi_modules)`);
      }
      resolvedModules.push(`${specifier} -> ${targetPath}`);
      return loadCjsModule(targetPath);
    };

    localRequire.resolve = (specifier) => {
      if (specifier === "vscode") return "mochi_modules/vscode";
      const targetPath = resolveModulePath(specifier, modDir);
      if (!targetPath) throw new Error(`Cannot resolve '${specifier}'`);
      return targetPath;
    };

    const hostGlobal = Object.assign(Object.create(globalThis), {
      process: nodeCompat.processObj,
      Buffer: nodeCompat.Buffer,
      setImmediate: nodeCompat.setImmediate,
      clearImmediate: nodeCompat.clearImmediate
    });

    const fn = new Function(
      "require",
      "module",
      "exports",
      "__filename",
      "__dirname",
      "process",
      "Buffer",
      "global",
      "setImmediate",
      "clearImmediate",
      cleanSource
    );
    fn(
      localRequire,
      mod,
      mod.exports,
      cleanPath,
      modDir,
      nodeCompat.processObj,
      nodeCompat.Buffer,
      hostGlobal,
      nodeCompat.setImmediate,
      nodeCompat.clearImmediate
    );
    return mod.exports;
  }

  const startedAt = Date.now();
  let extExports;
  let stillActivating = false;
  try {
    extExports = loadCjsModule(entryFile);
    if (typeof extExports?.activate === "function") {
      // VS Code does not hold the workbench while an extension activates. activate() may wait for
      // an outside program (a language server that is not installed ...): after ACTIVATE_WAIT_MS
      // the extension counts as active and the rest of activate() goes on in the background.
      const pending = Promise.resolve(extExports.activate(vscodeShim.context));
      let timer = null;
      const waited = await Promise.race([
        pending.then(() => "done"),
        new Promise((resolve) => { timer = os.setTimeout(() => resolve("timeout"), ACTIVATE_WAIT_MS); })
      ]);
      if (timer !== null) os.clearTimeout(timer);
      if (waited === "timeout") {
        stillActivating = true;
        pending.then(
          () => {
            const entry = activeHosts.get(extId);
            if (entry) entry.state.stillActivating = false;
            logParam("ext.activate.late", { id: extId, ms: Date.now() - startedAt });
          },
          (err) => {
            const entry = activeHosts.get(extId);
            if (entry) { entry.state.stillActivating = false; entry.state.lateError = String(err && err.message || err); }
            logParam("ext.activate.lateFAIL", { id: extId, ms: Date.now() - startedAt, error: err });
          }
        );
      }
    }
  } catch (err) {
    logParam("ext.activate.FAIL", {
      id: extId,
      entry: entryFile,
      ms: Date.now() - startedAt,
      error: err,
      modules: [...new Set(resolvedModules)].join(", ")
    });
    throw err;
  }
  const durationMs = Date.now() - startedAt;

  const telemetry = vscodeShim.getTelemetry();
  const hostState = {
    id: extId,
    declarativeOnly: false,
    activatedAt: new Date().toISOString(),
    durationMs,
    stillActivating,
    resolvedModules: [...new Set(resolvedModules)].slice(0, 24),
    commands: telemetry.commands,
    notifications: telemetry.notifications,
    logs: telemetry.logs
  };

  activeHosts.set(extId, { state: hostState, shim: vscodeShim, extExports });
  logParam("ext.activate", {
    id: extId,
    ms: durationMs,
    commands: (telemetry.commands || []).length,
    modules: hostState.resolvedModules.join(", ")
  });
  return hostState;
}

export async function executeExtensionCommand(extId, commandId, args = []) {
  const entry = activeHosts.get(extId);
  if (!entry || !entry.shim) {
    throw new Error(`Extension '${extId}' is not active in Extension Host.`);
  }
  const t0 = Date.now();
  let result;
  try {
    result = await entry.shim.invokeCommand(commandId, ...args);
  } catch (err) {
    logParam("ext.command.FAIL", { id: extId, command: commandId, ms: Date.now() - t0, error: err });
    throw err;
  }
  logParam("ext.command", { id: extId, command: commandId, ms: Date.now() - t0 });
  const telemetry = entry.shim.getTelemetry();
  entry.state.notifications = telemetry.notifications;
  entry.state.logs = telemetry.logs;
  return { result, state: entry.state };
}

export function deactivateExtension(extId) {
  const entry = activeHosts.get(extId);
  if (!entry) return false;
  try {
    entry.extExports?.deactivate?.();
  } catch {
    /* ignore deactivate errors */
  }
  activeHosts.delete(extId);
  return true;
}

export function getActiveExtensionHostState(extId) {
  return activeHosts.get(extId)?.state || null;
}
