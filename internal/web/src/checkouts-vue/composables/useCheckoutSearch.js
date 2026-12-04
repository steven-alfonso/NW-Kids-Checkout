import { computed, ref } from 'vue';
import { stableChildKey } from '../../shared/lib/checkouts.js';
import {
  getSelectedFromURL,
  replaceSelectionInURL,
  replaceWithAllSelectionInURL,
  replaceWithEmptySelectionInURL
} from '../../shared/lib/urlFilters.js';

// Search, hide-confirmed, and location-group filtering. Everything here is
// client-side; the only server interaction is the injected onFilterChange,
// which asks the poller to refresh when the URL signature changes.
export function useCheckoutSearch({
  children,
  locationGroups,
  groupsLoaded,
  urlSearch,
  isConfirmed,
  onFilterChange = () => {}
}) {
  const rawSearch = ref('');
  const hideConfirmed = ref(false);
  const searchOpen = ref(false);

  const searchQuery = computed(() => rawSearch.value.trim());
  const selection = computed(() =>
    getSelectedFromURL(urlSearch.value, locationGroups.value)
  );
  const hasSelectionFilter = computed(
    () =>
      selection.value.ids.size > 0 ||
      selection.value.names.size > 0 ||
      selection.value.includeUnassigned
  );
  const allSelected = computed(() => {
    if (!groupsLoaded.value) return false;
    const current = selection.value;
    if (current.isEmpty) return false;
    if (!hasSelectionFilter.value) return true;
    if (!current.includeUnassigned) return false;
    return (
      locationGroups.value.length > 0 &&
      locationGroups.value.every((group) =>
        current.ids.has(Number(group.id))
      )
    );
  });
  const selectAllText = computed(() =>
    allSelected.value ? 'Deselect all' : 'Select all'
  );

  function isGroupChecked(groupId) {
    const current = selection.value;
    if (current.isEmpty) return false;
    if (!hasSelectionFilter.value) return true;
    return current.ids.has(Number(groupId));
  }

  function isUnassignedChecked() {
    const current = selection.value;
    if (current.isEmpty) return false;
    if (!hasSelectionFilter.value) return true;
    return current.includeUnassigned;
  }

  const groupOptions = computed(() =>
    locationGroups.value.map((group) => ({
      id: group.id,
      name: group.name,
      checked: isGroupChecked(group.id)
    }))
  );
  const unassignedChecked = computed(() => isUnassignedChecked());

  const visibleChildren = computed(() => {
    let list = children.value;

    if (hideConfirmed.value) {
      list = list.filter((child) => !isConfirmed(child));
    }
    if (searchQuery.value) {
      const query = searchQuery.value.toLowerCase();
      list = list.filter((child) => {
        const name =
          `${child.first_name || ''} ${child.last_name || ''}`.toLowerCase();
        const code = (child.security_code || '').toLowerCase();
        return name.includes(query) || code.includes(query);
      });
    }

    const current = selection.value;
    if (current.isEmpty) return [];
    if (current.ids.size > 0 || current.includeUnassigned) {
      list = list.filter((child) => {
        if (child.source === 'manual') return true;
        const groupId = child.location_group_id;
        if (groupId == null) return current.includeUnassigned;
        return current.ids.has(Number(groupId));
      });
    }

    return list.slice(0, 100);
  });

  const emptyMessage = computed(() => {
    if (searchQuery.value) return 'No matching children';
    if (hideConfirmed.value) return 'No unconfirmed children';
    return 'No children called yet';
  });

  function setSearchQuery(value) {
    rawSearch.value = value;
  }

  function setHideConfirmed(value) {
    hideConfirmed.value = Boolean(value);
  }

  function toggleSearch() {
    // The collapsed panel becomes inert. Hand focus back to the toggle before
    // that happens, or the browser drops it to <body>.
    if (
      searchOpen.value &&
      document
        .getElementById('search-controls')
        ?.contains(document.activeElement)
    ) {
      document
        .getElementById('search-toggle-button')
        ?.focus({ preventScroll: true });
    }
    searchOpen.value = !searchOpen.value;
  }

  function rowKey(child) {
    return stableChildKey(child);
  }

  function replaceURL(nextSearch) {
    history.replaceState(
      null,
      '',
      nextSearch || window.location.pathname
    );
    urlSearch.value = window.location.search;
  }

  function commitSelection(ids, includeUnassigned) {
    replaceURL(
      replaceSelectionInURL(urlSearch.value, ids, includeUnassigned)
    );
    onFilterChange();
  }

  function commitEmptySelection() {
    replaceURL(replaceWithEmptySelectionInURL(urlSearch.value));
    onFilterChange();
  }

  function commitAllSelection() {
    replaceURL(replaceWithAllSelectionInURL(urlSearch.value));
    onFilterChange();
  }

  function onGroupChange({ id, checked }) {
    const current = selection.value;
    let ids = new Set();
    let includeUnassigned = false;

    if (current.isEmpty) {
      ids = new Set();
      includeUnassigned = false;
    } else if (hasSelectionFilter.value) {
      ids = new Set(current.ids);
      includeUnassigned = current.includeUnassigned;
    } else {
      locationGroups.value.forEach((group) => ids.add(Number(group.id)));
      includeUnassigned = true;
    }

    if (id === 'unassigned') {
      includeUnassigned = Boolean(checked);
    } else if (checked) {
      ids.add(Number(id));
    } else {
      ids.delete(Number(id));
    }

    if (ids.size === 0 && !includeUnassigned) {
      commitEmptySelection();
    } else {
      commitSelection(ids, includeUnassigned);
    }
  }

  function onSelectAll() {
    if (allSelected.value) {
      commitEmptySelection();
    } else {
      commitAllSelection();
    }
  }

  return {
    rawSearch,
    hideConfirmed,
    searchOpen,
    groupOptions,
    unassignedChecked,
    selectAllText,
    visibleChildren,
    emptyMessage,
    setSearchQuery,
    setHideConfirmed,
    toggleSearch,
    rowKey,
    onGroupChange,
    onSelectAll
  };
}
