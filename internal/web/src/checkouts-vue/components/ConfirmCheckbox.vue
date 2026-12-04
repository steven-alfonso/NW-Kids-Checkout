<script setup>
import { computed } from 'vue';

const props = defineProps({
  child: { type: Object, required: true },
  childId: { type: String, required: true },
  fullName: { type: String, required: true },
  confirmed: { type: Boolean, required: true },
  size: { type: String, default: 'md' }
});

const emit = defineEmits(['confirm']);

const iconClass = computed(() =>
  props.size === 'sm' ? 'h-9 w-9' : 'h-10 w-10'
);

function onClick(event) {
  // Keep the input fully controlled. Letting the browser toggle it first meant
  // a rejected confirm left it visually checked until another render happened.
  event.preventDefault();
  emit('confirm', !props.confirmed);
}
</script>

<template>
  <label
    class="relative flex items-center cursor-pointer leading-none"
    data-confirmed-label
    :data-confirmed-state="confirmed ? 'confirmed' : 'unconfirmed'"
  >
    <input
      :key="confirmed ? 'confirmed' : 'unconfirmed'"
      type="checkbox"
      class="sr-only child-confirmed-checkbox"
      :aria-label="`Mark ${fullName} as confirmed`"
      :data-child-id="childId"
      :data-planning-center-id="child.planning_center_id || ''"
      :data-public-id="child.public_id || ''"
      :data-source="child.source || ''"
      :checked="confirmed"
      @click.prevent="onClick"
    />
    <img
      :src="'/static/img/confirmed-checkbox.svg'"
      alt=""
      :class="iconClass"
      data-confirmed-icon
    />
  </label>
</template>

<style scoped>
[data-confirmed-state='confirmed'] [data-confirmed-icon] {
  filter: var(--confirmed-filter);
}
</style>
