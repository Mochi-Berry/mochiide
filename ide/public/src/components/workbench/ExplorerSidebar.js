window.__MBB.define("components/workbench/ExplorerSidebar", (require, _exports, module) => {
  const { FILE_ICON_MAP } = require("constants/ideDefaults");
  const { defineComponent, nextTick, ref } = window.Vue;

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
      isDrawerOpen: { type: Boolean, default: false }
    },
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
      "explorer-context"
    ],
    setup(props, { emit }) {
      const mediaInputRef = ref(null);
      const treeRef = ref(null);
      const isExplorerDrop = ref(false);
      const hoveredFolderPath = ref("");
      const anchorPath = ref("");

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

      function onTreeKeyDown(event) {
        const rows = props.treeGroups?.flatRows || [];
        if (!rows.length) return;

        const key = event.key;
        const currentFocus = props.focusedPath || props.selectedPaths?.[0] || "";
        let curIdx = rows.findIndex((r) => r.fullPath === currentFocus);
        if (curIdx < 0 && props.activeFileKey) {
          curIdx = rows.findIndex((r) => r.file?.key === props.activeFileKey);
        }

        if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          const delta = key === "ArrowDown" ? 1 : -1;
          const nextIdx = curIdx < 0
            ? (delta > 0 ? 0 : rows.length - 1)
            : Math.max(0, Math.min(rows.length - 1, curIdx + delta));
          const nextRow = rows[nextIdx];
          if (!nextRow) return;

          const curSel = [...(props.selectedPaths || [])];
          if (event.shiftKey) {
            const anchor = anchorPath.value || currentFocus || nextRow.fullPath;
            anchorPath.value = anchor;
            const anchorIdx = Math.max(0, rows.findIndex((r) => r.fullPath === anchor));
            const lo = Math.min(anchorIdx, nextIdx);
            const hi = Math.max(anchorIdx, nextIdx);
            setSelection(rows.slice(lo, hi + 1).map((r) => r.fullPath), nextRow.fullPath);
          } else if (curSel.length > 1 || event.ctrlKey || event.metaKey) {
            // Preserve multi-selection while navigating with arrows
            emit("update:focusedPath", nextRow.fullPath);
          } else {
            anchorPath.value = nextRow.fullPath;
            setSelection([nextRow.fullPath], nextRow.fullPath);
          }
          scrollRowIntoView(nextRow.fullPath);
          return;
        }

        const focusedRow = curIdx >= 0 ? rows[curIdx] : rows[0];
        if (!focusedRow) return;

        if (key === " ") {
          event.preventDefault();
          const nextSel = [...(props.selectedPaths || [])];
          const existingIdx = nextSel.indexOf(focusedRow.fullPath);
          if (existingIdx >= 0) {
            nextSel.splice(existingIdx, 1);
          } else {
            nextSel.push(focusedRow.fullPath);
          }
          anchorPath.value = focusedRow.fullPath;
          setSelection(nextSel, focusedRow.fullPath);
          return;
        }

        if (key === "Enter") {
          event.preventDefault();
          const sel = props.selectedPaths || [];
          if (sel.length > 1) {
            emit("open-selected-files", sel);
          } else if (focusedRow.rowType === "folder") {
            emit("toggle-folder", focusedRow.fullPath);
          } else if (focusedRow.file?.key) {
            emit("select-file", focusedRow.file.key);
          }
          return;
        }

        if (key === "ArrowRight" && focusedRow.rowType === "folder") {
          event.preventDefault();
          if (focusedRow.collapsed) {
            emit("toggle-folder", focusedRow.fullPath);
          } else if (rows[curIdx + 1]) {
            const child = rows[curIdx + 1];
            setSelection(props.selectedPaths?.length > 1 ? props.selectedPaths : [child.fullPath], child.fullPath);
            scrollRowIntoView(child.fullPath);
          }
          return;
        }

        if (key === "ArrowLeft") {
          event.preventDefault();
          if (focusedRow.rowType === "folder" && !focusedRow.collapsed) {
            emit("toggle-folder", focusedRow.fullPath);
          } else if (focusedRow.fullPath.includes("/")) {
            const parentPath = focusedRow.fullPath.slice(0, focusedRow.fullPath.lastIndexOf("/"));
            setSelection(props.selectedPaths?.length > 1 ? props.selectedPaths : [parentPath], parentPath);
            scrollRowIntoView(parentPath);
          }
          return;
        }

        if (key === "Escape") {
          event.preventDefault();
          setSelection(focusedRow ? [focusedRow.fullPath] : [], focusedRow?.fullPath || "");
          return;
        }

        if (key === "Delete") {
          const sel = props.selectedPaths || [];
          if (sel.length > 0) {
            event.preventDefault();
            emit("delete-selected-paths", sel);
          }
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
      }

      function onSidebarDragOver(event) {
        isExplorerDrop.value = true;
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }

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
        if (event.dataTransfer.getData("application/x-mbb-entry") && !event.dataTransfer.files?.length) {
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
        isExplorerDrop,
        hoveredFolderPath,
        iconFor,
        lineBadge,
        isPathSelected,
        onRowClick,
        onTreeKeyDown,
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
          <span>{{ projectOpen ? "EXPLORER" : "PROJECT LAUNCHER" }}</span>
          <div class="explorer-mini-actions">
            <button
              v-if="projectOpen"
              type="button"
              class="mini-icon-btn"
              title="New File"
              @click="$emit('open-modal', 'newFile')"
            >+File</button>
            <button
              v-if="projectOpen"
              type="button"
              class="mini-icon-btn"
              title="New Folder"
              @click="$emit('open-modal', 'newFolder')"
            >+Dir</button>
            <button
              type="button"
              class="mini-icon-btn"
              title="Open Image, Vector SVG, Audio or Video File"
              @click="triggerMediaPicker"
            >+Media</button>
            <button
              type="button"
              class="mini-icon-btn"
              title="New Project"
              @click="$emit('open-modal', 'newProject')"
            >+Proj</button>
          </div>
        </div>

        <template v-if="projectOpen">
          <div class="project-folder-label">
            <span>▾ {{ projectName.toUpperCase() }}</span>
            <span>{{ selectedPaths.length > 1 ? selectedPaths.length + ' selected' : targetOs }}</span>
          </div>

          <ul
            ref="treeRef"
            class="file-tree"
            tabindex="0"
            aria-label="Project Explorer Tree (Arrow keys, Space / Ctrl+Click multi-select)"
            @keydown="onTreeKeyDown"
          >
            <template v-for="row in treeGroups.flatRows" :key="row.rowType + ':' + row.fullPath">
              <li
                v-if="row.rowType === 'folder'"
                :data-tree-path="row.fullPath"
                class="tree-folder-row"
                :class="{
                  'multi-selected': isPathSelected(row.fullPath),
                  'tree-focused': focusedPath === row.fullPath,
                  'drop-target-folder': hoveredFolderPath === row.fullPath
                }"
                :style="{ paddingLeft: (6 + row.depth * 14) + 'px' }"
                draggable="true"
                @dragstart="startEntryDrag($event, row)"
                @dragover.prevent.stop="hoveredFolderPath = row.fullPath"
                @dragleave.stop="hoveredFolderPath === row.fullPath && (hoveredFolderPath = '')"
                @drop.prevent.stop="onSidebarDrop($event, row.fullPath)"
                @click="onRowClick($event, row)"
                @contextmenu.prevent.stop="$emit('folder-context', { event: $event, folder: row.fullPath })"
              >
                <span class="tree-item-name">{{ row.collapsed ? "▸" : "▾" }} 📁 {{ row.label }}</span>
                <span class="tree-badge">{{ row.childCount }}</span>
              </li>

              <li
                v-else
                :data-tree-path="row.fullPath"
                class="tree-item"
                :class="{
                  active: row.file.key === activeFileKey,
                  'multi-selected': isPathSelected(row.fullPath),
                  'tree-focused': focusedPath === row.fullPath
                }"
                :style="{ paddingLeft: (6 + row.depth * 14) + 'px' }"
                draggable="true"
                @dragstart="startEntryDrag($event, row)"
                @click="onRowClick($event, row)"
                @contextmenu.prevent.stop="$emit('file-context', { event: $event, file: row.file })"
              >
                <span class="tree-item-name">{{ iconFor(row.file.badge) }} {{ row.label }}</span>
                <span class="tree-badges">
                  <span class="tree-badge-extra">{{ lineBadge(row.file) }}</span>
                  <span class="tree-badge">{{ row.file.badge }}</span>
                </span>
              </li>
            </template>
          </ul>
        </template>

        <div v-else class="left-launcher">
          <div class="launcher-card">
            <div class="launcher-title">🎀 No Project Opened</div>
            <p class="launcher-desc">
              Create a fresh MochiBerry bundle, load an existing workspace, or clone a Git repository.
            </p>
            <button type="button" class="launcher-btn primary" @click="$emit('open-modal', 'newProject')">
              ✨ New Project
            </button>
            <button type="button" class="launcher-btn blue" @click="$emit('open-modal', 'folderPicker')">
              📂 Open Folder…
            </button>
            <button type="button" class="launcher-btn blue" @click="$emit('open-modal', 'loadProject')">
              🗂️ Load Project
            </button>
            <button type="button" class="launcher-btn lavender" @click="$emit('open-modal', 'gitClone')">
              🔗 Git Clone URL
            </button>
            <button type="button" class="launcher-btn mint" @click="$emit('load-project', 'mochiberry-app')">
              🌸 Open Sample Repo
            </button>
          </div>

          <div v-if="savedProjects.length" class="launcher-card">
            <div class="launcher-title">🕒 Recent</div>
            <div class="saved-proj-list">
              <button
                v-for="proj in savedProjects"
                :key="proj.name"
                type="button"
                class="saved-proj-item"
                @click="$emit('load-project', proj.name)"
              >
                <span>📁 {{ proj.name }}</span>
                <span class="tree-badge">OPEN</span>
              </button>
            </div>
          </div>
        </div>
      </aside>
    `
  });
});
