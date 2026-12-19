import { describe, expect, it } from 'vitest';
import {
  getChildId,
  getChildSignature,
  reconcileChildren
} from '../identity.js';
import {
  countOverdueChildren,
  getOverdueChildren,
  isChildOverdue,
  prepareChildren
} from '../api.js';
import {
  buildLocationGroupSearch,
  filterVisibleChildren,
  getSelectAllLabel,
  getSelectedFromURL,
  isGroupSelected
} from '../selection.js';
import {
  formatHeaderTime,
  getMinutesAgoFromTimestamp,
  getTimePillClassFromMinutes
} from '../time.js';
import { getLocationGroupColor, getOverdueGroupLabel } from '../groups.js';
import { stableRowKey } from '../../components/rowShared.js';

const child = (overrides = {}) => ({
  first_name: 'Ada',
  last_name: 'Lovelace',
  security_code: '1234',
  source: 'planning_center',
  planning_center_id: 'pc-1',
  location_group_id: 1,
  checked_out_at: '2026-01-01T00:00:00Z',
  checked_out_confirmed_at: null,
  ...overrides
});

describe('identity', () => {
  it('keys manual rows by public_id and planning center rows by their id', () => {
    expect(getChildId(child({ source: 'manual', public_id: 'm1' }))).toBe(
      'manual:m1'
    );
    expect(getChildId(child())).toBe('pc:pc-1');
    expect(
      getChildId(
        child({ source: undefined, planning_center_id: null, public_id: 'p9' })
      )
    ).toBe('public:p9');
    expect(getChildId(child({ planning_center_id: null }))).toBe('');
    expect(stableRowKey(child())).toBe('pc:pc-1');
    expect(stableRowKey(child({ planning_center_id: null }))).toBe(
      getChildSignature(child({ planning_center_id: null }))
    );
  });

  it('reuses unchanged row objects across polls', () => {
    const previous = [child(), child({ planning_center_id: 'pc-2' })];
    const identical = [child(), child({ planning_center_id: 'pc-2' })];
    expect(reconcileChildren(previous, identical)).toBe(previous);

    const renamed = [child({ first_name: 'Grace' }), identical[1]];
    const merged = reconcileChildren(previous, renamed);
    expect(merged[0]).toBe(renamed[0]);
    expect(merged[1]).toBe(previous[1]);
  });
});

describe('api', () => {
  it('prepares sorted rows and drops rows without a timestamp', () => {
    const prepared = prepareChildren({
      checkins: [
        child({ planning_center_id: 'old', checked_out_at: '2026-01-01T00:00:00Z' }),
        child({ planning_center_id: 'new', checked_out_at: '2026-01-01T00:10:00Z' }),
        child({ planning_center_id: 'none', checked_out_at: null })
      ],
      manual_checkins: [
        child({
          source: 'manual',
          public_id: 'm1',
          planning_center_id: null,
          checked_out_at: '2026-01-01T00:05:00Z'
        })
      ]
    });
    expect(prepared.map((row) => getChildId(row))).toEqual([
      'pc:new',
      'manual:m1',
      'pc:old'
    ]);
  });

  it('returns only unconfirmed rows at or past the five minute cutoff', () => {
    const now = Date.parse('2026-01-01T00:10:00Z');
    const rows = prepareChildren([
      child({ planning_center_id: 'overdue', checked_out_at: '2026-01-01T00:04:00Z' }),
      child({
        planning_center_id: 'confirmed',
        checked_out_at: '2026-01-01T00:00:00Z',
        checked_out_confirmed_at: '2026-01-01T00:01:00Z'
      }),
      child({ planning_center_id: 'fresh', checked_out_at: '2026-01-01T00:09:00Z' })
    ]);
    const isConfirmed = (row) => Boolean(row.checked_out_confirmed_at);
    expect(
      getOverdueChildren(rows, isConfirmed, now).map(getChildId)
    ).toEqual(['pc:overdue']);
  });

  it('counts the same overdue rows that the drawer lists', () => {
    const now = Date.parse('2026-01-01T00:10:00Z');
    const rows = prepareChildren([
      child({ planning_center_id: 'overdue', checked_out_at: '2026-01-01T00:05:00Z' }),
      child({ planning_center_id: 'almost', checked_out_at: '2026-01-01T00:05:01Z' }),
      child({
        planning_center_id: 'confirmed',
        checked_out_at: '2026-01-01T00:00:00Z',
        checked_out_confirmed_at: '2026-01-01T00:01:00Z'
      }),
      child({ planning_center_id: 'missing', checked_out_at: null })
    ]);
    const isConfirmed = (row) => Boolean(row.checked_out_confirmed_at);
    expect(getOverdueChildren(rows, isConfirmed, now).map(getChildId)).toEqual([
      'pc:overdue'
    ]);
    expect(countOverdueChildren(rows, isConfirmed, now)).toBe(1);
    expect(countOverdueChildren([], isConfirmed, now)).toBe(0);
    expect(isChildOverdue({ checked_out_at_ms: now - 5 * 60_000 }, () => false, now)).toBe(true);
    expect(isChildOverdue({ checked_out_at_ms: now - 5 * 60_000 + 1 }, () => false, now)).toBe(false);
    expect(isChildOverdue({ checked_out_at_ms: now - 6 * 60_000 }, () => true, now)).toBe(false);
  });
});

