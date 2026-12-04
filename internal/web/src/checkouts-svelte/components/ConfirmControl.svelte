<script>
    import { getChildId } from '../lib/identity.js';

    let { child, confirmed, variant = 'main', onRequestConfirm } = $props();

    const childId = $derived(getChildId(child));
    const name = $derived(
        `${child.first_name || ''} ${child.last_name || ''}`.trim()
    );
    const iconClass = $derived(
        variant === 'overdue' ? 'h-9 w-9 block' : 'h-10 w-10 block'
    );

    function handleChange(event) {
        const input = event.currentTarget;
        if (!onRequestConfirm(child, input.checked)) {
            // The parent rejected the change (missing id/source); put the
            // controlled checkbox back without keeping a second state copy.
            input.checked = confirmed;
        }
    }
</script>

<label
    class="relative flex items-center cursor-pointer leading-none"
    data-confirmed-label
    data-confirmed-state={confirmed ? 'confirmed' : 'unconfirmed'}
>
    <input
        type="checkbox"
        class="sr-only child-confirmed-checkbox"
        aria-label={`Mark ${name} as confirmed`}
        data-child-id={childId}
        data-planning-center-id={child.planning_center_id || ''}
        data-public-id={child.public_id || ''}
        data-source={child.source || ''}
        checked={confirmed}
        onchange={handleChange}
    />
    <img
        src="/static/img/confirmed-checkbox.svg"
        alt=""
        class={iconClass}
        data-confirmed-icon
    />
</label>
