window.__MBB.define("composables/useEditorGroups", (_require, exports) => {
  const { computed, reactive, ref } = window.Vue;

  /*
   * Shared tab drag-and-drop state ("hub"). EditorTabs feeds pointer
   * positions while a tab is dragged outside its own tab strip; the hub
   * resolves the editor group + drop zone under the pointer so groups can
   * render a VSCode-style placeholder overlay, and performs the drop.
   */
  const tabDrag = reactive({
    active: false,
    key: null,
    source: null,
    copy: false,
    targetGroup: null,
    zone: null, // "left" | "right" | "top" | "bottom" | "center" | "tabs"
    tabKey: "",
    place: "before"
  });
  let hubApi = null;
  const EDGE = 0.28; // fraction of the group size that counts as an edge zone

  function resolveDropTarget(x, y) {
    const els = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
    for (const el of els) {
      const groupEl = el?.closest ? el.closest("[data-editor-group]") : null;
      if (!groupEl) continue;
      const gid = groupEl.getAttribute("data-editor-group");
      const tabEl = el.closest(".tab-item[data-tab-key]");
      if (tabEl && groupEl.contains(tabEl)) {
        const r = tabEl.getBoundingClientRect();
        return { gid, zone: "tabs", tabKey: tabEl.getAttribute("data-tab-key") || "", place: x >= r.left + r.width / 2 ? "after" : "before" };
      }
      const bar = el.closest(".editor-group-bar");
      if (bar && groupEl.contains(bar)) return { gid, zone: "tabs", tabKey: "", place: "after" };
      const rect = groupEl.getBoundingClientRect();
      const fx = (x - rect.left) / Math.max(1, rect.width);
      const fy = (y - rect.top) / Math.max(1, rect.height);
      const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
      const nearest = Object.keys(d).reduce((a, b) => (d[a] <= d[b] ? a : b));
      return { gid, zone: d[nearest] < EDGE ? nearest : "center", tabKey: "", place: "before" };
    }
    return null;
  }

  function clearTarget() {
    tabDrag.targetGroup = null;
    tabDrag.zone = null;
    tabDrag.tabKey = "";
  }

  exports.tabDragHub = {
    state: tabDrag,
    /* Called on every pointer move while a tab is dragged outside its strip. */
    update(x, y, { key, source, copy }) {
      tabDrag.active = true;
      tabDrag.key = key;
      tabDrag.source = source;
      tabDrag.copy = Boolean(copy);
      const t = hubApi ? resolveDropTarget(x, y) : null;
      // Dropping into the centre of the tab's own group is a no-op: no overlay.
      if (!t || (t.gid === source && (t.zone === "center" || t.zone === "tabs"))) {
        clearTarget();
        return;
      }
      tabDrag.targetGroup = t.gid;
      tabDrag.zone = t.zone;
      tabDrag.tabKey = t.tabKey;
      tabDrag.place = t.place;
    },
    clearTarget,
    hasTarget() {
      return Boolean(tabDrag.active && tabDrag.targetGroup && tabDrag.zone);
    },
    drop() {
      if (!hubApi || !tabDrag.targetGroup || !tabDrag.zone) return false;
      return hubApi.dropTab({
        key: tabDrag.key,
        source: tabDrag.source,
        target: tabDrag.targetGroup,
        zone: tabDrag.zone,
        beforeKey: tabDrag.tabKey,
        place: tabDrag.place,
        copy: tabDrag.copy
      });
    },
    end() {
      tabDrag.active = false;
      tabDrag.key = null;
      tabDrag.source = null;
      tabDrag.copy = false;
      clearTarget();
    }
  };

  /*
   * VSCode-like editor groups.
   *
   * Layout model: up to 2 rows, each row holds 1–4 groups (max 4 x 2 = 8).
   * The "main" group is the original workbench editor (it keeps using the
   * workspace's openTabKeys / activeFileKey); every other group owns its own
   * tab list and active key.
   */
  const MAX_COLS = 4;
  const MAX_ROWS = 2;
  const STORAGE_KEY = "mbbide_editor_groups_v1";
  const MAIN_ID = "main";

  let nextId = 1;
  function newGroup(tabKeys = [], activeKey = null) {
    nextId += 1;
    return { id: `g${Date.now().toString(36)}${nextId}`, tabKeys: [...tabKeys], activeKey };
  }

  function loadLayout() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (!raw || !Array.isArray(raw.rows)) return null;
      const rows = raw.rows
        .slice(0, MAX_ROWS)
        .map((row) => (Array.isArray(row) ? row.slice(0, MAX_COLS) : []))
        .filter((row) => row.length);
      const flat = rows.flat();
      if (!flat.includes(MAIN_ID)) return null;
      return {
        rows,
        groups: (raw.groups || []).filter((g) => g && flat.includes(g.id) && g.id !== MAIN_ID),
        rowSizes: Array.isArray(raw.rowSizes) ? raw.rowSizes : null,
        colSizes: raw.colSizes && typeof raw.colSizes === "object" ? raw.colSizes : {}
      };
    } catch {
      return null;
    }
  }

  const saved = loadLayout();
  const rows = ref(saved ? saved.rows : [[MAIN_ID]]);
  const groups = ref(
    saved
      ? saved.groups.map((g) => ({ id: g.id, tabKeys: [...(g.tabKeys || [])], activeKey: g.activeKey || null }))
      : []
  );
  /* Relative sizes (flex-grow) per row and per group within its row. */
  const rowSizes = ref(saved?.rowSizes || rows.value.map(() => 1));
  const colSizes = ref(saved?.colSizes || {});
  const focusedGroupId = ref(MAIN_ID);

  function persist() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ rows: rows.value, groups: groups.value, rowSizes: rowSizes.value, colSizes: colSizes.value })
      );
    } catch {
      /* ignore */
    }
  }

  exports.useEditorGroups = function useEditorGroups({ files, openTabKeys, activeFileKey } = {}) {
    const groupCount = computed(() => rows.value.flat().length);
    const isMulti = computed(() => groupCount.value > 1);

    function getGroup(id) {
      return groups.value.find((g) => g.id === id) || null;
    }

    function locate(id) {
      for (let r = 0; r < rows.value.length; r += 1) {
        const c = rows.value[r].indexOf(id);
        if (c >= 0) return { r, c };
      }
      return null;
    }

    function activeKeyOf(id) {
      if (id === MAIN_ID) return activeFileKey?.value || null;
      return getGroup(id)?.activeKey || null;
    }

    function focusGroup(id) {
      if (locate(id)) focusedGroupId.value = id;
    }

    function canSplitRight(id = focusedGroupId.value) {
      const at = locate(id);
      return Boolean(at) && rows.value[at.r].length < MAX_COLS;
    }

    function canSplitDown() {
      return rows.value.length < MAX_ROWS;
    }

    /* Split right: new group next to `id` in the same row, showing the same file. */
    function splitRight(id = focusedGroupId.value) {
      const at = locate(id);
      if (!at || rows.value[at.r].length >= MAX_COLS) return null;
      const key = activeKeyOf(id);
      const g = newGroup(key ? [key] : [], key);
      groups.value.push(g);
      rows.value[at.r].splice(at.c + 1, 0, g.id);
      rows.value = [...rows.value];
      focusedGroupId.value = g.id;
      persist();
      return g.id;
    }

    /* Split down: open a second row under the current one (max 2 rows). */
    function splitDown(id = focusedGroupId.value) {
      if (rows.value.length >= MAX_ROWS) {
        // Already two rows: add a group to the bottom row instead.
        const bottom = rows.value[rows.value.length - 1];
        if (bottom.length >= MAX_COLS) return null;
        return splitRight(bottom[bottom.length - 1]);
      }
      const key = activeKeyOf(id);
      const g = newGroup(key ? [key] : [], key);
      groups.value.push(g);
      const at = locate(id);
      const insertAt = at ? at.r + 1 : rows.value.length;
      rows.value.splice(insertAt, 0, [g.id]);
      rows.value = [...rows.value];
      rowSizes.value = rows.value.map(() => 1);
      focusedGroupId.value = g.id;
      persist();
      return g.id;
    }

    /* Fill the editor with a full 4 x 2 grid in one go. */
    function makeGrid(cols = 4, rowCount = 2) {
      cols = Math.max(1, Math.min(MAX_COLS, cols));
      rowCount = Math.max(1, Math.min(MAX_ROWS, rowCount));
      const existing = rows.value.flat().filter((id) => id !== MAIN_ID);
      const nextRows = [];
      for (let r = 0; r < rowCount; r += 1) {
        const row = [];
        for (let c = 0; c < cols; c += 1) {
          if (r === 0 && c === 0) {
            row.push(MAIN_ID);
            continue;
          }
          const reuse = existing.shift();
          if (reuse) row.push(reuse);
          else {
            const g = newGroup();
            groups.value.push(g);
            row.push(g.id);
          }
        }
        nextRows.push(row);
      }
      // Groups that no longer fit are dropped.
      const keep = new Set(nextRows.flat());
      groups.value = groups.value.filter((g) => keep.has(g.id));
      rows.value = nextRows;
      rowSizes.value = nextRows.map(() => 1);
      colSizes.value = {};
      if (!keep.has(focusedGroupId.value)) focusedGroupId.value = MAIN_ID;
      persist();
    }

    function closeGroup(id) {
      if (id === MAIN_ID) return;
      const at = locate(id);
      if (!at) return;
      rows.value[at.r].splice(at.c, 1);
      if (!rows.value[at.r].length) {
        rows.value.splice(at.r, 1);
        rowSizes.value = rows.value.map(() => 1);
      }
      rows.value = [...rows.value];
      groups.value = groups.value.filter((g) => g.id !== id);
      delete colSizes.value[id];
      if (focusedGroupId.value === id) focusedGroupId.value = MAIN_ID;
      persist();
    }

    function resetLayout() {
      rows.value = [[MAIN_ID]];
      groups.value = [];
      rowSizes.value = [1];
      colSizes.value = {};
      focusedGroupId.value = MAIN_ID;
      persist();
    }

    /* Open a file in a non-main group. */
    function openInGroup(id, key) {
      const g = getGroup(id);
      if (!g || !files?.value?.[key]) return false;
      if (!g.tabKeys.includes(key)) g.tabKeys.push(key);
      g.activeKey = key;
      persist();
      return true;
    }

    /* If an extra group is focused, open the file there instead of main. */
    function openInFocused(key) {
      if (focusedGroupId.value === MAIN_ID) return false;
      return openInGroup(focusedGroupId.value, key);
    }

    /* Move a tab that the workspace opened in main over to the focused group. */
    function adoptFromMain(key) {
      if (focusedGroupId.value === MAIN_ID || !openTabKeys) return false;
      const moved = openInGroup(focusedGroupId.value, key);
      if (!moved) return false;
      const idx = openTabKeys.value.indexOf(key);
      if (idx >= 0) {
        openTabKeys.value.splice(idx, 1);
        if (activeFileKey.value === key) {
          activeFileKey.value = openTabKeys.value[Math.max(0, idx - 1)] || null;
        }
      }
      return true;
    }

    function selectInGroup(id, key) {
      const g = getGroup(id);
      if (!g) return;
      g.activeKey = key;
      focusedGroupId.value = id;
      persist();
    }

    function closeTabInGroup(id, key) {
      const g = getGroup(id);
      if (!g) return;
      const idx = g.tabKeys.indexOf(key);
      if (idx < 0) return;
      g.tabKeys.splice(idx, 1);
      if (g.activeKey === key) g.activeKey = g.tabKeys[Math.max(0, idx - 1)] || null;
      persist();
    }

    function reorderInGroup(id, { fromKey, toKey, position: place } = {}) {
      const g = getGroup(id);
      if (!g || !fromKey || !toKey || fromKey === toKey) return;
      const from = g.tabKeys.indexOf(fromKey);
      if (from < 0) return;
      g.tabKeys.splice(from, 1);
      let to = g.tabKeys.indexOf(toKey);
      if (to < 0) to = g.tabKeys.length;
      if (place === "after") to += 1;
      g.tabKeys.splice(to, 0, fromKey);
      persist();
    }

    /* Drop tabs whose files vanished (closed diff, deleted file, new folder). */
    function pruneMissing() {
      const map = files?.value || {};
      let changed = false;
      for (const g of groups.value) {
        const before = g.tabKeys.length;
        g.tabKeys = g.tabKeys.filter((k) => Boolean(map[k]));
        if (g.tabKeys.length !== before) changed = true;
        if (g.activeKey && !map[g.activeKey]) {
          g.activeKey = g.tabKeys[0] || null;
          changed = true;
        }
      }
      if (changed) persist();
    }

    /* ---- Generic tab operations (main group + extra groups) ---- */
    function tabsOf(id) {
      if (id === MAIN_ID) return openTabKeys ? openTabKeys.value : [];
      return getGroup(id)?.tabKeys || [];
    }

    function addTabTo(id, key, { beforeKey = "", place = "before" } = {}) {
      const list = tabsOf(id);
      const existing = list.indexOf(key);
      if (existing >= 0) list.splice(existing, 1);
      let at = beforeKey ? list.indexOf(beforeKey) : -1;
      if (at < 0) at = list.length;
      else if (place === "after") at += 1;
      list.splice(at, 0, key);
      if (id === MAIN_ID) activeFileKey.value = key;
      else getGroup(id).activeKey = key;
    }

    function removeTabFrom(id, key) {
      const list = tabsOf(id);
      const idx = list.indexOf(key);
      if (idx < 0) return;
      list.splice(idx, 1);
      if (id === MAIN_ID) {
        if (activeFileKey.value === key) activeFileKey.value = list[Math.max(0, idx - 1)] || null;
      } else {
        const g = getGroup(id);
        if (g && g.activeKey === key) g.activeKey = list[Math.max(0, idx - 1)] || null;
      }
    }

    /* Make (or find) the group a drop on `zone` of `targetId` should land in. */
    function groupForZone(targetId, zone) {
      const at = locate(targetId);
      if (!at) return null;
      if (zone === "left" || zone === "right") {
        if (rows.value[at.r].length >= MAX_COLS) return null;
        const g = newGroup();
        groups.value.push(g);
        rows.value[at.r].splice(zone === "left" ? at.c : at.c + 1, 0, g.id);
        rows.value = [...rows.value];
        return g.id;
      }
      if (zone === "top" || zone === "bottom") {
        if (rows.value.length < MAX_ROWS) {
          const g = newGroup();
          groups.value.push(g);
          rows.value.splice(zone === "top" ? at.r : at.r + 1, 0, [g.id]);
          rows.value = [...rows.value];
          rowSizes.value = rows.value.map(() => 1);
          return g.id;
        }
        const otherR = zone === "top" ? at.r - 1 : at.r + 1;
        const other = rows.value[otherR];
        if (!other) return null;
        if (other.length < MAX_COLS) {
          // Insert into the neighbouring row at the same column position.
          const g = newGroup();
          groups.value.push(g);
          other.splice(Math.min(at.c, other.length), 0, g.id);
          rows.value = [...rows.value];
          return g.id;
        }
        return other[Math.min(at.c, other.length - 1)];
      }
      return targetId;
    }

    function dropTab({ key, source, target, zone, beforeKey, place, copy }) {
      if (!key || !files?.value?.[key] || !locate(target)) return false;
      let dest = zone === "center" || zone === "tabs" ? target : groupForZone(target, zone);
      if (!dest) dest = target; // layout full: fall back to moving into the group
      if (dest === source && (zone === "center" || zone === "tabs") && !beforeKey) return false;
      if (!copy && dest !== source) removeTabFrom(source, key);
      addTabTo(dest, key, zone === "tabs" ? { beforeKey, place } : {});
      focusedGroupId.value = dest;
      // VSCode closes a group that becomes empty after its last editor moves out.
      if (!copy && source !== MAIN_ID && dest !== source && !tabsOf(source).length) {
        closeGroup(source);
      }
      persist();
      return true;
    }

    function setRowSize(r, size) {
      const next = [...rowSizes.value];
      next[r] = Math.max(0.15, size);
      rowSizes.value = next;
    }

    function setColSize(id, size) {
      colSizes.value = { ...colSizes.value, [id]: Math.max(0.15, size) };
    }

    const api = {
      MAIN_ID,
      tabDrag,
      dropTab,
      MAX_COLS,
      MAX_ROWS,
      rows,
      groups,
      rowSizes,
      colSizes,
      focusedGroupId,
      groupCount,
      isMulti,
      getGroup,
      focusGroup,
      canSplitRight,
      canSplitDown,
      splitRight,
      splitDown,
      makeGrid,
      closeGroup,
      resetLayout,
      openInGroup,
      openInFocused,
      adoptFromMain,
      selectInGroup,
      closeTabInGroup,
      reorderInGroup,
      pruneMissing,
      setRowSize,
      setColSize,
      persistLayout: persist
    };
    if (files && openTabKeys && activeFileKey) hubApi = api;
    return api;
  };
});
