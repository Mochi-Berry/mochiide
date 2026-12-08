<template>
  <div class="code-workspace">
    <div
      ref="gutterRef"
      class="gutter-lines"
      :style="{ fontSize }"
      aria-hidden="true"
    >
      <div v-for="line in lineCount" :key="line">{{ line }}</div>
    </div>

    <textarea
      ref="textareaRef"
      class="pastel-editor"
      :style="{ fontSize }"
      :value="modelValue"
      spellcheck="false"
      aria-label="Code Editor"
      @input="onInput"
      @click="emitCursor"
      @keyup="emitCursor"
      @scroll="syncScroll"
      @keydown.tab.prevent="insertTab"
    ></textarea>
  </div>
</template>

<script setup>
import { computed, nextTick, ref } from "vue";

const props = defineProps({
  modelValue: {
    type: String,
    default: ""
  },
  fontSize: {
    type: String,
    default: "13.5px"
  }
});

const emit = defineEmits(["update:modelValue", "cursor-change"]);

const textareaRef = ref(null);
const gutterRef = ref(null);

const lineCount = computed(() => Math.max(1, props.modelValue.split("\n").length));

function onInput(event) {
  emit("update:modelValue", event.target.value);
  emitCursor();
}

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

function syncScroll() {
  if (gutterRef.value && textareaRef.value) {
    gutterRef.value.scrollTop = textareaRef.value.scrollTop;
  }
}

async function insertTab() {
  const el = textareaRef.value;
  if (!el) return;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const updated =
    el.value.slice(0, start) + "  " + el.value.slice(end);
  emit("update:modelValue", updated);
  await nextTick();
  el.selectionStart = el.selectionEnd = start + 2;
  emitCursor();
}
</script>

<style scoped>
.code-workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 44px 1fr;
  background: #fffcfe;
  overflow: hidden;
}

.gutter-lines {
  background: #fcf4fa;
  border-right: 1.5px solid #eedcf0;
  color: #a88cb5;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.6;
  padding: 10px 6px;
  text-align: right;
  user-select: none;
  overflow: hidden;
}

.pastel-editor {
  width: 100%;
  height: 100%;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: #462d52;
  font-family: var(--font-mono);
  font-size: 13.5px;
  line-height: 1.6;
  padding: 10px 12px;
  tab-size: 2;
  caret-color: #ff5ca8;
}
</style>
