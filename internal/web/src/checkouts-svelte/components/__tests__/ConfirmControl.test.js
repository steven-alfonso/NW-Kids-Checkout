import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ConfirmControl from '../ConfirmControl.svelte';

const child = {
    first_name: 'Ada',
    last_name: 'Lovelace',
    public_id: 'abc',
    planning_center_id: '',
    source: 'manual'
};

function render(props) {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(ConfirmControl, {
        target,
        props: {
            child,
            confirmed: false,
            variant: 'main',
            onRequestConfirm: () => true,
            ...props
        }
    });
    flushSync();
    return { app, target };
}

function change(input, checked) {
    input.checked = checked;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('ConfirmControl', () => {
    it('renders the domain identity and a controlled checkbox', () => {
        const { app, target } = render({});
        const input = target.querySelector('input[type="checkbox"]');

        expect(input.dataset.childId).toBe('manual:abc');
        expect(input.dataset.source).toBe('manual');
        expect(input.getAttribute('aria-label')).toBe(
            'Mark Ada Lovelace as confirmed'
        );
        expect(input.checked).toBe(false);

        unmount(app);
    });

    it('reverts the native toggle when the parent rejects the change', () => {
        const onRequestConfirm = vi.fn(() => false);
        const { app, target } = render({ onRequestConfirm });
        const input = target.querySelector('input[type="checkbox"]');

        change(input, true);

        expect(onRequestConfirm).toHaveBeenCalledWith(child, true);
        expect(input.checked).toBe(false);

        unmount(app);
    });
});
