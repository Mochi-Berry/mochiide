window.__MBB.define("components/workbench/ExplorerSidebar", (require, _exports, module) => {
  const { FILE_ICON_MAP, vsFileIcon } = require("constants/ideDefaults");
  const ExplorerOutline = require("components/workbench/ExplorerOutline");
  const ExplorerTimeline = require("components/workbench/ExplorerTimeline");
  const { defineComponent, nextTick, onBeforeUnmount, onMounted, ref } = window.Vue;
  const lsGet = (k, d) => { try { const v = window.localStorage.getItem(k); return v === null ? d : v; } catch { return d; } };
  const lsSet = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* private mode */ } };

  module.exports = defineComponent({
    name: "ExplorerSidebar",
    props: {
      projectOpen: { type: Boolean, default: true },
      projectName: { type: String, required: true },
      targetOs: { type: String, required: true },
      treeGroups: { type: Object, required: true },
      savedProjects: { type: Array, default: () => [] },
      activeFileKey: { type: String, default: null },
      selectedPaths: { type: Array, default: () => [] },
      focusedPath: { type: String, default: "" },
      isDrawerOpen: { type: Boolean, default: false },
      activeFile: { type: Object, default: null },
      cursorLine: { type: Number, default: 1 },
      clipboard: { type: Object, default: null }
    },
    components: { ExplorerOutline, ExplorerTimeline },
    emits: [
      "select-file",
      "toggle-folder",
      "open-modal",
      "load-project",
      "import-media",
      "drop-files",
      "update:selectedPaths",
      "update:focusedPath",
      "open-selected-files",
      "delete-selected-paths",
      "file-context",
      "folder-context",
      "explorer-context",
      "refresh-explorer",
      "collapse-all",
      "create-entry",
      "move-entries",
      "rename-entry",
      "clipboard-entries",
      "paste-entries",
      "clear-clipboard",
      "explorer-undo",
      "explorer-redo",
      "open-to-side",
      "jump-result",
      "open-diff",
      "restore-content"
    ],
    setup(props, { emit }) {
      const mediaInputRef = ref(null);
      const treeRef = ref(null);
      const isExplorerDrop = ref(false);
      const hoveredFolderPath = ref("");
      const anchorPath = ref("");
      const dragging = ref(false); // an explorer row is being dragged (move), not files from outside (copy)
      const sectionOpen = ref(true); // the workspace folder section (VS Code: ▾ MOCHIIDE)
      const vsIcon = (path) => vsFileIcon(path);

      /* ---- VS Code inline New File / New Folder: an input row in the tree, no dialog ---- */
      const creating = ref(null); // { type: "file" | "folder", parent: "src" | "" }
      const createName = ref("");
      const createError = ref("");
      function parentForNew() {
        const rows = props.treeGroups?.flatRows || [];
        const focus = props.focusedPath || (props.selectedPaths || [])[0] || "";
        const row = rows.find((r) => r.fullPath === focus);
        if (!row) return "";
        if (row.rowType === "folder") return row.fullPath;
        return row.fullPath.includes("/") ? row.fullPath.slice(0, row.fullPath.lastIndexOf("/")) : "";
      }
      function startCreate(type, parent) {
        const where = parent === undefined ? parentForNew() : parent;
        sectionOpen.value = true;
        const row = (props.treeGroups?.flatRows || []).find((r) => r.fullPath === where && r.rowType === "folder");
        if (row && row.collapsed) emit("toggle-folder", where);
        creating.value = { type, parent: where };
        createName.value = "";
        createError.value = "";
        nextTick(() => {
          const el = treeRef.value?.querySelector(".tree-create-input");
          if (el) { el.focus(); el.scrollIntoView({ block: "nearest" }); }
        });
      }
      function siblingsOf(parent) {
        const rows = props.treeGroups?.flatRows || [];
        return rows
          .filter((r) => (r.fullPath.includes("/") ? r.fullPath.slice(0, r.fullPath.lastIndexOf("/")) : "") === parent)
          .map((r) => r.label.toLowerCase());
      }
      function validateCreate() {
        const name = createName.value.trim();
        if (!name) { createError.value = ""; return false; }
        if (/^[\/]|[\/]$|[<>:"|?*]/.test(name) || name.split("/").some((seg) => seg === ".." || seg === ".")) {
          createError.value = "The name " + name + " is not valid as a file or folder name. Please choose a different name.";
          return false;
        }
        if (!name.includes("/") && siblingsOf(creating.value?.parent || "").includes(name.toLowerCase())) {
          createError.value = "A file or folder " + name + " already exists at this location. Please choose a different name.";
          return false;
        }
        createError.value = "";
        return true;
      }
      function cancelCreate() {
        creating.value = null;
        createName.value = "";
        createError.value = "";
      }
      function commitCreate() {
        const c = creating.value;
        if (!c) return;
        const name = createName.value.trim();
        if (!name) { cancelCreate(); return; }
        if (!validateCreate()) return;
        const path = c.parent ? c.parent + "/" + name : name;
        creating.value = null;
        emit("create-entry", { type: c.type, path });
      }
      function onCreateBlur() {
        // VS Code: leaving the box creates the entry when the name is valid, otherwise drops it
        if (creating.value && createName.value.trim() && validateCreate()) commitCreate();
        else cancelCreate();
      }
      function onExplorerNew(e) {
        const d = (e && e.detail) || {};
        startCreate(d.type === "folder" ? "folder" : "file", typeof d.parent === "string" ? d.parent : undefined);
      }
      onMounted(() => window.addEventListener("mbbide:explorer-new", onExplorerNew));
      onBeforeUnmount(() => window.removeEventListener("mbbide:explorer-new", onExplorerNew));

      function iconFor(badge) {
        return FILE_ICON_MAP[badge] || "📄";
      }

      function lineBadge(file) {
        if (file?.mediaKind) {
          const b = Number(file.sizeBytes || 0);
          if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)}M`;
          if (b >= 1024) return `${Math.round(b / 1024)}K`;
          return file.mediaKind.slice(0, 3).toUpperCase();
        }
        const count = String(file?.content || "").split("\n").length;
        return `${count}L`;
      }

      function isPathSelected(fullPath) {
        return (props.selectedPaths || []).includes(fullPath);
      }

      function setSelection(nextPaths, nextFocused) {
        emit("update:selectedPaths", nextPaths);
        if (nextFocused !== undefined) {
          emit("update:focusedPath", nextFocused);
        }
      }

      function scrollRowIntoView(fullPath) {
        nextTick(() => {
          const listEl = treeRef.value;
          if (!listEl || !fullPath) return;
          const items = listEl.querySelectorAll("[data-tree-path]");
          for (const el of items) {
            if (el.getAttribute("data-tree-path") === fullPath) {
              el.scrollIntoView({ block: "nearest" });
              break;
            }
          }
        });
      }

      function onRowClick(event, row) {
        treeRef.value?.focus({ preventScroll: true });
        const rows = props.treeGroups?.flatRows || [];
        const currentSel = [...(props.selectedPaths || [])];

        if (event.ctrlKey || event.metaKey) {
          const idx = currentSel.indexOf(row.fullPath);
          if (idx >= 0) currentSel.splice(idx, 1);
          else currentSel.push(row.fullPath);
          anchorPath.value = row.fullPath;
          setSelection(currentSel, row.fullPath);
          return;
        }

        if (event.shiftKey && rows.length) {
          const anchor = anchorPath.value || props.focusedPath || row.fullPath;
          const startIdx = rows.findIndex((r) => r.fullPath === anchor);
          const endIdx = rows.findIndex((r) => r.fullPath === row.fullPath);
          if (startIdx >= 0 && endIdx >= 0) {
            const lo = Math.min(startIdx, endIdx);
            const hi = Math.max(startIdx, endIdx);
            const rangePaths = rows.slice(lo, hi + 1).map((r) => r.fullPath);
            setSelection(rangePaths, row.fullPath);
            return;
          }
        }

        anchorPath.value = row.fullPath;
        setSelection([row.fullPath], row.fullPath);
        if (row.rowType === "folder") {
          emit("toggle-folder", row.fullPath);
        } else if (row.file?.key) {
          emit("select-file", row.file.key);
        }
      }

      /* ---- Explorer panes (VS Code: folder · OUTLINE · TIMELINE), resizable by their top sash ---- */
      const outlineOpen = ref(lsGet("mbbide_pane_outline", "0") === "1");
      const timelineOpen = ref(lsGet("mbbide_pane_timeline", "0") === "1");
      const outlineHeight = ref(Number(lsGet("mbbide_pane_outline_h", "220")) || 220);
      const timelineHeight = ref(Number(lsGet("mbbide_pane_timeline_h", "180")) || 180);
      function togglePane(which) {
        const r = which === "outline" ? outlineOpen : timelineOpen;
        r.value = !r.value;
        lsSet(which === "outline" ? "mbbide_pane_outline" : "mbbide_pane_timeline", r.value ? "1" : "0");
      }
      function startPaneResize(which, e) {
        const h = which === "outline" ? outlineHeight : timelineHeight;
        const y0 = e.clientY;
        const h0 = h.value;
        const el = e.currentTarget;
        try { el.setPointerCapture(e.pointerId); } catch { /* old WebView */ }
        e.preventDefault();
        const max = Math.max(120, window.innerHeight - 200);
        const move = (ev) => { h.value = Math.max(60, Math.min(max, h0 + (y0 - ev.clientY))); };
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          lsSet(which === "outline" ? "mbbide_pane_outline_h" : "mbbide_pane_timeline_h", String(Math.round(h.value)));
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }

      /* ---- F2: inline rename in the tree (VS Code), the base name pre-selected ---- */
      const renaming = ref(null); // { path, isFolder }
      const renameValue = ref("");
      const renameError = ref("");
      function startRename(path) {
        const rows = props.treeGroups?.flatRows || [];
        const row = rows.find((r) => r.fullPath === path);
        if (!row) return;
        renaming.value = { path, isFolder: row.rowType === "folder" };
        renameValue.value = row.label;
        renameError.value = "";
        nextTick(() => {
          const el = treeRef.value?.querySelector(".tree-rename-input");
          if (!el) return;
          el.focus();
          const dot = row.rowType === "folder" ? -1 : row.label.lastIndexOf(".");
          el.setSelectionRange(0, dot > 0 ? dot : row.label.length);
        });
      }
      function validateRename() {
        const r = renaming.value;
        if (!r) return false;
        const name = renameValue.value.trim();
        if (!name) { renameError.value = "A file or folder name must be provided."; return false; }
        if (/[\\/<>:"|?*]/.test(name) || name === "." || name === "..") {
          renameError.value = "The name " + name + " is not valid as a file or folder name. Please choose a different name.";
          return false;
        }
        const parent = parentOf(r.path);
        const current = r.path.split("/").pop();
        if (name.toLowerCase() !== current.toLowerCase() && siblingsOf(parent).includes(name.toLowerCase())) {
          renameError.value = "A file or folder " + name + " already exists at this location. Please choose a different name.";
          return false;
        }
        renameError.value = "";
        return true;
      }
      function cancelRename() {
        renaming.value = null;
        renameError.value = "";
        nextTick(() => treeRef.value?.focus({ preventScroll: true }));
      }
      function commitRename() {
        const r = renaming.value;
        if (!r) return;
        const name = renameValue.value.trim();
        if (!name || name === r.path.split("/").pop()) { cancelRename(); return; }
        if (!validateRename()) return;
        renaming.value = null;
        const parent = parentOf(r.path);
        const newPath = parent ? parent + "/" + name : name;
        setSelection([newPath], newPath);
        emit("rename-entry", { path: r.path, newName: name, isFolder: r.isFolder });
        nextTick(() => treeRef.value?.focus({ preventScroll: true }));
      }
      function onRenameBlur() {
        if (!renaming.value) return;
        if (validateRename()) commitRename(); else cancelRename();
      }
      const onExplorerRename = (e) => { const path = e && e.detail && e.detail.path; if (path) { sectionOpen.value = true; startRename(path); } };
      onMounted(() => window.addEventListener("mbbide:explorer-rename", onExplorerRename));
      onBeforeUnmount(() => window.removeEventListener("mbbide:explorer-rename", onExplorerRename));

      /* ---- clipboard helpers ---- */
      function selectedItems() {
        const rows = props.treeGroups?.flatRows || [];
        const sel = props.selectedPaths?.length ? props.selectedPaths : props.focusedPath ? [props.focusedPath] : [];
        return rows.filter((r) => sel.includes(r.fullPath)).map((r) => ({ path: r.fullPath, key: r.file?.key || "", isFolder: r.rowType === "folder" }));
      }
      const isCut = (path) => Boolean(props.clipboard && props.clipboard.mode === "cut" && Array.isArray(props.clipboard.items) && props.clipboard.items.some((it) => it.path === path));
      function targetFolderFor(path) {
        const rows = props.treeGroups?.flatRows || [];
        const row = rows.find((r) => r.fullPath === path);
        if (!row) return "";
        return row.rowType === "folder" ? row.fullPath : parentOf(row.fullPath);
      }
      async function copyPaths(relative) {
        const items = selectedItems();
        if (!items.length) return;
        const text = items.map((it) => (relative ? it.path : rowDiskPath({ fullPath: it.path, file: (props.treeGroups?.flatRows || []).find((r) => r.fullPath === it.path)?.file }))).join("\n");
        try { await navigator.clipboard.writeText(text); } catch { /* clipboard blocked */ }
      }

      /* ---- type to navigate (VS Code keyboard navigation): letters jump to the next match ---- */
      const typeBuffer = ref("");
      let typeTimer = 0;
      function typeNavigate(ch, rows, curIdx) {
        clearTimeout(typeTimer);
        const next = typeBuffer.value + ch.toLowerCase();
        const repeat = next.length > 1 && next.split("").every((c) => c === next[0]);
        typeBuffer.value = repeat ? next[0] : next;
        typeTimer = setTimeout(() => { typeBuffer.value = ""; }, 900);
        const q = typeBuffer.value;
        const start = q.length === 1 ? curIdx + 1 : Math.max(0, curIdx);
        for (let n = 0; n < rows.length; n += 1) {
          const r = rows[(start + n) % rows.length];
          if (String(r.label || "").toLowerCase().startsWith(q)) return r;
        }
        return null;
      }
      onBeforeUnmount(() => clearTimeout(typeTimer));

      function moveFocus(rows, nextIdx, event) {
        const nextRow = rows[Math.max(0, Math.min(rows.length - 1, nextIdx))];
        if (!nextRow) return;
        const currentFocus = props.focusedPath || props.selectedPaths?.[0] || "";
        if (event.shiftKey) {
          const anchor = anchorPath.value || currentFocus || nextRow.fullPath;
          anchorPath.value = anchor;
          const anchorIdx = Math.max(0, rows.findIndex((r) => r.fullPath === anchor));
          const idx = rows.indexOf(nextRow);
          setSelection(rows.slice(Math.min(anchorIdx, idx), Math.max(anchorIdx, idx) + 1).map((r) => r.fullPath), nextRow.fullPath);
        } else if (event.ctrlKey || event.metaKey) {
          emit("update:focusedPath", nextRow.fullPath); // focus moves, the selection stays
        } else {
          anchorPath.value = nextRow.fullPath;
          setSelection([nextRow.fullPath], nextRow.fullPath);
        }
        scrollRowIntoView(nextRow.fullPath);
      }
      const pageSize = () => {
        const el = treeRef.value;
        const row = el && el.querySelector(".tree-row");
        return el && row ? Math.max(1, Math.floor(el.clientHeight / Math.max(16, row.offsetHeight)) - 1) : 10;
      };

      /* VS Code Explorer keyboard: ↑ ↓ Home End PgUp PgDn (+Shift extends, +Ctrl moves focus only),
       * ← → collapse/expand, Ctrl+← collapse all, Enter open, Space open & keep focus / toggle folder,
       * Ctrl+Space toggle selection, Ctrl+Enter open to the side, Ctrl+A select all, F2 rename,
       * Delete / Shift+Delete delete, Ctrl+C / Ctrl+X / Ctrl+V copy · cut · paste, Ctrl+Z / Ctrl+Y undo · redo,
       * Shift+Alt+C copy path, Ctrl+Shift+Alt+C copy relative path, Escape clear, letters = type to navigate */
      function onTreeKeyDown(event) {
        if (renaming.value || creating.value) return;
        const rows = props.treeGroups?.flatRows || [];
        if (!rows.length) return;
        const key = event.key;
        const mod = event.ctrlKey || event.metaKey;
        const currentFocus = props.focusedPath || props.selectedPaths?.[0] || "";
        let curIdx = rows.findIndex((r) => r.fullPath === currentFocus);
        if (curIdx < 0 && props.activeFileKey) curIdx = rows.findIndex((r) => r.file?.key === props.activeFileKey);
        const focusedRow = curIdx >= 0 ? rows[curIdx] : rows[0];
        const lower = key.length === 1 ? key.toLowerCase() : key;
        const handled = () => { event.preventDefault(); event.stopPropagation(); };

        if (mod && !event.altKey && lower === "a") {
          handled();
          setSelection(rows.map((r) => r.fullPath), focusedRow ? focusedRow.fullPath : rows[0].fullPath);
          return;
        }
        if (mod && !event.altKey && (lower === "c" || lower === "x")) {
          const items = selectedItems();
          if (!items.length) return;
          handled();
          emit("clipboard-entries", { mode: lower === "x" ? "cut" : "copy", items });
          return;
        }
        if (mod && !event.altKey && lower === "v") {
          handled();
          emit("paste-entries", { targetFolder: targetFolderFor(currentFocus) });
          return;
        }
        if (mod && !event.altKey && (lower === "z" || lower === "y")) {
          handled();
          emit(lower === "y" || event.shiftKey ? "explorer-redo" : "explorer-undo");
          return;
        }
        if (event.altKey && event.shiftKey && lower === "c") {
          handled();
          copyPaths(mod);
          return;
        }
        if (key === "ArrowDown" || key === "ArrowUp") {
          handled();
          const delta = key === "ArrowDown" ? 1 : -1;
          moveFocus(rows, curIdx < 0 ? (delta > 0 ? 0 : rows.length - 1) : curIdx + delta, event);
          return;
        }
        if (key === "Home" || key === "End") { handled(); moveFocus(rows, key === "Home" ? 0 : rows.length - 1, event); return; }
        if (key === "PageDown" || key === "PageUp") { handled(); moveFocus(rows, Math.max(0, curIdx) + (key === "PageDown" ? pageSize() : -pageSize()), event); return; }
        if (!focusedRow) return;

        if (key === " " && mod) {
          handled();
          const nextSel = [...(props.selectedPaths || [])];
          const at = nextSel.indexOf(focusedRow.fullPath);
          if (at >= 0) nextSel.splice(at, 1); else nextSel.push(focusedRow.fullPath);
          anchorPath.value = focusedRow.fullPath;
          setSelection(nextSel, focusedRow.fullPath);
          return;
        }
        if (key === " ") {
          handled();
          if (focusedRow.rowType === "folder") emit("toggle-folder", focusedRow.fullPath);
          else if (focusedRow.file?.key) {
            emit("select-file", focusedRow.file.key);
            nextTick(() => treeRef.value?.focus({ preventScroll: true })); // open, keep the focus here
          }
          return;
        }
        if (key === "Enter") {
          handled();
          const sel = props.selectedPaths || [];
          if (mod && focusedRow.file?.key) { emit("open-to-side", focusedRow.file.key); return; }
          if (sel.length > 1) emit("open-selected-files", sel);
          else if (focusedRow.rowType === "folder") emit("toggle-folder", focusedRow.fullPath);
          else if (focusedRow.file?.key) emit("select-file", focusedRow.file.key);
          return;
        }
        if (key === "F2") { handled(); startRename(focusedRow.fullPath); return; }
        if (key === "ArrowLeft" && mod) { handled(); emit("collapse-all"); return; }
        if (key === "ArrowRight") {
          handled();
          if (focusedRow.rowType !== "folder") return;
          if (focusedRow.collapsed) emit("toggle-folder", focusedRow.fullPath);
          else if (rows[curIdx + 1] && rows[curIdx + 1].depth > focusedRow.depth) moveFocus(rows, curIdx + 1, event);
          return;
        }
        if (key === "ArrowLeft") {
          handled();
          if (focusedRow.rowType === "folder" && !focusedRow.collapsed) emit("toggle-folder", focusedRow.fullPath);
          else if (focusedRow.fullPath.includes("/")) {
            const parentIdx = rows.findIndex((r) => r.fullPath === parentOf(focusedRow.fullPath));
            if (parentIdx >= 0) moveFocus(rows, parentIdx, event);
          }
          return;
        }
        if (key === "Escape") {
          handled();
          typeBuffer.value = "";
          if (props.clipboard && props.clipboard.mode === "cut") emit("clear-clipboard");
          setSelection(focusedRow ? [focusedRow.fullPath] : [], focusedRow?.fullPath || "");
          return;
        }
        if (key === "Delete" || (key === "Backspace" && event.metaKey)) {
          const sel = props.selectedPaths?.length ? props.selectedPaths : [focusedRow.fullPath];
          handled();
          emit("delete-selected-paths", sel);
          return;
        }
        if (key.length === 1 && !mod && !event.altKey && /\S/.test(key)) {
          const hit = typeNavigate(key, rows, curIdx);
          handled();
          if (hit) { anchorPath.value = hit.fullPath; setSelection([hit.fullPath], hit.fullPath); scrollRowIntoView(hit.fullPath); }
        }
      }

      function triggerMediaPicker() {
        mediaInputRef.value?.click();
      }

      function onMediaPicked(event) {
        const list = event.target?.files;
        if (list && list.length) {
          emit("import-media", list);
        }
        if (event.target) event.target.value = "";
      }

      function rowDiskPath(row) {
        const safeProj = String(props.projectName || "mochiberry-app").replace(/[^A-Za-z0-9._-]/g, "_");
        return row.file?.diskPath || `E:/mochiide/projects/${safeProj}/${row.fullPath}`;
      }

      function startEntryDrag(event, row) {
        if (!event.dataTransfer) return;
        const rows = props.treeGroups?.flatRows || [];
        const sel = props.selectedPaths || [];
        const draggedRows = sel.length > 1 && sel.includes(row.fullPath)
          ? rows.filter((r) => sel.includes(r.fullPath))
          : [row];

        const items = draggedRows.map((r) => ({
          key: r.file?.key || "",
          path: r.fullPath,
          diskPath: rowDiskPath(r),
          isFolder: r.rowType === "folder"
        }));

        const payload = {
          ...items[0],
          items
        };
        event.dataTransfer.setData("application/x-mbb-entry", JSON.stringify(payload));
        event.dataTransfer.setData("text/plain", items.map((it) => it.diskPath).join(" "));
        event.dataTransfer.effectAllowed = "copyMove";
        dragging.value = true;
      }

      function onSidebarDragOver(event) {
        isExplorerDrop.value = true;
        if (event.dataTransfer) event.dataTransfer.dropEffect = dragging.value ? "move" : "copy";
      }
      function onDragEnd() {
        dragging.value = false;
        isExplorerDrop.value = false;
        hoveredFolderPath.value = "";
      }
      const parentOf = (path) => (String(path).includes("/") ? String(path).slice(0, String(path).lastIndexOf("/")) : "");

      function onSidebarDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          isExplorerDrop.value = false;
          hoveredFolderPath.value = "";
        }
      }

      function onSidebarDrop(event, targetFolder = "") {
        isExplorerDrop.value = false;
        hoveredFolderPath.value = "";
        if (!event.dataTransfer) return;
        const entryRaw = event.dataTransfer.getData("application/x-mbb-entry");
        if (entryRaw && !event.dataTransfer.files?.length) {
          dragging.value = false;
          try {
            const parsed = JSON.parse(entryRaw);
            const items = Array.isArray(parsed.items) && parsed.items.length ? parsed.items : [parsed];
            emit("move-entries", { items, targetFolder });
          } catch { /* not ours */ }
          return;
        }
        emit("drop-files", {
          dataTransfer: event.dataTransfer,
          targetFolder
        });
      }

      return {
        mediaInputRef,
        treeRef,
        sectionOpen,
        vsIcon,
        creating,
        createName,
        createError,
        startCreate,
        commitCreate,
        cancelCreate,
        onCreateBlur,
        validateCreate,
        onDragEnd,
        parentOf,
        isExplorerDrop,
        hoveredFolderPath,
        iconFor,
        lineBadge,
        isPathSelected,
        onRowClick,
        onTreeKeyDown,
        outlineOpen,
        timelineOpen,
        outlineHeight,
        timelineHeight,
        togglePane,
        startPaneResize,
        renaming,
        renameValue,
        renameError,
        startRename,
        validateRename,
        cancelRename,
        commitRename,
        onRenameBlur,
        isCut,
        typeBuffer,
        triggerMediaPicker,
        onMediaPicked,
        startEntryDrag,
        onSidebarDragOver,
        onSidebarDragLeave,
        onSidebarDrop
      };
    },
    template: `
      <aside
        class="sidebar-page"
        :class="{ 'open-drawer': isDrawerOpen, 'drop-active': isExplorerDrop }"
        @contextmenu.prevent="$emit('explorer-context', $event)"
        @dragover.prevent="onSidebarDragOver"
        @dragleave="onSidebarDragLeave"
        @drop.prevent="onSidebarDrop($event, '')"
      >
        <input
          ref="mediaInputRef"
          type="file"
          multiple
          accept="image/*,audio/*,video/*,.svg,.svgz,.mkv,.flac,.opus,.avif,.webp"
          style="display:none"
          @change="onMediaPicked"
        />
        <div class="explorer-header">
          <span class="explorer-title">{{ projectOpen ? "EXPLORER" : "PROJECT LAUNCHER" }}</span>
          <div class="explorer-mini-actions">
            <button
              type="button"
              class="mini-icon-btn vs-action"
              title="New Project"
              aria-label="New Project"
              @click="$emit('open-modal', 'newProject')"
            ><span class="ico-emoji" aria-hidden="true">✨</span><i class="ico-code codicon codicon-add" aria-hidden="true"></i><span class="ico-label">+Proj</span></button>
            <button
              type="button"
              class="mini-icon-btn vs-action"
              title="Open Folder…"
              aria-label="Open Folder"
              @click="$emit('open-modal', 'folderPicker')"
            ><span class="ico-emoji" aria-hidden="true">📂</span><i class="ico-code codicon codicon-folder-opened" aria-hidden="true"></i><span class="ico-label">Open</span></button>
          </div>
        </div>

        <template v-if="projectOpen">
          <div class="explorer-panes">
          <section class="explorer-pane folder-pane" :class="{ open: sectionOpen }">
          <div
            class="explorer-section-header"
            :class="{ expanded: sectionOpen }"
            role="button"
            tabindex="0"
            :aria-expanded="sectionOpen ? 'true' : 'false'"
            :title="projectName"
            @click="sectionOpen = !sectionOpen"
            @keydown.enter.prevent="sectionOpen = !sectionOpen"
          >
            <span class="section-twistie" aria-hidden="true"><span class="ico-emoji">{{ sectionOpen ? "▾" : "▸" }}</span><i class="ico-code codicon" :class="sectionOpen ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></span>
            <span class="section-title">{{ projectName.toUpperCase() }}</span>
            <span v-if="selectedPaths.length > 1" class="section-count">{{ selectedPaths.length }} selected</span>
            <div v-if="sectionOpen" class="section-actions" @click.stop>
              <button type="button" class="vs-action" title="New File…" aria-label="New File" @click="startCreate('file')"><span class="ico-emoji" aria-hidden="true">📄</span><i class="ico-code codicon codicon-new-file" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" title="New Folder…" aria-label="New Folder" @click="startCreate('folder')"><span class="ico-emoji" aria-hidden="true">📁</span><i class="ico-code codicon codicon-new-folder" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" title="Refresh Explorer" aria-label="Refresh Explorer" @click="$emit('refresh-explorer')"><span class="ico-emoji" aria-hidden="true">🔄</span><i class="ico-code codicon codicon-refresh" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" title="Collapse Folders in Explorer" aria-label="Collapse Folders in Explorer" @click="$emit('collapse-all')"><span class="ico-emoji" aria-hidden="true">📦</span><i class="ico-code codicon codicon-collapse-all" aria-hidden="true"></i></button>
              <button type="button" class="vs-action" title="Add Media (Image, SVG, Audio, Video) from Files" aria-label="Add Media" @click="triggerMediaPicker"><span class="ico-emoji" aria-hidden="true">🖼️</span><i class="ico-code codicon codicon-file-media" aria-hidden="true"></i></button>
            </div>
          </div>

          <ul
            v-show="sectionOpen"
            ref="treeRef"
            class="file-tree"
            tabindex="0"
            role="tree"
            aria-multiselectable="true"
            aria-label="Files Explorer"
            @keydown="onTreeKeyDown"
          >
            <li v-if="typeBuffer" class="tree-typeahead" aria-live="polite"><span class="ico-emoji" aria-hidden="true">🔎</span><i class="ico-code codicon codicon-search" aria-hidden="true"></i> <span data-i18n-skip>{{ typeBuffer }}</span></li>
            <li v-if="!treeGroups.flatRows.length" class="tree-empty">This folder is empty.</li>
<li v-if="creating && creating.parent === ''" class="tree-row tree-create-row" :class="{ invalid: createError }">
                <span v-for="n in 0" :key="n" class="tree-indent" aria-hidden="true"></span>
                <span class="tree-twistie" aria-hidden="true"></span>
                <span class="tree-icon ico-emoji" aria-hidden="true">{{ creating.type === 'folder' ? '📁' : '📄' }}</span><i class="tree-icon ico-code codicon" :class="creating.type === 'folder' ? 'codicon-folder' : 'codicon-file'" aria-hidden="true"></i>
                <input
                  v-model="createName"
                  class="tree-create-input"
                  type="text"
                  spellcheck="false"
                  :aria-label="creating.type === 'folder' ? 'New folder name' : 'New file name'"
                  @input="validateCreate"
                  @keydown.enter.prevent.stop="commitCreate"
                  @keydown.esc.prevent.stop="cancelCreate"
                  @keydown.stop
                  @blur="onCreateBlur"
                  @click.stop
                />
                <div v-if="createError" class="tree-create-error">{{ createError }}</div>
              </li>
            <template v-for="row in treeGroups.flatRows" :key="row.rowType + ':' + row.fullPath">
              <li
                v-if="row.rowType === 'folder'"
                :data-tree-path="row.fullPath"
                class="tree-folder-row tree-row"
                :class="{
                  'multi-selected': isPathSelected(row.fullPath),
                  'tree-focused': focusedPath === row.fullPath,
                  'drop-target-folder': hoveredFolderPath === row.fullPath,
                  'cut-pending': isCut(row.fullPath),
                  'tree-renaming': renaming && renaming.path === row.fullPath
                }"
                role="treeitem"
                :aria-expanded="row.collapsed ? 'false' : 'true'"
                :aria-selected="isPathSelected(row.fullPath) ? 'true' : 'false'"
                :title="row.fullPath"
                draggable="true"
                @dragstart="startEntryDrag($event, row)"
                @dragend="onDragEnd"
                @dragover.prevent.stop="hoveredFolderPath = row.fullPath"
                @dragleave.stop="hoveredFolderPath === row.fullPath && (hoveredFolderPath = '')"
                @drop.prevent.stop="onSidebarDrop($event, row.fullPath)"
                @click="onRowClick($event, row)"
                @contextmenu.prevent.stop="$emit('folder-context', { event: $event, folder: row.fullPath })"
              >
                <span v-for="n in row.depth" :key="n" class="tree-indent" aria-hidden="true"></span>
                <span class="tree-twistie" aria-hidden="true"><span class="ico-emoji">{{ row.collapsed ? "▸" : "▾" }}</span><i class="ico-code codicon" :class="row.collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'"></i></span>
                <span class="tree-item-name"><span class="tree-icon ico-emoji" aria-hidden="true">📁</span><input
                    v-if="renaming && renaming.path === row.fullPath"
                    v-model="renameValue"
                    class="tree-create-input tree-rename-input"
                    type="text"
                    spellcheck="false"
                    aria-label="Rename"
                    @input="validateRename"
                    @keydown.enter.prevent.stop="commitRename"
                    @keydown.esc.prevent.stop="cancelRename"
                    @keydown.stop
                    @blur="onRenameBlur"
                    @click.stop
                  /><span v-else class="tree-label">{{ row.label }}</span></span>
                <span class="tree-badge">{{ row.childCount }}</span>
                <div v-if="renaming && renaming.path === row.fullPath && renameError" class="tree-create-error">{{ renameError }}</div>
              </li>
              <li v-if="creating && creating.parent === row.fullPath && !row.collapsed" class="tree-row tree-create-row" :class="{ invalid: createError }">
                <span v-for="n in row.depth + 1" :key="n" class="tree-indent" aria-hidden="true"></span>
                <span class="tree-twistie" aria-hidden="true"></span>
                <span class="tree-icon ico-emoji" aria-hidden="true">{{ creating.type === 'folder' ? '📁' : '📄' }}</span><i class="tree-icon ico-code codicon" :class="creating.type === 'folder' ? 'codicon-folder' : 'codicon-file'" aria-hidden="true"></i>
                <input
                  v-model="createName"
                  class="tree-create-input"
                  type="text"
                  spellcheck="false"
                  :aria-label="creating.type === 'folder' ? 'New folder name' : 'New file name'"
                  @input="validateCreate"
                  @keydown.enter.prevent.stop="commitCreate"
                  @keydown.esc.prevent.stop="cancelCreate"
                  @keydown.stop
                  @blur="onCreateBlur"
                  @click.stop
                />
                <div v-if="createError" class="tree-create-error">{{ createError }}</div>
              </li>

              <li
                v-if="row.rowType !== 'folder' && row.file"
                :data-tree-path="row.fullPath"
                class="tree-item tree-row"
                :class="{
                  active: row.file.key === activeFileKey,
                  'multi-selected': isPathSelected(row.fullPath),
                  'tree-focused': focusedPath === row.fullPath,
                  'cut-pending': isCut(row.fullPath),
                  'tree-renaming': renaming && renaming.path === row.fullPath
                }"
                role="treeitem"
                :aria-selected="isPathSelected(row.fullPath) ? 'true' : 'false'"
                :title="row.fullPath"
                draggable="true"
                @dragstart="startEntryDrag($event, row)"
                @dragend="onDragEnd"
                @dragover.prevent.stop="hoveredFolderPath = parentOf(row.fullPath)"
                @drop.prevent.stop="onSidebarDrop($event, parentOf(row.fullPath))"
                @click="onRowClick($event, row)"
                @contextmenu.prevent.stop="$emit('file-context', { event: $event, file: row.file })"
              >
                <span v-for="n in row.depth" :key="n" class="tree-indent" aria-hidden="true"></span>
                <span class="tree-twistie" aria-hidden="true"></span>
                <span class="tree-item-name"><span class="tree-icon ico-emoji" aria-hidden="true">{{ iconFor(row.file.badge) }}</span><i class="tree-icon ico-code codicon" :class="'codicon-' + vsIcon(row.fullPath).icon" :style="vsIcon(row.fullPath).color ? { color: vsIcon(row.fullPath).color } : null" aria-hidden="true"></i><input
                    v-if="renaming && renaming.path === row.fullPath"
                    v-model="renameValue"
                    class="tree-create-input tree-rename-input"
                    type="text"
                    spellcheck="false"
                    aria-label="Rename"
                    @input="validateRename"
                    @keydown.enter.prevent.stop="commitRename"
                    @keydown.esc.prevent.stop="cancelRename"
                    @keydown.stop
                    @blur="onRenameBlur"
                    @click.stop
                  /><span v-else class="tree-label">{{ row.label }}</span></span>
                <span class="tree-badges">
                  <span class="tree-badge-extra">{{ lineBadge(row.file) }}</span>
                  <span class="tree-badge">{{ row.file.badge }}</span>
                </span>
                <div v-if="renaming && renaming.path === row.fullPath && renameError" class="tree-create-error">{{ renameError }}</div>
              </li>
            </template>
          </ul>
          </section>
          <ExplorerOutline
            :file="activeFile"
            :file-key="activeFileKey || ''"
            :cursor-line="cursorLine"
            :open="outlineOpen"
            :body-height="outlineHeight"
            @toggle="togglePane('outline')"
            @sash-down="startPaneResize('outline', $event)"
            @jump="$emit('jump-result', $event)"
          />
          <ExplorerTimeline
            :file="activeFile"
            :file-key="activeFileKey || ''"
            :project-name="projectName"
            :open="timelineOpen"
            :body-height="timelineHeight"
            @toggle="togglePane('timeline')"
            @sash-down="startPaneResize('timeline', $event)"
            @open-diff="$emit('open-diff', $event)"
            @restore="$emit('restore-content', $event)"
          />
          </div>
        </template>

        <div v-else class="left-launcher">
          <div class="launcher-card">
            <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🎀</span><i class="ico-code codicon codicon-info" aria-hidden="true"></i> <span class="ico-label">No Project Opened</span></div>
            <p class="launcher-desc">
              Create a fresh MochiBerry bundle, load an existing workspace, or clone a Git repository.
            </p>
            <button type="button" class="launcher-btn primary" @click="$emit('open-modal', 'newProject')">
              <span class="ico-emoji" aria-hidden="true">✨</span><i class="ico-code codicon codicon-add" aria-hidden="true"></i> <span class="ico-label">New Project</span>
            </button>
            <button type="button" class="launcher-btn blue" @click="$emit('open-modal', 'folderPicker')">
              <span class="ico-emoji" aria-hidden="true">📂</span><i class="ico-code codicon codicon-folder-opened" aria-hidden="true"></i> <span class="ico-label">Open Folder…</span>
            </button>
            <button type="button" class="launcher-btn blue" @click="$emit('open-modal', 'loadProject')">
              <span class="ico-emoji" aria-hidden="true">🗂️</span><i class="ico-code codicon codicon-folder-library" aria-hidden="true"></i> <span class="ico-label">Load Project</span>
            </button>
            <button type="button" class="launcher-btn lavender" @click="$emit('open-modal', 'gitClone')">
              <span class="ico-emoji" aria-hidden="true">🔗</span><i class="ico-code codicon codicon-repo-clone" aria-hidden="true"></i> <span class="ico-label">Git Clone URL</span>
            </button>
            <button type="button" class="launcher-btn mint" @click="$emit('load-project', 'mochiberry-app')">
              <span class="ico-emoji" aria-hidden="true">🌸</span><i class="ico-code codicon codicon-repo" aria-hidden="true"></i> <span class="ico-label">Open Sample Repo</span>
            </button>
          </div>

          <div v-if="savedProjects.length" class="launcher-card">
            <div class="launcher-title"><span class="ico-emoji" aria-hidden="true">🕒</span><i class="ico-code codicon codicon-history" aria-hidden="true"></i> <span class="ico-label">Recent</span></div>
            <div class="saved-proj-list">
              <button
                v-for="proj in savedProjects"
                :key="proj.name"
                type="button"
                class="saved-proj-item"
                @click="$emit('load-project', proj.name)"
              >
                <span><span class="ico-emoji" aria-hidden="true">📁</span><i class="ico-code codicon codicon-folder" aria-hidden="true"></i> {{ proj.name }}</span>
                <span class="tree-badge">OPEN</span>
              </button>
            </div>
          </div>
        </div>
      </aside>
    `
  });
});
