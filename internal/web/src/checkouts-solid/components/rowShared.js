import { getLocationGroupColor } from '../lib/groups.js';
import { getChildId, getChildSignature } from '../lib/identity.js';

// Key for <For keyed>: stable child id, falling back to the display
// signature so id-less rows still keep DOM identity across polls.
export function stableRowKey(child) {
  return getChildId(child) || getChildSignature(child);
}

export const CONFIRMED_ICON_SRC = '/static/img/confirmed-checkbox.svg';
export const MANUAL_STAR_ICON_SRC = '/static/img/star.svg';

export function childLabelName(child) {
  return `${child.first_name || ''} ${child.last_name || ''}`.trim();
}

export function childCode(child) {
  return child.source === 'manual' ? '---' : child.security_code || '----';
}

export function locationGroupStyle(child) {
  return { backgroundColor: getLocationGroupColor(child.location_group_id) };
}
