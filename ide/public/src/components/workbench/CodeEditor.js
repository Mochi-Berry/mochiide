window.__MBB.define("components/workbench/CodeEditor", (require, _exports, module) => {
  const { highlightCodeToHtml } = require("services/vscodeThemeEngine");
  const touchTiming = require("services/touchTiming");
  const { trace } = require("services/ideTrace");
  const { computed, defineComponent, nextTick, ref } = window.Vue;

  module.exports = defineComponent({
    name: "CodeEditor",
    props: {
      modelValue: { type: String, default: "" },
      fontSize: { type: String, default: "13.5px" },
      lang: { type: String, default: "JS" },
      activeTheme: { type: Object, default: null }
    },
    emits: ["update:modelValue", "cursor-change", "editor-context"],
    setup(props, { emit, expose }) {
      const textareaRef = ref(null);
      const gutterRef = ref(null);
      const highlightRef = ref(null);

      /*
       * Editor menu gate (second fence after services/touchTiming). On a phone / tablet the
       * editor menu opens ONLY from the Android selection toolbar's "Menu" item, or the ☰ button
       * when View > Show Menu Button on Editor is on; a long press, a selection-handle drag or
       * any browser contextmenu is ignored.
       * A mouse right-click (pointerdown mouse button 2) still works everywhere.
       */
      function onEditorContext(event) {
        event.preventDefault();
        const source = event[touchTiming.FLAG];
        const allowed = !touchTiming.isMobileDevice() || source === "toolbar" || source === "button" ||
          (!source && touchTiming.realMouseContext());
        trace(allowed ? "editor.menu.open" : "editor.menu.refuse", { source: source || "browser", mobile: touchTiming.isMobileDevice() });
        if (allowed) emit("editor-context", event);
      }

      /* ☰ (only with View > Show Menu Button on Editor): opens the editor menu */
      const featureFlags = require("services/featureFlags").flags;
      function openMenuButton(event) {
        const target = textareaRef.value || event.currentTarget;
        const r = event.currentTarget.getBoundingClientRect();
        touchTiming.openMenuAt(target, { x: r.left, y: r.bottom + 4 }, "button");
      }

      const lineCount = computed(() => Math.max(1, props.modelValue.split("\n").length));
      const highlightedHtml = computed(() =>
        highlightCodeToHtml(props.modelValue, props.lang, props.activeTheme)
      );

      function emitCursor() {
        const el = textareaRef.value;
        if (!el) return;
        const pos = el.selectionStart || 0;
        const linesBefore = el.value.slice(0, pos).split("\n");
        emit("cursor-change", {
          line: linesBefore.length,
          col: linesBefore[linesBefore.length - 1].length + 1
        });
      }

      function onInput(event) {
        emit("update:modelValue", event.target.value);
        emitCursor();
      }

      function syncScroll() {
        const el = textareaRef.value;
        if (!el) return;
        if (gutterRef.value) {
          gutterRef.value.scrollTop = el.scrollTop;
        }
        if (highlightRef.value) {
          highlightRef.value.scrollTop = el.scrollTop;
          highlightRef.value.scrollLeft = el.scrollLeft;
        }
      }

      async function insertTab() {
        const el = textareaRef.value;
        if (!el) return;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const updated = el.value.slice(0, start) + "  " + el.value.slice(end);
        emit("update:modelValue", updated);
        await nextTick();
        el.selectionStart = el.selectionEnd = start + 2;
        emitCursor();
      }

      function focusEditor() {
        textareaRef.value?.focus();
      }

      function selectAll() {
        const el = textareaRef.value;
        if (!el) return;
        el.focus();
        el.select();
      }

      function getSelectionText() {
        const el = textareaRef.value;
        if (!el) return "";
        return el.value.slice(el.selectionStart, el.selectionEnd);
      }

      async function replaceSelection(replacement) {
        const el = textareaRef.value;
        if (!el) return;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const updated = el.value.slice(0, start) + replacement + el.value.slice(end);
        emit("update:modelValue", updated);
        await nextTick();
        el.focus();
        el.selectionStart = el.selectionEnd = start + replacement.length;
        emitCursor();
      }

      async function duplicateCurrentLine() {
        const el = textareaRef.value;
        if (!el) return;
        const pos = el.selectionStart || 0;
        const val = el.value;
        const lineStart = val.lastIndexOf("\n", pos - 1) + 1;
        const lineEndRaw = val.indexOf("\n", pos);
        const lineEnd = lineEndRaw === -1 ? val.length : lineEndRaw;
        const currentLine = val.slice(lineStart, lineEnd);
        const updated = val.slice(0, lineEnd) + "\n" + currentLine + val.slice(lineEnd);
        emit("update:modelValue", updated);
        await nextTick();
        el.focus();
        el.selectionStart = el.selectionEnd = lineEnd + 1 + currentLine.length;
        emitCursor();
      }

      async function revealRange(startIdx, length = 0) {
        await nextTick();
        const el = textareaRef.value;
        if (!el) return;
        const maxLen = el.value.length;
        const safeStart = Math.max(0, Math.min(Number(startIdx) || 0, maxLen));
        const safeEnd = Math.max(safeStart, Math.min(safeStart + Math.max(0, Number(length) || 0), maxLen));
        el.focus();
        el.setSelectionRange(safeStart, safeEnd);

        const linesBefore = el.value.slice(0, safeStart).split("\n").length;
        const lineHeight = parseFloat(props.fontSize) * 1.55 || 21;
        const targetScroll = Math.max(0, (linesBefore - 4) * lineHeight);
        el.scrollTop = targetScroll;
        syncScroll();
        emitCursor();
      }

      expose({
        focusEditor,
        selectAll,
        getSelectionText,
        replaceSelection,
        duplicateCurrentLine,
        revealRange
      });

      return {
        featureFlags,
        openMenuButton,
        textareaRef,
        gutterRef,
        highlightRef,
        lineCount,
        highlightedHtml,
        emitCursor,
        onEditorContext,
        onInput,
        syncScroll,
        insertTab
      };
    },
    template: `
      <div class="code-workspace" data-mbb-zone="editor" @contextmenu="onEditorContext">
        <button
          v-if="featureFlags.editorMenuButton"
          type="button"
          class="mbb-editor-menu-btn"
          title="Editor menu"
          aria-label="Editor menu"
          @pointerdown.prevent
          @mousedown.prevent
          @click.stop="openMenuButton"
        >☰</button>
        <div ref="gutterRef" class="gutter-lines" :style="{ fontSize }" aria-hidden="true">
          <div v-for="line in lineCount" :key="line">{{ line }}</div>
        </div>

        <div class="code-editor-stack">
          <pre
            ref="highlightRef"
            class="code-highlight-layer"
            :style="{ fontSize }"
            aria-hidden="true"
          ><code v-html="highlightedHtml"></code></pre>

          <textarea
            ref="textareaRef"
            class="pastel-editor layered-transparent"
            :style="{ fontSize }"
            :value="modelValue"
            wrap="off"
            spellcheck="false"
            aria-label="Code Editor"
            @input="onInput"
            @click="emitCursor"
            @keyup="emitCursor"
            @scroll="syncScroll"
            @keydown.tab.prevent="insertTab"
          ></textarea>
        </div>
      </div>
    `
  });
});
