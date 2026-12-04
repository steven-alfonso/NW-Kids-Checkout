import { memo } from '../memo.js';
import { getChildId } from '../lib/identity.js';
import { getOverdueGroupLabel } from '../lib/groups.js';
import { TIME_PILL_OVERDUE_BASE_CLASS } from '../lib/time.js';
import { ConfirmControl } from './ConfirmControl.jsx';
import {
  MANUAL_STAR_ICON_SRC,
  childCode,
  childLabelName,
  locationGroupStyle
} from './rowShared.js';
import { TimeLabel } from './time.jsx';

function OverdueRowBase({ child, confirmed, groups, onConfirm }) {
  const checkedOutAtMs = child.checked_out_at_ms;
  const name = childLabelName(child);
  const barColor = locationGroupStyle(child).backgroundColor;
  const groupLabel = getOverdueGroupLabel(child, groups);

  return (
    <div class="bg-white rounded-lg shadow flex overflow-hidden">
      <div
        style={{ backgroundColor: barColor, width: '6px', flexShrink: 0 }}
        aria-hidden="true"
      ></div>
      <div class="flex-1 py-2 px-3 flex flex-col gap-1">
        <div class="flex items-center gap-2">
          <span
            class="inline-block h-2.5 w-2.5 rounded-sm border border-black/10 shrink-0"
            style={{ backgroundColor: barColor }}
          ></span>
          <span class="text-xs font-medium text-slate-600">{groupLabel}</span>
          <TimeLabel
            baseClass={TIME_PILL_OVERDUE_BASE_CLASS}
            childId={getChildId(child)}
            checkedOutAtMs={checkedOutAtMs}
            confirmed={confirmed}
          />
        </div>
        <div class="font-bold text-gray-800 text-lg leading-tight">
          {name}
          {child.source === 'manual' && (
            <img
              src={MANUAL_STAR_ICON_SRC}
              alt="Manual checkin"
              class="inline-block h-5 w-5 ml-2 relative -top-0.5"
            />
          )}
        </div>
        <div class="flex justify-between items-center">
          <div class="text-black text-base">{childCode(child)}</div>
          <ConfirmControl
            child={child}
            confirmed={confirmed}
            size="sm"
            onConfirm={onConfirm}
          />
        </div>
      </div>
    </div>
  );
}

function overdueRowPropsEqual(prev, next) {
  return (
    prev.child === next.child &&
    prev.confirmed === next.confirmed &&
    prev.groups === next.groups &&
    prev.onConfirm === next.onConfirm
  );
}

export const OverdueRow = memo(OverdueRowBase, overdueRowPropsEqual);
