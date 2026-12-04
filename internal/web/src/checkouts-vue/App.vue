<script setup>
import { provide } from 'vue';
import ChildCard from './components/ChildCard.vue';
import ClockTime from './components/ClockTime.vue';
import OverdueBadge from './components/OverdueBadge.vue';
import OverdueSheet from './components/OverdueSheet.vue';
import SearchPanel from './components/SearchPanel.vue';
import SearchToggle from './components/SearchToggle.vue';
import { CLOCK_KEY } from '../shared/composables/useClock.js';
import { useCheckouts } from './composables/useCheckouts.js';
import { getChildId } from '../shared/lib/checkouts.js';

const {
  childrenList,
  nowMs,
  rawSearch,
  hideConfirmed,
  pollFailed,
  initialLoading,
  searchOpen,
  selectAllText,
  locationGroups,
  groupsLoaded,
  groupOptions,
  unassignedChecked,
  visibleChildren,
  badgeHidden,
  badgeText,
  badgeAriaLabel,
  badgeJiggling,
  sheetOpen,
  sheetRows,
  sheetCountLabel,
  emptyMessage,
  setSearchQuery,
  setHideConfirmed,
  toggleSearch,
  rowKey,
  onGroupChange,
  onSelectAll,
  openSheet,
  closeSheet,
  isConfirmed,
  flashIds,
  confirmCheckedOut
} = useCheckouts();

provide(CLOCK_KEY, nowMs);

function childIdFor(child) {
  return getChildId(child);
}
</script>

<template>
  <Teleport to="#current-time"><ClockTime /></Teleport>

  <Teleport to="#search-toggle-slot">
    <SearchToggle :open="searchOpen" @toggle="toggleSearch" />
  </Teleport>

  <div
    class="relative z-10 min-h-screen flex flex-col box-border lg:h-screen lg:pt-28 pb-20"
    :inert="sheetOpen ? true : null"
  >
    <div
      class="relative z-10 flex flex-col items-center gap-2 px-4 md:flex-row md:justify-center md:gap-3"
    >
      <SearchPanel
        :open="searchOpen"
        :search-text="rawSearch"
        :hide-confirmed="hideConfirmed"
        :groups="groupOptions"
        :groups-loaded="groupsLoaded"
        :unassigned-checked="unassignedChecked"
        :select-all-text="selectAllText"
        @search-input="setSearchQuery"
        @hide-confirmed-change="setHideConfirmed"
        @group-change="onGroupChange"
        @select-all="onSelectAll"
      />
    </div>

    <div
      id="children-list"
      ref="childrenList"
      class="grid grid-cols-1 gap-3 px-4 py-4 md:grid-cols-2 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:content-start lg:grid-cols-3"
    >
      <div v-if="pollFailed" class="text-center text-red-500 py-8">
        Error loading data. Please try again.
      </div>
      <div
        v-else-if="initialLoading"
        class="text-center py-12 text-3xl text-slate-500"
      >
        Loading children data…
      </div>
      <div
        v-else-if="visibleChildren.length === 0"
        class="text-center py-12 text-3xl text-slate-500"
      >
        {{ emptyMessage }}
      </div>
      <template v-else>
        <ChildCard
          v-for="(child, index) in visibleChildren"
          :key="rowKey(child, index)"
          :child="child"
          :child-id="childIdFor(child)"
          :confirmed="isConfirmed(child)"
          :flashing="flashIds.has(childIdFor(child))"
          @confirm="confirmCheckedOut(child, $event)"
        />
      </template>
    </div>
  </div>

  <OverdueBadge
    :text="badgeText"
    :aria-label="badgeAriaLabel"
    :hidden="badgeHidden"
    :jiggling="badgeJiggling"
    :inert="sheetOpen ? true : null"
    @open="openSheet"
  />

  <OverdueSheet
    :open="sheetOpen"
    :rows="sheetRows"
    :count-label="sheetCountLabel"
    :location-groups="locationGroups"
    :is-confirmed="isConfirmed"
    @close="closeSheet"
    @confirm="confirmCheckedOut"
  />
</template>
