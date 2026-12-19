<script>
    import { minutesAgoLabel, timePillClass, timePillClasses } from '../lib/time.js';

    let { child, childId, nowMs, confirmed, variant = 'main' } = $props();

    const label = $derived(minutesAgoLabel(child.checked_out_at_ms ?? 0, nowMs));
    const pillClass = $derived(
        timePillClass(child.checked_out_at_ms ?? 0, confirmed, nowMs)
    );
</script>

<span class={timePillClasses(variant, pillClass)} data-child-id={childId}>{label}</span>
