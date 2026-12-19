import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show
} from 'solid-js';
import { Portal } from '@solidjs/web';
import { ClockContext } from './clock.js';
import {
  CONFIRM_OVERRIDE_TTL_MS,
  FLASH_RESET_DELAY_MS,
  OVERDUE_MINUTES
} from './lib/time.js';
import {
  compareByCheckoutId,
  getChildId,
  getChildSignature,
  reconcileChildren
} from './lib/identity.js';
import {
  countOverdueChildren,
  prepareChildren,
  getOverdueChildren
} from './lib/api.js';
import {
  buildLocationGroupSearch,
  filterVisibleChildren,
  getSelectAllLabel,
  getSelectedFromURL,
  hasSelectionFilter
} from './lib/selection.js';
import {
  SessionExpiredError,
  defaultLimit,
  fetchCheckoutsJson,
  resolveLimit,
  safeCheckedOutAfter,
  sessionExpiredRedirect
} from './lib/poll.js';
import { ChildRow } from './components/ChildRow.jsx';
import { OverdueSheet } from './components/OverdueSheet.jsx';
import { SearchPanel } from './components/SearchPanel.jsx';
import { stableRowKey } from './components/rowShared.js';
import { HeaderTime } from './components/time.jsx';

const API_URL = '';

const badgeBaseClass =
  'fixed bottom-4 left-1/2 -translate-x-1/2 z-30 rounded-full bg-red-600 text-white px-5 py-2.5 text-sm font-bold shadow-[0_4px_12px_rgba(0,0,0,0.3)] hover:bg-red-700 active:bg-red-700 transition-colors cursor-pointer whitespace-nowrap w-max';
const searchTogglePathOne =
  'M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.111-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z';
const searchTogglePathTwo =
  'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z';

