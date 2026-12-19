<script setup>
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

const emit = defineEmits(['confirm']);

function onConfirmClick(event) {
  // Keep the input fully controlled so a rejected confirm does not leave it
  // visually checked until the next render.
  event.preventDefault();
  emit('confirm', !props.confirmed);
}
</script>

<template>
  <div
    class="bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex"
    :class="{ 'child-card-flash': flashing }"
  >
    <div
      class="rounded-l-lg"
      :style="{
        backgroundColor: getLocationGroupColor(child.location_group_id),
        width: '6px',
        flexShrink: 0
      }"
      aria-hidden="true"
    ></div>
    <div class="flex-1 py-2.5 px-4 flex flex-col justify-center">
      <div class="font-bold text-gray-800 text-2xl mb-0">
        {{ displayChildName(child) }}
        <img
          v-if="child.source === 'manual'"
          :src="'/static/img/star.svg'"
          alt="Manual checkin"
          class="inline-block h-5 w-5 ml-2 relative -top-0.5"
        />
      </div>
      <div class="flex justify-between items-center">
        <div class="text-black text-xl">{{ displaySecurityCode(child) }}</div>
        <div class="flex items-center gap-3">
          <TimePill
            class="text-white transition-colors duration-1000 px-1.5 py-0 rounded-md text-base child-time"
            :checked-out-at-ms="child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at)"
            :confirmed="confirmed"
            :child-id="childId"
          />
          <label
            class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none"
            data-confirmed-label
            :data-confirmed-state="confirmed ? 'confirmed' : 'unconfirmed'"
          >
            <input
              :key="confirmed ? 'confirmed' : 'unconfirmed'"
              type="checkbox"
              class="sr-only child-confirmed-checkbox"
              :aria-label="`Mark ${displayChildName(child)} as confirmed`"
              :data-child-id="childId"
              :data-planning-center-id="child.planning_center_id || ''"
              :data-public-id="child.public_id || ''"
              :data-source="child.source || ''"
              :checked="confirmed"
              @click.prevent="onConfirmClick"
            />
            <img
              :src="'/static/img/confirmed-checkbox.svg'"
              alt=""
              class="h-10 w-10"
              data-confirmed-icon
            />
          </label>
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
