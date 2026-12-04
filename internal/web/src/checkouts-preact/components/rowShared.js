import { getLocationGroupColor } from '../lib/groups.js';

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
