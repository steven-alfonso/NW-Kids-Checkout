<script setup>
import { computed } from 'vue';
import { useClock } from '../../shared/composables/useClock.js';
import {
  formatMinutesAgo,
  getMinutesAgoFromTimestamp,
  getTimePillClassFromMinutes
} from '../../shared/lib/checkouts.js';

const props = defineProps({
  checkedOutAtMs: { type: Number, required: true },
  confirmed: { type: Boolean, required: true },
  childId: { type: String, required: true }
});

const nowMs = useClock();
const minutes = computed(() =>
  getMinutesAgoFromTimestamp(props.checkedOutAtMs, nowMs.value)
);
</script>

<template>
  <div
    :class="getTimePillClassFromMinutes(checkedOutAtMs, confirmed, minutes)"
    :data-child-id="childId"
  >
    {{ formatMinutesAgo(minutes) }}
  </div>
</template>
