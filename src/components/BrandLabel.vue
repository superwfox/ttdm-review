<script setup>
import ViewSwitcher from './ViewSwitcher.vue'

const view = defineModel('view', { required: true })
defineProps({
  viewOptions: { type: Array, required: true }
})
</script>

<template>
  <div class="brand-bar">
    <div class="brand-mask"></div>
    <div class="brand-text">
      <div class="brand-titles">
        <div class="brand-title">Titanfall2-Review</div>
        <div class="brand-sub">MADE BY SUDARK</div>
      </div>
      <ViewSwitcher v-model="view" :options="viewOptions" class="brand-switcher" />
    </div>
  </div>
</template>

<style scoped>
/* Full-width fixed top bar. The mask is wider + taller so the lower edge */
/* fades smoothly into the scrolling area behind it.                    */
.brand-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 120px;
  z-index: 20;
  pointer-events: none;
}

.brand-mask {
  position: absolute;
  inset: 0;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  background: linear-gradient(
    180deg,
    rgb(var(--bg-rgb)) 0%,
    rgba(var(--bg-rgb), 0.85) 50%,
    rgba(var(--bg-rgb), 0.45) 80%,
    transparent 100%
  );
  /* The soft fade — blur itself also needs to taper so cards reappear crisp */
  mask-image: linear-gradient(180deg, #000 0%, #000 55%, rgba(0,0,0,0.6) 80%, transparent 100%);
  -webkit-mask-image: linear-gradient(180deg, #000 0%, #000 55%, rgba(0,0,0,0.6) 80%, transparent 100%);
  z-index: 1;
}

.brand-text {
  position: absolute;
  top: 24px;
  left: 36px;
  z-index: 2;
  letter-spacing: 1px;
  display: flex;
  align-items: center;
  gap: 20px;
}

.brand-titles {
  display: flex;
  flex-direction: column;
}

.brand-title {
  font-size: 24px;
  font-weight: 700;
  color: rgb(var(--fg-rgb));
  line-height: 1;
}

.brand-sub {
  font-size: 11px;
  color: rgba(var(--fg-rgb), 0.5);
  letter-spacing: 2px;
  margin-top: 8px;
}

.brand-switcher {
  align-self: center;
}

@media (max-width: 640px) {
  .brand-text {
    left: 20px;
    right: 12px;
    gap: 8px;
  }
  .brand-title {
    font-size: 20px;
  }
  .brand-sub {
    font-size: 10px;
    margin-top: 6px;
  }
  .brand-titles {
    min-width: 0;
  }
  /* Center the switcher in the space between the title's right edge and the */
  /* viewport's right edge — double-auto margin claims the leftover space    */
  /* equally on both sides of the switcher inside the flex row.              */
  .brand-switcher {
    margin-left: auto;
    margin-right: auto;
    flex-shrink: 0;
  }
}
</style>
