import { Component } from 'preact';
import { getChildId } from '../lib/identity.js';
import { TIME_PILL_BASE_CLASS } from '../lib/time.js';
import {
  CONFIRMED_ICON_SRC,
  MANUAL_STAR_ICON_SRC,
  childCode,
  childLabelName,
  locationGroupStyle
} from './rowShared.js';
import { TimeLabel } from './time.jsx';

export class ChildRow extends Component {
  shouldComponentUpdate(nextProps) {
    return (
      this.props.child !== nextProps.child ||
      this.props.confirmed !== nextProps.confirmed ||
      this.props.flash !== nextProps.flash ||
      this.props.onConfirm !== nextProps.onConfirm
    );
  }

  render() {
    const { child, confirmed, flash, onConfirm } = this.props;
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
              <label
                class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none"
                data-confirmed-label
                data-confirmed-state={confirmed ? 'confirmed' : 'unconfirmed'}
              >
                <input
                  type="checkbox"
                  class="sr-only child-confirmed-checkbox"
                  aria-label={`Mark ${name} as confirmed`}
                  data-child-id={getChildId(child)}
                  data-planning-center-id={child.planning_center_id || ''}
                  data-public-id={child.public_id || ''}
                  data-source={child.source || ''}
                  checked={confirmed}
                  onChange={(event) => {
                    const input = event.currentTarget;
                    if (onConfirm(child, input.checked) === false) {
                      input.checked = confirmed;
                    }
                  }}
                />
                <img
                  src={CONFIRMED_ICON_SRC}
                  alt=""
                  class="h-10 w-10 block"
                  data-confirmed-icon
                />
              </label>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
