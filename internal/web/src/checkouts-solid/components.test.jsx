import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { describe, expect, it } from 'vitest';
import { ClockContext } from './clock.js';
import { ChildRow } from './components/ChildRow.jsx';
import { TimeLabel } from './components/time.jsx';
import { TIME_PILL_BASE_CLASS } from './lib/time.js';

const NOW = Date.parse('2026-01-15T12:00:00.000Z');
const child = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  security_code: '1234',
  source: 'planning_center',
  planning_center_id: 'pc-1',
  location_group_id: 1,
  checked_out_at: new Date(NOW - 6 * 60_000).toISOString(),
  checked_out_at_ms: NOW - 6 * 60_000,
  checked_out_confirmed_at: null
};

function mount(element) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const dispose = render(() => element, host);
  flush();
  return { host, dispose };
}

describe('TimeLabel', () => {
  it('renders minutes ago and the overdue pill class from the clock context', () => {
    const { host, dispose } = mount(
      <ClockContext value={() => NOW}>
        <TimeLabel
          baseClass={TIME_PILL_BASE_CLASS}
          childId="pc:pc-1"
          checkedOutAtMs={child.checked_out_at_ms}
          confirmed={false}
        />
      </ClockContext>
    );
    const pill = host.querySelector('.child-time');
    expect(pill.textContent).toBe('6 min ago');
    expect(pill.className).toContain('bg-yellow-500');
    expect(pill.dataset.childId).toBe('pc:pc-1');
    dispose();
  });
});

describe('ChildRow', () => {
  it('reports confirm toggles and reflects the confirmed prop', () => {
    const calls = [];
    function Harness() {
      const [confirmed, setConfirmed] = createSignal(false);
      return (
        <ClockContext value={() => NOW}>
          <ChildRow
            child={child}
            confirmed={confirmed()}
            flash={false}
            onConfirm={(row, value) => {
              calls.push([row, value]);
              setConfirmed(value);
              flush();
              return true;
            }}
          />
        </ClockContext>
      );
    }
    const { host, dispose } = mount(<Harness />);
    expect(host.textContent).toContain('Ada Lovelace');
    expect(host.textContent).toContain('1234');

    const label = host.querySelector('[data-confirmed-label]');
    expect(label.dataset.confirmedState).toBe('unconfirmed');

    const input = host.querySelector('.child-confirmed-checkbox');
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    flush();

    expect(calls).toEqual([[child, true]]);
    expect(label.dataset.confirmedState).toBe('confirmed');
    dispose();
  });
});
