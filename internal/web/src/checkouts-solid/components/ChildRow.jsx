import { Show } from 'solid-js';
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

export function ChildRow(props) {
  return (
    <div
      class={[
        'bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex',
        { 'child-card-flash': props.flash }
      ]}
    >
      <div
        class="rounded-l-lg"
        style={{
          ...locationGroupStyle(props.child),
          width: '6px',
          flexShrink: 0
        }}
        aria-hidden="true"
      ></div>
      <div class="flex-1 py-2.5 px-4 flex flex-col justify-center">
        <div class="font-bold text-gray-800 text-2xl mb-0">
          {childLabelName(props.child)}
          <Show when={props.child.source === 'manual'}>
            <img
              src={MANUAL_STAR_ICON_SRC}
              alt="Manual checkin"
              class="inline-block h-5 w-5 ml-2 relative -top-0.5"
            />
          </Show>
        </div>
        <div class="flex justify-between items-center">
          <div class="text-black text-xl">{childCode(props.child)}</div>
          <div class="flex items-center gap-3">
            <TimeLabel
              baseClass={TIME_PILL_BASE_CLASS}
              childId={getChildId(props.child)}
              checkedOutAtMs={props.child.checked_out_at_ms}
              confirmed={props.confirmed}
            />
            <ConfirmControl
              child={props.child}
              confirmed={props.confirmed}
              onConfirm={props.onConfirm}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
