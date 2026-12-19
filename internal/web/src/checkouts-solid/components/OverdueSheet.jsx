import { For } from 'solid-js';
import { OverdueRow } from './OverdueRow.jsx';
import { stableRowKey } from './rowShared.js';

const sheetBaseClass =
  'fixed inset-x-0 bottom-0 z-40 bg-slate-50 rounded-t-2xl shadow-2xl border-t border-slate-200 flex flex-col';

export function OverdueSheet(props) {
  return (
    <>
      <div
        id="overdue-sheet-backdrop"
        class={[
          'fixed inset-0 bg-black/40 z-40 cursor-pointer touch-manipulation',
          { hidden: !props.open }
        ]}
        aria-hidden="true"
        onClick={() => props.onClose()}
      ></div>
      <div
        id="overdue-sheet"
        ref={(el) => props.setSheetRef?.(el)}
        class={[sheetBaseClass, { 'translate-y-full': !props.open }]}
        aria-hidden={props.open ? 'false' : 'true'}
        aria-modal="true"
        role="dialog"
        aria-label="Overdue checkouts"
        tabIndex={-1}
      >
        <div class="flex items-center justify-between gap-2 px-4 pt-3 pb-2 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="h-2 w-2 rounded-full bg-red-500 shrink-0"></span>
            <h2
              id="overdue-sheet-title"
              class="text-sm font-bold text-slate-800 truncate"
            >
              Overdue &gt;5 min
            </h2>
            <span
              id="overdue-sheet-count"
              class="text-xs font-semibold bg-red-100 text-red-700 px-2 py-0.5 rounded-full shrink-0"
            >
              {props.count > 0 ? `${props.count} overdue` : 'No overdue'}
            </span>
          </div>
          <button
            id="overdue-sheet-close"
            type="button"
            aria-label="Close overdue list"
            class="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 hover:text-slate-700 cursor-pointer touch-manipulation"
            onClick={() => props.onClose()}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              class="h-5 w-5"
            >
              <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 0 0-1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
            </svg>
          </button>
        </div>
        <div class="px-2 pb-2">
          <div class="h-1 w-10 mx-auto rounded-full bg-slate-300"></div>
        </div>
        <div
          id="overdue-sheet-list"
          class="flex-1 overflow-y-auto px-4 pb-4 space-y-3"
        >
          <For
            each={props.rows}
            keyed={stableRowKey}
            fallback={
              <div class="text-center py-6 text-sm text-slate-500">
                No overdue checkouts
              </div>
            }
          >
            {(child) => (
              <OverdueRow
                child={child()}
                confirmed={props.confirmedFor(child())}
                groups={props.groups}
                onConfirm={props.onConfirm}
              />
            )}
          </For>
        </div>
      </div>
    </>
  );
}
