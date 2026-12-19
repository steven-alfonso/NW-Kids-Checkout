import { OVERDUE_MINUTES, getCheckedOutTimestamp } from './time.js';
import { compareByCheckoutId, getChildId } from './identity.js';

// API response normalization and core data transformations.
export function normalizeCheckoutsResponse(data) {
  if (Array.isArray(data)) return data;

  const normalizeList = (value) => {
    if (Array.isArray(value)) return value;
    if (Array.isArray(value?.checkins)) return value.checkins;
    return [];
  };

  return [
    ...normalizeList(data?.checkins),
    ...normalizeList(data?.manual_checkins)
  ];
}

export function addCheckedOutTimestamps(children) {
  return children.map((child) => ({
    ...child,
    checked_out_at_ms: getCheckedOutTimestamp(child.checked_out_at)
  }));
}

export function sortChildren(children) {
  return children
    .filter((child) => child.checked_out_at_ms)
    .sort(
      (a, b) =>
        (b.checked_out_at_ms - a.checked_out_at_ms) || compareByCheckoutId(a, b)
    );
}

export function prepareChildren(data) {
  return sortChildren(addCheckedOutTimestamps(normalizeCheckoutsResponse(data)));
}

export function isChildOverdue(child, isConfirmed, nowMs) {
  if (!child.checked_out_at_ms) return false;
  if (isConfirmed(child)) return false;
  return nowMs - child.checked_out_at_ms >= OVERDUE_MINUTES * 60 * 1000;
}

// children is already ordered newest-first, so filtering preserves the order.
export function getOverdueChildren(children, isConfirmed, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  return children.filter((child) => isChildOverdue(child, isConfirmed, now));
}

// Keyed membership without materialising the row array on every clock tick.
export function getOverdueChildrenKey(children, isConfirmed, nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  let key = '';
  let first = true;
  for (const child of children) {
    if (!isChildOverdue(child, isConfirmed, now)) continue;
    if (!first) key += '|';
    key += getChildId(child);
    first = false;
  }
  return key;
}