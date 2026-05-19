<script setup>
import { computed } from 'vue'

const model = defineModel({ required: true })
const props = defineProps({
  options: { type: Array, required: true }
})

const activeIndex = computed(() => {
  const i = props.options.findIndex(o => o.value === model.value)
  return i < 0 ? 0 : i
})

function select(value) {
  if (value !== model.value) model.value = value
}
</script>

<template>
  <div
    class="view-switcher"
    :style="{ '--n': options.length, '--idx': activeIndex }"
  >
    <div class="indicator"></div>
    <button
      v-for="opt in options"
      :key="opt.value"
      type="button"
      class="option"
      :class="{ active: opt.value === model }"
      @click="select(opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>
</template>

<style scoped>
.view-switcher {
  position: relative;
  display: inline-grid;
  grid-template-columns: repeat(var(--n), minmax(72px, 1fr));
  align-items: stretch;
  height: 34px;
  padding: 3px;
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.42);
  border: 1px solid rgba(0, 0, 0, 0.55);
  box-shadow:
    inset 0 1px 2px rgba(0, 0, 0, 0.55),
    inset 0 -1px 0 rgba(var(--fg-rgb), 0.04),
    0 1px 0 rgba(var(--fg-rgb), 0.05);
  pointer-events: auto;
  box-sizing: border-box;
}

.indicator {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 3px;
  width: calc((100% - 6px) / var(--n));
  background: linear-gradient(
    180deg,
    rgb(var(--fg-rgb)) 0%,
    rgba(var(--fg-rgb), 0.92) 100%
  );
  border-radius: 6px;
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.45),
    inset 0 1px 0 rgba(255, 255, 255, 0.25);
  transform: translateX(calc(var(--idx) * 100%));
  transition: transform 0.32s cubic-bezier(0.5, 0, 0.2, 1);
  z-index: 1;
}

.option {
  position: relative;
  z-index: 2;
  padding: 0 18px;
  background: transparent;
  border: none;
  color: rgba(var(--fg-rgb), 0.55);
  font-family: inherit;
  font-size: 13px;
  letter-spacing: 1px;
  cursor: pointer;
  transition: color 0.25s;
  white-space: nowrap;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}

.option:hover:not(.active) {
  color: rgba(var(--fg-rgb), 0.88);
}

.option.active {
  color: rgb(var(--bg-rgb));
  font-weight: 600;
}

@media (max-width: 640px) {
  .view-switcher {
    height: 30px;
    grid-template-columns: repeat(var(--n), minmax(54px, 1fr));
  }
  .option {
    padding: 0 12px;
    font-size: 12px;
    letter-spacing: 0.5px;
  }
}
</style>
