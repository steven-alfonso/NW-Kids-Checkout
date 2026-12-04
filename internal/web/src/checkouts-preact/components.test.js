import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import { render } from 'preact';
import { ConfirmControl } from './components/ConfirmControl.jsx';

const child = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  public_id: 'abc',
  planning_center_id: '',
  source: 'manual'
};

function mountConfirm(overrides = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  render(
    h(ConfirmControl, {
      child,
      confirmed: false,
      onConfirm: () => true,
      ...overrides
    }),
    target
  );
  return target.querySelector('input[type="checkbox"]');
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ConfirmControl', () => {
  it('renders the domain identity and controlled checkbox', () => {
    const input = mountConfirm();

    expect(input.dataset.childId).toBe('manual:abc');
    expect(input.dataset.source).toBe('manual');
    expect(input.getAttribute('aria-label')).toBe(
      'Mark Ada Lovelace as confirmed'
    );
    expect(input.checked).toBe(false);
  });

  it('reverts the native toggle when the parent rejects the change', () => {
    const onConfirm = vi.fn(() => false);
    const input = mountConfirm({ onConfirm });

    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));

    expect(onConfirm).toHaveBeenCalledWith(child, true);
    expect(input.checked).toBe(false);
  });
});
