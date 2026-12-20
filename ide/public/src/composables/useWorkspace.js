window.__MBB.define("composables/useWorkspace", (require, exports) => {
  const {
    INITIAL_HISTORY,
    INITIAL_RECENT_HISTORY,
    INITIAL_SAVED_PROJECTS,
    createStarterBundle
  } = require("constants/ideDefaults");
  const { apiClient } = require("services/apiClient");
  const { useMascots } = require("composables/useMascots");
  const { notify } = require("services/notifications");

  const { computed, reactive, ref, watch } = window.Vue;

  const initialSetup = {
    execMode: "JIT Fast",
    targetOs: "UBerryNix",
    packages: ["berry:ui", "mochi:fs"]
  };

  const initialBundle = createStarterBundle("mochiberry-app", "Vue + Crystallium UI", initialSetup);

  const projectOpen = ref(true);
  const projectName = ref("mochiberry-app");
  const projectSource = ref("local://mochiberry-app");
  const setupState = reactive({
    execMode: initialSetup.execMode,
    targetOs: initialSetup.targetOs,
    packages: [...initialSetup.packages]
  });
  const folders = ref([...initialBundle.folders]);
  const collapsedFolders = reactive({});
  const files = ref(initialBundle.files);
  const openTabKeys = ref(Object.keys(files.value));
  const activeFileKey = ref("main.js");
  const savedProjects = ref([...INITIAL_SAVED_PROJECTS]);
  const recentHistory = ref([...INITIAL_RECENT_HISTORY]);
  const historyItems = ref([...INITIAL_HISTORY]);
  const WORKSPACE_VIEW_KEY = "mbbide_workspace_view_v1";

  const editorFontSize = ref("13.5px");
  const isExplorerDrawerOpen = ref(false);
  const statusBarVisible = ref(true);
  const cursorLine = ref(1);
  const cursorCol = ref(1);
  const fileClipboard = ref(null);
  const selectedExplorerPaths = ref([]);
  const focusedExplorerPath = ref("");


  function makeNumberedPath(desiredPath) {
    const existingPaths = new Set(
      Object.values(files.value).map((f) => String(f.path || "").toLowerCase())
    );
    const clean = String(desiredPath || "").trim().replace(/^\/+/, "");
    if (!existingPaths.has(clean.toLowerCase())) {
      return clean;
    }

    const slashIdx = clean.lastIndexOf("/");
    const dir = slashIdx >= 0 ? clean.slice(0, slashIdx + 1) : "";
    const fileName = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
    const dotIdx = fileName.lastIndexOf(".");
    const stem = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
    const ext = dotIdx > 0 ? fileName.slice(dotIdx) : "";
    const baseStem = stem.replace(/\s*\(\d+\)$/, "");

    let counter = 0;
    while (true) {
      const candidate = `${dir}${baseStem} (${counter})${ext}`;
      if (!existingPaths.has(candidate.toLowerCase())) {
        return candidate;
      }
      counter++;
    }
  }

  const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff"]);
  const VECTOR_EXTS = new Set(["svg", "svgz"]);
  const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "flac", "aac", "m4a", "opus", "weba"]);
  const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "ogv", "m4v", "avi"]);

  function getMediaKind(filePath) {
    const base = String(filePath || "").split("/").pop();
    const ext = base.includes(".") ? base.split(".").pop().toLowerCase() : "";
    if (IMAGE_EXTS.has(ext)) return "image";
    if (VECTOR_EXTS.has(ext)) return "vector";
    if (AUDIO_EXTS.has(ext)) return "audio";
    if (VIDEO_EXTS.has(ext)) return "video";
    return null;
  }

  function inferMeta(filePath) {
    const base = filePath.split("/").pop();
    const ext = base.includes(".") ? base.split(".").pop().toUpperCase() : "TEXT";
    const mediaKind = getMediaKind(filePath);
    return {
      lang: ext || "TEXT",
      badge: ext.slice(0, 5) || "FILE",
      mediaKind
    };
  }

  function normalizeCleanPath(p) {
    return String(p || "")
      .replace(/\\+/g, "/")
      .replace(/\/+/g, "/")
      .replace(/^\/+|\/+$/g, "");
  }

  function ensureFolderAncestorsClient(folderList, rawFolderPath) {
    const clean = normalizeCleanPath(rawFolderPath);
    if (!clean) return;
    const parts = clean.split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      if (!folderList.includes(acc)) {
        folderList.push(acc);
      }
      collapsedFolders[acc] = Boolean(collapsedFolders[acc]);
    }
  }

  function readFileAsDataUrlAndBase64(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const idx = dataUrl.indexOf(",");
        resolve({ dataUrl, base64: idx >= 0 ? dataUrl.slice(idx + 1) : "" });
      };
      reader.onerror = () => resolve({ dataUrl: "", base64: "" });
      reader.readAsDataURL(file);
    });
  }

  function isLikelyBinaryBytes(uint8Arr) {
    const len = Math.min(uint8Arr.length, 4096);
    if (len === 0) return false;
    let suspicious = 0;
    for (let i = 0; i < len; i += 1) {
      const b = uint8Arr[i];
      if (b === 0) return true;
      if (b < 7 || (b > 14 && b < 32)) suspicious += 1;
    }
    return suspicious / len > 0.2;
  }

  function formatHexPreview(fileName, uint8Arr, sizeBytes) {
    const previewLen = Math.min(uint8Arr.length, 1024);
    const lines = [
      `// Binary / Non-UTF8 file: ${fileName}`,
      `// Size: ${sizeBytes} bytes`,
      `// Showing first ${previewLen} bytes (Hex + ASCII preview)`,
      ""
    ];
    for (let offset = 0; offset < previewLen; offset += 16) {
      const slice = uint8Arr.slice(offset, offset + 16);
      const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
      const ascii = Array.from(slice, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
      lines.push(`${offset.toString(16).padStart(6, "0")}  ${hex}  |${ascii}|`);
    }
    return lines.join("\n");
  }

  async function collectDroppedFilesFromDataTransfer(dataTransfer) {
    const collected = [];
    const items = dataTransfer?.items ? Array.from(dataTransfer.items) : [];

    async function walkEntry(entry, prefix = "") {
      if (!entry) return;
      if (entry.isFile) {
        const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
        if (file) {
          collected.push({
            file,
            relativePath: prefix ? `${prefix}/${file.name}` : file.name
          });
        }
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        const readBatch = () =>
          new Promise((resolve) => reader.readEntries(resolve, () => resolve([])));
        let batch = await readBatch();
        while (batch && batch.length > 0) {
          for (const child of batch) {
            await walkEntry(child, nextPrefix);
          }
          batch = await readBatch();
        }
      }
    }

    const entries = items
      .map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))
      .filter(Boolean);

    if (entries.length > 0) {
      for (const entry of entries) {
        await walkEntry(entry, "");
      }
    } else if (dataTransfer?.files?.length) {
      for (const f of Array.from(dataTransfer.files)) {
        collected.push({
          file: f,
          relativePath: normalizeCleanPath(f.webkitRelativePath || f.name) || f.name
        });
      }
    }

    const processed = [];
    for (const item of collected) {
      const f = item.file;
      const relPath = normalizeCleanPath(item.relativePath || f.name);
      const mediaKind = getMediaKind(relPath) || (
        f.type.startsWith("audio/") ? "audio"
          : f.type.startsWith("video/") ? "video"
          : f.type.startsWith("image/") ? (relPath.toLowerCase().endsWith(".svg") ? "vector" : "image")
          : null
      );

      if (mediaKind && mediaKind !== "vector") {
        const { dataUrl, base64 } = await readFileAsDataUrlAndBase64(f);
        processed.push({
          relativePath: relPath,
          name: f.name,
          mediaKind,
          mime: f.type || "",
          sizeBytes: f.size || 0,
          isBinary: true,
          base64,
          dataUrl,
          textContent: ""
        });
      } else {
        const buf = new Uint8Array(await f.arrayBuffer());
        const binaryUnknown = !mediaKind && isLikelyBinaryBytes(buf);
        if (binaryUnknown) {
          const { base64 } = await readFileAsDataUrlAndBase64(f);
          processed.push({
            relativePath: relPath,
            name: f.name,
            mediaKind: null,
            mime: f.type || "application/octet-stream",
            sizeBytes: f.size || 0,
            isBinary: true,
            base64,
            dataUrl: "",
            textContent: formatHexPreview(f.name, buf, f.size || buf.length)
          });
        } else {
          const textContent = await f.text();
          const dataUrl = mediaKind === "vector"
            ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(textContent)}`
            : "";
          processed.push({
            relativePath: relPath,
            name: f.name,
            mediaKind,
            mime: f.type || (mediaKind === "vector" ? "image/svg+xml" : "text/plain"),
            sizeBytes: f.size || textContent.length,
            isBinary: false,
            base64: "",
            dataUrl,
            textContent
          });
        }
      }
    }
    return processed;
  }

  function formatRelativeTime(isoString) {
    const ts = new Date(isoString).getTime();
    if (!Number.isFinite(ts)) return "recently";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 45) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  function useWorkspace() {
    const { react } = useMascots();

    const activeFile = computed(() =>
      activeFileKey.value ? files.value[activeFileKey.value] || null : null
    );
    let workspaceViewReady = false;

    function viewSnapshot() {
      const regularFile = (file) => file && file.path && !file.isPreviewTab && !file.isExtensionTab && !file.isGitDiff;
      const openPaths = openTabKeys.value
        .map((key) => files.value[key])
        .filter(regularFile)
        .map((file) => normalizeCleanPath(file.path));
      const active = activeFile.value;
      const collapsed = {};
      for (const folder of Object.keys(collapsedFolders)) collapsed[folder] = Boolean(collapsedFolders[folder]);
      return JSON.stringify({
        version: 1,
        projectOpen: projectOpen.value,
        projectName: projectName.value,
        projectSource: projectSource.value,
        openPaths,
        activePath: regularFile(active) ? normalizeCleanPath(active.path) : "",
        collapsed
      });
    }

    watch(viewSnapshot, (snapshot) => {
      if (!workspaceViewReady) return;
      try { window.localStorage.setItem(WORKSPACE_VIEW_KEY, snapshot); } catch (_e) { /* storage unavailable */ }
    }, { flush: "post" });

    function restoreWorkspaceView(data) {
      let saved = null;
      try { saved = JSON.parse(window.localStorage.getItem(WORKSPACE_VIEW_KEY) || "null"); } catch (_e) { return false; }
      if (!saved || saved.version !== 1 || !saved.projectOpen || !projectOpen.value || saved.projectName !== projectName.value) return false;
      if (saved.projectSource && projectSource.value && saved.projectSource !== projectSource.value) return false;
      if (!Array.isArray(saved.openPaths)) return false;

      const keysByPath = new Map();
      for (const [key, file] of Object.entries(files.value)) {
        if (file && file.path && !file.isPreviewTab && !file.isExtensionTab && !file.isGitDiff) {
          keysByPath.set(normalizeCleanPath(file.path), key);
        }
      }
      const restoredKeys = [...new Set(saved.openPaths.map((path) => keysByPath.get(normalizeCleanPath(path))).filter(Boolean))];
      if (saved.openPaths.length && !restoredKeys.length) return false;
      openTabKeys.value = restoredKeys;
      const activeKey = keysByPath.get(normalizeCleanPath(saved.activePath));
      activeFileKey.value = activeKey && restoredKeys.includes(activeKey) ? activeKey : restoredKeys[0] || null;

      for (const key of Object.keys(collapsedFolders)) delete collapsedFolders[key];
      const savedCollapsed = saved.collapsed && typeof saved.collapsed === "object" ? saved.collapsed : {};
      for (const [folder, isCollapsed] of Object.entries(savedCollapsed)) {
        if (folders.value.includes(folder)) collapsedFolders[folder] = Boolean(isCollapsed);
      }
      return true;
    }

    const openTabs = computed(() =>
      openTabKeys.value
        .filter((key) => Boolean(files.value[key]))
        .map((key) => ({ key, ...files.value[key] }))
    );

    const breadcrumbSegments = computed(() => {
      const file = activeFile.value;
      if (!file) return [projectName.value];
      return [projectName.value, ...file.path.split("/")];
    });

    const treeGroups = computed(() => {
      function createDirNode(name, fullPath) {
        return {
          name,
          fullPath,
          subfolders: new Map(),
          files: []
        };
      }

      const root = createDirNode("", "");

      function ensurePathNode(folderPath) {
        const clean = normalizeCleanPath(folderPath);
        if (!clean) return root;
        let cur = root;
        let acc = "";
        for (const seg of clean.split("/").filter(Boolean)) {
          acc = acc ? `${acc}/${seg}` : seg;
          if (!cur.subfolders.has(seg)) {
            cur.subfolders.set(seg, createDirNode(seg, acc));
          }
          cur = cur.subfolders.get(seg);
        }
        return cur;
      }

      for (const folder of folders.value) {
        ensurePathNode(folder);
      }

      const byFolder = new Map();
      const rootFiles = [];

      for (const [key, file] of Object.entries(files.value)) {
        if (file?.isExtensionTab || file?.isGitDiff || file?.isPreviewTab) continue; // diff editors are tabs, not files on disk
        const cleanFilePath = normalizeCleanPath(file.path);
        const idx = cleanFilePath.lastIndexOf("/");
        if (idx > 0) {
          const folder = cleanFilePath.slice(0, idx);
          const dirNode = ensurePathNode(folder);
          dirNode.files.push({ key, ...file });
          if (!byFolder.has(folder)) byFolder.set(folder, []);
          byFolder.get(folder).push({ key, ...file });
        } else {
          root.files.push({ key, ...file });
          rootFiles.push({ key, ...file });
        }
      }

      const flatRows = [];
      function walkNode(dirNode, depth) {
        const sortedDirs = Array.from(dirNode.subfolders.values()).sort((a, b) =>
          a.name.localeCompare(b.name)
        );
        for (const sub of sortedDirs) {
          const isCollapsed = Boolean(collapsedFolders[sub.fullPath]);
          const count = sub.subfolders.size + sub.files.length;
          flatRows.push({
            rowType: "folder",
            depth,
            fullPath: sub.fullPath,
            label: sub.name,
            collapsed: isCollapsed,
            childCount: count
          });
          if (!isCollapsed) {
            walkNode(sub, depth + 1);
          }
        }

        const sortedFiles = [...dirNode.files].sort((a, b) =>
          String(a.path).localeCompare(String(b.path))
        );
        for (const f of sortedFiles) {
          const baseName = normalizeCleanPath(f.path).split("/").pop();
          flatRows.push({
            rowType: "file",
            depth,
            fullPath: normalizeCleanPath(f.path),
            label: baseName,
            file: f
          });
        }
      }

      walkNode(root, 0);

      const folderNodes = Array.from(byFolder.entries()).map(([name, children]) => ({
        name,
        collapsed: Boolean(collapsedFolders[name]),
        children
      }));

      return { flatRows, folderNodes, rootFiles };
    });

    function addSnapshot(description) {
      const nextId = (historyItems.value[0]?.id || 0) + 1;
      historyItems.value.unshift({
        id: nextId,
        title: `Snapshot #${nextId} — Just now`,
        description
      });
      historyItems.value = historyItems.value.slice(0, 20);
    }

    function pushRecent(kind, name, proj = projectName.value) {
      if (!name) return;
      const nextId = (recentHistory.value[0]?.id || 0) + 1;
      const filtered = recentHistory.value.filter(
        (item) => !(item.kind === kind && item.name === name && item.projectName === proj)
      );
      filtered.unshift({
        id: nextId,
        kind,
        name,
        projectName: proj || "workspace",
        lastOpenedAt: new Date().toISOString()
      });
      recentHistory.value = filtered.slice(0, 15);
      apiClient.recordRecentActivity({ kind, name, projectName: proj }).catch(() => {});
    }

    function pickInitialTabs(fileMap) {
      // VSCode-like: opening a folder does not open every file. Only show a
      // README (if any) so the editor isn't empty-handed.
      const readmeKey = Object.keys(fileMap).find((k) => {
        const p = normalizeCleanPath(fileMap[k]?.path || k);
        return !p.includes("/") && /^readme(\.|$)/i.test(p);
      });
      return readmeKey ? [readmeKey] : [];
    }

    function hydrateWorkspace(data, { freshOpen = false, preserveView = false, restoreSession = false } = {}) {
      if (!data?.files) return;
      if (restoreSession && data.restoreWarning) {
        notify({
          message: "Previous workspace could not be restored",
          detail: String(data.restoreWarning),
          severity: "warning",
          source: "Workspace"
        });
      }
      /* A live-sync refresh must not yank the user's context: keep the open tabs, the active
       * file and which folders are collapsed, and only swap the underlying files/folders. */
      const prevTabKeys = preserveView ? [...openTabKeys.value] : null;
      const prevActive = preserveView ? activeFileKey.value : null;
      const prevCollapsed = preserveView ? { ...collapsedFolders } : null;

      projectOpen.value = data.projectOpen !== false;
      projectName.value = data.projectName || "mochiberry-app";
      projectSource.value = data.diskWorkspaceRoot || data.projectSource || `local://${projectName.value}`;
      folders.value = Array.isArray(data.folders) ? [...data.folders] : [];
      files.value = data.files;
      if (freshOpen) {
        // A different folder was opened: reset tree expansion so the explorer
        // reflects the new root, with every folder collapsed like VSCode.
        for (const k of Object.keys(collapsedFolders)) delete collapsedFolders[k];
        for (const f of folders.value) collapsedFolders[f] = true;
        isExplorerDrawerOpen.value = false;
      }
      if (preserveView && prevTabKeys) {
        // keep only tabs whose files still exist on disk; never resurrect defaults
        const kept = prevTabKeys.filter((k) => files.value[k]);
        openTabKeys.value = kept.length ? kept : Object.keys(files.value).slice(0, 8);
        activeFileKey.value = files.value[prevActive] ? prevActive : openTabKeys.value[0] || null;
        if (prevCollapsed) {
          for (const k of Object.keys(collapsedFolders)) delete collapsedFolders[k];
          Object.assign(collapsedFolders, prevCollapsed);
        }
      } else {
        openTabKeys.value = projectOpen.value
          ? (freshOpen ? pickInitialTabs(data.files) : Object.keys(data.files).slice(0, 8))
          : [];
        activeFileKey.value = openTabKeys.value[0] || null;
      }
      if (restoreSession && !preserveView && !freshOpen) restoreWorkspaceView(data);

      if (data.setup) {
        setupState.execMode = data.setup.execMode || "JIT Fast";
        setupState.targetOs = data.setup.targetOs || "UBerryNix";
        setupState.packages = [...(data.setup.packages || [])];
      }
      if (Array.isArray(data.savedProjects)) savedProjects.value = data.savedProjects;
      if (Array.isArray(data.recentHistory)) recentHistory.value = data.recentHistory;
      if (Array.isArray(data.history)) historyItems.value = data.history;
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
      }
      workspaceViewReady = true;
    }

    async function loadFromServer({ preserveView = false, restoreSession = false } = {}) {
      const traceBoot = (stage, data) => {
        try { require("services/ideTrace").bootStage(stage, data); } catch { /* no trace */ }
      };
      try {
        const data = await apiClient.getWorkspace();
        hydrateWorkspace(data, { preserveView, restoreSession });
        traceBoot("workspace.loaded", {
          project: data && data.projectOpen ? data.projectName : "(none)",
          files: data && data.files ? Object.keys(data.files).length : 0,
          folders: data && Array.isArray(data.folders) ? data.folders.length : 0
        });
      } catch (err) {
        traceBoot("workspace.FAIL", { error: String(err && err.message ? err.message : err) });
        traceBoot("workspace.loaded", { fallback: "client starter workspace" });
        /* fallback to client starter workspace */
        workspaceViewReady = true;
      }
    }

    async function loadMediaFileContent(key) {
      const target = files.value[key];
      if (!target || !target.diskMedia || target.mediaUrl) return;
      target.loadingMedia = true;
      target.mediaError = "";
      try {
        const res = await apiClient.readMediaFile(target.path);
        target.mediaUrl = res.dataUrl || "";
        target.mime = res.mime || "";
        target.sizeBytes = res.sizeBytes || target.sizeBytes || 0;
        if (typeof res.textContent === "string") {
          target.content = res.textContent;
        }
      } catch (err) {
        target.mediaError = String(err && err.message ? err.message : "Failed to load media file.");
      } finally {
        target.loadingMedia = false;
      }
    }

    async function syncDiskMediaFiles() {
      try {
        const res = await apiClient.listDiskMediaFiles();
        const list = Array.isArray(res?.files) ? res.files : [];
        for (const item of list) {
          const existing = Object.values(files.value).find(
            (f) => String(f.path || "").toLowerCase() === String(item.path || "").toLowerCase()
          );
          if (existing) {
            if (!existing.mediaKind && item.kind) existing.mediaKind = item.kind;
            if (!existing.sizeBytes && item.sizeBytes) existing.sizeBytes = item.sizeBytes;
            continue;
          }
          const key = item.path.replace(/[\\/]/g, "__");
          files.value[key] = {
            path: item.path,
            lang: item.ext,
            badge: String(item.ext || "MEDIA").slice(0, 5),
            mediaKind: item.kind,
            mime: item.mime,
            sizeBytes: item.sizeBytes || 0,
            diskMedia: true,
            mediaUrl: "",
            loadingMedia: false,
            mediaError: "",
            content: ""
          };
          if (item.path.includes("/")) {
            const folder = item.path.slice(0, item.path.lastIndexOf("/"));
            if (folder && !folders.value.includes(folder)) {
              folders.value.push(folder);
            }
          }
        }
      } catch {
        /* ignore offline media scan failure */
      }
    }

    async function importMediaFiles(fileList) {
      const arr = Array.from(fileList || []);
      if (!arr.length) return;
      projectOpen.value = true;

      for (const f of arr) {
        const cleanName = String(f.name || "media").replace(/[\\/]+/g, "_");
        const desiredPath = cleanName;
        const key = files.value[desiredPath] ? `${desiredPath}_${Date.now()}` : desiredPath;
        const meta = inferMeta(desiredPath);
        const kind = meta.mediaKind || (
          f.type.startsWith("audio/") ? "audio"
            : f.type.startsWith("video/") ? "video"
            : desiredPath.toLowerCase().endsWith(".svg") ? "vector"
            : "image"
        );
        const objectUrl = URL.createObjectURL(f);
        let textContent = "";
        if (kind === "vector" && typeof f.text === "function") {
          try {
            textContent = await f.text();
          } catch {
            textContent = "";
          }
        }

        files.value[key] = {
          path: desiredPath,
          lang: meta.lang,
          badge: meta.badge,
          mediaKind: kind,
          mime: f.type || "",
          sizeBytes: f.size || 0,
          mediaUrl: objectUrl,
          loadingMedia: false,
          mediaError: "",
          content: textContent
        };

        if (!openTabKeys.value.includes(key)) {
          openTabKeys.value.push(key);
        }
        activeFileKey.value = key;
        pushRecent("file", desiredPath);
      }
      isExplorerDrawerOpen.value = false;
      react("Loaded! ♪", `${arr.length} media`);
    }

    function selectFile(key) {
      if (!files.value[key]) return;
      if (!openTabKeys.value.includes(key)) {
        openTabKeys.value.push(key);
      }
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
      selectedExplorerPaths.value = [files.value[key].path];
      focusedExplorerPath.value = files.value[key].path;
      pushRecent("file", files.value[key].path);
      if (files.value[key].mediaKind && files.value[key].diskMedia && !files.value[key].mediaUrl) {
        loadMediaFileContent(key);
      } else if (files.value[key].lazyContent) {
        loadLazyFileContent(key);
      }
    }

    /* Big folders list every file but carry only some texts (server loadDiskTreeIntoState):
     * the rest is read from disk the first time the file is opened. */
    async function loadLazyFileContent(key) {
      const target = files.value[key];
      if (!target || !target.lazyContent || target.loadingContent) return;
      target.loadingContent = true;
      target.content = "// Loading file from disk...";
      try {
        const res = await apiClient.readDiskWorkspaceFile(target.path);
        target.content = typeof res.content === "string" ? res.content : String(res.textContent || "");
        if (res.sizeBytes) target.sizeBytes = res.sizeBytes;
        target.lazyContent = false;
        /* extension host has no document events: announce the opened file so listeners
         * (onLanguage activation, linters) can react exactly once per real open */
        window.dispatchEvent(new CustomEvent("mbbide:file-opened", { detail: { path: target.path, lang: target.lang } }));
      } catch (err) {
        target.content = `// Could not read ${target.path}: ${String(err && err.message ? err.message : err)}`;
      } finally {
        target.loadingContent = false;
      }
    }

    async function openDiskFile(diskItem) {
      const relPath = normalizeCleanPath(diskItem?.path || "");
      if (!relPath) return;

      const existing = Object.entries(files.value).find(
        ([_k, f]) => normalizeCleanPath(f.path).toLowerCase() === relPath.toLowerCase()
      );
      if (existing) {
        selectFile(existing[0]);
        return;
      }

      const key = relPath.replace(/[\\/]/g, "__");
      const meta = inferMeta(relPath);
      files.value[key] = {
        path: relPath,
        lang: diskItem.ext || meta.lang,
        badge: String(diskItem.ext || meta.badge).slice(0, 5),
        mediaKind: diskItem.mediaKind || meta.mediaKind || null,
        mime: diskItem.mime || "",
        sizeBytes: diskItem.sizeBytes || 0,
        diskMedia: Boolean(diskItem.mediaKind || meta.mediaKind),
        mediaUrl: "",
        loadingMedia: true,
        mediaError: "",
        content: "// Loading file from disk..."
      };

      if (relPath.includes("/")) {
        ensureFolderAncestorsClient(folders.value, relPath.slice(0, relPath.lastIndexOf("/")));
      }

      if (!openTabKeys.value.includes(key)) {
        openTabKeys.value.push(key);
      }
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
      pushRecent("file", relPath);

      try {
        const res = await apiClient.readDiskWorkspaceFile(relPath);
        if (files.value[key]) {
          files.value[key].lang = res.ext || files.value[key].lang;
          files.value[key].badge = String(res.ext || files.value[key].badge).slice(0, 5);
          files.value[key].mediaKind = res.mediaKind || files.value[key].mediaKind;
          files.value[key].mime = res.mime || files.value[key].mime;
          files.value[key].sizeBytes = res.sizeBytes || files.value[key].sizeBytes;
          files.value[key].mediaUrl = res.dataUrl || "";
          files.value[key].content = typeof res.content === "string" ? res.content : "";
          window.dispatchEvent(new CustomEvent("mbbide:file-opened", { detail: { path: relPath, lang: files.value[key].lang } }));
        }
      } catch (err) {
        if (files.value[key]) {
          files.value[key].mediaError = String(err && err.message ? err.message : "Failed to open disk file.");
          files.value[key].content = `// Unable to read ${relPath}: ${files.value[key].mediaError}`;
        }
      } finally {
        if (files.value[key]) files.value[key].loadingMedia = false;
      }
    }

    function openExtensionTab(extObj) {
      if (!extObj?.id) return;
      const key = `__ext__${extObj.id}`;
      files.value[key] = {
        path: `Extension: ${extObj.name || extObj.id}`,
        lang: "EXT",
        badge: "EXT",
        isExtensionTab: true,
        extId: extObj.id,
        content: ""
      };
      if (!openTabKeys.value.includes(key)) {
        openTabKeys.value.push(key);
      }
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
    }

    /* README / Markdown preview, HTML preview (of a workspace file) and MochiBrowser tabs */
    function openPreviewTab({ kind = "markdown", sourceKey = "", url = "" } = {}) {
      const src = sourceKey ? files.value[sourceKey] : null;
      if (kind !== "browser" && !src) return null;
      const name = src ? String(src.path || "").split("/").pop() : "";
      const key = kind === "browser" ? "__browser__" + Date.now().toString(36) : "__preview__" + kind + ":" + sourceKey;
      if (!files.value[key]) {
        files.value[key] = {
          path: kind === "browser" ? "MochiBrowser" : "Preview " + name,
          lang: kind === "browser" ? "WEB" : "PREVIEW",
          badge: kind === "browser" ? "WEB" : "PRE",
          isPreviewTab: true,
          previewKind: kind,
          sourceKey,
          url,
          content: ""
        };
      } else if (url) files.value[key].url = url;
      if (!openTabKeys.value.includes(key)) openTabKeys.value.push(key);
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
      return key;
    }

    function openMultipleFilesByPath(pathList = []) {
      for (const p of pathList) {
        const clean = normalizeCleanPath(p);
        const match = Object.entries(files.value).find(
          ([_k, f]) => normalizeCleanPath(f.path) === clean
        );
        if (match) {
          selectFile(match[0]);
        }
      }
    }

    function deleteExplorerPaths(pathList = []) {
      const cleanSet = new Set(pathList.map(normalizeCleanPath).filter(Boolean));
      if (!cleanSet.size) return;

      for (const p of cleanSet) {
        apiClient.deleteWorkspacePath(p).catch(() => {});
      }

      for (const [key, f] of Object.entries({ ...files.value })) {
        const fPath = normalizeCleanPath(f.path);
        const shouldRemove =
          cleanSet.has(fPath) ||
          Array.from(cleanSet).some((dir) => fPath.startsWith(`${dir}/`));
        if (shouldRemove) {
          closeTab(key);
          delete files.value[key];
        }
      }

      folders.value = folders.value.filter((folder) => {
        const cf = normalizeCleanPath(folder);
        return !cleanSet.has(cf) && !Array.from(cleanSet).some((dir) => cf.startsWith(`${dir}/`));
      });

      selectedExplorerPaths.value = [];
      focusedExplorerPath.value = "";
      addSnapshot(`Deleted ${cleanSet.size} selected item(s).`);
      react("Deleted!", `${cleanSet.size} item(s)`);
    }

    async function openGitDiff({ path, staged = false } = {}) {
      const cleanPath = normalizeCleanPath(path);
      if (!cleanPath) return;
      const key = `__gitdiff__:${staged ? "staged" : "wt"}:${cleanPath}`;
      let content = "";
      try {
        const res = await apiClient.getScmDiff({ path: cleanPath, staged });
        content = res.diff || "";
      } catch (err) {
        content = `// Unable to load diff\n// ${String(err && err.message ? err.message : err)}\n`;
      }
      files.value[key] = {
        path: `${cleanPath}${staged ? " (Staged)" : " (Working Tree)"}`,
        lang: "DIFF",
        badge: "DIFF",
        isGitDiff: true,
        diffPath: cleanPath,
        diffStaged: Boolean(staged),
        content
      };
      if (!openTabKeys.value.includes(key)) {
        openTabKeys.value.push(key);
      }
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
      pushRecent("file", cleanPath);
    }

    /** any unified diff text in the diff editor (Timeline: a commit, a Local History version) */
    function openDiffDocument({ key, title, content, path = "" } = {}) {
      if (!key) return;
      files.value[key] = {
        path: title || key,
        lang: "DIFF",
        badge: "DIFF",
        isGitDiff: true,
        diffPath: normalizeCleanPath(path),
        diffStaged: false,
        content: String(content || "")
      };
      if (!openTabKeys.value.includes(key)) openTabKeys.value.push(key);
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
    }

    /* ---- Explorer clipboard (VS Code): several files/folders, cut or copy; paste copies
     * byte-for-byte on the server (binary files and folders too) or moves for cut ---- */
    function setExplorerClipboard(mode, items) {
      const list = (items || []).filter((it) => it && it.path).map((it) => ({ path: normalizeCleanPath(it.path), key: it.key || "", isFolder: Boolean(it.isFolder) }));
      if (!list.length) { fileClipboard.value = null; return false; }
      fileClipboard.value = { mode, items: list, key: list[0].key, path: list[0].path };
      react(mode === "cut" ? "Cut!" : "Copied!", list.length > 1 ? `${list.length} items` : list[0].path.split("/").pop());
      return true;
    }
    function clearExplorerClipboard() { fileClipboard.value = null; }

    /** reload the tree from disk but keep unsaved editor text */
    async function reloadKeepingDirty() {
      const dirty = {};
      for (const k of dirtyKeys.value) if (files.value[k]) dirty[normalizeCleanPath(files.value[k].path)] = files.value[k].content;
      try { await loadFromServer({ preserveView: true }); } catch { /* keep current tree */ }
      for (const [k, f] of Object.entries(files.value)) {
        const d = dirty[normalizeCleanPath(f.path)];
        if (d !== undefined && f.content !== d) { f.content = d; f.dirty = true; }
      }
    }

    /* undo / redo of Explorer operations (rename, move): Ctrl+Z / Ctrl+Y in the tree */
    const explorerUndo = [];
    const explorerRedo = [];
    function pushExplorerUndo(op) {
      explorerUndo.push(op);
      if (explorerUndo.length > 50) explorerUndo.shift();
      explorerRedo.length = 0;
    }
    const keyOfPath = (path) => Object.keys(files.value).find((k) => normalizeCleanPath(files.value[k]?.path || "") === normalizeCleanPath(path)) || "";
    async function applyMove(from, to) {
      const folder = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "";
      const fromName = from.split("/").pop();
      const toName = to.split("/").pop();
      if (fromName !== toName) return renameExplorerEntry({ path: from, newName: toName }, { record: false });
      return moveExplorerEntries({ items: [{ path: from, key: keyOfPath(from), isFolder: !keyOfPath(from) }], targetFolder: folder }, { record: false });
    }
    async function undoExplorer() {
      const op = explorerUndo.pop();
      if (!op) return false;
      for (const step of [...op.steps].reverse()) await applyMove(step.to, step.from);
      explorerRedo.push(op);
      react("Undo", op.label || "");
      return true;
    }
    async function redoExplorer() {
      const op = explorerRedo.pop();
      if (!op) return false;
      for (const step of op.steps) await applyMove(step.from, step.to);
      explorerUndo.push(op);
      react("Redo", op.label || "");
      return true;
    }

    /** F2 inline rename of a file or folder */
    async function renameExplorerEntry({ path, newName } = {}, { record = true } = {}) {
      const from = normalizeCleanPath(path || "");
      const name = String(newName || "").trim();
      if (!from || !name) return false;
      const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
      const to = parent ? parent + "/" + name : name;
      if (to === from) return true;
      const key = keyOfPath(from);
      if (key && files.value[key] && !files.value[key].diskMedia) {
        await renameWorkspaceFile(key, to);
      } else {
        if (dirtyKeys.value.some((k) => (normalizeCleanPath(files.value[k]?.path || "") + "/").startsWith(from + "/"))) {
          react("Save first!", from.split("/").pop());
          return false;
        }
        try {
          const res = await apiClient.renameWorkspacePath(from, name);
          if (!res || !res.ok) { react("Rename failed 😿", (res && res.error) || ""); return false; }
        } catch (err) {
          react("Rename failed 😿", String(err && err.message ? err.message : err));
          return false;
        }
        await reloadKeepingDirty();
      }
      if (record) pushExplorerUndo({ label: "Rename", steps: [{ from, to }] });
      return true;
    }

    async function pasteExplorerEntries(targetFolder = "") {
      const clip = fileClipboard.value;
      if (!clip || !Array.isArray(clip.items) || !clip.items.length) return false;
      const target = normalizeCleanPath(targetFolder || "");
      if (clip.mode === "cut") {
        await moveExplorerEntries({ items: clip.items, targetFolder: target });
        fileClipboard.value = null;
        return true;
      }
      let last = "";
      const failed = [];
      for (const it of clip.items) {
        // unsaved text of a copied file goes to disk first, so the copy has what the editor shows
        const k = it.key || keyOfPath(it.path);
        if (k && files.value[k]?.dirty) { try { await saveFile(k); } catch { /* copy the disk version */ } }
        try {
          const res = await apiClient.copyWorkspacePath(it.path, target);
          if (res && res.ok) last = res.path; else failed.push(it.path.split("/").pop());
        } catch { failed.push(it.path.split("/").pop()); }
      }
      if (last) {
        await reloadKeepingDirty();
        if (target) collapsedFolders[target] = false;
        addSnapshot(`Pasted ${clip.items.length} item(s) into ${target || "the workspace root"}.`);
        react("Pasted!", last.split("/").pop());
      }
      if (failed.length) react("Paste failed 😿", failed.join(", "));
      return last;
    }

    function closeTab(key) {
      const idx = openTabKeys.value.indexOf(key);
      if (idx === -1) return;
      openTabKeys.value.splice(idx, 1);
      if (files.value[key]?.isExtensionTab || files.value[key]?.isGitDiff || files.value[key]?.isPreviewTab) {
        delete files.value[key];
      }
      if (activeFileKey.value === key) {
        if (openTabKeys.value.length === 0) {
          activeFileKey.value = null;
        } else {
          const fallbackIdx = Math.max(0, idx - 1);
          activeFileKey.value = openTabKeys.value[fallbackIdx];
        }
      }
    }

    function closeOtherTabs(key) {
      if (!files.value[key]) return;
      openTabKeys.value = [key];
      activeFileKey.value = key;
    }

    function closeAllTabs() {
      openTabKeys.value = [];
      activeFileKey.value = null;
    }

    function cycleTab(direction = 1) {
      if (openTabKeys.value.length <= 1) return;
      const currentIdx = openTabKeys.value.indexOf(activeFileKey.value);
      const nextIdx =
        (currentIdx + direction + openTabKeys.value.length) % openTabKeys.value.length;
      activeFileKey.value = openTabKeys.value[nextIdx];
    }

    function reorderTab({ fromKey, toKey, position = "before" } = {}) {
      if (!fromKey || !toKey || fromKey === toKey) return;
      const fromIdx = openTabKeys.value.indexOf(fromKey);
      const toIdx = openTabKeys.value.indexOf(toKey);
      if (fromIdx < 0 || toIdx < 0) return;

      const next = [...openTabKeys.value];
      const [moved] = next.splice(fromIdx, 1);
      let insertIdx = next.indexOf(toKey);
      if (insertIdx < 0) return;
      if (position === "after") insertIdx += 1;
      next.splice(insertIdx, 0, moved);
      openTabKeys.value = next;
    }

    function toggleFolder(folderName) {
      collapsedFolders[folderName] = !collapsedFolders[folderName];
      if (!collapsedFolders[folderName]) {
        pushRecent("folder", folderName);
      }
    }

    function collapseAllFolders() {
      for (const folder of folders.value) {
        collapsedFolders[folder] = true;
      }
    }

    /* ---- Save / Save As / Auto Save (File menu, title bar switch; like VS Code) ---- */
    const featureFlags = require("services/featureFlags").flags;
    const autoSaveOn = () => featureFlags.autoSave !== false;
    const saveTimers = new Map();
    const traceSave = (kind, data) => {
      try { require("services/ideTrace").trace(kind, data); } catch { /* no trace */ }
    };

    /** write one file to disk now; clears its unsaved mark (●) */
    async function saveFile(key) {
      const f = key && files.value[key];
      if (!f || f.isGitDiff || f.isExtensionTab || f.isPreviewTab || f.lazyContent) return false;
      clearTimeout(saveTimers.get(key));
      saveTimers.delete(key);
      const content = f.content;
      try {
        await apiClient.saveFileContent(key, content);
        // typed again while saving: stay dirty for the newer text
        if (files.value[key] && files.value[key].content === content) files.value[key].dirty = false;
        try {
          require("services/localHistory").localHistory.record(projectName.value, f.path, content, "File Saved")
            .then((added) => { if (added) window.dispatchEvent(new CustomEvent("mbbide:local-history", { detail: { path: f.path } })); });
        } catch { /* no local history */ }
        return true;
      } catch (err) {
        traceSave("GAP.save", { path: f.path, error: String(err && err.message ? err.message : err) });
        react("Save failed 😿", f.path);
        try { window.__MBB.require("services/notifications").notify({ severity: "error", message: `Failed to save '${f.path}'`, detail: String(err && err.message ? err.message : err), source: "Files" }); } catch { /* no notifications */ }
        return false;
      }
    }

    const dirtyKeys = computed(() => Object.keys(files.value || {}).filter((k) => files.value[k] && files.value[k].dirty));

    async function saveActive() {
      const key = activeFileKey.value;
      if (!key) return false;
      const ok = await saveFile(key);
      if (ok) react("Saved! 💾", files.value[key] ? files.value[key].path.split("/").pop() : "");
      return ok;
    }

    async function saveAll() {
      const keys = [...dirtyKeys.value];
      let saved = 0;
      for (const k of keys) if (await saveFile(k)) saved += 1;
      if (keys.length) react("Saved all! 💾", `${saved} file`);
      return saved;
    }

    /** a copy of the active file outside the project (Android: DocumentsUI picker) */
    async function saveActiveAs() {
      const f = activeFile.value;
      if (!f || f.isExtensionTab || f.isPreviewTab) return { ok: false, error: "No file open." };
      if (f.lazyContent) await loadLazyFileContent(activeFileKey.value);
      const r = await require("services/fileSave").saveAsDocument({ name: f.path, content: files.value[activeFileKey.value].content || "" });
      if (r.ok) react("Saved as 💾", r.name);
      else if (!r.cancelled) react("Save As failed 😿", r.error || "");
      return r;
    }

    function setAutoSave(on) {
      require("services/featureFlags").setFlag("autoSave", on);
      traceSave("autosave", { on: on ? "yes" : "no", unsaved: dirtyKeys.value.length });
      if (on) saveAll(); // VS Code: switching Auto Save on writes what is pending
    }

    function contentChanged(key, nextContent, delayMs) {
      files.value[key].content = nextContent;
      files.value[key].dirty = true;
      if (!autoSaveOn()) return; // Auto Save off: the tab shows ● until Save (Ctrl+S)
      clearTimeout(saveTimers.get(key));
      if (!delayMs) { saveFile(key); return; }
      saveTimers.set(key, setTimeout(() => saveFile(key), delayMs));
    }

    function updateActiveContent(nextContent) {
      const key = activeFileKey.value;
      if (!key || !files.value[key]) return;
      if (files.value[key].isGitDiff || files.value[key].isExtensionTab || files.value[key].isPreviewTab) return;
      if (files.value[key].lazyContent) return; // text not loaded yet: never overwrite the disk file
      contentChanged(key, nextContent, 350);
    }

    function updateFileContentByKey(key, nextContent) {
      if (!key || !files.value[key]) return;
      if (files.value[key].isGitDiff || files.value[key].isExtensionTab || files.value[key].isPreviewTab) return;
      if (files.value[key].lazyContent) return; // text not loaded yet: never overwrite the disk file
      contentChanged(key, nextContent, 0);
    }

    function updateCursor(line, col) {
      cursorLine.value = line;
      cursorCol.value = col;
    }

    async function createNewFile(rawName) {
      const cleanPath = normalizeCleanPath(rawName);
      if (!cleanPath) return false;

      const base = cleanPath.split("/").pop();
      const key = files.value[base] ? cleanPath.replace(/[\\/]/g, "__") : base;
      const { lang, badge, mediaKind } = inferMeta(cleanPath);

      if (cleanPath.includes("/")) {
        const folder = cleanPath.slice(0, cleanPath.lastIndexOf("/"));
        ensureFolderAncestorsClient(folders.value, folder);
      }

      projectOpen.value = true;
      files.value[key] = {
        path: cleanPath,
        lang,
        badge,
        ...(mediaKind ? { mediaKind } : {}),
        content: mediaKind === "vector"
          ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">\n  <circle cx="60" cy="60" r="46" fill="#ffd6ea" stroke="#2d1e38" stroke-width="4" />\n  <text x="60" y="66" text-anchor="middle" font-size="20" fill="#2d1e38">SVG</text>\n</svg>\n`
          : `// New file: ${cleanPath}\n`
      };

      if (!openTabKeys.value.includes(key)) {
        openTabKeys.value.push(key);
      }
      activeFileKey.value = key;
      isExplorerDrawerOpen.value = false;
      addSnapshot(`Created file ${cleanPath}.`);
      pushRecent("file", cleanPath);
      react("New File!", base);

      apiClient.createWorkspaceFile(cleanPath).catch(() => {});
      return true;
    }

    async function createNewFolder(rawFolder) {
      const cleanFolder = normalizeCleanPath(rawFolder);
      if (!cleanFolder) return false;

      ensureFolderAncestorsClient(folders.value, cleanFolder);
      projectOpen.value = true;
      addSnapshot(`Created folder ${cleanFolder}/.`);
      pushRecent("folder", cleanFolder);
      react("New Folder!", `${cleanFolder}/`);

      apiClient.createWorkspaceFolder(cleanFolder).catch(() => {});
      return true;
    }

    async function handleDropFilesToExplorer({ dataTransfer, targetFolder = "" }) {
      const items = await collectDroppedFilesFromDataTransfer(dataTransfer);
      if (!items.length) return [];

      const cleanTarget = normalizeCleanPath(targetFolder);
      if (cleanTarget) {
        ensureFolderAncestorsClient(folders.value, cleanTarget);
      }
      projectOpen.value = true;

      const addedKeys = [];
      for (const item of items) {
        const relPath = cleanTarget ? `${cleanTarget}/${item.relativePath}` : item.relativePath;
        if (relPath.includes("/")) {
          ensureFolderAncestorsClient(folders.value, relPath.slice(0, relPath.lastIndexOf("/")));
        }
        const existingEntry = Object.entries(files.value).find(
          ([_k, f]) => String(f.path || "").toLowerCase() === relPath.toLowerCase()
        );
        const key = existingEntry ? existingEntry[0] : (files.value[item.name] ? relPath.replace(/[\\/]/g, "__") : item.name);
        const meta = inferMeta(relPath);
        files.value[key] = {
          path: relPath,
          lang: meta.lang,
          badge: meta.badge,
          ...(item.mediaKind ? { mediaKind: item.mediaKind } : {}),
          mime: item.mime,
          sizeBytes: item.sizeBytes,
          mediaUrl: item.dataUrl || "",
          loadingMedia: false,
          mediaError: "",
          content: item.textContent || ""
        };
        addedKeys.push(key);
      }

      addSnapshot(`Dropped ${items.length} file(s) into ${cleanTarget || "project"}.`);
      react("Saved! ★", `${items.length} file(s)`);

      try {
        const res = await apiClient.dropFilesToWorkspace({
          projectName: projectName.value,
          targetFolder: cleanTarget,
          files: items.map((it) => ({
            relativePath: it.relativePath,
            name: it.name,
            mediaKind: it.mediaKind,
            mime: it.mime,
            sizeBytes: it.sizeBytes,
            isBinary: it.isBinary,
            base64: it.base64,
            dataUrl: it.dataUrl,
            textContent: it.textContent
          }))
        });
        if (res?.files) {
          for (const k of res.addedKeys || []) {
            if (res.files[k] && files.value[k]) {
              files.value[k].diskPath = res.files[k].diskPath;
            }
          }
        }
      } catch {
        /* client state already updated in realtime */
      }

      return addedKeys;
    }

    async function handleDropToEditor({ dataTransfer }) {
      const mbbRaw = dataTransfer?.getData?.("application/x-mbb-entry");
      if (mbbRaw) {
        try {
          const parsed = JSON.parse(mbbRaw);
          const list = Array.isArray(parsed.items) && parsed.items.length ? parsed.items : [parsed];
          let opened = false;
          for (const entry of list) {
            if (entry.key && !entry.isFolder && files.value[entry.key]) {
              selectFile(entry.key);
              opened = true;
            }
          }
          if (opened) return;
        } catch {
          /* ignore */
        }
      }

      const addedKeys = await handleDropFilesToExplorer({ dataTransfer, targetFolder: "" });
      for (const k of addedKeys) {
        if (!openTabKeys.value.includes(k)) {
          openTabKeys.value.push(k);
        }
        activeFileKey.value = k;
        pushRecent("file", files.value[k]?.path || k);
      }
    }

    /* Explorer drag & drop move (VS Code): files are renamed in place (unsaved edits kept),
     * folders are moved on disk by the server and the tree is re-read. */
    async function moveExplorerEntries({ items = [], targetFolder = "" } = {}, { record = true } = {}) {
      const target = normalizeCleanPath(targetFolder || "");
      let movedFolder = false;
      const steps = [];
      for (let it of items) {
        const from = normalizeCleanPath(it.path || "");
        if (!from) continue;
        const base = from.split("/").pop();
        const to = target ? target + "/" + base : base;
        if (to === from || (target + "/").startsWith(from + "/")) continue;
        if (!it.isFolder && it.key && files.value[it.key] && !files.value[it.key].diskMedia) {
          await renameWorkspaceFile(it.key, to);
          steps.push({ from, to });
          continue;
        }
        if (!it.isFolder && !files.value[it.key]) it = { ...it, isFolder: true }; // media/disk-only entry: move on disk
        if (it.isFolder) {
          if (dirtyKeys.value.some((k) => (normalizeCleanPath(files.value[k]?.path || "") + "/").startsWith(from + "/"))) {
            react("Save first!", base);
            continue;
          }
          try {
            const res = await apiClient.moveWorkspacePath(from, target);
            if (res && res.ok) { movedFolder = true; steps.push({ from, to }); }
          } catch { /* the server said no (exists / invalid): keep the tree */ }
        }
      }
      if (target) collapsedFolders[target] = false;
      if (movedFolder) await reloadKeepingDirty();
      if (record && steps.length) pushExplorerUndo({ label: "Move", steps });
      return steps.length > 0;
    }

    async function renameWorkspaceFile(key, newPath) {
      const target = files.value[key];
      const cleanPath = String(newPath || "").trim().replace(/^\/+/, "");
      if (!target || !cleanPath) return false;

      const oldPath = target.path;
      const { lang, badge } = inferMeta(cleanPath);
      target.path = cleanPath;
      target.lang = lang;
      target.badge = badge;

      if (cleanPath.includes("/")) {
        const folder = cleanPath.slice(0, cleanPath.lastIndexOf("/"));
        if (folder && !folders.value.includes(folder)) {
          folders.value.push(folder);
        }
      }

      addSnapshot(`Renamed ${oldPath} to ${cleanPath}.`);
      pushRecent("file", cleanPath);
      react("Renamed!", cleanPath.split("/").pop());

      apiClient.renameWorkspaceFile(key, cleanPath).catch(() => {});
      return true;
    }

    async function deleteWorkspaceFile(key) {
      if (!files.value[key]) return false;
      const removedPath = files.value[key].path;
      closeTab(key);
      delete files.value[key];
      addSnapshot(`Deleted ${removedPath}.`);
      react("Deleted!", "Clean ♪");

      apiClient.deleteWorkspacePath(removedPath).catch(() => {});
      return true;
    }

    async function duplicateWorkspaceFile(key) {
      const source = files.value[key];
      if (!source) return false;

      const copyPath = makeNumberedPath(source.path);
      const copyKey = copyPath.replace(/[\\/]/g, "__");
      const { lang, badge } = inferMeta(copyPath);

      files.value[copyKey] = {
        path: copyPath,
        lang,
        badge,
        content: source.content
      };
      openTabKeys.value.push(copyKey);
      activeFileKey.value = copyKey;
      addSnapshot(`Duplicated ${source.path} as ${copyPath}.`);
      pushRecent("file", copyPath);
      react("Duplicated!", copyPath.split("/").pop());

      apiClient.createWorkspaceFile(copyPath).then(() => {
        apiClient.saveFileContent(copyKey, source.content).catch(() => {});
      }).catch(() => {});
      return true;
    }

    function copyFileToClipboard(key) {
      const source = files.value[key];
      if (!source) return false;
      return setExplorerClipboard("copy", [{ key, path: source.path, isFolder: false }]);
    }

    function cutFileToClipboard(key) {
      const source = files.value[key];
      if (!source) return false;
      return setExplorerClipboard("cut", [{ key, path: source.path, isFolder: false }]);
    }

    async function pasteFromClipboard(targetFolder = "") {
      const clip = fileClipboard.value;
      if (clip && Array.isArray(clip.items)) return pasteExplorerEntries(targetFolder);
      if (!clip || !files.value[clip.key]) return false;

      const source = files.value[clip.key];
      const baseName = source.path.split("/").pop();
      const folderPrefix = targetFolder
        ? `${String(targetFolder).replace(/^\/+|\/+$/g, "")}/`
        : source.path.includes("/")
          ? source.path.slice(0, source.path.lastIndexOf("/") + 1)
          : "";

      const desiredPath = `${folderPrefix}${baseName}`;
      const finalPath = makeNumberedPath(desiredPath);

      if (clip.mode === "cut") {
        await renameWorkspaceFile(clip.key, finalPath);
        fileClipboard.value = null;
        return true;
      }

      const newKey = finalPath.replace(/[\\/]/g, "__");
      const { lang, badge } = inferMeta(finalPath);

      if (finalPath.includes("/")) {
        const folder = finalPath.slice(0, finalPath.lastIndexOf("/"));
        if (folder && !folders.value.includes(folder)) {
          folders.value.push(folder);
          collapsedFolders[folder] = false;
        }
      }

      files.value[newKey] = {
        path: finalPath,
        lang,
        badge,
        content: source.content
      };
      openTabKeys.value.push(newKey);
      activeFileKey.value = newKey;
      addSnapshot(`Pasted ${finalPath}.`);
      pushRecent("file", finalPath);
      react("Pasted!", finalPath.split("/").pop());

      apiClient.createWorkspaceFile(finalPath).then(() => {
        apiClient.saveFileContent(newKey, source.content).catch(() => {});
      }).catch(() => {});
      return true;
    }

    function deleteFolder(folderName) {
      const prefix = `${folderName}/`;
      const keysInside = Object.entries(files.value)
        .filter(([, f]) => f.path.startsWith(prefix))
        .map(([k]) => k);
      for (const k of keysInside) {
        deleteWorkspaceFile(k);
      }
      folders.value = folders.value.filter((f) => f !== folderName);
      apiClient.deleteWorkspacePath(folderName).catch(() => {});
      addSnapshot(`Deleted folder ${folderName}/.`);
      react("Removed!", `${folderName}/`);
    }

    async function applyMochiSetup({ execMode, targetOs, packages, writeScripts = false }) {
      setupState.execMode = execMode;
      setupState.targetOs = targetOs;
      setupState.packages = [...packages];
      addSnapshot(`Updated Mochi Setup (${execMode} · ${targetOs}).`);
      try {
        // the server writes berry.json (and scripts/build.*) into the project folder
        const res = await apiClient.applyWorkspaceSetup({ execMode, targetOs, packages, writeScripts });
        const written = (res && res.setupWritten) || [];
        for (const rel of written) {
          const entry = Object.entries((res && res.files) || {}).find(([, f]) => f && f.path === rel);
          if (!entry) continue;
          const [key, file] = entry;
          const local = Object.keys(files.value).find((k) => files.value[k] && files.value[k].path === rel);
          if (local) files.value[local].content = file.content;
          else files.value[key] = { ...file };
          if (rel.includes("/")) {
            const folder = rel.slice(0, rel.lastIndexOf("/"));
            if (!folders.value.includes(folder)) folders.value = [...folders.value, folder];
          }
        }
        react("Saved! ★", written.length ? written.join(", ") : targetOs);
        return { ok: true, written, root: (res && res.setupRoot) || "" };
      } catch (err) {
        react("Not saved", String(err && err.message ? err.message : err).slice(0, 60));
        return { ok: false, error: String(err && err.message ? err.message : err) };
      }
    }

    function registerLocalProject(name, starterKit, source = `local://${name}`) {
      const idx = savedProjects.value.findIndex((p) => p.name === name);
      const item = {
        name,
        starterKit: starterKit || "Vue + Crystallium UI",
        source,
        lastOpenedAt: new Date().toISOString()
      };
      if (idx >= 0) savedProjects.value[idx] = item;
      else savedProjects.value.unshift(item);
    }

    async function createNewProject({ name, starterKit, initGit = false, storage = "", password = "" }) {
      const cleanName = String(name || "").trim() || "berry-app";
      const kitName = starterKit || "Zero Template (Empty)";
      const bundle = createStarterBundle(cleanName, kitName, setupState);

      projectOpen.value = true;
      projectName.value = cleanName;
      folders.value = [...bundle.folders];
      files.value = bundle.files;
      openTabKeys.value = Object.keys(bundle.files);
      activeFileKey.value = openTabKeys.value[0] || null;
      isExplorerDrawerOpen.value = false;

      registerLocalProject(cleanName, kitName);
      addSnapshot(`Created project "${cleanName}" (${kitName}).`);
      pushRecent("project", cleanName, cleanName);
      react("Ready!", "Yay! ♪");

      try {
        const res = await apiClient.createWorkspaceProject({ projectName: cleanName, starterKit: kitName, initGit: Boolean(initGit), ...(storage ? { storage } : {}), ...(password ? { password } : {}) });
        if (res?.files) {
          hydrateWorkspace({ ...res, projectOpen: true }, { freshOpen: true });
        } else if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
        }
      } catch {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
        }
      }
    }

    const traceUi = (kind, data) => {
      try { require("services/ideTrace").trace(kind, data); } catch { /* no trace */ }
    };
    const loadError = ref("");

    async function loadProject(name) {
      const saved = savedProjects.value.find((p) => p.name === name);
      loadError.value = "";
      if (!saved) {
        loadError.value = `Project not found: ${name}`;
        traceUi("GAP.project-load", { name, error: loadError.value });
        return { ok: false, error: loadError.value };
      }
      traceUi("project.load", { name, diskPath: saved.diskPath, kit: saved.starterKit });

      if (saved.diskPath) {
        const r = await openDiskProjectFolder(saved.diskPath);
        if (!r.ok) {
          loadError.value = r.error;
          react("Could not open 😿", r.error);
          traceUi("GAP.project-load", { name, diskPath: saved.diskPath, error: r.error });
        }
        return r;
      }

      // Ask the server first: the project may have real files on disk (<projects root>/<name>).
      // Only when the server cannot be reached show the starter kit made in the browser.
      try {
        const res = await require("services/projectLock").withUnlock(saved.name, (password) => apiClient.loadWorkspaceProject(saved.name, password));
        if (res?.files) {
          hydrateWorkspace({ ...res, projectOpen: true }, { freshOpen: true });
          saved.lastOpenedAt = new Date().toISOString();
          isExplorerDrawerOpen.value = false;
          addSnapshot(`Loaded project "${saved.name}".`);
          pushRecent("project", saved.name, saved.name);
          react(res.fromTemplate ? "Template ✨" : "Loaded! ★", saved.name);
          traceUi("project.loaded", { name, files: Object.keys(res.files).length, folders: (res.folders || []).length, root: res.diskWorkspaceRoot, template: res.fromTemplate });
          if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
          return { ok: true };
        }
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (!/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
          loadError.value = msg;
          react("Could not open 😿", msg);
          traceUi("GAP.project-load", { name, error: msg });
          return { ok: false, error: msg };
        }
      }

      const bundle = createStarterBundle(saved.name, saved.starterKit, setupState);
      projectOpen.value = true;
      projectName.value = saved.name;
      projectSource.value = saved.source || `local://${saved.name}`;
      folders.value = [...bundle.folders];
      files.value = bundle.files;
      openTabKeys.value = Object.keys(bundle.files);
      activeFileKey.value = openTabKeys.value[0] || null;
      saved.lastOpenedAt = new Date().toISOString();
      isExplorerDrawerOpen.value = false;

      addSnapshot(`Loaded project "${saved.name}" (offline starter kit).`);
      pushRecent("project", saved.name, saved.name);
      react("Loaded! ★", saved.name);
      return { ok: true, offline: true };
    }

    async function openDiskProjectFolder(folderPath) {
      // keep the leading "/" (or "C:/"): normalizeCleanPath made "/opt/x" the relative "opt/x",
      // the server then answered "folder not found" and the Explorer never changed
      const clean = String(folderPath || "").trim().replace(/\\+/g, "/").replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
      if (!clean) return { ok: false, error: "Folder path required" };
      try {
        // a locked project asks for its password in the window (services/projectLock)
        const res = await require("services/projectLock").withUnlock(clean.split("/").pop(), (password) => apiClient.openWorkspaceFolder(clean, password));
        if (res?.workspace) {
          hydrateWorkspace({ ...res.workspace, projectOpen: true }, { freshOpen: true });
          isExplorerDrawerOpen.value = false;
          react("Opened! 📂", res.workspace.projectName || "Folder");
          return { ok: true, workspace: res.workspace };
        }
        return { ok: false, error: res?.error || "Failed to open folder" };
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : err) };
      }
    }

    async function loadPickedBrowserFolder(fileList) {
      const arr = Array.from(fileList || []);
      if (!arr.length) return;
      const firstRel = String(arr[0]?.webkitRelativePath || arr[0]?.name || "picked-folder");
      const rootFolderName = firstRel.includes("/") ? firstRel.split("/")[0] : "opened-folder";
      const nextFolders = [];
      const nextFiles = {};
      let count = 0;

      for (const f of arr) {
        if (count >= 250) break;
        const rawRel = normalizeCleanPath(f.webkitRelativePath || f.name);
        const rel = rawRel.startsWith(`${rootFolderName}/`)
          ? rawRel.slice(rootFolderName.length + 1)
          : rawRel;
        if (!rel || /(^|\/)(\.git|node_modules|dist|build)(\/|$)/i.test(rel)) continue;

        if (rel.includes("/")) {
          ensureFolderAncestorsClient(nextFolders, rel.slice(0, rel.lastIndexOf("/")));
        }

        const meta = inferMeta(rel);
        const key = nextFiles[f.name] ? rel.replace(/[\\/]/g, "__") : f.name;
        if (meta.mediaKind && meta.mediaKind !== "vector") {
          nextFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            mediaKind: meta.mediaKind,
            mime: f.type || "",
            sizeBytes: f.size || 0,
            mediaUrl: URL.createObjectURL(f),
            content: ""
          };
        } else if ((f.size || 0) <= 512 * 1024) {
          let text = "";
          try {
            text = await f.text();
          } catch {
            text = `// Binary file (${f.size || 0} bytes): ${rel}\n`;
          }
          nextFiles[key] = {
            path: rel,
            lang: meta.lang,
            badge: meta.badge,
            mediaKind: meta.mediaKind,
            mime: f.type || "",
            sizeBytes: f.size || text.length,
            mediaUrl: meta.mediaKind === "vector" ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` : "",
            content: text
          };
        }
        count += 1;
      }

      projectOpen.value = true;
      projectName.value = rootFolderName;
      projectSource.value = `folder://${rootFolderName}`;
      folders.value = nextFolders;
      files.value = nextFiles;
      const keys = Object.keys(nextFiles);
      openTabKeys.value = keys.slice(0, 6);
      activeFileKey.value = openTabKeys.value[0] || null;
      isExplorerDrawerOpen.value = false;
      addSnapshot(`Opened PC folder "${rootFolderName}" (${count} files).`);
      pushRecent("project", rootFolderName, rootFolderName);
      react("Opened! 📂", rootFolderName);
    }

    async function cloneRepository({ repoUrl, branch, targetDir }) {
      const cleanUrl = String(repoUrl || "").trim();
      if (!cleanUrl) return { ok: false, error: "Repository URL is required." };

      const repoName =
        cleanUrl
          .replace(/\.git$/i, "")
          .split(/[\\/]/)
          .filter(Boolean)
          .pop() || "cloned-berry-repo";

      try {
        const response = await apiClient.cloneGitRepository({ repoUrl: cleanUrl, branch, targetDir });
        if (response?.workspace?.files) {
          hydrateWorkspace({ ...response.workspace, projectOpen: true }, { freshOpen: true });
          react("Cloned! ★", repoName);
          return { ok: true, cloneInfo: response.cloneInfo || "Cloned!" };
        }
        return { ok: false, error: "Clone returned an empty workspace." };
      } catch (err) {
        const message = String(err && err.message ? err.message : "Clone failed.");
        react("Clone failed", repoName);
        return { ok: false, error: message };
      }
    }

    async function openFolderFromDisk(folderPath) {
      const clean = String(folderPath || "").trim();
      if (!clean) return { ok: false, error: "Folder path is required." };
      try {
        const response = await apiClient.openWorkspaceFolder(clean);
        if (response?.workspace?.files) {
          hydrateWorkspace({ ...response.workspace, projectOpen: true }, { freshOpen: true });
          react("Folder opened ★", projectName.value);
          return { ok: true, projectName: projectName.value };
        }
        return { ok: false, error: "Folder opened but returned no files." };
      } catch (err) {
        return { ok: false, error: String(err && err.message ? err.message : "Open folder failed.") };
      }
    }

    function returnToMain() {
      projectOpen.value = false;
      openTabKeys.value = [];
      activeFileKey.value = null;
      isExplorerDrawerOpen.value = false;
      addSnapshot(`Returned to Main launcher from "${projectName.value}".`);
      react("Main Hub", "Pick project!");

      apiClient.closeWorkspaceProject().finally(() => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("mbbide:scm-refresh"));
        }
      });
    }

    function openRecentItem(item) {
      if (!item) return;
      if (item.kind === "project") {
        loadProject(item.name);
        return;
      }

      if (!projectOpen.value) {
        projectOpen.value = true;
      }

      if (item.kind === "folder") {
        collapsedFolders[item.name] = false;
        pushRecent("folder", item.name);
        react("Opened!", `${item.name}/`);
        return;
      }

      const foundEntry = Object.entries(files.value).find(
        ([, file]) => file.path === item.name
      );
      if (foundEntry) {
        selectFile(foundEntry[0]);
        react("Reopened!", item.name.split("/").pop());
      } else if (item.projectName) {
        loadProject(item.projectName);
      }
    }

    function toggleExplorerDrawer() {
      isExplorerDrawerOpen.value = !isExplorerDrawerOpen.value;
    }

    function closeExplorerDrawer() {
      isExplorerDrawerOpen.value = false;
    }

    /* ---- Live sync: reload the Explorer when the on-disk tree changes externally ----
     * (another hotspot device saved, a git checkout, an external editor). Polls a cheap tree
     * fingerprint and only reloads on a real change. A reload is POSTPONED while there are
     * unsaved edits so the user's in-progress work is never clobbered; it lands on the next
     * clean poll (or after they save). hydrateWorkspace({ preserveView }) keeps tabs/expansion. */
    const liveSyncEnabled = ref(true);
    const liveSyncNote = ref("");
    let lastFingerprint = null;
    let liveTimer = null;
    const LIVE_SYNC_MS = 2500;

    async function pollLiveSync() {
      if (!liveSyncEnabled.value || !projectOpen.value) return;
      let fp = null;
      try {
        fp = await apiClient.getWorkspaceFingerprint();
      } catch {
        return; // server briefly unavailable: keep the last known tree
      }
      const hash = fp && fp.hash ? fp.hash : null;
      if (!hash) return;
      if (lastFingerprint === null) {
        lastFingerprint = hash;
        return;
      }
      if (hash === lastFingerprint) {
        if (liveSyncNote.value) liveSyncNote.value = "";
        return;
      }
      // The tree changed on disk. If anything is dirty, wait rather than clobber it.
      if (dirtyKeys.value.length) {
        liveSyncNote.value = `${dirtyKeys.value.length} unsaved file(s) — disk changes on hold`;
        return;
      }
      lastFingerprint = hash;
      try {
        await loadFromServer({ preserveView: true });
        liveSyncNote.value = "Updated from disk";
        window.setTimeout(() => { if (liveSyncNote.value === "Updated from disk") liveSyncNote.value = ""; }, 2000);
      } catch {
        /* reload failed: keep the current tree and try again next tick */
      }
    }

    function setLiveSync(on) {
      liveSyncEnabled.value = Boolean(on);
      liveSyncNote.value = "";
      if (liveSyncEnabled.value) lastFingerprint = null; // re-baseline on the next poll
    }

    if (typeof window !== "undefined") {
      liveTimer = window.setInterval(() => { pollLiveSync(); }, LIVE_SYNC_MS);
    }

    return {
      projectOpen,
      projectName,
      projectSource,
      setupState,
      folders,
      treeGroups,
      files,
      openTabs,
      openTabKeys,
      activeFileKey,
      activeFile,
      breadcrumbSegments,
      savedProjects,
      recentHistory,
      historyItems,
      editorFontSize,
      isExplorerDrawerOpen,
      statusBarVisible,
      cursorLine,
      cursorCol,
      fileClipboard,
      selectedExplorerPaths,
      focusedExplorerPath,
      hydrateWorkspace,
      loadFromServer,
      syncDiskMediaFiles,
      importMediaFiles,
      handleDropFilesToExplorer,
      handleDropToEditor,
      selectFile,
      loadMediaFileContent,
      openDiskFile,
      openGitDiff,
      openDiffDocument,
      setExplorerClipboard,
      clearExplorerClipboard,
      pasteExplorerEntries,
      renameExplorerEntry,
      undoExplorer,
      redoExplorer,
      openExtensionTab,
      openPreviewTab,
      openMultipleFilesByPath,
      deleteExplorerPaths,
      closeTab,
      closeOtherTabs,
      closeAllTabs,
      cycleTab,
      reorderTab,
      toggleFolder,
      collapseAllFolders,
      updateActiveContent,
      updateFileContentByKey,
      saveFile,
      saveActive,
      saveAll,
      saveActiveAs,
      setAutoSave,
      dirtyKeys,
      moveExplorerEntries,
      updateCursor,
      createNewFile,
      createNewFolder,
      renameWorkspaceFile,
      deleteWorkspaceFile,
      duplicateWorkspaceFile,
      copyFileToClipboard,
      cutFileToClipboard,
      pasteFromClipboard,
      deleteFolder,
      applyMochiSetup,
      createNewProject,
      loadProject,
      loadError,
      openDiskProjectFolder,
      loadPickedBrowserFolder,
      cloneRepository,
      openFolderFromDisk,
      returnToMain,
      openRecentItem,
      toggleExplorerDrawer,
      closeExplorerDrawer,
      liveSyncEnabled,
      liveSyncNote,
      setLiveSync
    };
  }

  exports.formatRelativeTime = formatRelativeTime;
  exports.useWorkspace = useWorkspace;
});
