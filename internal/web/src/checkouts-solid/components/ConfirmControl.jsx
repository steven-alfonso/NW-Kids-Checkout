import { getChildId } from '../lib/identity.js';
import { CONFIRMED_ICON_SRC, childLabelName } from './rowShared.js';

export function ConfirmControl(props) {
  function onChange(event) {
    const input = event.currentTarget;
    // Rejected changes (for example a second click during an in-flight
    // PATCH) revert to the prop value; the parent never writes to the
    // input node. Accepted changes update `confirmed` through the override.
    if (props.onConfirm(props.child, input.checked) === false) {
      input.checked = props.confirmed;
    }
  }

  return (
    <label
      class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none"
      data-confirmed-label
      data-confirmed-state={props.confirmed ? 'confirmed' : 'unconfirmed'}
    >
      <input
        type="checkbox"
        class="sr-only child-confirmed-checkbox"
        aria-label={`Mark ${childLabelName(props.child)} as confirmed`}
        data-child-id={getChildId(props.child)}
        data-planning-center-id={props.child.planning_center_id || ''}
        data-public-id={props.child.public_id || ''}
        data-source={props.child.source || ''}
        checked={props.confirmed}
        onChange={onChange}
      />
      <img
        src={CONFIRMED_ICON_SRC}
        alt=""
        class={props.size === 'sm' ? 'h-9 w-9 block' : 'h-10 w-10 block'}
        data-confirmed-icon
      />
    </label>
  );
}
