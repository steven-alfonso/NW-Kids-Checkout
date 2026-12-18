import { createEffect, For, Show } from 'solid-js';
import { getLocationGroupColor } from '../lib/groups.js';
import { isGroupSelected } from '../lib/selection.js';

export function SearchPanel(props) {
  let controlsEl;
  let searchInputEl;

  // The panel height animation is a DOM side effect subscribed to the
  // expanded prop, so it lives in an effect with the element it measures.
  // Focus moves into the input on open; collapsing with focus inside is
  // handled by the toggle handler in App, before this panel goes inert.
  createEffect(
    () => props.expanded,
    (expanded, previous) => {
      if (!controlsEl) return;
      if (previous === undefined && !expanded) {
        controlsEl.setAttribute('inert', '');
        return;
      }
      if (expanded) {
        controlsEl.removeAttribute('inert');
        controlsEl.style.height = '0px';
        void controlsEl.offsetHeight;
        controlsEl.style.height = `${controlsEl.scrollHeight}px`;
        searchInputEl?.focus();
      } else {
        controlsEl.setAttribute('inert', '');
        controlsEl.style.height = `${controlsEl.scrollHeight}px`;
        void controlsEl.offsetHeight;
        controlsEl.style.height = '0px';
      }
    }
  );

  // Location groups arrive after the panel may already be open. Their rows
  // add height to the clipped panel, so re-measure instead of leaving the
  // last groups cut off.
  createEffect(
    () => {
      if (!props.expanded) return false;
      void props.groups;
      void props.groupsLoaded;
      return true;
    },
    (shouldMeasure) => {
      if (shouldMeasure && controlsEl) {
        controlsEl.style.height = `${controlsEl.scrollHeight}px`;
      }
    }
  );

  return (
    <div
      id="search-controls"
      ref={(el) => {
        controlsEl = el;
        props.setControlsRef?.(el);
      }}
      class={[
        'w-full max-w-md md:flex-1 md:max-w-2xl',
        { 'is-expanded': props.expanded }
      ]}
      aria-hidden={props.expanded ? 'false' : 'true'}
    >
      <div class="overflow-hidden search-controls-panel pb-2 md:pt-4">
        <div class="flex flex-col items-center gap-2 md:flex-row md:items-center md:gap-3">
          <input
            id="search-input"
            ref={(el) => {
              searchInputEl = el;
            }}
            type="search"
            autocomplete="off"
            aria-label="Search by name or code"
            placeholder="Search by name or code"
            value={props.searchText}
            onInput={(event) => props.onSearchInput(event.currentTarget.value)}
            class="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-base shadow-sm focus:border-slate-500 focus:outline-none md:flex-1 md:min-w-0"
          />
          <label class="inline-flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-slate-700">
            Hide confirmed
            <span class="relative inline-flex h-5 w-9 shrink-0 items-center">
              <input
                id="hide-confirmed-toggle"
                type="checkbox"
                role="switch"
                aria-label="Hide confirmed children"
                class="peer absolute h-0 w-0 opacity-0"
                checked={props.hideConfirmed}
                onChange={(event) =>
                  props.onHideConfirmedChange(event.currentTarget.checked)
                }
              />
              <span class="pointer-events-none absolute inset-0 rounded-full bg-slate-200 transition-colors duration-200 peer-checked:bg-emerald-500"></span>
              <span class="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-200 peer-checked:translate-x-4"></span>
            </span>
          </label>
        </div>
        <div
          id="location-group-filter"
          class="mt-3 border-t border-slate-200 pt-3"
        >
          <div class="flex items-center justify-between mb-2">
            <span class="text-sm font-medium text-slate-700">
              Location groups
            </span>
            <button
              id="location-group-select-all"
              type="button"
              class="cursor-pointer text-xs font-semibold text-blue-600 hover:text-blue-700"
              onClick={() => props.onSelectAll()}
            >
              {props.selectAllLabel}
            </button>
          </div>
          <div id="location-group-checkboxes" class="flex flex-wrap gap-2">
            <Show when={props.groupsLoaded}>
              <For each={props.groups} keyed={(group) => group.id}>
                {(group) => (
                  <label class="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      data-lg-id={String(group().id)}
                      class="h-4 w-4 rounded border-slate-300 cursor-pointer"
                      checked={isGroupSelected(
                        props.selection,
                        String(group().id)
                      )}
                      onChange={() => props.onToggleGroup(String(group().id))}
                    />{' '}
                    <span
                      style={{ backgroundColor: getLocationGroupColor(group().id) }}
                      class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"
                    ></span>{' '}
                    {group().name || ''}
                  </label>
                )}
              </For>
              <label class="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  data-lg-id="unassigned"
                  class="h-4 w-4 rounded border-slate-300 cursor-pointer"
                  checked={isGroupSelected(props.selection, 'unassigned')}
                  onChange={() => props.onToggleGroup('unassigned')}
                />{' '}
                <span
                  style={{ backgroundColor: getLocationGroupColor(null) }}
                  class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"
                ></span>{' '}
                Unassigned
              </label>
            </Show>
          </div>
        </div>
      </div>
    </div>
  );
}
