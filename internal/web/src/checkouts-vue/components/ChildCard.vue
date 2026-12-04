<script setup>
import { computed } from 'vue';
import ConfirmCheckbox from './ConfirmCheckbox.vue';
import TimePill from './TimePill.vue';
import {
  displayChildName,
  displaySecurityCode,
  getCheckedOutTimestamp,
  getLocationGroupColor
} from '../../shared/lib/checkouts.js';

const props = defineProps({
  child: { type: Object, required: true },
  childId: { type: String, required: true },
  confirmed: { type: Boolean, required: true },
  flashing: { type: Boolean, default: false }
});

defineEmits(['confirm']);

const fullName = computed(() => displayChildName(props.child));
const code = computed(() => displaySecurityCode(props.child));
const checkedOutAtMs = computed(
  () =>
    props.child.checked_out_at_ms ??
    getCheckedOutTimestamp(props.child.checked_out_at)
);
const barColor = computed(() =>
  getLocationGroupColor(props.child.location_group_id)
);
</script>

<template>
  <div
    class="bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex"
    :class="{ 'child-card-flash': flashing }"
  >
    <div
      class="rounded-l-lg"
      :style="{ backgroundColor: barColor, width: '6px', flexShrink: 0 }"
      aria-hidden="true"
    ></div>
    <div class="flex-1 py-2.5 px-4 flex flex-col justify-center">
      <div class="font-bold text-gray-800 text-2xl mb-0">
        {{ fullName }}
        <img
          v-if="child.source === 'manual'"
          :src="'/static/img/star.svg'"
          alt="Manual checkin"
          class="inline-block h-5 w-5 ml-2 relative -top-0.5"
        />
      </div>
      <div class="flex justify-between items-center">
        <div class="text-black text-xl">{{ code }}</div>
        <div class="flex items-center gap-3">
          <TimePill
            class="text-white transition-colors duration-1000 px-1.5 py-0 rounded-md text-base child-time"
            :checked-out-at-ms="checkedOutAtMs"
            :confirmed="confirmed"
            :child-id="childId"
          />
          <ConfirmCheckbox
            class="text-xs text-gray-600"
            :child="child"
            :child-id="childId"
            :full-name="fullName"
            :confirmed="confirmed"
            @confirm="$emit('confirm', $event)"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
[data-confirmed-state='confirmed'] [data-confirmed-icon] {
  filter: var(--confirmed-filter);
}

@keyframes new-child-flash {
  0% {
    background-color: #fef08a;
  }

  100% {
    background-color: #ffffff;
  }
}

.child-card-flash {
  animation: new-child-flash 3s ease-out;
}
</style>
