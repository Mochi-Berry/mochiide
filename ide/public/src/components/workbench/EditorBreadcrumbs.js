window.__MBB.define("components/workbench/EditorBreadcrumbs", (require, _exports, module) => {
  const { FILE_ICON_MAP, vsFileIcon, execModeShort } = require("constants/ideDefaults");
  const { computed, defineComponent, onBeforeUnmount, reactive, ref } = window.Vue;

  const clean = (p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const badgeOf = (path) => {
    const m = /\.([A-Za-z0-9]+)$/.exec(path);
    return m ? m[1].toUpperCase() : "";
  };

  module.exports = defineComponent({
    name: "EditorBreadcrumbs",
    props: {
      segments: { type: Array, required: true },
      files: { type: Object, default: () => ({}) },
      activeFileKey: { type: String, default: null },
      execMode: { type: String, required: true },
      targetOs: { type: String, required: true },
      fileIcon: { type: String, default: "📄" },
      isMediaImage: { type: Boolean, default: false },
      isVectorSvg: { type: Boolean, default: false },
      svgViewMode: { type: String, default: "preview" },
      mediaZoomPct: { type: Number, default: 100 },
      mediaFitMode: { type: Boolean, default: true },
      mediaResolution: { type: String, default: "" },
      showSetup: { type: Boolean, default: true }
    },
    emits: [
      "open-setup",
      "select-file",
      "media-zoom-out",
      "media-zoom-in",
      "media-zoom-reset",
      "media-zoom-fit",
      "toggle-svg-mode"
    ],
    setup(props, { emit }) {
      const rootRef = ref(null);
      const openIdx = ref(-1);
      const pickerPos = ref({ left: 0, top: 0 });
      const expanded = reactive({});
      const pickerFilter = ref("");

      /* the project's files as a folder index: folder path -> { folders:Set, files:[{key,name,path}] } */
      const index = computed(() => {
        const map = new Map();
        const ensure = (folder) => {
          if (!map.has(folder)) map.set(folder, { folders: new Set(), files: [] });
          return map.get(folder);
        };
        ensure("");
        for (const [key, file] of Object.entries(props.files || {})) {
          if (!file || file.isExtensionTab || file.isGitDiff || String(key).startsWith("__")) continue;
          const path = clean(file.path || key);
          if (!path) continue;
          const parts = path.split("/");
          let acc = "";
          for (let i = 0; i < parts.length - 1; i++) {
            const next = acc ? acc + "/" + parts[i] : parts[i];
            ensure(acc).folders.add(next);
            ensure(next);
            acc = next;
          }
          ensure(acc).files.push({ key, name: parts[parts.length - 1], path });
        }
        return map;
      });

      /* segment i (0 = project root) -> the folder whose contents the picker lists (its parent, like VS Code) */
      const pathParts = computed(() => props.segments.slice(1).map(String));
      function folderForSegment(i) {
        if (i <= 1) return "";
        return pathParts.value.slice(0, i - 1).join("/");
      }
      function pathForSegment(i) {
        return i === 0 ? "" : pathParts.value.slice(0, i).join("/");
      }

      const pickerRows = computed(() => {
        if (openIdx.value < 0) return [];
        const base = openIdx.value === 0 ? "" : folderForSegment(openIdx.value);
        const q = pickerFilter.value.trim().toLowerCase();
        const rows = [];
        const walk = (folder, depth) => {
          const node = index.value.get(folder);
          if (!node) return;
          const subs = [...node.folders].sort((a, b) => a.localeCompare(b));
          for (const sub of subs) {
            const name = sub.split("/").pop();
            const open = Boolean(expanded[sub]) || Boolean(q);
            if (!q || name.toLowerCase().includes(q) || open) {
              rows.push({ type: "folder", path: sub, name, depth, open });
            }
            if (open) walk(sub, depth + 1);
          }
          const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
          for (const f of files) {
            if (q && !f.name.toLowerCase().includes(q)) continue;
            rows.push({ type: "file", path: f.path, name: f.name, key: f.key, depth });
          }
        };
        walk(base, 0);
        return rows;
      });

      function onDocPointer(event) {
        if (rootRef.value && !rootRef.value.contains(event.target)) closePicker();
      }
      function closePicker() {
        openIdx.value = -1;
        pickerFilter.value = "";
        document.removeEventListener("pointerdown", onDocPointer, true);
      }
      function openPicker(i, event) {
        if (openIdx.value === i) { closePicker(); return; }
        for (const k of Object.keys(expanded)) delete expanded[k];
        // reveal the current item: expand the folders on the way to the active file
        const parts = pathParts.value;
        for (let j = 1; j < parts.length; j++) expanded[parts.slice(0, j).join("/")] = true;
        // fixed to the viewport: an editor group clips its overflow, the picker must not be cut off
        const seg = event?.currentTarget?.getBoundingClientRect?.() || rootRef.value?.getBoundingClientRect();
        const vw = window.innerWidth || 800;
        pickerPos.value = seg ? { left: Math.max(4, Math.min(Math.round(seg.left), vw - 268)), top: Math.round(seg.bottom) } : { left: 4, top: 60 };
        openIdx.value = i;
        document.addEventListener("pointerdown", onDocPointer, true);
      }
      function onRow(row) {
        if (row.type === "folder") {
          expanded[row.path] = !expanded[row.path];
          return;
        }
        emit("select-file", row.key);
        closePicker();
      }
      const isCurrent = (row) => {
        const p = pathParts.value.join("/");
        return row.path === p || (row.type === "folder" && (p + "/").startsWith(row.path + "/") && !expanded[row.path]);
      };
      onBeforeUnmount(() => document.removeEventListener("pointerdown", onDocPointer, true));

      const emojiFor = (path) => FILE_ICON_MAP[badgeOf(path)] || "📄";
      const vsIcon = (path) => vsFileIcon(path);
      const isLast = (i) => i === props.segments.length - 1 && i > 0;

      const execModeLabel = window.Vue.computed(() => execModeShort(props.execMode));
      return { execModeLabel, rootRef, openIdx, pickerPos, pickerRows, pickerFilter, expanded, openPicker, closePicker, onRow, isCurrent, emojiFor, vsIcon, isLast, pathForSegment };
    },
    template: `
      <div ref="rootRef" class="vscode-breadcrumbs" @keydown.esc="closePicker">
        <span class="breadcrumb-trail" role="navigation" aria-label="Breadcrumbs">
          <span v-if="isMediaImage" class="bc-file-icon ico-emoji">{{ fileIcon }}</span>
          <template v-for="(segment, idx) in segments" :key="idx">
            <span v-if="idx > 0" class="bc-sep" :class="{ 'bc-sep-first': idx === 1 }" aria-hidden="true"><span class="ico-emoji"> &rsaquo; </span><i class="ico-code codicon codicon-chevron-right"></i></span>
            <button
              type="button"
              class="bc-seg"
              :class="{ 'bc-root': idx === 0, 'bc-file': isLast(idx), open: openIdx === idx }"
              :title="pathForSegment(idx) || segment"
              @click.stop="openPicker(idx, $event)"
            >
              <i v-if="isLast(idx)" class="bc-seg-icon ico-code codicon" :class="'codicon-' + vsIcon(segment).icon" :style="vsIcon(segment).color ? { color: vsIcon(segment).color } : null" aria-hidden="true"></i>
              <span class="bc-seg-label">{{ segment }}</span>
            </button>
          </template>
        </span>

        <div v-if="openIdx >= 0" class="bc-picker" :style="{ left: pickerPos.left + 'px', top: pickerPos.top + 'px' }" role="tree" @pointerdown.stop>
          <input
            v-model="pickerFilter"
            class="bc-picker-filter"
            type="text"
            placeholder="Filter"
            aria-label="Filter breadcrumb items"
            @keydown.esc.stop="closePicker"
          />
          <ul class="bc-picker-list">
            <li v-if="!pickerRows.length" class="bc-picker-empty">No files</li>
            <li
              v-for="row in pickerRows"
              :key="row.type + ':' + row.path"
              class="bc-picker-row"
              :class="{ current: isCurrent(row) }"
              role="treeitem"
              :title="row.path"
              @click="onRow(row)"
            >
              <span v-for="n in row.depth" :key="n" class="tree-indent" aria-hidden="true"></span>
              <span class="tree-twistie" aria-hidden="true"><template v-if="row.type === 'folder'"><span class="ico-emoji">{{ row.open ? "▾" : "▸" }}</span><i class="ico-code codicon" :class="row.open ? 'codicon-chevron-down' : 'codicon-chevron-right'"></i></template></span>
              <span v-if="row.type === 'folder'" class="tree-icon ico-emoji" aria-hidden="true">📁</span>
              <template v-else><span class="tree-icon ico-emoji" aria-hidden="true">{{ emojiFor(row.path) }}</span><i class="tree-icon ico-code codicon" :class="'codicon-' + vsIcon(row.path).icon" :style="vsIcon(row.path).color ? { color: vsIcon(row.path).color } : null" aria-hidden="true"></i></template>
              <span class="tree-label">{{ row.name }}</span>
            </li>
          </ul>
        </div>

        <div class="breadcrumb-right-actions">
          <template v-if="isMediaImage">
            <div class="media-zoom-toolbar">
              <button
                v-if="isVectorSvg"
                type="button"
                class="mini-icon-btn"
                :title="svgViewMode === 'preview' ? 'Edit SVG Source Code' : 'Preview SVG Vector'"
                @click="$emit('toggle-svg-mode')"
              >{{ svgViewMode === 'preview' ? '</> Code' : '🖼️ Preview' }}</button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Zoom Out Media"
                @click="$emit('media-zoom-out')"
              >&minus;</button>
              <button
                type="button"
                class="mini-icon-btn media-zoom-label"
                title="Reset Media Zoom to 100%"
                @click="$emit('media-zoom-reset')"
              >{{ mediaFitMode ? 'Fit' : mediaZoomPct + '%' }}</button>
              <button
                type="button"
                class="mini-icon-btn"
                title="Zoom In Media"
                @click="$emit('media-zoom-in')"
              >+</button>
              <button
                type="button"
                class="mini-icon-btn"
                :class="{ active: mediaFitMode }"
                title="Fit to Window"
                @click="$emit('media-zoom-fit')"
              >⤢</button>
              <span v-if="mediaResolution" class="media-res-chip">{{ mediaResolution }}</span>
            </div>
          </template>

          <button
            v-else-if="showSetup"
            type="button"
            class="setup-chip-inline"
            @click="$emit('open-setup')"
          >
            🎀 Mode: {{ execModeLabel }} · Target: {{ targetOs }}
          </button>
        </div>
      </div>
    `
  });
});
