import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowReactive,
  shallowRef
} from 'vue';
import {
  CONFIRM_OVERRIDE_TTL_MS,
  FLASH_RESET_DELAY_MS,
  getCheckedOutTimestamp,
  getChildId,
  normalizeCheckoutsResponse,
  sortCheckouts
} from '../../shared/lib/checkouts.js';
import {
  SessionExpiredError,
  defaultLimit,
  fetchCheckoutsJson,
  resolveLimit,
  safeCheckedOutAfter,
  sessionExpiredRedirect
} from '../../shared/lib/poll.js';
import { useCheckoutSearch } from './useCheckoutSearch.js';
import { useOverdueSheet } from './useOverdueSheet.js';

// A request that never settles would otherwise leave `activeController` set
// forever, and the three-second poll exits early while it is non-null.
const FETCH_TIMEOUT_MS = 15000;

function sameChildFields(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

// A poll rebuilds every row object even when only one child changed. Reusing
// the previous object for unchanged rows lets Vue skip those child components.
export function reuseUnchangedChildren(previous, next) {
  if (previous.length === 0) return next;
  const byId = new Map();
  for (const child of previous) {
    const id = getChildId(child);
    if (id) byId.set(id, child);
  }
  let reused = false;
  const merged = next.map((child) => {
    const id = getChildId(child);
    const before = id ? byId.get(id) : undefined;
    if (!before || !sameChildFields(before, child)) return child;
    reused = true;
    return before;
  });
  return reused ? merged : next;
}

function callKebabMenuInitializer() {
  if (typeof window === 'undefined') return;
  if (typeof window.initKebabMenu === 'function') {
    window.initKebabMenu();
  } else if (
    window.NWKidsKebabMenu &&
    typeof window.NWKidsKebabMenu.initKebabMenu === 'function'
  ) {
    window.NWKidsKebabMenu.initKebabMenu();
  }
}

// Data core: fetching, polling, optimistic confirmations, arrival flashes, and
// page lifecycle. Search/selection and the overdue sheet are composed on top.
export function useCheckouts() {
  const children = shallowRef([]);
  const locationGroups = shallowRef([]);
  const groupsLoaded = ref(false);
  const nowMs = ref(Date.now());
  const pollFailed = ref(false);
  const initialLoading = ref(true);
  const urlSearch = ref(
    typeof window === 'undefined' ? '' : window.location.search
  );

  const overrides = shallowReactive(new Map());
  const confirming = shallowReactive(new Set());
  const flashIds = shallowReactive(new Set());

  const childrenList = shallowRef(null);

  let activeController = null;
  let checkoutsEtag = null;
  let limitPrompted = false;
  let previewBlocked = false;
  let previewHandler = null;
  let knownChildIds = new Set();
  let lastFetchParams = null;
  let flashTimer = null;
  let clockTimer = null;
  let pollTimer = null;

  function overrideFor(childId) {
    if (!childId) return null;
    const entry = overrides.get(childId);
    if (!entry) return null;
    // Read the wall clock, not the reactive tick. Reading nowMs here made every
    // row's render depend on the one-second clock for the full override TTL.
    if (Date.now() - entry.timestamp > CONFIRM_OVERRIDE_TTL_MS) return null;
    return entry;
  }

  function isConfirmed(child) {
    const childId = getChildId(child);
    const override = overrideFor(childId);
    if (override) return override.confirmed;
    return Boolean(child.checked_out_confirmed_at);
  }

  function setOverride(childId, confirmed) {
    if (!childId) return;
    overrides.set(childId, {
      confirmed: Boolean(confirmed),
      timestamp: Date.now()
    });
  }

  function clearOverride(childId) {
    if (!childId) return;
    overrides.delete(childId);
  }

  const search = useCheckoutSearch({
    children,
    locationGroups,
    groupsLoaded,
    urlSearch,
    isConfirmed,
    onFilterChange: () => fetchChildrenData()
  });

  const sheet = useOverdueSheet({
    children,
    nowMs,
    isConfirmed,
    pollFailed
  });

  function limitForPoll() {
    const current = new URLSearchParams(urlSearch.value);
    const resolved = resolveLimit(current.get('limit'));
    if (resolved.suggested && !limitPrompted) {
      limitPrompted = true;
      const original = current.get('limit');
      if (
        window.confirm(
          `This link asks for limit=${original}, which isn't valid. Use ${resolved.suggested} instead?`
        )
      ) {
        current.set('limit', resolved.suggested);
        const query = current.toString();
        replaceURL(`${query ? `?${query}` : ''}${window.location.hash}`);
      }
    }
    return resolved.limit || String(defaultLimit());
  }

  function replaceURL(nextSearch) {
    history.replaceState(
      null,
      '',
      nextSearch || window.location.pathname
    );
    urlSearch.value = window.location.search;
  }

  function buildPollParams() {
    const params = new URLSearchParams();
    const current = new URLSearchParams(urlSearch.value);
    params.set('limit', limitForPoll());
    const checkedOutAfter = safeCheckedOutAfter(
      current.get('checked_out_after')
    );
    if (checkedOutAfter) {
      params.set('checked_out_after', checkedOutAfter);
    }
    return params;
  }

  function clearFlash() {
    flashIds.clear();
    if (flashTimer) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
  }

  function trackArrivals(sortedChildren, filterChanged, fetchSignature) {
    const currentIds = new Set(
      sortedChildren.map(getChildId).filter(Boolean)
    );

    if (filterChanged) {
      knownChildIds = currentIds;
      clearFlash();
      lastFetchParams = fetchSignature;
      return;
    }

    const arrivals = [];
    if (knownChildIds.size > 0) {
      currentIds.forEach((id) => {
        if (!knownChildIds.has(id)) arrivals.push(id);
      });
    }
    knownChildIds = currentIds;

    if (arrivals.length > 0) {
      flashIds.clear();
      arrivals.forEach((id) => flashIds.add(id));
      if (flashTimer) clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        flashIds.clear();
        flashTimer = null;
      }, FLASH_RESET_DELAY_MS);
    }
  }

  function reconcileOverrides(sortedChildren) {
    const confirmedById = new Map();
    sortedChildren.forEach((child) => {
      const id = getChildId(child);
      if (id) confirmedById.set(id, Boolean(child.checked_out_confirmed_at));
    });
    overrides.forEach((value, id) => {
      if (confirmedById.get(id) === value.confirmed) overrides.delete(id);
    });
  }

  async function applyChildren(sortedChildren) {
    const list = childrenList.value;
    const previousScrollTop = list ? list.scrollTop : 0;

    children.value = sortedChildren;
    sheet.updateCounts();
    sheet.refresh();

    await nextTick();
    requestAnimationFrame(() => {
      const element = childrenList.value;
      if (!element || element.scrollTop <= 0) return;
      const maxScrollTop = Math.max(
        0,
        element.scrollHeight - element.clientHeight
      );
      element.scrollTop = Math.min(previousScrollTop, maxScrollTop);
    });
  }

  async function fetchChildrenData({ poll = false } = {}) {
    if (previewBlocked) return;
    // A periodic poll never interrupts the request already in flight: with a
    // slow API, aborting every three seconds means no response can ever land.
    // Explicit refreshes (initial load, filter changes) still supersede it.
    if (poll && activeController) return;

    let controller = null;
    let timeout = null;
    try {
      if (activeController) activeController.abort();
      controller = new AbortController();
      activeController = controller;
      timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

      const fetchSignature = urlSearch.value;
      const filterChanged = fetchSignature !== lastFetchParams;

      const result = await fetchCheckoutsJson(
        `/v1/checkins/checkouts/?${buildPollParams().toString()}`,
        { signal: controller.signal, etag: checkoutsEtag }
      );
      if (controller.signal.aborted) return;
      if (result.etag) checkoutsEtag = result.etag;

      if (result.notModified) {
        // The validator is held in memory, so a 304 means the current rows are
        // still correct. Re-apply client-side filters if the URL changed and
        // let the clock refresh the relative timestamps.
        pollFailed.value = false;
        if (filterChanged) {
          knownChildIds = new Set(
            children.value.map(getChildId).filter(Boolean)
          );
          clearFlash();
          lastFetchParams = fetchSignature;
        }
        sheet.updateCounts();
        sheet.refresh();
        return;
      }

      const combined = normalizeCheckoutsResponse(result.data).map((child) => ({
        ...child,
        checked_out_at_ms: getCheckedOutTimestamp(child.checked_out_at)
      }));
      const sorted = sortCheckouts(combined);

      pollFailed.value = false;
      trackArrivals(sorted, filterChanged, fetchSignature);
      reconcileOverrides(sorted);
      await applyChildren(reuseUnchangedChildren(children.value, sorted));
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (error instanceof SessionExpiredError) {
        sessionExpiredRedirect();
        return;
      }
      console.error('Error fetching children data:', error);
      // The rows are discarded below, so the old validator no longer matches
      // anything on screen. Fetch a full body on the next poll.
      checkoutsEtag = null;
      pollFailed.value = true;
      children.value = [];
      // Forget arrivals from the discarded payload so recovery does not flash
      // every row as if it were newly checked out.
      knownChildIds = new Set();
      clearFlash();
      // Match vanilla: a failed poll hides the overdue badge rather than
      // leaving a stale count that opens an empty sheet. An already-open sheet
      // still retains its rows because refresh() exits on pollFailed.
      sheet.handlePollFailure();
      await nextTick();
      if (childrenList.value) childrenList.value.scrollTop = 0;
    } finally {
      if (timeout) clearTimeout(timeout);
      if (activeController === controller) {
        activeController = null;
        initialLoading.value = false;
      }
    }
  }

  async function confirmCheckedOut(child, confirmed) {
    const childId = getChildId(child);
    const nextConfirmed = Boolean(confirmed);

    if (childId && confirming.has(childId)) return;

    let endpoint = '';
    if (child.source === 'manual') {
      if (!child.public_id) {
        console.error('Missing public_id for manual confirmation');
        return;
      }
      endpoint = `/v1/checkins/manual-checkins/${encodeURIComponent(
        child.public_id
      )}/checked_out_confirmed`;
    } else {
      if (child.source && child.source !== 'planning_center') {
        console.warn(`Skipping confirmation for source: ${child.source}`);
        return;
      }
      if (!child.planning_center_id) {
        console.error('Missing planning_center_id for confirmation');
        return;
      }
      endpoint = `/v1/checkins/${encodeURIComponent(
        child.planning_center_id
      )}/checked_out_confirmed`;
    }

    setOverride(childId, nextConfirmed);
    sheet.updateCounts();
    sheet.refresh();
    if (childId) confirming.add(childId);

    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: nextConfirmed })
      });
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      sheet.refresh();
    } catch (error) {
      console.error('Error confirming checkout:', error);
      // Reactivity restores the checkbox from the reverted override; this code
      // no longer writes to the DOM directly.
      clearOverride(childId);
      sheet.updateCounts();
      sheet.refresh();
    } finally {
      if (childId) confirming.delete(childId);
    }
  }

  async function fetchLocationGroups() {
    try {
      const response = await fetch('/v1/location_groups', {
        credentials: 'same-origin'
      });
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      let groups = [];
      if (Array.isArray(data)) groups = data;
      else if (Array.isArray(data.location_groups)) groups = data.location_groups;

      locationGroups.value = groups;
      groupsLoaded.value = true;
    } catch (error) {
      console.error('Error fetching location groups:', error);
    }
  }

  function clampChildrenListScroll() {
    const list = childrenList.value;
    if (!list) return;
    const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
    if (list.scrollTop > maxScrollTop) list.scrollTop = maxScrollTop;
  }

  function tick() {
    nowMs.value = Date.now();
    const expired = [];
    overrides.forEach((entry, id) => {
      if (nowMs.value - entry.timestamp > CONFIRM_OVERRIDE_TTL_MS) {
        expired.push(id);
      }
    });
    expired.forEach((id) => overrides.delete(id));
    sheet.updateCounts();
  }

  function onResize() {
    requestAnimationFrame(clampChildrenListScroll);
  }

  function loadPreviewData(previewChildren) {
    previewBlocked = true;
    initialLoading.value = false;
    clearFlash();
    const prepared = (previewChildren || []).map((child) => ({
      ...child,
      checked_out_at_ms:
        child.checked_out_at_ms ??
        getCheckedOutTimestamp(child.checked_out_at)
    }));
    children.value = sortCheckouts(prepared);
    pollFailed.value = false;
    sheet.updateCounts();
    knownChildIds = new Set(
      children.value.map(getChildId).filter(Boolean)
    );
    lastFetchParams = urlSearch.value;
  }

  // The back/forward cache restores the pre-navigation DOM, including child
  // names and security codes, and response headers cannot reach it. Wipe every
  // render surface before the browser snapshots the page and again on restore.
  function resetBoardState() {
    children.value = [];
    knownChildIds = new Set();
    lastFetchParams = null;
    clearFlash();
    checkoutsEtag = null;
    overrides.clear();
    sheet.reset();
    pollFailed.value = false;
  }

  function onPagehide(event) {
    if (!event || !event.persisted) return;
    resetBoardState();
  }

  function onPageshow(event) {
    if (!event || !event.persisted) return;
    // Idempotent after pagehide, and the fallback for a browser that restores
    // without firing pagehide with persisted.
    resetBoardState();
    if (activeController) activeController.abort();
    activeController = null;
    fetchChildrenData();
  }

  onMounted(() => {
    fetchLocationGroups();
    fetchChildrenData();
    clockTimer = setInterval(tick, 1000);
    pollTimer = setInterval(() => fetchChildrenData({ poll: true }), 3000);

    window.addEventListener('pagehide', onPagehide);
    window.addEventListener('pageshow', onPageshow);
    document.addEventListener('keydown', sheet.onKeydown);
    window.addEventListener('resize', onResize);

    previewHandler = (event) => loadPreviewData(event.detail);
    window.addEventListener('checkouts-preview', previewHandler);

    callKebabMenuInitializer();
  });

  onBeforeUnmount(() => {
    if (clockTimer) clearInterval(clockTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (activeController) activeController.abort();
    if (flashTimer) clearTimeout(flashTimer);
    window.removeEventListener('pagehide', onPagehide);
    window.removeEventListener('pageshow', onPageshow);
    document.removeEventListener('keydown', sheet.onKeydown);
    window.removeEventListener('resize', onResize);
    if (previewHandler) {
      window.removeEventListener('checkouts-preview', previewHandler);
      previewHandler = null;
    }
  });

  return {
    childrenList,
    nowMs,
    pollFailed,
    initialLoading,
    visibleChildren: search.visibleChildren,
    emptyMessage: search.emptyMessage,
    rawSearch: search.rawSearch,
    hideConfirmed: search.hideConfirmed,
    searchOpen: search.searchOpen,
    locationGroups,
    groupsLoaded,
    groupOptions: search.groupOptions,
    unassignedChecked: search.unassignedChecked,
    selectAllText: search.selectAllText,
    setSearchQuery: search.setSearchQuery,
    setHideConfirmed: search.setHideConfirmed,
    toggleSearch: search.toggleSearch,
    rowKey: search.rowKey,
    onGroupChange: search.onGroupChange,
    onSelectAll: search.onSelectAll,
    badgeHidden: sheet.badgeHidden,
    badgeText: sheet.badgeText,
    badgeAriaLabel: sheet.badgeAriaLabel,
    badgeJiggling: sheet.badgeJiggling,
    sheetOpen: sheet.sheetOpen,
    sheetRows: sheet.sheetRows,
    sheetCountLabel: sheet.sheetCountLabel,
    openSheet: sheet.openSheet,
    closeSheet: sheet.closeSheet,
    isConfirmed,
    flashIds,
    confirmCheckedOut
  };
}
