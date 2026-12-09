<template>
  <aside class="vscode-activitybar" aria-label="Activity Bar">
    <div class="act-top">
      <button
        type="button"
        class="act-btn"
        :class="{ active: !activeModal }"
        title="Explorer"
        @click="$emit('focus-explorer')"
      >
        📁
      </button>
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeView === 'scm' }"
        title="Source Control"
        @click="$emit('open-view', 'scm')"
      >
        ⎇
      </button>
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeModal === 'newFile' }"
        title="New File"
        @click="$emit('open-modal', 'newFile')"
      >
        📄
      </button>
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeModal === 'history' }"
        title="Timeline History"
        @click="$emit('open-modal', 'history')"
      >
        🕒
      </button>
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeModal === 'mochiSetup' }"
        title="Mochi Setup (Runtime & Packages)"
        @click="$emit('open-modal', 'mochiSetup')"
      >
        🎀
      </button>
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeModal === 'runOutput' }"
        title="MochiBerry Run Output"
        @click="$emit('open-modal', 'runOutput')"
      >
        ⚡
      </button>
    </div>
    <div class="act-bottom">
      <button
        type="button"
        class="act-btn"
        :class="{ active: activeModal === 'settings' }"
        title="Settings"
        @click="$emit('open-modal', 'settings')"
      >
        ⚙️
      </button>
    </div>
  </aside>
</template>

<script setup>
defineProps({
  activeModal: {
    type: String,
    default: null
  },
  activeView: {
    type: String,
    default: "explorer"
  }
});

defineEmits(["focus-explorer", "open-modal", "open-view"]);
</script>

<style scoped>
.vscode-activitybar {
  width: 46px;
  background: linear-gradient(180deg, #ffeaf5 0%, #e8f5ff 100%);
  border-right: var(--border-soft);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0;
  flex-shrink: 0;
  user-select: none;
}

.act-top,
.act-bottom {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.act-btn {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  border: 2px solid transparent;
  background: transparent;
  font-size: 16px;
  cursor: pointer;
  display: grid;
  place-items: center;
  position: relative;
  color: var(--ink);
}

.act-btn:hover {
  background: rgba(255, 255, 255, 0.75);
  border-color: var(--ink);
}

.act-btn.active {
  background: var(--white);
  border-color: var(--ink);
  box-shadow: var(--shadow-xs);
}
</style>
