window.__MBB.define("components/workbench/EditorTabs", (require, _exports, module) => {
  const { FILE_ICON_MAP } = require("constants/ideDefaults");
  const { tabDragHub } = require("composables/useEditorGroups");
  const { TAB_DRAG_HOLD_MS, isFingerPointer } = require("services/touchTiming");
  const { computed, defineComponent, onBeforeUnmount, ref } = window.Vue;

  module.exports = defineComponent({
    name: "EditorTabs",
    props: {
      tabs: { type: Array, required: true },
      activeFileKey: { type: String, default: null },
      groupId: { type: String, default: "main" }
    },
    emits: ["select-file", "close-tab", "tab-context", "reorder-tab"],
    setup(props, { emit }) {
      const tabsRef = ref(null);
      const draggingTab = ref(null);
      const dragX = ref(0);
      const dragY = ref(0);
      const dropTargetKey = ref("");
      const dropPlace = ref("before");
      const suppressNextClick = ref(false);
      let cleanupListeners = null;
      let onGestureMenu = null; // set while a press on a tab is in progress

      function fileName(filePath) {
        return String(filePath || "").split("/").pop();
      }

      function iconFor(badge) {
        return FILE_ICON_MAP[badge] || "📄";
      }

      const dragMeta = computed(() => {
        const tab = draggingTab.value;
        if (!tab) {
          return { fullName: "", stemName: "", formatLabel: "FILE", isLong: false };
        }
        const baseName = tab.isExtensionTab
          ? String(tab.path || "")
          : fileName(tab.path);
        if (tab.isExtensionTab) {
          return {
            fullName: baseName,
            stemName: baseName,
            formatLabel: "EXT",
            isLong: baseName.length > 10
          };
        }
        const dotIdx = baseName.lastIndexOf(".");
        const stemName = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
        const extFromFile = dotIdx > 0 ? baseName.slice(dotIdx + 1).toUpperCase().slice(0, 5) : "FILE";
        const formatLabel = String(tab.badge || extFromFile || "FILE").slice(0, 6);
        const isLong = baseName.length > 10;
        return {
          fullName: baseName,
          stemName,
          formatLabel,
          isLong
        };
      });

      function detectTabTarget(clientX, clientY) {
        const els = document.elementsFromPoint ? document.elementsFromPoint(clientX, clientY) : [];
        for (const el of els) {
          const tabEl = el?.closest ? el.closest(".tab-item[data-tab-key]") : null;
          if (tabEl && tabsRef.value && tabsRef.value.contains(tabEl)) {
            const key = tabEl.getAttribute("data-tab-key") || "";
            const rect = tabEl.getBoundingClientRect();
            const place = clientX >= rect.left + rect.width / 2 ? "after" : "before";
            return { key, place };
          }
        }
        return { key: "", place: "before" };
      }

      function stopDragListeners() {
        if (typeof cleanupListeners === "function") {
          cleanupListeners();
          cleanupListeners = null;
        }
      }

      function onTabsWheel(event) {
        const el = tabsRef.value;
        if (!el) return;
        const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
        if (delta !== 0) {
          el.scrollLeft += delta;
        }
      }

      function onTabPointerDown(event, tab) {
        if (event.button && event.button !== 0) return;
        if (event.target?.closest?.(".tab-close")) return;

        stopDragListeners();
        const originEl = event.currentTarget;
        const pointerId = event.pointerId;
        const startX = event.clientX;
        const startY = event.clientY;
        let lastX = startX;
        let lastY = startY;
        const prevUserSelect = document.body.style.userSelect;
        let dragArmed = false;
        let dragMoved = false;
        let captured = false;
        let contextOpened = false;
        // Mouse: drag starts as soon as it moves. Finger: hold TAB_DRAG_HOLD_MS (0.6 s) first;
        // holding on to MENU_HOLD_MS (1.2 s) opens the tab menu (touchTiming.js dispatches it).
        const finger = isFingerPointer(event);

        function armDrag() {
          dragArmed = true;
          suppressNextClick.value = true;
          draggingTab.value = tab;
          dragX.value = lastX;
          dragY.value = lastY;
          document.body.style.userSelect = "none";
          if (finger && navigator.vibrate) {
            try { navigator.vibrate(12); } catch {}
          }
        }

        const dragTimer = finger ? setTimeout(armDrag, TAB_DRAG_HOLD_MS) : 0;

        // Called when the context menu opens during this press (finger hold or right-click).
        onGestureMenu = () => {
          if (dragMoved) return false;
          contextOpened = true;
          suppressNextClick.value = true;
          finishGesture();
          return true;
        };

        function clearTimers() {
          clearTimeout(dragTimer);
        }

        function finishGesture() {
          clearTimers();
          document.body.style.userSelect = prevUserSelect;
          if (captured && originEl?.releasePointerCapture && pointerId != null) {
            try { originEl.releasePointerCapture(pointerId); } catch {}
            captured = false;
          }
          draggingTab.value = null;
          dropTargetKey.value = "";
          tabDragHub.end();
          stopDragListeners();
          if (dragArmed || contextOpened) {
            setTimeout(() => { suppressNextClick.value = false; }, 60);
          }
        }

        function onTouchMoveGuard(touchEvent) {
          if (dragArmed) {
            touchEvent.preventDefault();
          }
        }

        function onMove(moveEvent) {
          lastX = moveEvent.clientX;
          lastY = moveEvent.clientY;
          const dist = Math.hypot(lastX - startX, lastY - startY);

          if (!dragArmed) {
            if (!finger && dist > 4) {
              armDrag(); // mouse: no hold needed
            } else {
              if (dist > 8) {
                // Finger swipe before the 0.6 s hold -> let the tab strip scroll natively
                finishGesture();
              }
              return;
            }
          }

          if (contextOpened) return;
          if (dist > 8 && !dragMoved) {
            dragMoved = true;
            if (!captured && originEl?.setPointerCapture && pointerId != null) {
              try {
                originEl.setPointerCapture(pointerId);
                captured = true;
              } catch {}
            }
          }

          dragX.value = lastX;
          dragY.value = lastY;
          const hit = detectTabTarget(lastX, lastY);
          dropTargetKey.value = hit.key;
          dropPlace.value = hit.place;
          if (hit.key) {
            tabDragHub.clearTarget();
          } else if (draggingTab.value) {
            // Outside our own strip: let the hub resolve group drop zones.
            tabDragHub.update(lastX, lastY, {
              key: draggingTab.value.key,
              source: props.groupId,
              copy: moveEvent.ctrlKey || moveEvent.metaKey
            });
          }
        }

        function onUp() {
          if (dragArmed && !contextOpened && draggingTab.value && !dropTargetKey.value && tabDragHub.hasTarget()) {
            tabDragHub.drop();
          } else if (dragArmed && !contextOpened && draggingTab.value && dropTargetKey.value && dropTargetKey.value !== draggingTab.value.key) {
            emit("reorder-tab", {
              fromKey: draggingTab.value.key,
              toKey: dropTargetKey.value,
              position: dropPlace.value
            });
          }
          finishGesture();
        }

        function onCancel() {
          // If browser fires pointercancel before the hold due to native horizontal scroll, cancel cleanly
          finishGesture();
        }

        originEl?.addEventListener("touchmove", onTouchMoveGuard, { passive: false });
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onCancel);
        cleanupListeners = () => {
          clearTimers();
          onGestureMenu = null;
          originEl?.removeEventListener("touchmove", onTouchMoveGuard);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
        };
      }

      const hub = tabDragHub.state;
      function extDrop(tabKey, place) {
        return hub.active && hub.zone === "tabs" && hub.targetGroup === props.groupId &&
          hub.tabKey === tabKey && hub.place === place;
      }

      function onTabClick(tabKey) {
        if (suppressNextClick.value) return;
        emit("select-file", tabKey);
      }

      // Right-click (mouse, immediate) or the 1.2 s finger hold from touchTiming.js.
      // A hold that already started dragging the tab does not open the menu.
      function onTabContext(event, tab) {
        if (onGestureMenu && !onGestureMenu()) return;
        emit("tab-context", { event, tab });
      }

      onBeforeUnmount(() => {
        stopDragListeners();
      });

      return {
        onTabContext,
        tabsRef,
        fileName,
        iconFor,
        draggingTab,
        dragX,
        dragY,
        dragMeta,
        dropTargetKey,
        dropPlace,
        onTabsWheel,
        onTabPointerDown,
        onTabClick,
        extDrop,
        hub
      };
    },
    template: `
      <div
        v-if="tabs.length > 0"
        ref="tabsRef"
        class="vscode-tabs"
        role="tablist"
        @wheel.passive="onTabsWheel"
      >
        <div
          v-for="tab in tabs"
          :key="tab.key"
          :data-tab-key="tab.key"
          class="tab-item"
          :class="{
            active: tab.key === activeFileKey,
            dragging: draggingTab && draggingTab.key === tab.key,
            'drop-before': (dropTargetKey === tab.key && dropPlace === 'before' && draggingTab && draggingTab.key !== tab.key) || extDrop(tab.key, 'before'),
            'drop-after': (dropTargetKey === tab.key && dropPlace === 'after' && draggingTab && draggingTab.key !== tab.key) || extDrop(tab.key, 'after')
          }"
          role="tab"
          :aria-selected="tab.key === activeFileKey"
          @pointerdown="onTabPointerDown($event, tab)"
          @click="onTabClick(tab.key)"
          @contextmenu.prevent.stop="onTabContext($event, tab)"
        >
          <span>{{ iconFor(tab.badge) }} {{ fileName(tab.path) }}</span>
          <span v-if="tab.dirty" class="tab-dirty" title="Belum disimpan (Ctrl+S)">●</span>
          <button
            type="button"
            class="tab-close"
            title="Close tab"
            @click.stop="$emit('close-tab', tab.key)"
          >×</button>
        </div>

        <Teleport to="body">
          <div
            v-if="draggingTab"
            class="mbb-paper-ghost"
            :class="{ 'copy-mode': hub.copy && hub.targetGroup }"
            :style="{ left: dragX + 'px', top: dragY + 'px' }"
            aria-hidden="true"
          >
            <div class="mbb-paper-sheet">
              <span class="mbb-paper-fold"></span>
              <div class="mbb-paper-lines">
                <span class="p-line w1"></span>
                <span class="p-line w2"></span>
                <span class="p-line w3"></span>
                <span class="p-line w4"></span>
                <span class="p-line w5"></span>
              </div>
              <div class="mbb-paper-footer" :class="{ 'long-mode': dragMeta.isLong }">
                <span v-if="!dragMeta.isLong" class="mbb-paper-name-in">{{ dragMeta.stemName }}</span>
                <span class="mbb-paper-fmt-in">{{ dragMeta.formatLabel }}</span>
              </div>
            </div>
            <div v-if="dragMeta.isLong" class="mbb-paper-name-out">
              {{ dragMeta.fullName }}
            </div>
          </div>
        </Teleport>
      </div>
    `
  });
});
