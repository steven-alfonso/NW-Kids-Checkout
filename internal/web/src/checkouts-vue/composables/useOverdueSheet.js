import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch
} from 'vue';
import {
  OVERDUE_MINUTES,
  compareByCheckoutId,
  getChildId
} from '../../shared/lib/checkouts.js';

const OVERDUE_CUTOFF_MS = OVERDUE_MINUTES * 60 * 1000;

const SHEET_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

const SHEET_FOCUS_FALLBACKS = [
  '#search-toggle-button',
  '#children-list input[type="checkbox"]:not([disabled])'
];

function isVisibleFocusTarget(element) {
  if (!element || element === document.body) return false;
  if (!element.isConnected || typeof element.focus !== 'function') {
    return false;
  }
  if (element.closest('[inert]')) return false;

  // Walk the ancestor chain: an ancestor's display:none hides the target even
  // when the target's own computed display is not "none".
  for (
    let node = element;
    node && node.nodeType === 1;
    node = node.parentElement
  ) {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

function setPageHeaderInert(inert) {
  const header = document.querySelector('header');
  if (!header) return;
  if (inert) {
    header.setAttribute('inert', '');
  } else {
    header.removeAttribute('inert');
  }
}

const badgeElement = () => document.getElementById('overdue-badge');
const sheetElement = () => document.getElementById('overdue-sheet');

// Overdue membership, the badge, and the frozen-snapshot sheet. Everything
// DOM-related for the modal lives here: scroll lock, viewport sync, focus
// trap, header inert, and focus restoration.
export function useOverdueSheet({
  children,
  nowMs,
  isConfirmed,
  pollFailed
}) {
  const sheetOpen = ref(false);
  const sheetRows = shallowRef([]);
  const sheetCount = ref(0);
  const badgeCount = ref(0);
  const badgeJiggling = ref(false);

  let sheetReturnFocus = null;
  let jiggleTimer = null;
  let lastOverdueCount = 0;
  let bodyScrollLock = null;

  const childById = computed(() => {
    const map = new Map();
    children.value.forEach((child) => {
      const id = getChildId(child);
      if (id) map.set(id, child);
    });
    return map;
  });

  function isOverdue(child, now) {
    if (!child.checked_out_at_ms) return false;
    if (isConfirmed(child)) return false;
    return now - child.checked_out_at_ms >= OVERDUE_CUTOFF_MS;
  }

  const overdueChildren = computed(() => {
    const now = nowMs.value;
    return children.value
      .filter((child) => isOverdue(child, now))
      .sort(
        (a, b) =>
          b.checked_out_at_ms - a.checked_out_at_ms ||
          compareByCheckoutId(a, b)
      );
  });

  // The badge only needs a count. Counting avoids materialising and sorting the
  // rows once a second just to read their length.
  const overdueCount = computed(() => {
    const now = nowMs.value;
    let count = 0;
    for (const child of children.value) {
      if (isOverdue(child, now)) count += 1;
    }
    return count;
  });

  const badgeHidden = computed(() => badgeCount.value === 0);
  const badgeText = computed(() =>
    badgeCount.value > 0
      ? `${badgeCount.value} overdue. Tap to view`
      : 'overdue'
  );
  const badgeAriaLabel = computed(() =>
    badgeCount.value > 0
      ? `${badgeCount.value} overdue checkouts, tap to view`
      : 'No overdue checkouts'
  );
  const sheetCountLabel = computed(() =>
    sheetCount.value > 0 ? `${sheetCount.value} overdue` : 'No overdue'
  );

  function lockBodyScroll() {
    if (bodyScrollLock || !document.body) return;
    bodyScrollLock = { scrollY: window.scrollY || 0 };
    const style = document.body.style;
    style.position = 'fixed';
    style.top = `-${bodyScrollLock.scrollY}px`;
    style.left = '0';
    style.right = '0';
    style.width = '100%';
    style.overflow = 'hidden';
  }

  function unlockBodyScroll() {
    if (!bodyScrollLock || !document.body) return;
    const scrollY = bodyScrollLock.scrollY;
    bodyScrollLock = null;
    const style = document.body.style;
    style.position = '';
    style.top = '';
    style.left = '';
    style.right = '';
    style.width = '';
    style.overflow = '';
    if (typeof window.scrollTo === 'function') {
      try {
        window.scrollTo(0, scrollY);
      } catch {
        // jsdom and some embedders do not implement scrollTo.
      }
    }
  }

  function syncSheetViewport({ lift = true } = {}) {
    const sheet = sheetElement();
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

  function openSheet(event) {
    if (sheetOpen.value) return;
    // Safari/iOS do not move focus to a button on a pointer tap, so
    // activeElement can still be <body>; prefer the control that was clicked.
    sheetReturnFocus = event?.currentTarget || document.activeElement;
    sheetRows.value = overdueChildren.value.slice();
    sheetCount.value = overdueCount.value;
    sheetOpen.value = true;
    lockBodyScroll();
  }

  function closeSheet() {
    if (!sheetOpen.value) return;
    sheetOpen.value = false;
    // Keep sheetRows through the slide-out; clearing them here emptied the
    // drawer mid-animation. The next open replaces them with a fresh snapshot.
    unlockBodyScroll();
  }

  function restoreSheetFocus() {
    const returnFocus = sheetReturnFocus;
    sheetReturnFocus = null;

    if (isVisibleFocusTarget(returnFocus)) {
      returnFocus.focus({ preventScroll: true });
      return;
    }

    // Confirming the last overdue row hides the badge that opened the sheet;
    // focus() on a display:none element is a no-op that drops focus to body.
    for (const selector of SHEET_FOCUS_FALLBACKS) {
      const fallback = document.querySelector(selector);
      if (isVisibleFocusTarget(fallback)) {
        fallback.focus({ preventScroll: true });
        return;
      }
    }
  }

  function refresh() {
    if (!sheetOpen.value || pollFailed.value) return;

    const live = overdueChildren.value;
    const liveIds = new Set(live.map(getChildId));
    const byId = childById.value;
    const next = [];

    sheetRows.value.forEach((row) => {
      const id = getChildId(row);
      if (!id) {
        // A manual check-in without a public_id has no stable id. Keep the row
        // while the payload still has children; a successful empty poll drops
        // it with everything else.
        if (children.value.length > 0) next.push(row);
        return;
      }
      if (!liveIds.has(id) && !byId.has(id)) return;
      const latest = byId.get(id);
      if (latest) next.push(latest);
    });

    next.sort(
      (a, b) =>
        (b.checked_out_at_ms ?? 0) - (a.checked_out_at_ms ?? 0) ||
        compareByCheckoutId(a, b)
    );

    sheetRows.value = next;
    sheetCount.value = live.length;
  }

  function updateCounts() {
    if (pollFailed.value) return;
    badgeCount.value = overdueCount.value;
    // The sheet list is frozen while open, but its header still counts the
    // live total so a child crossing five minutes updates without a poll.
    if (sheetOpen.value) sheetCount.value = overdueCount.value;
  }

  function handlePollFailure() {
    badgeCount.value = 0;
    badgeJiggling.value = false;
  }

  function reset() {
    if (sheetOpen.value) closeSheet();
    sheetRows.value = [];
    sheetCount.value = 0;
    badgeCount.value = 0;
    badgeJiggling.value = false;
  }

  function trapSheetFocus(event) {
    const sheet = sheetElement();
    if (!sheet) return;

    const focusables = Array.from(
      sheet.querySelectorAll(SHEET_FOCUSABLE_SELECTOR)
    );
    if (focusables.length === 0) {
      event.preventDefault();
      sheet.focus({ preventScroll: true });
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const inside = sheet.contains(active);

    if (event.shiftKey) {
      if (!inside || active === sheet || active === first) {
        event.preventDefault();
        last.focus();
      }
    } else if (!inside || active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function onKeydown(event) {
    if (!sheetOpen.value) return;
    if (event.key === 'Escape') {
      closeSheet();
    } else if (event.key === 'Tab') {
      trapSheetFocus(event);
    }
  }

  function onResize() {
    requestAnimationFrame(() => {
      if (sheetOpen.value) syncSheetViewport();
    });
  }

  watch(badgeCount, (count) => {
    if (count > lastOverdueCount && count > 0) {
      badgeJiggling.value = false;
      nextTick(() => {
        void badgeElement()?.offsetWidth;
        badgeJiggling.value = true;
        if (jiggleTimer) clearTimeout(jiggleTimer);
        jiggleTimer = setTimeout(() => {
          badgeJiggling.value = false;
        }, 1000);
      });
    } else if (count === 0) {
      badgeJiggling.value = false;
    }
    lastOverdueCount = count;
  });

  watch(
    sheetOpen,
    (open) => {
      const sheet = sheetElement();
      if (!sheet) return;

      if (open) {
        setPageHeaderInert(true);
        syncSheetViewport();
        sheet.focus({ preventScroll: true });
      } else {
        sheet.style.bottom = '';
        setPageHeaderInert(false);
        restoreSheetFocus();
      }
    },
    { flush: 'post' }
  );

  onMounted(() => {
    syncSheetViewport({ lift: false });
    window.addEventListener('resize', onResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onResize);
    }
  });

  onBeforeUnmount(() => {
    if (jiggleTimer) clearTimeout(jiggleTimer);
    window.removeEventListener('resize', onResize);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', onResize);
    }
    setPageHeaderInert(false);
    unlockBodyScroll();
  });

  return {
    sheetOpen,
    sheetRows,
    sheetCount,
    sheetCountLabel,
    badgeCount,
    badgeJiggling,
    badgeHidden,
    badgeText,
    badgeAriaLabel,
    openSheet,
    closeSheet,
    refresh,
    updateCounts,
    handlePollFailure,
    reset,
    onKeydown,
    syncSheetViewport
  };
}
