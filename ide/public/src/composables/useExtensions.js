window.__MBB.define("composables/useExtensions", (require, exports) => {
  const { computed, reactive, ref } = window.Vue;
  const { apiClient } = require("services/apiClient");
  const builtinExt = require("services/builtinExtensions");
  const { Y2K_PASTEL_THEME, applyThemeToDocument, migrateThemeId, DEFAULT_THEME_ID } = require("services/vscodeThemeEngine");

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const idx = result.indexOf(",");
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error("Failed to read file."));
      reader.readAsDataURL(file);
    });
  }

  function useExtensions() {
    const extensions = ref([]);
    const installedThemes = ref([]);
    const hostInfo = ref({ os: "windows", arch: "x86_64", triple: "windows-x86_64" });
    const marketplaceResults = ref([]);
    const marketplaceOnline = ref(null);
    const marketplaceLoading = ref(false);
    const extVersionsMap = reactive({});
    const extBusy = ref(false);
    const extMessage = ref("");
    const extError = ref("");
    const selectedExtId = ref("");
    const previewExtMap = reactive({});
    const loadingPreviewDetails = ref(false);
    const activeTheme = ref(Y2K_PASTEL_THEME);
    const activeThemeLabel = ref("");
    const panelStyleOverride = ref("auto");

    // the server lists every theme (shipped Mochi + VS Code built-in, imported, installed
    // extensions) as summaries; the default is always there even when the server is not
    const availableThemes = computed(() => {
      const list = installedThemes.value || [];
      return list.some((t) => t.id === DEFAULT_THEME_ID) ? list : [{ ...Y2K_PASTEL_THEME, extId: "builtin" }, ...list];
    });
    /** full themes (colors, tokenColors, mochi palette) fetched on demand, by id */
    const fullThemes = new Map([[DEFAULT_THEME_ID, Y2K_PASTEL_THEME]]);
    async function fullTheme(theme) {
      if (!theme || !theme.id) return Y2K_PASTEL_THEME;
      if (theme.colors && theme.tokenColors) return theme;
      if (fullThemes.has(theme.id)) return { ...theme, ...fullThemes.get(theme.id) };
      try {
        const res = await apiClient.getTheme(theme.id);
        if (res && res.theme) {
          fullThemes.set(theme.id, res.theme);
          return { ...theme, ...res.theme };
        }
      } catch {
        /* offline: keep what we have */
      }
      return theme;
    }

    let themeRefresh = null;
    function scheduleThemeRefresh(installedId) {
      clearTimeout(themeRefresh);
      themeRefresh = setTimeout(async () => {
        const before = new Set((installedThemes.value || []).map((t) => t.id));
        try {
          const list = await refreshThemeList();
          if (installedId) {
            const fresh = list.find((t) => t.source === "extension" && t.extId === installedId && !before.has(t.id));
            if (fresh) applyContributedTheme(fresh);
          }
          if (activeTheme.value && activeTheme.value.source === "extension" && !list.some((t) => t.id === activeTheme.value.id)) {
            if (!applyPersistedTheme()) applyContributedTheme(Y2K_PASTEL_THEME); // its extension was removed or disabled
          }
        } catch {
          /* offline */
        }
      }, 150);
    }

    function hydrateExtensionPayload(data) {
      if (!data) return;
      // install responses carry the new extension: its theme gets applied
      scheduleThemeRefresh(data.extension && data.extension.id ? data.extension.id : "");
      if (data.host) hostInfo.value = data.host;
      // built-in extensions (ide/extensions/default): same record shape, kept apart from the store
      if (Array.isArray(data.builtin)) {
        builtinExt.sync(data.builtin);
        for (const ext of data.builtin) {
          previewExtMap[ext.id] = { ...(previewExtMap[ext.id] || {}), ...ext };
        }
      }
      if (Array.isArray(data.extensions)) {
        extensions.value = data.extensions;
        for (const ext of extensions.value) {
          previewExtMap[ext.id] = { ...(previewExtMap[ext.id] || {}), ...ext };
        }
        // Mark uninstalled previews cleanly if removed from disk
        const liveIds = new Set(extensions.value.map((e) => e.id));
        // built-ins live in data.builtin, not in the store list: never mark them as removed here
        for (const b of builtinExt.list) liveIds.add(b.id);
        for (const cachedId of Object.keys(previewExtMap)) {
          if (!liveIds.has(cachedId) && previewExtMap[cachedId]?.installed) {
            previewExtMap[cachedId] = {
              ...previewExtMap[cachedId],
              installed: false,
              enabled: false,
              hostState: null,
              fromOpenVsx: true
            };
          }
        }
        if (selectedExtId.value && !extensions.value.some((e) => e.id === selectedExtId.value)) {
          selectedExtId.value = extensions.value[0]?.id || "";
        }
      }
    }

    function relatedInstallNotice(extension) {
      const failures = extension?.relatedInstallErrors || [];
      if (!failures.length) return "";
      const shown = failures.slice(0, 4).join("; ");
      const remaining = failures.length - 4;
      return ` Related extension install issues: ${shown}${remaining ? `; and ${remaining} more` : ""}`;
    }

    async function loadExtensionPreviewDetails(extOrObj) {
      if (!extOrObj?.id) return;
      selectedExtId.value = extOrObj.id;
      const existingInstalled = extensions.value.find((e) => e.id === extOrObj.id);
      if (existingInstalled) {
        previewExtMap[extOrObj.id] = existingInstalled;
        if (!existingInstalled.iconUrl && existingInstalled.namespace && existingInstalled.extName) {
          apiClient
            .getExtensionDetails({
              id: "",
              namespace: existingInstalled.namespace,
              name: existingInstalled.extName
            })
            .then((res) => {
              if (res?.details?.iconUrl && !existingInstalled.iconUrl) {
                existingInstalled.iconUrl = res.details.iconUrl;
                previewExtMap[extOrObj.id] = { ...existingInstalled };
              }
            })
            .catch(() => {});
        }
        return;
      }

      previewExtMap[extOrObj.id] = { ...(previewExtMap[extOrObj.id] || {}), ...extOrObj };
      if (previewExtMap[extOrObj.id]?.readmeMarkdown) return;

      loadingPreviewDetails.value = true;
      try {
        const res = await apiClient.getExtensionDetails({
          id: extOrObj.id,
          namespace: extOrObj.namespace || extOrObj.publisher,
          name: extOrObj.extName || extOrObj.name
        });
        if (res?.details) {
          previewExtMap[extOrObj.id] = {
            ...(previewExtMap[extOrObj.id] || {}),
            ...res.details
          };
        }
      } catch {
        /* keep basic preview card */
      } finally {
        loadingPreviewDetails.value = false;
      }
    }

    let applySeq = 0;
    async function applyEffectiveTheme(themeObj) {
      const seq = (applySeq += 1);
      const base = await fullTheme(themeObj && themeObj.id ? themeObj : Y2K_PASTEL_THEME);
      if (seq !== applySeq) return; // a newer pick won
      const effectivePanelStyle =
        panelStyleOverride.value === "auto"
          ? base.panelStyle || "y2k-pastel"
          : panelStyleOverride.value;

      const resolved = {
        ...base,
        panelStyle: effectivePanelStyle
      };
      activeTheme.value = resolved;
      activeThemeLabel.value = resolved.id === DEFAULT_THEME_ID ? "" : (resolved.label || resolved.id);
      applyThemeToDocument(resolved);
    }

    function setPanelStyleOverride(mode) {
      panelStyleOverride.value = mode || "auto";
      try {
        localStorage.setItem("mbbide_panel_style", panelStyleOverride.value);
      } catch {
        /* ignore */
      }
      applyEffectiveTheme(activeTheme.value);
    }

    async function refreshThemeList() {
      const res = await apiClient.getThemes();
      if (Array.isArray(res?.themes)) installedThemes.value = res.themes;
      return installedThemes.value;
    }

    /* Color theme mode (services/starterPack): Auto follows the system light / dark setting with
     * the preferred light / dark themes; Manual keeps mbbide_theme_id. */
    const starter = require("services/starterPack");
    let stopSystemWatch = null;
    let themesRetryTimer = null;
    let themesRetryCount = 0;
    function applyThemeById(id, { save = true } = {}) {
      let key = id || "";
      try { key = migrateThemeId(key); } catch { /* ignore */ }
      const match = availableThemes.value.find((t) => t.id === key);
      if (!match) {
        // The theme list may still be on its way (Android boot races the server): keep the pick
        // for the next refresh instead of silently falling back to the default theme.
        if (save && key) {
          try { localStorage.setItem("mbbide_theme_id", key); } catch { /* ignore */ }
          scheduleThemesRetry();
        }
        return false;
      }
      applyEffectiveTheme(match);
      if (save) {
        try { localStorage.setItem("mbbide_theme_id", match.id); } catch { /* ignore */ }
      }
      return true;
    }
    function applyAutoTheme() {
      if (starter.getMode() !== "auto") return false;
      const id = starter.autoThemeId();
      if (activeTheme.value && activeTheme.value.id === id) return true;
      return applyThemeById(id);
    }
    function watchSystemTheme() {
      if (stopSystemWatch) return;
      stopSystemWatch = starter.onSystemChange(() => applyAutoTheme());
      window.addEventListener("mbbide:theme-mode", () => applyAutoTheme());
    }
    function scheduleThemesRetry() {
      if (themesRetryTimer || themesRetryCount >= 6) return;
      const delay = Math.min(10000, 500 * Math.pow(2, themesRetryCount));
      themesRetryCount += 1;
      themesRetryTimer = setTimeout(() => {
        themesRetryTimer = null;
        loadThemes();
      }, delay);
    }
    function applyPersistedTheme() {
      if (applyAutoTheme()) return true;
      try {
        const savedPanel = localStorage.getItem("mbbide_panel_style");
        if (savedPanel) panelStyleOverride.value = savedPanel;
      } catch { /* ignore */ }
      let savedId = "";
      try { savedId = migrateThemeId(localStorage.getItem("mbbide_theme_id") || ""); } catch { /* ignore */ }
      if (!savedId) return false;
      const match = availableThemes.value.find((t) => t.id === savedId);
      if (!match) {
        scheduleThemesRetry();
        return false;
      }
      if (activeTheme.value && activeTheme.value.id === match.id) return true;
      applyEffectiveTheme(match);
      return true;
    }

    async function loadThemes() {
      try {
        await refreshThemeList();
        watchSystemTheme();
        if (applyPersistedTheme()) themesRetryCount = 0;
      } catch {
        scheduleThemesRetry();
      }
    }

    async function loadExtensions() {
      await loadThemes();
      try {
        const data = await apiClient.getExtensions();
        hydrateExtensionPayload(data);
      } catch {
        /* server offline */
      }
    }

    async function searchOpenVsx(query) {
      marketplaceLoading.value = true;
      extError.value = "";
      try {
        const res = await apiClient.searchMarketplace(query, 12);
        marketplaceOnline.value = Boolean(res.online);
        marketplaceResults.value = Array.isArray(res.results) ? res.results : [];
        if (!res.online && res.error) {
          extError.value = res.error;
        }
      } catch (err) {
        marketplaceOnline.value = false;
        extError.value = String(err && err.message ? err.message : "Open VSX query failed");
      } finally {
        marketplaceLoading.value = false;
      }
    }

    async function installArchive(archivePath, trust = false) {
      extBusy.value = true;
      extError.value = "";
      extMessage.value = "";
      try {
        const res = await apiClient.installExtensionArchive({ archivePath, trust });
        hydrateExtensionPayload(res);
        if (res.extension) selectedExtId.value = res.extension.id;
        extMessage.value = `Installed ${res.extension?.name || archivePath}.${relatedInstallNotice(res.extension)}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Install failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function uploadExtensionFile(file) {
      if (!file) return;
      extBusy.value = true;
      extError.value = "";
      extMessage.value = `Installing ${file.name}...`;
      try {
        const base64 = await readFileAsBase64(file);
        const res = await apiClient.uploadExtensionArchive({ filename: file.name, base64 });
        hydrateExtensionPayload(res);
        if (res.extension) selectedExtId.value = res.extension.id;
        extMessage.value = `Installed ${res.extension?.name || file.name}.${relatedInstallNotice(res.extension)}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Extension upload failed");
        extMessage.value = "";
      } finally {
        extBusy.value = false;
      }
    }

    async function installFromOpenVsx(ext, version = "") {
      extBusy.value = true;
      extError.value = "";
      extMessage.value = `Downloading ${ext.id}${version ? "@" + version : ""} from Open VSX...`;
      try {
        const res = await apiClient.installExtensionArchive({
          namespace: ext.namespace || ext.publisher,
          name: ext.extName || ext.name,
          version
        });
        hydrateExtensionPayload(res);
        if (res.extension) selectedExtId.value = res.extension.id;
        extMessage.value = `Installed ${res.extension?.name || ext.id} v${res.extension?.version || version}.${relatedInstallNotice(res.extension)}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "VSIX install failed");
        extMessage.value = "";
      } finally {
        extBusy.value = false;
      }
    }

    async function fetchExtensionVersions(ext) {
      if (!ext?.namespace || !ext?.extName) return;
      extError.value = "";
      try {
        const res = await apiClient.getExtensionVersions(ext.namespace, ext.extName);
        extVersionsMap[ext.id] = Array.isArray(res.versions) ? res.versions : [];
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Failed to fetch versions");
      }
    }

    async function toggleInstall(idOrObj) {
      const id = typeof idOrObj === "string" ? idOrObj : idOrObj?.id;
      const builtinTarget = builtinExt.find(id);
      if (builtinTarget) {
        await runBuiltin(builtinTarget, { installed: !builtinTarget.installed },
          builtinTarget.installed ? `Uninstalled ${builtinTarget.name}` : `Installed ${builtinTarget.name}`);
        return;
      }
      const target =
        extensions.value.find((e) => e.id === id) ||
        marketplaceResults.value.find((e) => e.id === id);
      if (!target) return;
      extError.value = "";

      if (target.fromOpenVsx && !extensions.value.some((e) => e.id === target.id)) {
        await installFromOpenVsx(target);
        return;
      }

      extBusy.value = true;
      try {
        const data = await apiClient.uninstallExtension(id);
        hydrateExtensionPayload(data);
        extMessage.value = `Uninstalled ${target.name} from disk.`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Uninstall failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function runBuiltin(target, patch, okMessage) {
      extBusy.value = true;
      extError.value = "";
      try {
        const data = await apiClient.toggleExtensionState({ id: target.id, ...patch });
        hydrateExtensionPayload(data);
        extMessage.value = okMessage;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Request failed");
      } finally {
        extBusy.value = false;
      }
    }

    // a built-in changed from elsewhere (Install action of a notification, MochiBrowser page)
    window.addEventListener("mbbide:builtin-ext", (e) => {
      const payload = e && e.detail && e.detail.payload;
      if (payload) hydrateExtensionPayload(payload);
    });

    /* onLanguage activation: the host has no document events of its own, so the path the
     * workbench opens is mapped to language ids from the manifests and dispatched as an
     * activation event (VS Code would do this from the editor's language service). */
    function languageIdsForPath(filePath) {
      const fileName = String(filePath || "").toLowerCase().split("/").pop() || "";
      const dot = fileName.lastIndexOf(".");
      const ids = new Set();
      if (dot <= 0) return ids;
      const suffix = fileName.slice(dot);
      for (const ext of extensions.value || []) {
        const langs = (ext.contributesFull && ext.contributesFull.languages) || [];
        for (const lang of langs) {
          const exts = (lang.extensions || []).map((x) => String(x).toLowerCase());
          if (lang.id && exts.includes(suffix)) ids.add(lang.id);
        }
      }
      return ids;
    }
    async function notifyLanguageOpened(filePath) {
      for (const id of languageIdsForPath(filePath)) {
        try {
          await apiClient.extensionEvent(`onLanguage:${id}`);
        } catch {
          /* host offline: the next file open retries */
        }
      }
    }
    window.addEventListener("mbbide:file-opened", (e) => {
      const openedPath = e && e.detail && e.detail.path;
      if (openedPath) notifyLanguageOpened(openedPath);
    });
    // a page reload is also a workbench start: let the host replay startup activation
    // (already-active extensions are skipped there)
    apiClient.extensionEvent("onStartupFinished").catch(() => {});

    async function toggleEnable(id) {
      const builtinTarget = builtinExt.find(id);
      if (builtinTarget) {
        await runBuiltin(builtinTarget, { enabled: !builtinTarget.enabled },
          `${!builtinTarget.enabled ? "Enabled" : "Disabled"} ${builtinTarget.name}`);
        return;
      }
      const target = extensions.value.find((e) => e.id === id);
      if (!target) return;
      extBusy.value = true;
      try {
        const data = await apiClient.toggleExtensionState({ id, enabled: !target.enabled });
        hydrateExtensionPayload(data);
        extMessage.value = `${!target.enabled ? "Enabled" : "Disabled"} ${target.name}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Toggle failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function toggleAutoUpdate(id) {
      const target = extensions.value.find((e) => e.id === id);
      if (!target) return;
      const data = await apiClient.toggleExtensionState({ id, autoUpdate: !target.autoUpdate });
      hydrateExtensionPayload(data);
    }

    async function trustExtension(id) {
      extError.value = "";
      try {
        const data = await apiClient.toggleExtensionState({ id, trusted: true });
        hydrateExtensionPayload(data);
        extMessage.value = `Trusted proprietary/native module for ${id}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Failed to trust extension");
      }
    }

    async function activateExt(id) {
      extBusy.value = true;
      extError.value = "";
      try {
        const res = await apiClient.activateExtension(id);
        hydrateExtensionPayload(res);
        extMessage.value = `Activated ${id} in ${res.hostState?.durationMs || 0}ms`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Activation failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function restartExt(id) {
      extBusy.value = true;
      extError.value = "";
      try {
        const res = await apiClient.restartExtension(id);
        hydrateExtensionPayload(res);
        extMessage.value = `Restarted Extension Host for ${id} (${res.hostState?.durationMs || 0}ms)`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Restart failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function runExtensionCommand(id, commandId) {
      extBusy.value = true;
      extError.value = "";
      try {
        const res = await apiClient.runExtensionCommand(id, commandId);
        hydrateExtensionPayload(res);
        extMessage.value = res.result ? `Output: ${res.result}` : `Executed ${commandId}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Command failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function uploadThemeZipFile(file) {
      if (!file) return;
      extBusy.value = true;
      extError.value = "";
      extMessage.value = "";
      try {
        const base64 = await readFileAsBase64(file);
        const res = await apiClient.uploadThemeZip({ filename: file.name, base64 });
        if (Array.isArray(res?.themes)) {
          installedThemes.value = res.themes;
          const newest = res.themes[res.themes.length - 1];
          if (newest) applyContributedTheme(newest);
        }
        extMessage.value = `Imported theme package: ${file.name}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Theme upload failed");
      } finally {
        extBusy.value = false;
      }
    }

    async function deleteCustomTheme(dirName) {
      extBusy.value = true;
      extError.value = "";
      try {
        const res = await apiClient.deleteCustomTheme(dirName);
        if (Array.isArray(res?.themes)) {
          installedThemes.value = res.themes;
        }
        if (activeTheme.value?.dirName === dirName) {
          applyContributedTheme(Y2K_PASTEL_THEME);
        }
        extMessage.value = `Removed custom theme package ${dirName}`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Failed to remove theme");
      } finally {
        extBusy.value = false;
      }
    }

    async function exportThemeZip(extId = "") {
      extBusy.value = true;
      extError.value = "";
      try {
        const targetExtId = extId || activeTheme.value?.id || "ms-vscode.theme-dark-modern-2026";
        const res = await apiClient.exportThemeZip(targetExtId);
        const binStr = atob(res.base64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i += 1) {
          bytes[i] = binStr.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: "application/zip" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename || "mbbide-theme.zip";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        extMessage.value = `Exported ${res.filename} (${res.sizeBytes} bytes)`;
      } catch (err) {
        extError.value = String(err && err.message ? err.message : "Export zip failed");
      } finally {
        extBusy.value = false;
      }
    }

    function applyContributedTheme(theme) {
      const picked = theme || Y2K_PASTEL_THEME;
      applyEffectiveTheme(picked);
      // Auto mode: a picked theme becomes the preferred theme for its appearance (light / dark)
      starter.rememberPick(picked);
      try {
        localStorage.setItem("mbbide_theme_id", picked.id || DEFAULT_THEME_ID);
        localStorage.setItem("mbbide_panel_style", panelStyleOverride.value);
      } catch {
        /* ignore */
      }
      extMessage.value = `Applied theme: ${picked.label || picked.id}`;
    }

    return {
      extensions,
      installedThemes,
      hostInfo,
      marketplaceResults,
      marketplaceOnline,
      marketplaceLoading,
      extVersionsMap,
      extBusy,
      extMessage,
      extError,
      selectedExtId,
      previewExtMap,
      loadingPreviewDetails,
      activeTheme,
      activeThemeLabel,
      availableThemes,
      panelStyleOverride,
      loadExtensions,
      loadExtensionPreviewDetails,
      loadThemes,
      refreshThemeList,
      applyThemeById,
      applyAutoTheme,
      searchOpenVsx,
      installArchive,
      uploadExtensionFile,
      installFromOpenVsx,
      fetchExtensionVersions,
      uploadThemeZipFile,
      deleteCustomTheme,
      exportThemeZip,
      toggleInstall,
      toggleEnable,
      toggleAutoUpdate,
      trustExtension,
      activateExt,
      restartExt,
      runExtensionCommand,
      applyContributedTheme,
      setPanelStyleOverride
    };
  }

  exports.useExtensions = useExtensions;
});
