<template>
  <div class="spiral-spine" aria-hidden="true">
    <span v-for="ring in 6" :key="ring" class="spiral-ring"></span>
  </div>
</template>

<style scoped>
.spiral-spine {
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  align-items: center;
  padding: 12px 0;
  z-index: 4;
}

.spiral-ring {
  width: 28px;
  height: 11px;
  background: linear-gradient(180deg, #ffffff 0%, #dcd4eb 65%, #b5a8cc 100%);
  border: 2px solid var(--ink);
  border-radius: 999px;
  position: relative;
}

.spiral-ring::before,
.spiral-ring::after {
  content: "";
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ink);
}

.spiral-ring::before {
  left: -2px;
}

.spiral-ring::after {
  right: -2px;
}
</style>
