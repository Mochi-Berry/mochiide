window.__MBB.define("components/common/ThemeSelect", (_require, _exports, module) => {
  const { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } = window.Vue;
  let nextId = 0;

  function optionValue(option) {
    if (!option || typeof option !== "object") return option;
    if (option.value !== undefined) return option.value;
    if (option.id !== undefined) return option.id;
    return option.name;
  }

  function optionLabel(option) {
    if (!option || typeof option !== "object") return String(option == null ? "" : option);
    if (option.label !== undefined) return String(option.label);
    if (option.nativeName !== undefined) return String(option.nativeName);
    if (option.name !== undefined) return String(option.name);
    const value = optionValue(option);
    return String(value == null ? "" : value);
  }

  module.exports = defineComponent({
    name: "ThemeSelect",
    inheritAttrs: false,
    props: {
      modelValue: { default: "" },
      options: { type: Array, default: () => [] },
      editable: { type: Boolean, default: false },
      disabled: { type: Boolean, default: false },
      placeholder: { type: String, default: "" }
    },
    emits: ["update:modelValue", "change"],
    setup(props, { emit, attrs }) {
      const id = `theme-select-${++nextId}`;
      const open = ref(false);
      const activeIndex = ref(-1);
      const triggerRef = ref(null);
      const popRef = ref(null);
      const popStyle = ref({});

      const normalizedOptions = computed(() => props.options.map((option) => ({
        value: optionValue(option),
        label: optionLabel(option),
        disabled: Boolean(option && typeof option === "object" && option.disabled)
      })));
      const visibleOptions = computed(() => {
        const q = props.editable ? String(props.modelValue == null ? "" : props.modelValue).trim().toLowerCase() : "";
        return q
          ? normalizedOptions.value.filter((option) => option.label.toLowerCase().includes(q) || String(option.value).toLowerCase().includes(q))
          : normalizedOptions.value;
      });
      const selectedLabel = computed(() => {
        const selected = normalizedOptions.value.find((option) => String(option.value) === String(props.modelValue));
        return selected ? selected.label : String(props.modelValue == null ? "" : props.modelValue);
      });
      const menuLabel = computed(() => attrs["aria-label"] || attrs.title || "Options");

      function place() {
        const rect = triggerRef.value && triggerRef.value.getBoundingClientRect();
        if (!rect || !open.value) return;
        const vv = window.visualViewport;
        const leftEdge = vv ? vv.offsetLeft : 0;
        const topEdge = vv ? vv.offsetTop : 0;
        const viewWidth = vv ? vv.width : window.innerWidth;
        const viewHeight = vv ? vv.height : window.innerHeight;
        const gutter = Math.min(8, Math.max(0, viewWidth / 4));
        const maxWidth = Math.max(0, viewWidth - gutter * 2);
        const width = Math.min(Math.max(rect.width, Math.min(220, maxWidth)), maxWidth);
        const left = Math.max(leftEdge + gutter, Math.min(rect.left, leftEdge + viewWidth - gutter - width));
        const spaceAbove = Math.max(0, rect.top - topEdge - 6);
        const spaceBelow = Math.max(0, topEdge + viewHeight - rect.bottom - 6);
        const up = spaceAbove > spaceBelow;
        const maxHeight = Math.min(320, up ? spaceAbove : spaceBelow);
        popStyle.value = {
          position: "fixed",
          left: `${left}px`,
          width: `${width}px`,
          maxHeight: `${maxHeight}px`,
          ...(up
            ? { bottom: `${window.innerHeight - rect.top + 4}px` }
            : { top: `${rect.bottom + 4}px` })
        };
      }

      async function openMenu() {
        if (props.disabled || !visibleOptions.value.length) return;
        open.value = true;
        const selectedIndex = visibleOptions.value.findIndex((option) => String(option.value) === String(props.modelValue));
        activeIndex.value = selectedIndex >= 0 ? selectedIndex : (visibleOptions.value.length ? 0 : -1);
        place();
        await nextTick();
        place();
      }

      function closeMenu() {
        open.value = false;
        activeIndex.value = -1;
      }

      function toggleMenu() {
        if (open.value) closeMenu();
        else openMenu();
      }

      function pickOption(option) {
        if (!option || option.disabled) return;
        emit("update:modelValue", option.value);
        emit("change", option.value);
        closeMenu();
      }

      function onInput(event) {
        emit("update:modelValue", event.target.value);
        open.value = true;
        activeIndex.value = 0;
        place();
        nextTick(() => {
          if (!visibleOptions.value.length) closeMenu();
          else place();
        });
      }

      function onFocus() {
        if (!props.editable || !visibleOptions.value.length) return;
        openMenu();
      }

      function scrollActiveIntoView() {
        nextTick(() => {
          const option = popRef.value && popRef.value.querySelector(`[data-option-index="${activeIndex.value}"]`);
          if (option) option.scrollIntoView({ block: "nearest" });
        });
      }

      function onKeydown(event) {
        if (event.key === "Escape" && open.value) {
          event.preventDefault();
          closeMenu();
          return;
        }
        if (event.key === "Tab") {
          closeMenu();
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!open.value) {
            openMenu();
            return;
          }
          const step = event.key === "ArrowDown" ? 1 : -1;
          const end = visibleOptions.value.length - 1;
          activeIndex.value = Math.max(0, Math.min(end, activeIndex.value + step));
          scrollActiveIntoView();
          return;
        }
        if ((event.key === "Home" || event.key === "End") && open.value && visibleOptions.value.length) {
          event.preventDefault();
          activeIndex.value = event.key === "Home" ? 0 : visibleOptions.value.length - 1;
          scrollActiveIntoView();
          return;
        }
        if (event.key === "Enter" || (!props.editable && event.key === " ")) {
          event.preventDefault();
          if (!open.value) {
            openMenu();
            return;
          }
          pickOption(visibleOptions.value[activeIndex.value]);
        }
      }

      function onDocDown(event) {
        if (!open.value) return;
        if (triggerRef.value && triggerRef.value.contains(event.target)) return;
        if (popRef.value && popRef.value.contains(event.target)) return;
        closeMenu();
      }

      function onViewportChange() {
        if (open.value) place();
      }

      watch(visibleOptions, (options) => {
        if (!open.value) return;
        if (!options.length) closeMenu();
        else if (activeIndex.value >= options.length) activeIndex.value = options.length - 1;
        nextTick(place);
      });

      onMounted(() => {
        document.addEventListener("pointerdown", onDocDown, true);
        window.addEventListener("resize", onViewportChange);
        window.addEventListener("scroll", onViewportChange, true);
        if (window.visualViewport) {
          window.visualViewport.addEventListener("resize", onViewportChange);
          window.visualViewport.addEventListener("scroll", onViewportChange);
        }
      });
      onBeforeUnmount(() => {
        document.removeEventListener("pointerdown", onDocDown, true);
        window.removeEventListener("resize", onViewportChange);
        window.removeEventListener("scroll", onViewportChange, true);
        if (window.visualViewport) {
          window.visualViewport.removeEventListener("resize", onViewportChange);
          window.visualViewport.removeEventListener("scroll", onViewportChange);
        }
      });

      return {
        id, open, activeIndex, triggerRef, popRef, popStyle, visibleOptions, selectedLabel, menuLabel,
        toggleMenu, onInput, onFocus, onKeydown, pickOption
      };
    },
    template: `
      <div class="theme-select-wrap">
        <input
          v-if="editable"
          ref="triggerRef"
          v-bind="$attrs"
          :value="modelValue"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          :aria-expanded="open"
          :aria-controls="id + '-listbox'"
          :aria-activedescendant="open && activeIndex >= 0 ? id + '-option-' + activeIndex : null"
          :placeholder="placeholder"
          :disabled="disabled"
          autocomplete="off"
          spellcheck="false"
          class="theme-select-trigger theme-select-input"
          @input="onInput"
          @focus="onFocus"
          @keydown="onKeydown"
        />
        <button
          v-else
          ref="triggerRef"
          v-bind="$attrs"
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          :aria-expanded="open"
          :aria-controls="id + '-listbox'"
          :aria-activedescendant="open && activeIndex >= 0 ? id + '-option-' + activeIndex : null"
          :disabled="disabled"
          class="theme-select-trigger"
          @click="toggleMenu"
          @keydown="onKeydown"
        >
          <span class="theme-select-label">{{ selectedLabel || placeholder }}</span>
          <span class="theme-select-caret" aria-hidden="true">▾</span>
        </button>
        <Teleport to="body">
          <div
            v-if="open"
            :id="id + '-listbox'"
            ref="popRef"
            class="theme-select-menu"
            role="listbox"
            :aria-label="menuLabel"
            :style="popStyle"
            @pointerdown.stop
          >
            <button
              v-for="(option, index) in visibleOptions"
              :id="id + '-option-' + index"
              :key="String(option.value)"
              :data-option-index="index"
              type="button"
              tabindex="-1"
              role="option"
              class="theme-select-option"
              :class="{ active: index === activeIndex }"
              :aria-selected="String(option.value) === String(modelValue)"
              :disabled="option.disabled"
              @click="pickOption(option)"
            >{{ option.label }}</button>
          </div>
        </Teleport>
      </div>
    `
  });
});
