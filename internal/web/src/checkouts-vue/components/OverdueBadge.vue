<script setup>
defineProps({
  text: { type: String, required: true },
  ariaLabel: { type: String, required: true },
  hidden: { type: Boolean, default: false },
  jiggling: { type: Boolean, default: false }
});

defineEmits(['open']);
</script>

<template>
  <button
    id="overdue-badge"
    type="button"
    class="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 rounded-full bg-red-600 text-white px-5 py-2.5 text-sm font-bold shadow-[0_4px_12px_rgba(0,0,0,0.3)] hover:bg-red-700 active:bg-red-700 transition-colors cursor-pointer whitespace-nowrap w-max"
    :class="{ hidden, 'overdue-badge-jiggle': jiggling }"
    :aria-label="ariaLabel"
    @click="$emit('open', $event)"
  >
    {{ text }}
  </button>
</template>

<style scoped>
#overdue-badge {
  max-width: calc(100vw - 2rem);
  white-space: nowrap;
  width: max-content;
}

@keyframes overdue-badge-jiggle {
  0%,
  100% {
    transform: translateX(0) scale(1);
  }

  8.33% {
    transform: translateX(-3px) scale(1.02);
  }

  16.66% {
    transform: translateX(3px) scale(1.05);
  }

  25% {
    transform: translateX(-3px) scale(1.05);
  }

  33.33% {
    transform: translateX(3px) scale(1.05);
  }

  41.66% {
    transform: translateX(-3px) scale(1.05);
  }

  50% {
    transform: translateX(3px) scale(1.05);
  }

  58.33% {
    transform: translateX(-2px) scale(1.05);
  }

  66.66% {
    transform: translateX(2px) scale(1.03);
  }

  75% {
    transform: translateX(-1px) scale(1.02);
  }

  83.33% {
    transform: translateX(1px) scale(1.01);
  }

  91.66% {
    transform: translateX(-1px) scale(1);
  }
}

.overdue-badge-jiggle {
  animation: overdue-badge-jiggle 1s ease-out;
}
</style>