describe('selection', () => {
  it('parses ids, unassigned, and the empty sentinel from the URL', () => {
    const selected = getSelectedFromURL(
      '?location_group_id=1,2&include_unassigned=1',
      []
    );
    expect([...selected.ids]).toEqual([1, 2]);
    expect(selected.includeUnassigned).toBe(true);
    expect(selected.isEmpty).toBe(false);

    expect(getSelectedFromURL('?location_group_id=', []).isEmpty).toBe(true);
    expect(getSelectedFromURL('', []).isEmpty).toBe(false);
  });

  it('resolves group names to ids once groups are known', () => {
    const selected = getSelectedFromURL('?location_group_name=Room+A', [
      { id: 7, name: 'Room A' },
      { id: 8, name: 'Room B' }
    ]);
    expect([...selected.ids]).toEqual([7]);
  });

  it('builds the empty sentinel and plain id params', () => {
    expect(buildLocationGroupSearch('?limit=5', { empty: true })).toBe(
      'limit=5&location_group_id='
    );
    expect(
      buildLocationGroupSearch('?location_group_name=Room+A', {
        ids: [3],
        includeUnassigned: true
      })
    ).toBe('location_group_id=3&include_unassigned=1');
  });

  it('labels select-all from selection state', () => {
    const groups = [{ id: 1 }, { id: 2 }];
    const all = getSelectedFromURL('', groups);
    expect(getSelectAllLabel(all, groups, true)).toBe('Deselect all');
    expect(getSelectAllLabel(all, groups, false)).toBe('Select all');
    const empty = getSelectedFromURL('?location_group_id=', groups);
    expect(getSelectAllLabel(empty, groups, true)).toBe('Select all');
    expect(isGroupSelected(empty, '1')).toBe(false);
    expect(isGroupSelected(all, '2')).toBe(true);
  });

  it('filters by search text and hide-confirmed', () => {
    const rows = [
      child(),
      child({ first_name: 'Grace', planning_center_id: 'pc-2' }),
      child({
        planning_center_id: 'pc-3',
        checked_out_confirmed_at: '2026-01-01T00:01:00Z'
      })
    ];
    const none = getSelectedFromURL('', []);
    expect(
      filterVisibleChildren(rows, {
        searchQuery: 'grace',
        hideConfirmed: false,
        selection: none
      })
    ).toHaveLength(1);
    expect(
      filterVisibleChildren(rows, {
        searchQuery: '',
        hideConfirmed: true,
        selection: none
      })
    ).toHaveLength(2);
  });
});

describe('time', () => {
  it('floors minutes ago and picks pill colors at the thresholds', () => {
    const at = Date.parse('2026-01-01T00:00:00Z');
    expect(getMinutesAgoFromTimestamp(at, at + 3 * 60_000 + 59_000)).toBe(3);
    expect(getTimePillClassFromMinutes(at, false, 3)).toBe('bg-green-500');
    expect(getTimePillClassFromMinutes(at, false, 4)).toBe('bg-yellow-500');
    expect(getTimePillClassFromMinutes(at, false, 8)).toBe('bg-red-500');
    expect(getTimePillClassFromMinutes(at, true, 9)).toBe('bg-gray-400');
    expect(getTimePillClassFromMinutes(0, false, 0)).toBe('bg-green-500');
  });

  it('formats the header clock as zero-padded 24-hour HH:MM', () => {
    expect(formatHeaderTime(new Date(2026, 0, 1, 0, 5).getTime())).toBe('00:05');
    expect(formatHeaderTime(new Date(2026, 0, 1, 23, 59).getTime())).toBe('23:59');
  });
});

describe('groups', () => {
  it('colors groups from the muted palette and labels overdue rows', () => {
    expect(getLocationGroupColor(null)).toBe('#9CA3AF');
    expect(getLocationGroupColor(1)).toBe('#332288');
    expect(getLocationGroupColor(2)).toBe('#117733');
    const groups = [{ id: 2, name: 'Room B' }];
    expect(getOverdueGroupLabel(child({ location_group_id: 2 }), groups)).toBe(
      'Room B'
    );
    expect(getOverdueGroupLabel(child({ location_group_id: null }), groups)).toBe(
      'Unassigned'
    );
    expect(getOverdueGroupLabel(child({ location_group_id: 9 }), groups)).toBe(
      'Group 9'
    );
  });
});
