import { getChildId } from '../lib/identity.js';
import { CONFIRMED_ICON_SRC, childLabelName } from './rowShared.js';

export function ConfirmControl({ child, confirmed, size = 'md', onConfirm }) {
  function onChange(event) {
    const input = event.currentTarget;
    // Rejected changes revert to the prop; the parent never writes to the
    // input node. Accepted changes update `confirmed` through the override.
    if (onConfirm(child, input.checked) === false) {
      input.checked = confirmed;
    }
  }

  return (
    <label
      class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none"
      data-confirmed-label
      data-confirmed-state={confirmed ? 'confirmed' : 'unconfirmed'}
    >
      <input
        type="checkbox"
        class="sr-only child-confirmed-checkbox"
        aria-label={`Mark ${childLabelName(child)} as confirmed`}
        data-child-id={getChildId(child)}
        data-planning-center-id={child.planning_center_id || ''}
        data-public-id={child.public_id || ''}
        data-source={child.source || ''}
        checked={confirmed}
        onChange={onChange}
      />
      <img
        src={CONFIRMED_ICON_SRC}
        alt=""
        class={size === 'sm' ? 'h-9 w-9 block' : 'h-10 w-10 block'}
        data-confirmed-icon
      />
    </label>
  );
}
