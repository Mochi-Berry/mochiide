import { reactive, ref } from "vue";

const bubbleBerry = ref("Hello!");
const bubbleChan = ref("Hey! ♪");
const mascotMood = ref("active");

const customImages = reactive({
  berry: null,
  chan: null
});

export function useMascots() {
  function react(berryText, chanText) {
    if (mascotMood.value === "calm") {
      return;
    }
    if (berryText) {
      bubbleBerry.value = berryText;
    }
    if (chanText) {
      bubbleChan.value = chanText;
    }
  }

  function setMood(mood) {
    mascotMood.value = mood;
    if (mood === "calm") {
      bubbleBerry.value = "Chill...";
      bubbleChan.value = "Zzz ♪";
    } else {
      bubbleBerry.value = "Ready! ★";
      bubbleChan.value = "Yay! ♪";
    }
  }

  function setCustomImage(slot, file) {
    if (!file || (slot !== "berry" && slot !== "chan")) return;
    if (customImages[slot]) {
      URL.revokeObjectURL(customImages[slot]);
    }
    customImages[slot] = URL.createObjectURL(file);
    react("Kawaii!", slot === "chan" ? "Cute! ♪" : undefined);
  }

  function resetCustomImage(slot) {
    if (customImages[slot]) {
      URL.revokeObjectURL(customImages[slot]);
      customImages[slot] = null;
    }
  }

  return {
    bubbleBerry,
    bubbleChan,
    mascotMood,
    customImages,
    react,
    setMood,
    setCustomImage,
    resetCustomImage
  };
}
