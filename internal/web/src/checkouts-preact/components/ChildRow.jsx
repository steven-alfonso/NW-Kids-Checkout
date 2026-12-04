import { memo } from '../memo.js';
import { getChildId } from '../lib/identity.js';
import { TIME_PILL_BASE_CLASS } from '../lib/time.js';
import { ConfirmControl } from './ConfirmControl.jsx';
import {
  MANUAL_STAR_ICON_SRC,
  childCode,
  childLabelName,
  locationGroupStyle
} from './rowShared.js';
import { TimeLabel } from './time.jsx';

function ChildRowBase({ child, confirmed, flash, onConfirm }) {
  const name = childLabelName(child);

  return (
    <div
      class={`bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex${flash ? ' child-card-flash' : ''}`}
    >
      <div
        class="rounded-l-lg"
        style={{ ...locationGroupStyle(child), width: '6px', flexShrink: 0 }}
        aria-hidden="true"
      ></div>
      <div class="flex-1 py-2.5 px-4 flex flex-col justify-center">
        <div class="font-bold text-gray-800 text-2xl mb-0">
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
          <div class="text-black text-xl">{childCode(child)}</div>
          <div class="flex items-center gap-3">
            <TimeLabel
              baseClass={TIME_PILL_BASE_CLASS}
              childId={getChildId(child)}
              checkedOutAtMs={child.checked_out_at_ms}
              confirmed={confirmed}
            />
            <ConfirmControl
              child={child}
              confirmed={confirmed}
              onConfirm={onConfirm}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function childRowPropsEqual(prev, next) {
  return (
    prev.child === next.child &&
    prev.confirmed === next.confirmed &&
    prev.flash === next.flash &&
    prev.onConfirm === next.onConfirm
  );
}

export const ChildRow = memo(ChildRowBase, childRowPropsEqual);