export function App(props) {
  const [children, setChildren] = createSignal([]);
  const [groups, setGroups] = createSignal([]);
  const [groupsLoaded, setGroupsLoaded] = createSignal(false);
  const [selection, setSelection] = createSignal(() =>
    getSelectedFromURL(window.location.search, [])
  );
  const [searchText, setSearchText] = createSignal('');
  const [hideConfirmed, setHideConfirmed] = createSignal(false);
  const [searchExpanded, setSearchExpanded] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [listError, setListError] = createSignal(false);
  const [pollFailed, setPollFailed] = createSignal(false);
  const [overridesMap, setOverridesMap] = createSignal(() => new Map());
  const [flashIds, setFlashIds] = createSignal(() => new Set());
  const [overdueOpen, setOverdueOpen] = createSignal(false);
  const [snapshotIds, setSnapshotIds] = createSignal([]);
  const [nowMs, setNowMs] = createSignal(Date.now());

  let boardEl;
  let listEl;
  let controlsEl;
  let sheetEl;
  let badgeEl;
  let searchToggleBtnEl;
  let openerEl;
  let activeFetch = null;
  let checkoutsEtag = null;
  let lastFetchParams = null;
  let flashTimeout = null;
  let knownChildIds = new Set();
  let limitPrompted = false;
  let previewBlocked = false;
  let hasOpenedSheet = false;
  const inFlight = new Set();

  const clockInterval = setInterval(() => setNowMs(Date.now()), 1000);
  onCleanup(() => clearInterval(clockInterval));

  function isConfirmed(child) {
    const childId = getChildId(child);
    if (!childId) return Boolean(child.checked_out_confirmed_at);
    const override = overridesMap().get(childId);
    if (
      override &&
      Date.now() - override.timestamp <= CONFIRM_OVERRIDE_TTL_MS
    ) {
      return override.confirmed;
    }
    return Boolean(child.checked_out_confirmed_at);
  }

  const visibleChildren = createMemo(() =>
    filterVisibleChildren(children(), {
      searchQuery: searchText(),
      hideConfirmed: hideConfirmed(),
      selection: selection()
    })
  );

  const displayChildren = createMemo(() =>
    listError() ? [] : visibleChildren().slice(0, 100)
  );

  // The badge only needs a count; the row list is materialised when the sheet
  // opens. Counting avoids filtering and sorting rows on every 1s tick.
  const overdueCount = createMemo(() =>
    pollFailed() ? 0 : countOverdueChildren(children(), isConfirmed, nowMs())
  );
  const liveOverdue = createMemo(() =>
    pollFailed()
      ? []
      : getOverdueChildren(children(), isConfirmed, nowMs())
  );

  // Sheet rows derive from the ids snapshotted on open, mapped over the
  // current children. Children are retained across a failed poll, so an
  // open sheet keeps its rows while the badge already reads zero.
  const sheetRows = createMemo(() => {
    const ids = snapshotIds();
    if (ids.length === 0) return [];
    const byId = new Map(children().map((child) => [getChildId(child), child]));
    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .sort(
        (a, b) =>
          (b.checked_out_at_ms ?? 0) - (a.checked_out_at_ms ?? 0) ||
          compareByCheckoutId(a, b)
      );
  });

  // The badge count tracks live overdue membership (a row confirmed while
  // the sheet is open leaves the count at once), while the sheet rows
  // themselves stay snapshotted until close. A failed poll keeps the last
  // rows, so the count falls back to the retained rows.
  const sheetCount = createMemo(() => {
    if (pollFailed()) return sheetRows().length;
    const snapshot = snapshotIds();
    if (snapshot.length === 0) return 0;
    // Count live overdue children among the snapshotted ids without
    // materialising and sorting liveOverdue while the sheet is closed.
    const ids = new Set(snapshot);
    const now = nowMs();
    const cutoff = OVERDUE_MINUTES * 60 * 1000;
    let count = 0;
    for (const child of children()) {
      if (!ids.has(getChildId(child))) continue;
      if (!child.checked_out_at_ms) continue;
      if (isConfirmed(child)) continue;
      if (now - child.checked_out_at_ms >= cutoff) count += 1;
    }
    return count;
  });

  const selectAllLabel = createMemo(() =>
    getSelectAllLabel(selection(), groups(), groupsLoaded())
  );

  const emptyMessage = createMemo(() =>
    searchText().trim()
      ? 'No matching children'
      : hideConfirmed()
        ? 'No unconfirmed children'
        : 'No children called yet'
  );

  function clearFlashStyles() {
    if (flashTimeout) {
      clearTimeout(flashTimeout);
      flashTimeout = null;
    }
    setFlashIds((previous) => (previous.size === 0 ? previous : new Set()));
  }

  function computeNewChildIds(nextChildren) {
    const currentIds = new Set(nextChildren.map(getChildId).filter(Boolean));
    const newlyAppeared = new Set();
    if (knownChildIds.size > 0) {
      currentIds.forEach((id) => {
        if (!knownChildIds.has(id)) newlyAppeared.add(id);
      });
    }
    knownChildIds = currentIds;
    return newlyAppeared;
  }

  // An invalid limit is replaced for the poll and the page offers to fix the
  // URL once. Declining still polls with the safe value, so a hand-edited link
  // cannot 400 every three seconds.
  function limitForPoll() {
    const params = new URLSearchParams(window.location.search);
    const resolved = resolveLimit(params.get('limit'));
    if (resolved.suggested && !limitPrompted) {
      limitPrompted = true;
      const original = params.get('limit');
      if (
        window.confirm(
          `This link asks for limit=${original}, which isn't valid. Use ${resolved.suggested} instead?`
        )
      ) {
        params.set('limit', resolved.suggested);
        const query = params.toString();
        history.replaceState(
          null,
          '',
          `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
        );
      }
    }
    return resolved.limit || String(defaultLimit());
  }

  async function fetchChildren({ abortInFlight = false } = {}) {
    if (previewBlocked) return;

    if (activeFetch) {
      if (!abortInFlight) return;
      activeFetch.abort();
    }
    const controller = new AbortController();
    activeFetch = controller;
    // Without a deadline a stalled request keeps activeFetch set and every
    // later poll exits early, freezing the board indefinitely.
    const timeout = setTimeout(() => controller.abort(), 15000);

    const urlParams = new URLSearchParams(window.location.search);
    const outParams = new URLSearchParams();
    outParams.append('limit', limitForPoll());
    const checkedOutAfter = safeCheckedOutAfter(
      urlParams.get('checked_out_after')
    );
    if (checkedOutAfter) {
      outParams.append('checked_out_after', checkedOutAfter);
    }

    const fetchSignature = window.location.search;
    const filterChanged = fetchSignature !== lastFetchParams;

    try {
      const result = await fetchCheckoutsJson(
        `${API_URL}/v1/checkins/checkouts/?${outParams.toString()}`,
        { signal: controller.signal, etag: checkoutsEtag }
      );
      if (result.etag) checkoutsEtag = result.etag;

      if (result.notModified) {
        // The validator is held in memory, so a 304 means the rows on screen
        // are still correct. Re-apply client-side filters when the URL changed;
        // the clock refreshes relative timestamps.
        setPollFailed(false);
        if (filterChanged) {
          knownChildIds = new Set(
            children().map(getChildId).filter(Boolean)
          );
          clearFlashStyles();
          lastFetchParams = fetchSignature;
        }
        return;
      }

      const sorted = prepareChildren(result.data);
      setChildren((previous) => reconcileChildren(previous, sorted));
      setListError(false);
      setLoading(false);
      setPollFailed(false);

      const serverConfirmedById = new Map();
      sorted.forEach((child) => {
        const childId = getChildId(child);
        if (childId) {
          serverConfirmedById.set(
            childId,
            Boolean(child.checked_out_confirmed_at)
          );
        }
      });
      setOverridesMap((previous) => {
        let changed = false;
        const next = new Map(previous);
        next.forEach((override, childId) => {
          const serverConfirmed = serverConfirmedById.get(childId);
          if (
            typeof serverConfirmed === 'boolean' &&
            serverConfirmed === override.confirmed
          ) {
            next.delete(childId);
            changed = true;
          }
        });
        return changed ? next : previous;
      });

      if (filterChanged) {
        knownChildIds = new Set(sorted.map(getChildId).filter(Boolean));
        clearFlashStyles();
        lastFetchParams = fetchSignature;
      } else {
        const newIds = computeNewChildIds(sorted);
        if (newIds.size > 0) {
          setFlashIds(newIds);
          if (flashTimeout) clearTimeout(flashTimeout);
          flashTimeout = setTimeout(
            clearFlashStyles,
            FLASH_RESET_DELAY_MS
          );
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      if (error instanceof SessionExpiredError) {
        sessionExpiredRedirect();
        return;
      }
      console.error('Error fetching children data:', error);
      // The rows stay on screen for an open sheet, so the old validator no
      // longer matches anything authoritative. Fetch a full body next poll.
      checkoutsEtag = null;
      setListError(true);
      setLoading(false);
      setPollFailed(true);
      knownChildIds = new Set();
      setFlashIds(new Set());
    } finally {
      clearTimeout(timeout);
      if (activeFetch === controller) activeFetch = null;
    }
  }

  function replaceSelection(ids, includeUnassigned, { empty = false } = {}) {
    const newSearch = buildLocationGroupSearch(window.location.search, {
      ids,
      includeUnassigned,
      empty
    });
    const newUrl = newSearch
      ? `?${newSearch}`
      : window.location.pathname;
    history.replaceState(null, '', newUrl);
    setSelection(getSelectedFromURL(window.location.search, groups()));
    fetchChildren({ abortInFlight: true });
  }

  function toggleGroup(value) {
    // The URL encodes "no filter" as no params, which renders as every box
    // checked. Toggling must start from that effective all-selected set,
    // not from the empty id set the no-filter selection carries.
    const current = selection();
    let ids;
    let includeUnassigned;
    if (current.isEmpty) {
      ids = new Set();
      includeUnassigned = false;
    } else if (!hasSelectionFilter(current)) {
      ids = new Set(
        groups()
          .map((group) => Number(group.id))
          .filter((id) => Number.isFinite(id) && id > 0)
      );
      includeUnassigned = true;
    } else {
      ids = new Set(current.ids);
      includeUnassigned = current.includeUnassigned;
    }
    if (value === 'unassigned') {
      includeUnassigned = !includeUnassigned;
    } else {
      const id = Number(value);
      if (!Number.isFinite(id) || id <= 0) return;
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
    }
    if (ids.size === 0 && !includeUnassigned) {
      replaceSelection([], false, { empty: true });
      return;
    }
    replaceSelection([...ids], includeUnassigned);
  }

  function toggleSearch() {
    if (
      searchExpanded() &&
      controlsEl?.contains(document.activeElement)
    ) {
      // Move focus out before the collapsed panel becomes inert.
      searchToggleBtnEl?.focus({ preventScroll: true });
    }
    setSearchExpanded((value) => !value);
  }

  function handleSelectAll() {
    // Inert until the groups have loaded, matching the label helper: a
    // failed groups request must not let Select all empty the board.
    if (!groupsLoaded()) return;
    if (selectAllLabel() === 'Deselect all') {
      replaceSelection([], false, { empty: true });
      return;
    }
    replaceSelection([], false);
  }

  function handleConfirm(child, confirmed) {
    const childId = getChildId(child);
    const flightKey = childId || getChildSignature(child);
    if (inFlight.has(flightKey)) return false;

    let endpoint = '';
    if (child.source === 'manual') {
      if (!child.public_id) {
        console.error('Missing public_id for manual confirmation');
        return false;
      }
      endpoint = `${API_URL}/v1/checkins/manual-checkins/${encodeURIComponent(child.public_id)}/checked_out_confirmed`;
    } else {
      if (child.source && child.source !== 'planning_center') {
        console.warn(`Skipping confirmation for source: ${child.source}`);
        return false;
      }
      if (!child.planning_center_id) {
        console.error('Missing planning_center_id for confirmation');
        return false;
      }
      endpoint = `${API_URL}/v1/checkins/${encodeURIComponent(child.planning_center_id)}/checked_out_confirmed`;
    }

    const optimisticOverrides = new Map(overridesMap());
    optimisticOverrides.set(childId, { confirmed, timestamp: Date.now() });
    setOverridesMap(optimisticOverrides);

    inFlight.add(flightKey);
    (async () => {
      try {
        const response = await fetch(endpoint, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed })
        });
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
      } catch (error) {
        console.error('Error confirming checkout:', error);
        const revertedOverrides = new Map(overridesMap());
        revertedOverrides.delete(childId);
        setOverridesMap(revertedOverrides);
      } finally {
        inFlight.delete(flightKey);
      }
    })();

    return true;
  }

  function isVisibleFocusable(element) {
    return Boolean(
      element &&
        element.isConnected &&
        typeof element.focus === 'function' &&
        !element.closest('[inert]') &&
        element.getClientRects().length > 0
    );
  }

  function getSheetFocusableElements(sheet) {
    if (!sheet) return [];
    return Array.from(
      sheet.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(isVisibleFocusable);
  }

  function openOverdueSheet(event) {
    // Safari/iOS leave activeElement on <body> after a pointer tap; the clicked
    // badge is the reliable element to restore focus to.
    openerEl = event?.currentTarget || document.activeElement;
    const ids = liveOverdue().map(getChildId).filter(Boolean);
    // Solid 2 batches writes automatically until the next flush.
    setSnapshotIds(ids);
    setOverdueOpen(true);
  }

  function closeOverdueSheet() {
    setOverdueOpen(false);
  }

  function syncSheetToViewport({ lift = true } = {}) {
    const sheet = sheetEl;
    if (!sheet) return;

    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;
    const viewportHeight =
      (viewport && viewport.height) || window.innerHeight || 0;
    if (viewportHeight <= 0) return;

    sheet.style.maxHeight = `${Math.floor(viewportHeight * 0.8)}px`;
    if (!lift) return;

    const overlap =
      document.documentElement.clientHeight -
      (viewport ? viewport.offsetTop : 0) -
      viewportHeight;
    sheet.style.bottom = overlap > 0 ? `${Math.floor(overlap)}px` : '';
  }

  function lockBodyScroll() {
    if (!document.body) return;
    const scrollY = window.scrollY || 0;
    document.body.dataset.checkoutsScrollY = String(scrollY);
    const style = document.body.style;
    style.position = 'fixed';
    style.top = `-${scrollY}px`;
    style.left = '0';
    style.right = '0';
    style.width = '100%';
    style.overflow = 'hidden';
  }

  function unlockBodyScroll() {
    if (!document.body) return;
    const rawScrollY = document.body.dataset.checkoutsScrollY;
    delete document.body.dataset.checkoutsScrollY;
    const style = document.body.style;
    style.position = '';
    style.top = '';
    style.left = '';
    style.right = '';
    style.width = '';
    style.overflow = '';
    if (rawScrollY != null && typeof window.scrollTo === 'function') {
      try {
        window.scrollTo(0, Number(rawScrollY) || 0);
      } catch {
        // Some embedders and jsdom do not implement scrollTo.
      }
    }
  }

  // Expired overrides prune on the clock tick. The compute phase reads the
  // tick and the overrides together; the apply phase only writes when
  // something actually expired.
  createEffect(
    () => {
      nowMs();
      return overridesMap();
    },
    (current) => {
      if (current.size === 0) return;
      const now = Date.now();
      let changed = false;
      const next = new Map(current);
      next.forEach((override, childId) => {
        if (now - override.timestamp > CONFIRM_OVERRIDE_TTL_MS) {
          next.delete(childId);
          changed = true;
        }
      });
      if (changed) setOverridesMap(next);
    }
  );

  // Startup runs in the component body. Body code executes at creation, so
  // the first fetch never waits on settle scheduling (the conformance suite
  // pauses the page clock before navigation). onCleanup owns teardown.
  fetchChildren();
  const pollInterval = setInterval(() => fetchChildren(), 3000);
  onCleanup(() => {
    clearInterval(pollInterval);
    if (activeFetch) activeFetch.abort();
    if (flashTimeout) clearTimeout(flashTimeout);
  });

  let groupsCancelled = false;
  onCleanup(() => {
    groupsCancelled = true;
  });
  fetch(`${API_URL}/v1/location_groups`, { credentials: 'same-origin' })
    .then((response) => {
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      return response.json();
    })
    .then((data) => {
      if (groupsCancelled) return;
      let nextGroups = [];
      if (Array.isArray(data)) nextGroups = data;
      else if (Array.isArray(data.location_groups)) {
        nextGroups = data.location_groups;
      } else if (Array.isArray(data.checkins)) nextGroups = [];
      setGroups(nextGroups);
      setGroupsLoaded(true);
      setSelection(getSelectedFromURL(window.location.search, nextGroups));
    })
    .catch((error) => {
      console.error('Error fetching location groups:', error);
    });

  if (typeof window.initKebabMenu === 'function') {
    window.initKebabMenu();
  } else if (
    window.NWKidsKebabMenu &&
    typeof window.NWKidsKebabMenu.initKebabMenu === 'function'
  ) {
    window.NWKidsKebabMenu.initKebabMenu();
  }

  const onResize = () => {
    requestAnimationFrame(() => {
      const list = listEl;
      if (list) {
        const maxScrollTop = Math.max(
          0,
          list.scrollHeight - list.clientHeight
        );
        if (list.scrollTop > maxScrollTop) list.scrollTop = maxScrollTop;
      }
      if (overdueOpen()) syncSheetToViewport();
      if (searchExpanded() && controlsEl) {
        controlsEl.style.height = `${controlsEl.scrollHeight}px`;
      }
    });
  };

  window.addEventListener('resize', onResize);
  const viewport = window.visualViewport;
  if (viewport) viewport.addEventListener('resize', onResize);
  onCleanup(() => {
    window.removeEventListener('resize', onResize);
    if (viewport) viewport.removeEventListener('resize', onResize);
  });

  // Sheet open state drives inert, body scroll lock, and focus restoration.
  // That is a DOM side effect subscribed to one signal, so it is an effect.
  createEffect(
    () => overdueOpen(),
    (open) => {
      const sheet = sheetEl;
      if (!sheet) return;
      const background = [
        boardEl,
        document.querySelector('header'),
        badgeEl
      ].filter(Boolean);

      if (open) {
        hasOpenedSheet = true;
        sheet.removeAttribute('inert');
        background.forEach((element) => element.setAttribute('inert', ''));
        syncSheetToViewport();
        lockBodyScroll();
        sheet.focus({ preventScroll: true });
        return;
      }

      sheet.setAttribute('inert', '');
      background.forEach((element) => element.removeAttribute('inert'));
      sheet.style.bottom = '';
      unlockBodyScroll();
      // This effect also runs on mount with the sheet closed; do not steal focus
      // to the search toggle before the user has ever opened the sheet.
      if (!hasOpenedSheet) return;
      const opener = openerEl;
      openerEl = null;
      const fallback = searchToggleBtnEl;
      const target = isVisibleFocusable(opener)
        ? opener
        : isVisibleFocusable(fallback)
          ? fallback
          : null;
      if (target) target.focus({ preventScroll: true });
    }
  );

  createEffect(
    () => overdueOpen(),
    (open) => {
      if (!open) return;
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          closeOverdueSheet();
          return;
        }
        if (event.key !== 'Tab') return;

        const sheet = sheetEl;
        if (!sheet) return;
        const focusable = getSheetFocusableElements(sheet);
        if (focusable.length === 0) {
          event.preventDefault();
          return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        const outsideSheet = !sheet.contains(active);
        if (event.shiftKey) {
          if (active === first || active === sheet || outsideSheet) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || active === sheet || outsideSheet) {
          event.preventDefault();
          first.focus();
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }
  );

  // Clamp the board scroll after filter or data changes. The compute phase
  // subscribes to exactly the memos and signals that move the list; the
  // apply phase does the DOM write.
  createEffect(
    () => {
      displayChildren();
      searchText();
      hideConfirmed();
      selection();
      return listError();
    },
    (error) => {
      const list = listEl;
      if (!list) return;
      if (error) {
        list.scrollTop = 0;
        return;
      }
      if (list.scrollTop <= 0) return;
      const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
      if (list.scrollTop > maxScrollTop) list.scrollTop = maxScrollTop;
    }
  );

  createEffect(
    () => overdueCount(),
    (count, previous) => {
      if (previous === undefined || count <= previous || !badgeEl) return;
      if (previous > 0 || badgeEl.classList.contains('overdue-badge-jiggle')) {
        badgeEl.classList.remove('overdue-badge-jiggle');
        void badgeEl.offsetWidth;
      }
      badgeEl.classList.add('overdue-badge-jiggle');
    }
  );

  // The back/forward cache restores the pre-navigation DOM, including child
  // names and security codes, and response headers cannot reach it. Wipe every
  // render surface before the browser snapshots the page and again on restore.
  function resetBoardState() {
    setChildren([]);
    knownChildIds = new Set();
    lastFetchParams = null;
    clearFlashStyles();
    checkoutsEtag = null;
    setOverridesMap(new Map());
    setSnapshotIds([]);
    setPollFailed(false);
    if (overdueOpen()) closeOverdueSheet();
  }

  const onPagehide = (event) => {
    if (event.persisted) resetBoardState();
  };
  const onPageshow = (event) => {
    if (!event.persisted) return;
    // Idempotent after pagehide, and the fallback for a browser that restores
    // without firing pagehide with persisted.
    resetBoardState();
    if (activeFetch) activeFetch.abort();
    activeFetch = null;
    fetchChildren();
  };
  window.addEventListener('pagehide', onPagehide);
  window.addEventListener('pageshow', onPageshow);
  onCleanup(() => {
    window.removeEventListener('pagehide', onPagehide);
    window.removeEventListener('pageshow', onPageshow);
  });


  window.__checkoutsInitialized = true;

  // The dev preview helper is a classic script served only in dev. It
  // dispatches the demo rows instead of using a production window handle.
  const onPreview = (event) => {
    previewBlocked = true;
    if (activeFetch) activeFetch.abort();
    const prepared = prepareChildren(event.detail);
    knownChildIds = new Set(prepared.map(getChildId).filter(Boolean));
    setChildren((previous) => reconcileChildren(previous, prepared));
    setListError(false);
    setLoading(false);
    setPollFailed(false);
    setFlashIds(new Set());
  };
  window.addEventListener('checkouts-preview', onPreview);

  onCleanup(() => {
    window.removeEventListener('checkouts-preview', onPreview);
    if (activeFetch) activeFetch.abort();
    unlockBodyScroll();
  });

  return (
    <ClockContext value={nowMs}>
      {props.timeHost ? (
        <Portal mount={props.timeHost}>
          <HeaderTime />
        </Portal>
      ) : null}
      {props.searchHost ? (
        <Portal mount={props.searchHost}>
            <button
              ref={(el) => {
                searchToggleBtnEl = el;
              }}
              id="search-toggle-button"
              type="button"
              aria-expanded={searchExpanded() ? 'true' : 'false'}
              aria-controls="search-controls"
              aria-label="Toggle search"
              class="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
              onClick={toggleSearch}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="2"
                stroke="currentColor"
                class={[
                  'h-5 w-5 transition-transform duration-300',
                  { 'rotate-180': searchExpanded() }
                ]}
                data-search-toggle-icon
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={searchTogglePathOne}
                />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={searchTogglePathTwo}
                />
              </svg>
            </button>
        </Portal>
      ) : null}

      <div
        ref={(el) => {
          boardEl = el;
        }}
        class="relative z-10 min-h-screen flex flex-col box-border lg:h-screen lg:pt-28 pb-20"
      >
        <div class="relative z-10 flex flex-col items-center gap-2 px-4 md:flex-row md:justify-center md:gap-3">
          <SearchPanel
            expanded={searchExpanded()}
            searchText={searchText()}
            onSearchInput={setSearchText}
            hideConfirmed={hideConfirmed()}
            onHideConfirmedChange={setHideConfirmed}
            groups={groups()}
            groupsLoaded={groupsLoaded()}
            selection={selection()}
            selectAllLabel={selectAllLabel()}
            onSelectAll={handleSelectAll}
            onToggleGroup={toggleGroup}
            setControlsRef={(el) => {
              controlsEl = el;
            }}
          />
        </div>

        <div
          id="children-list"
          ref={(el) => {
            listEl = el;
          }}
          style="overflow-anchor: none"
          class="grid grid-cols-1 gap-3 px-4 py-4 md:grid-cols-2 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:content-start lg:grid-cols-3"
        >
          {/* The keyed list stays mounted across polls so focused rows keep
              their DOM node. Loading, error, and empty messages are siblings
              rendered instead of wrapping the list in a Show branch. */}
          <Show when={listError()}>
            <div class="text-center text-red-500 py-8" role="alert">
              Error loading data. Please try again.
            </div>
          </Show>
          <Show when={loading() && !listError()}>
            <div class="text-center text-gray-500 py-8">
              Loading children data...
            </div>
          </Show>
          <Show
            when={
              !loading() && !listError() && displayChildren().length === 0
            }
          >
            <div class="text-center py-12 text-3xl text-slate-500">
              {emptyMessage()}
            </div>
          </Show>
          <For each={displayChildren()} keyed={stableRowKey}>
            {(child) => (
              <ChildRow
                child={child()}
                confirmed={isConfirmed(child())}
                flash={flashIds().has(getChildId(child()))}
                onConfirm={handleConfirm}
              />
            )}
          </For>
        </div>
      </div>

      <button
        id="overdue-badge"
        ref={(el) => {
          badgeEl = el;
        }}
        type="button"
        class={[badgeBaseClass, { hidden: overdueCount() === 0 }]}
        aria-label={
          overdueCount() > 0
            ? `${overdueCount()} overdue checkouts, tap to view`
            : 'No overdue checkouts'
        }
        onClick={openOverdueSheet}
      >
        {overdueCount() > 0
          ? `${overdueCount()} overdue. Tap to view`
          : 'overdue'}
      </button>

      <OverdueSheet
        open={overdueOpen()}
        rows={sheetRows()}
        count={sheetCount()}
        onClose={closeOverdueSheet}
        setSheetRef={(el) => {
          sheetEl = el;
        }}
        confirmedFor={isConfirmed}
        groups={groups()}
        onConfirm={handleConfirm}
      />
    </ClockContext>
  );
}
