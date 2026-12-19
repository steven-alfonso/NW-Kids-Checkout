<script>
    import { getLocationGroupColor } from '../lib/groups.js';
    import { getChildId } from '../lib/identity.js';
    import { minutesAgoLabel, timePillClass, timePillClasses } from '../lib/time.js';

    let { child, nowMs, confirmed, flash = false, onRequestConfirm } = $props();

    const name = $derived(
        `${child.first_name || ''} ${child.last_name || ''}`.trim()
    );
    const childId = $derived(getChildId(child));
    const checkedOutAtMs = $derived(child.checked_out_at_ms ?? 0);

    function handleChange(event) {
        const input = event.currentTarget;
        if (!onRequestConfirm(child, input.checked)) {
            input.checked = confirmed;
        }
    }
</script>

<div
    class="bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex"
    class:child-card-flash={flash}
>
    <div
        class="rounded-l-lg"
        style={`background-color:${getLocationGroupColor(child.location_group_id)}; width:6px; flex-shrink:0`}
        aria-hidden="true"
    ></div>
    <div class="flex-1 py-2.5 px-4 flex flex-col justify-center">
        <div class="font-bold text-gray-800 text-2xl mb-0">
            {name}{#if child.source === 'manual'}<img
                    src="/static/img/star.svg"
                    alt="Manual checkin"
                    class="inline-block h-5 w-5 ml-2 relative -top-0.5"
                />{/if}
        </div>
        <div class="flex justify-between items-center">
            <div class="text-black text-xl">
                {child.source === 'manual' ? '---' : child.security_code || '----'}
            </div>
            <div class="flex items-center gap-3">
                <span
                    class={timePillClasses('main', timePillClass(checkedOutAtMs, confirmed, nowMs))}
                    data-child-id={childId}
                >{minutesAgoLabel(checkedOutAtMs, nowMs)}</span>
                <label
                    class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none"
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
                        class="h-10 w-10 block"
                        data-confirmed-icon
                    />
                </label>
            </div>
        </div>
    </div>
</div>
