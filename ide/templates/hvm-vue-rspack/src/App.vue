<template>
  <main class="hvm-card">
    <h1>MochiBerry HRVM</h1>
    <p>Vue 3 compiled by <strong>Rspack</strong> and served as plain ESM.</p>
    <button type="button" @click="count++">clicked {{ count }}×</button>
  </main>
</template>

<script setup>
import { ref } from "vue";

const count = ref(0);
</script>

<style>
.hvm-card {
  font-family: system-ui, sans-serif;
  padding: 2rem;
  border-radius: 14px;
  background: #ffeef6;
  color: #3a2b33;
}
.hvm-card button {
  border: 0;
  border-radius: 999px;
  padding: 0.5rem 1rem;
  background: #ff8fc0;
  color: #fff;
  cursor: pointer;
}
</style>
