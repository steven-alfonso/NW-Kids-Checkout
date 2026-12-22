// API URL
const API_URL = '';
const DEBUG = new URLSearchParams(window.location.search).has('debug');

if (typeof globalThis.fetchJsonWithETag !== 'function') {
    throw new Error('checkouts requires api.js');
}

// Store current data
let childrenData = [];
let childrenFetchController = null;
let childTimeElementsById = new Map();
let lastListSignature = null;
let searchQuery = '';
let hideConfirmed = false;
let knownChildIds = new Set();
let lastFetchParams = null;
let checkoutsEtag = null;
let locationGroups = [];
let flashChildIds = new Set();
let flashTimeoutId = null;
const CONFIRM_OVERRIDE_TTL_MS = 15000;
const FLASH_RESET_DELAY_MS = 4000;
const OVERDUE_MINUTES = 5;
let lastOverdueCount = 0;
let isOverdueSheetOpen = false;
const overdueRetainedIds = new Set();
const confirmationOverrides = new Map();
// True only while the most recent completed poll errored. An empty childrenData
// is NOT evidence of failure: the production entry links pin
// checked_out_after=-31m, so a successful poll legitimately reports nothing
// once every checkout has aged out of the window. The open drawer must be able
// to tell those two cases apart, or it freezes on rows that are already gone.
let lastPollFailed = false;
let limitPrompted = false;
// Element focused before the overdue sheet opened, so close can restore it.
let overdueSheetReturnFocus = null;
const dom = {
    childrenList: null,
    currentTime: null,
    overdueBadge: null,
    overdueSheet: null,
    overdueSheetList: null,
    overdueSheetBackdrop: null
};

const API_CALL_BLOCKS = {
    fetchChildrenData: false
};

const CONFIRMED_ICON_SRC = '/static/img/confirmed-checkbox.svg';
const MANUAL_STAR_ICON_SRC = '/static/img/star.svg';

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[character]));
}

function getManualCheckinStarMarkup(source) {
    if (source !== 'manual') return '';
    return ` <img src="${MANUAL_STAR_ICON_SRC}" alt="Manual checkin" class="inline-block h-5 w-5 ml-2 relative -top-0.5">`;
}

function getChildId(child) {
    if (!child) return '';
    if (child.source === 'manual') return child.public_id ? `manual:${child.public_id}` : '';
    if (child.source === 'planning_center') return child.planning_center_id ? `pc:${child.planning_center_id}` : '';
    if (child.planning_center_id) return `pc:${child.planning_center_id}`;
    if (child.public_id) return `public:${child.public_id}`;
    return '';
}

// Total ordering for checkouts: recency first, stable child id as
// tiebreaker. Ties are common (second-precision timestamps), and without the
// tiebreaker the order follows whatever row order the API happened to return,
// so a poll arriving after a confirm (which writes to the DB) can visibly
// swap tied rows.
function compareByCheckoutId(a, b) {
    const aId = a._id || getChildId(a);
    const bId = b._id || getChildId(b);
    if (aId === bId) return 0;
    return aId < bId ? -1 : 1;
}

function computeNewChildIds(children) {
    const currentIds = new Set(children.map(getChildId).filter(Boolean));
    const newlyAppeared = new Set();
    if (knownChildIds.size > 0) {
        currentIds.forEach((id) => {
            if (!knownChildIds.has(id)) newlyAppeared.add(id);
        });
    }
    knownChildIds = currentIds;
    return newlyAppeared;
}

function resetFlashClasses(container) {
    const flashed = container.querySelectorAll('.child-card-flash');
    if (flashed.length === 0) return;
    flashed.forEach((element) => {
        element.classList.remove('child-card-flash');
    });
    void container.offsetHeight;
}

function clearFlashStyles() {
    flashChildIds = new Set();
    if (flashTimeoutId) {
        clearTimeout(flashTimeoutId);
        flashTimeoutId = null;
    }
    const list = document.getElementById('children-list');
    if (list) {
        resetFlashClasses(list);
    }
}

function normalizeCheckoutsResponse(data) {
    if (Array.isArray(data)) return data;

    const normalizeList = (value) => {
        if (Array.isArray(value)) return value;
        if (Array.isArray(value?.checkins)) return value.checkins;
        return [];
    };

    const checkins = normalizeList(data?.checkins);
    const manualCheckins = normalizeList(data?.manual_checkins);
    return [...checkins, ...manualCheckins];
}

function updateConfirmedIcon(checkbox) {
    const icon = checkbox.closest('label')?.querySelector('[data-confirmed-icon]');
    if (!icon) return;

    const label = checkbox.closest('[data-confirmed-label]');
    if (label) {
        label.dataset.confirmedState = checkbox.checked ? 'confirmed' : 'unconfirmed';
    }
}

function isApiCallBlocked(callName) {
    return Boolean(API_CALL_BLOCKS[callName]);
}

function setConfirmationOverride(childId, confirmed) {
    if (!childId) return;
    confirmationOverrides.set(childId, {
        confirmed: Boolean(confirmed),
        timestamp: Date.now()
    });
}

function clearConfirmationOverride(childId) {
    if (!childId) return;
    confirmationOverrides.delete(childId);
}

function getConfirmationOverride(childId) {
    if (!childId) return null;
    const entry = confirmationOverrides.get(childId);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > CONFIRM_OVERRIDE_TTL_MS) {
        confirmationOverrides.delete(childId);
        return null;
    }
    return entry;
}

function getChildSignature(child) {
    if (!child) return 'empty';
    // JSON.stringify, not Array#join('|'): a '|' inside any field (a name, a
    // pickup code) would shift the field boundary and let two different children
    // hash to the same signature, which silently skips the re-render that would
    // have corrected the row. Callers that concatenate signatures must still use
    // an unambiguous separator.
    return JSON.stringify([
        child.source || '',
        child.planning_center_id || '',
        child.public_id || '',
        child.checked_out_at || '',
        child.checked_out_at_ms ?? '',
        child.first_name || '',
        child.last_name || '',
        child.security_code || '',
        child.location_group_id != null ? String(child.location_group_id) : ''
    ]);
}

function getVisibleChildren() {
    let children = childrenData;
    if (hideConfirmed) {
        children = children.filter((child) => !child.checked_out_confirmed_at);
    }
    if (searchQuery) {
        const q = searchQuery.toLowerCase();
        children = children.filter((child) => {
            const name = `${child.first_name || ''} ${child.last_name || ''}`.toLowerCase();
            const code = (child.security_code || '').toLowerCase();
            return name.includes(q) || code.includes(q);
        });
    }
    const { ids, includeUnassigned, isEmpty } = getSelectedFromURL();
    if (isEmpty) return [];
    if (ids.size > 0 || includeUnassigned) {
        children = children.filter((child) => {
            if (child.source === 'manual') return true;
            const lgId = child.location_group_id;
            if (lgId == null) return includeUnassigned;
            return ids.has(Number(lgId));
        });
    }
    return children;
}

function setSearchQuery(query) {
    searchQuery = (query || '').trim();
    updateUI();
}

function setHideConfirmed(hidden) {
    hideConfirmed = Boolean(hidden);
    const toggle = document.getElementById('hide-confirmed-toggle');
    if (toggle) {
        toggle.checked = hideConfirmed;
    }
    updateUI();
}

function isChildConfirmed(child) {
    const childId = getChildId(child);
    if (!childId) return Boolean(child.checked_out_confirmed_at);
    const override = getConfirmationOverride(childId);
    if (override) return override.confirmed;
    return Boolean(child.checked_out_confirmed_at);
}

function isChildOverdue(child, nowMs) {
    if (!child.checked_out_at_ms) return false;
    if (isChildConfirmed(child)) return false;
    return nowMs - child.checked_out_at_ms >= OVERDUE_MINUTES * 60 * 1000;
}

function countOverdueChildren(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    let count = 0;
    for (const child of childrenData) {
        if (isChildOverdue(child, now)) count += 1;
    }
    return count;
}

function getOverdueChildren(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    return childrenData.filter((child) => isChildOverdue(child, now))
        // Newest first: the child who was handed over most recently is the one
        // most likely to still be standing there, and it is also what makes the
        // drawer stable. See the snapshot note in updateOverdueUI.
        .sort((a, b) => (b.checked_out_at_ms - a.checked_out_at_ms) || compareByCheckoutId(a, b));
}

// Signature over everything renderOverdueSheet bakes into a row that is not
// derived from the wall clock, so an unchanged signature means the rebuild would
// reproduce identical markup and is pure waste. It is NOT byte-identical: the
// "N min ago" label and the pill colour are functions of Date.now(), which is
// deliberately excluded because updateTimes() rewrites both in place on every
// tick, outside this guard. getChildSignature covers the name, code, source,
// ids, checked_out_at and the raw location_group_id (which drives the bar
// colour via getLocationGroupColor, a pure function of that id); the confirmed
// flag covers the checkbox and pill; and the resolved group label is included
// because locationGroups arrives asynchronously, so a late load must re-render
// exactly once.
let lastSheetSignature = null;
// Child ids currently shown in the drawer, plus the data behind them. While the
// drawer is open these rows are never pulled out from under the reader's finger:
// if one becomes confirmed -- here or on another device -- or ages out of the
// polled window, it is kept in place and repainted instead of being removed, so
// the list cannot reflow mid-read. Cleared on close.
// Both are assigned only in renderOverdueSheet, after the signature guard, so
// they describe exactly what is on screen. That coupling is load-bearing:
// openOverdueSheet does not always re-render, because an unchanged signature
// skips it, and clearing these on close is only safe because an unchanged
// signature also implies an unchanged id set (the signature covers every field
// getChildId reads). Narrow the signature and both assumptions break.
let drawerRenderedIds = new Set();

function overdueGroupLabel(child) {
    if (child.location_group_id == null) return 'Unassigned';
    const g = locationGroups.find((lg) => Number(lg.id) === Number(child.location_group_id));
    return g ? escapeHtml(g.name) : `Group ${escapeHtml(String(child.location_group_id))}`;
}

function getOverdueSheetSignature(overdue) {
    return JSON.stringify(overdue.map((child) => [
        getChildSignature(child),
        isChildConfirmed(child) ? 1 : 0,
        overdueGroupLabel(child),
    ]));
}

function renderOverdueSheet(overdue) {
    if (!dom.overdueSheetList) return;
    const signature = getOverdueSheetSignature(overdue);
    // MUST be assigned above the signature guard, not below it.
    // openOverdueSheet always calls this, but it returns early when the row set
    // is unchanged, and closeOverdueSheet has just cleared both. Reopening with
    // no data change -- the common case, since the board polls every 3s and a
    // quiet room returns identical rows -- would then leave them empty while the
    // list still had rows on screen, and updateOverdueUI seeds retention only
    // from drawerRenderedIds. The reopened drawer would then hold nothing steady
    // for the rest of that session: the next confirmation deletes the row and
    // shifts everything below it up one.
    drawerRenderedIds = new Set(overdue.map(getChildId).filter(Boolean));
    if (signature === lastSheetSignature) return;
    lastSheetSignature = signature;
    if (overdue.length === 0) {
        dom.overdueSheetList.innerHTML = '<div class="text-center py-6 text-sm text-slate-500">No overdue checkouts</div>';
        return;
    }
    const nowMs = Date.now();
    const markup = overdue.map((child) => {
        const name = `${escapeHtml(child.first_name)} ${escapeHtml(child.last_name)}`;
        const code = child.source === 'manual' ? '---' : escapeHtml(child.security_code || '----');
        const childId = escapeHtml(getChildId(child));
        const planningCenterId = escapeHtml(child.planning_center_id || '');
        const publicId = escapeHtml(child.public_id || '');
        const source = escapeHtml(child.source || '');
        const starMarkup = getManualCheckinStarMarkup(child.source);
        const checkedOutAtMs = child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at);
        const confirmed = isChildConfirmed(child);
        const barColor = getLocationGroupColor(child.location_group_id);
        const groupLabel = overdueGroupLabel(child);
        return `
            <div class="bg-white rounded-lg shadow flex overflow-hidden">
                <div style="background-color:${barColor}; width:6px; flex-shrink:0" aria-hidden="true"></div>
                <div class="flex-1 py-2 px-3 flex flex-col gap-1">
                    <div class="flex items-center gap-2">
                        <span class="inline-block h-2.5 w-2.5 rounded-sm border border-black/10 shrink-0" style="background-color:${barColor}"></span>
                        <span class="text-xs font-medium text-slate-600">${groupLabel}</span>
                        <span class="ml-auto text-white text-xs px-2.5 py-1 rounded-md child-time ${getTimePillClass(checkedOutAtMs, confirmed, nowMs)}" data-child-id="${childId}">${calculateMinutesAgoFromTimestamp(checkedOutAtMs, nowMs)}</span>
                    </div>
                    <div class="font-bold text-gray-800 text-lg leading-tight">${name}${starMarkup}</div>
                    <div class="flex justify-between items-center">
                        <div class="text-black text-base">${code}</div>
                        <label class="relative flex items-center cursor-pointer leading-none" data-confirmed-label data-confirmed-state="${confirmed ? 'confirmed' : 'unconfirmed'}">
                            <input type="checkbox" class="sr-only child-confirmed-checkbox" aria-label="Mark ${name} as confirmed"
                                data-child-id="${childId}" data-planning-center-id="${planningCenterId}" data-public-id="${publicId}" data-source="${source}" ${confirmed ? 'checked' : ''}>
                            <img src="${CONFIRMED_ICON_SRC}" alt="" class="h-9 w-9 block" data-confirmed-icon>
                        </label>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    // Morph rather than replace, same as the main list: unchanged rows keep
    // their DOM nodes, so confirming one child in a long drawer patches a single
    // row. The rows carry no id, so morphdom aligns them positionally. That is
    // sound because the drawer is sorted oldest-first and every newly-overdue
    // child is by definition the newest, so an arrival always appends at the
    // tail. A cross-device *un*-confirm does insert mid-list, at the child's
    // chronological position -- correct, but every row from there down is
    // rewritten rather than one row patched.
    morphChildren(dom.overdueSheetList, markup);
    cacheChildTimeElements(dom.overdueSheetList);
}

function jiggleOverdueBadge() {
    if (!dom.overdueBadge) return;
    // Restarting an animation already on screen needs a reflow. Adding the
    // class to a badge that does not carry it starts the animation on its own,
    // so the read of offsetWidth would be a needless forced synchronous layout.
    if (dom.overdueBadge.classList.contains('overdue-badge-jiggle')) {
        dom.overdueBadge.classList.remove('overdue-badge-jiggle');
        void dom.overdueBadge.offsetWidth;
    }
    dom.overdueBadge.classList.add('overdue-badge-jiggle');
}

function updateOverdueUI() {
    const overdue = isOverdueSheetOpen ? getOverdueChildren() : null;
    const count = overdue ? overdue.length : countOverdueChildren();

    if (dom.overdueBadge) {
        const nextText = count > 0 ? `${count} overdue. Tap to view` : 'overdue';
        const nextAria = count > 0 ? `${count} overdue checkouts, tap to view` : 'No overdue checkouts';
        if (dom.overdueBadge.textContent !== nextText) dom.overdueBadge.textContent = nextText;
        if (count > 0) {
            if (dom.overdueBadge.classList.contains('hidden')) dom.overdueBadge.classList.remove('hidden');
            if (count > lastOverdueCount) jiggleOverdueBadge();
        } else {
            if (!dom.overdueBadge.classList.contains('hidden')) dom.overdueBadge.classList.add('hidden');
            // Drop the animation class while the badge is display:none: the
            // animation has already ended, and leaving the class on would make
            // the next 0 -> N show read offsetWidth and force a reflow again.
            if (dom.overdueBadge.classList.contains('overdue-badge-jiggle')) {
                dom.overdueBadge.classList.remove('overdue-badge-jiggle');
            }
            // Defer only the auto-close, so confirmed rows stay visible until
            // the reader dismisses the drawer.
            if (!isOverdueSheetOpen && dom.overdueSheet && !dom.overdueSheet.classList.contains('translate-y-full')) {
                closeOverdueSheet();
            }
        }
        if (dom.overdueBadge.getAttribute('aria-label') !== nextAria) {
            dom.overdueBadge.setAttribute('aria-label', nextAria);
        }
    }

    // While the drawer is open, keep confirmed rows visible until close,
    // but still allow newly-overdue children to appear.
    if (isOverdueSheetOpen) {
        // A failed poll empties childrenData. With nothing to compare against we
        // cannot know what changed, so leave the drawer exactly as it is. Pruning
        // against an empty list would empty the open drawer and then rebuild it
        // from scratch on recovery -- the exact reflow this guards against.
        // Keyed on the failure flag, NOT on childrenData being empty: an empty
        // payload is also what a *successful* poll reports once every checkout
        // has aged past checked_out_after (-31m in the production entry links),
        // and those rows really are gone and must be dropped.
        if (lastPollFailed) return;

        lastOverdueCount = count;

        if (dom.overdueSheet) {
            // The drawer is a frozen snapshot of who was overdue when it opened.
            // Three things together mean the list cannot move under the reader:
            //
            //   1. Nothing is ever inserted. A child crossing the 5-minute
            //      threshold while the drawer is open is not added; close and
            //      reopen to see them. That is what stops the top of the list
            //      being pushed down by every new arrival.
            //   2. The only rows removed are children aging out of the polled
            //      window (-31m). Those are the oldest, so newest-first keeps
            //      them at the tail, where a removal disturbs nothing above it.
            //   3. A confirmation repaints in place rather than removing.
            //
            // A row the payload no longer carries is dropped outright rather than
            // held from a cache: inventing data for it would be a second kind of
            // lie, and the drawer is not meant to be kept open long enough for
            // that to matter. The one case that can still shift the list is a
            // *confirmed* child aging out of the window, because a tombstone
            // keeps its chronological position rather than moving to the tail.
            drawerRenderedIds.forEach((id) => overdueRetainedIds.add(id));
            const snapshotIds = drawerRenderedIds;
            const frozen = overdue.filter((child) => snapshotIds.has(getChildId(child)));
            const liveIds = new Set(frozen.map(getChildId));
            const retainedChildren = [];
            overdueRetainedIds.forEach((id) => {
                if (liveIds.has(id)) {
                    // No longer needs retaining — it's live overdue again (e.g. unchecked)
                    overdueRetainedIds.delete(id);
                    return;
                }
                const child = childrenData.find((c) => getChildId(c) === id);
                if (child) {
                    retainedChildren.push(child);
                } else {
                    // Left the payload: drop it rather than keep a stale copy.
                    overdueRetainedIds.delete(id);
                }
            });
            const drawerOverdue = [...frozen, ...retainedChildren].sort(
                (a, b) => ((b.checked_out_at_ms ?? 0) - (a.checked_out_at_ms ?? 0)) || compareByCheckoutId(a, b)
            );
            renderOverdueSheet(drawerOverdue);
            const countEl = document.getElementById('overdue-sheet-count');
            // Count the live overdue children, not the rows on screen, so this
            // agrees with the badge right above it rather than counting
            // tombstones.
            if (countEl) {
                const nextCount = count > 0 ? `${count} overdue` : 'No overdue';
                if (countEl.textContent !== nextCount) countEl.textContent = nextCount;
            }
        }
        return;
    }

    lastOverdueCount = count;

    // Drawer is closed: the badge above is the only visible surface, so leave
    // the hidden list alone. openOverdueSheet re-renders a fresh snapshot, so
    // nothing here can be seen stale.
}

let bodyScrollLock = null;

function lockBodyScroll() {
    if (bodyScrollLock || !document.body) return;
    bodyScrollLock = { scrollY: window.scrollY || 0 };
    const style = document.body.style;
    style.position = 'fixed';
    style.top = `-${bodyScrollLock.scrollY}px`;
    style.left = '0';
    style.right = '0';
    style.width = '100%';
    style.overflow = 'hidden';
}

function unlockBodyScroll() {
    if (!bodyScrollLock || !document.body) return;
    const scrollY = bodyScrollLock.scrollY;
    bodyScrollLock = null;
    const style = document.body.style;
    style.position = '';
    style.top = '';
    style.left = '';
    style.right = '';
    style.width = '';
    style.overflow = '';
    if (typeof window.scrollTo === 'function') {
        try {
            window.scrollTo(0, scrollY);
        } catch { /* jsdom and some embedders don't implement scrollTo */ }
    }
}

// ---- modal dialog ----
// role="dialog" is non-modal by default: it announces a dialog without promising
// the rest of the page is off-limits. The main list's confirmation checkboxes are
// sr-only but focusable, and their change handler PATCHes a child as picked up,
// so without the mechanisms below a keyboard or screen-reader user could confirm
// a child they never saw -- the same wrong-child harm the drawer guards against.
const SHEET_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The page's focusable background, minus the sheet and its backdrop. inert
// removes all three from the tab order and the accessibility tree in one go;
// aria-hidden on the sheet only covers assistive tech.
const SHEET_BACKGROUND_IDS = ['page-header', 'board-content', 'overdue-badge'];

function setSheetBackgroundInert(isInert) {
    SHEET_BACKGROUND_IDS.forEach((id) => {
        const element = document.getElementById(id);
        if (!element) return;
        if (isInert) element.setAttribute('inert', '');
        else element.removeAttribute('inert');
    });
}

// Visually hidden is not "unreachable": the row checkboxes are sr-only and still
// focusable, which is exactly the case this trap exists for. jsdom applies no
// stylesheet, so visibility is read off the attributes this page actually uses
// rather than from getComputedStyle.
function isVisuallyHidden(element) {
    return Boolean(element.closest('[hidden], [aria-hidden="true"]')) || element.classList.contains('hidden');
}

function getSheetFocusables() {
    if (!dom.overdueSheet) return [];
    return [...dom.overdueSheet.querySelectorAll(SHEET_FOCUSABLE)]
        .filter((element) => !isVisuallyHidden(element) && element.tabIndex >= 0);
}

// Keeps Tab inside the sheet: what the keyboard's own Tab does in
// supporting browsers, made explicit for the ones that do not implement inert.
function trapSheetTab(event) {
    if (!isOverdueSheetOpen || event.key !== 'Tab' || !dom.overdueSheet) return;
    const focusable = getSheetFocusables();
    if (focusable.length === 0) {
        event.preventDefault();
        dom.overdueSheet.focus({ preventScroll: true });
        return;
    }
    // -1 means focus is on the sheet itself (tabindex="-1"), which sits outside
    // that sequence; treat it as the boundary in whichever direction was pressed.
    const index = focusable.indexOf(event.target);
    const atStart = index <= 0;
    const atEnd = index === -1 || index === focusable.length - 1;
    if (event.shiftKey && atStart) {
        event.preventDefault();
        focusable[focusable.length - 1].focus();
    } else if (!event.shiftKey && atEnd) {
        event.preventDefault();
        focusable[0].focus();
    }
}

// Catches the escapes Tab-wrapping cannot: a click, a programmatic focus, or a
// screen reader moving its virtual cursor behind the dialog. Focus returns to the
// sheet rather than a specific control, so the reader keeps their place.
function containSheetFocus(event) {
    if (!isOverdueSheetOpen || !dom.overdueSheet) return;
    const target = event.target;
    if (!target || target === dom.overdueSheet || dom.overdueSheet.contains(target)) return;
    dom.overdueSheet.focus({ preventScroll: true });
}

// A focus restore must land on something a keyboard user can see and reach. The
// page hides controls with the `hidden` utility class or the hidden attribute,
// and inert is checked as well because the background carries it until close
// clears it. aria-hidden counts too: such an element is focusable but absent
// from the accessibility tree, so restoring focus there strands screen-reader
// users. Reading these attributes rather than layout also keeps the check
// meaningful in jsdom, which has no layout engine.
function isVisibleFocusTarget(element) {
    return Boolean(
        element &&
        element !== document.body &&
        element.isConnected &&
        typeof element.focus === 'function' &&
        !element.closest('[hidden], [inert], .hidden, [aria-hidden="true"]')
    );
}

// Used when the opener has since been hidden -- notably the badge after the last
// overdue child is confirmed. Prefer a visible header control over <body>, which
// would drop the keyboard user at the top of the document with no context.
function getSheetCloseFocusFallback() {
    return ['search-toggle-button', 'menu-button']
        .map((id) => document.getElementById(id))
        .find(isVisibleFocusTarget) || null;
}

// Keep the drawer inside the *visual* viewport: on mobile browsers with
// top/bottom chrome the layout viewport (which `bottom`/`height` resolve
// against) is taller than what is on screen, so a drawer sized against it
// runs off both edges -- the cap pulls the close button back into view, the
// bottom offset lifts the base clear of the toolbar. Both writes are no-ops
// wherever the two viewports agree (desktop, collapsed toolbar).
function syncOverdueSheetToViewport({ lift = true } = {}) {
    if (!dom.overdueSheet) return;
    const viewport = window.visualViewport;
    // Pinch-zoom halves the visual viewport while the layout stays put; re-syncing
    // would resize and lift the drawer mid-gesture. Hold values until zoom ends.
    if (viewport && viewport.scale !== 1) return;
    const viewportHeight = (viewport && viewport.height) || window.innerHeight || 0;
    if (viewportHeight <= 0) return;

    const sheet = dom.overdueSheet;
    sheet.style.maxHeight = `${Math.floor(viewportHeight * 0.8)}px`;

    // The load-time seed passes lift: false: an inline `bottom` on a drawer
    // still parked below the fold would strand pixels above the bottom edge.
    if (!lift) return;

    // Overlap <= 0 means nothing is overlapping: hand control back to the
    // `bottom-0` class rather than pinning an inline 0.
    const overlap = document.documentElement.clientHeight
        - (viewport ? viewport.offsetTop : 0)
        - viewportHeight;
    sheet.style.bottom = overlap > 0 ? `${Math.floor(overlap)}px` : '';
}

function openOverdueSheet(event) {
    if (!dom.overdueSheet || !dom.overdueSheetBackdrop) return;
    isOverdueSheetOpen = true;
    // Captured before the focus move below, so close can put it back. The sheet is
    // a role="dialog" that occludes the badge, so leaving focus on whatever opened
    // it strands keyboard and screen-reader users on an invisible control.
    //
    // Prefer the clicked element over activeElement: Safari/iOS do not move focus
    // to a button on a pointer tap, so activeElement is still <body> there and
    // the restore would fall through to a header control instead of the badge.
    overdueSheetReturnFocus = event?.currentTarget || document.activeElement;
    overdueRetainedIds.clear();
    // Fresh snapshot on every open so prior confirms are reflected
    const overdue = getOverdueChildren();
    renderOverdueSheet(overdue);
    const countEl = document.getElementById('overdue-sheet-count');
    if (countEl) countEl.textContent = overdue.length > 0 ? `${overdue.length} overdue` : 'No overdue';
    syncOverdueSheetToViewport();
    dom.overdueSheet.classList.remove('translate-y-full');
    dom.overdueSheet.setAttribute('aria-hidden', 'false');
    // Must come before the focus() call below: an inert element cannot take
    // focus, so leaving this set would silently strand focus on the opener.
    dom.overdueSheet.removeAttribute('inert');
    dom.overdueSheetBackdrop.classList.remove('hidden');
    // The sheet itself is not in this set, so it stays focusable and operable.
    setSheetBackgroundInert(true);
    lockBodyScroll();
    // preventScroll so focusing does not fight the body-scroll lock.
    dom.overdueSheet.focus({ preventScroll: true });
}

function closeOverdueSheet() {
    if (!dom.overdueSheet || !dom.overdueSheetBackdrop) return;
    const wasOpen = !dom.overdueSheet.classList.contains('translate-y-full');
    dom.overdueSheet.classList.add('translate-y-full');
    dom.overdueSheet.setAttribute('aria-hidden', 'true');
    // The lift is dropped as part of the close rather than left for the next
    // open: translate-y-full only covers the sheet's own height, so a lifted
    // base would strand that many pixels of the drawer above the bottom edge
    // once the slide finishes. `bottom` is on the transition list, so this
    // eases down alongside the slide instead of snapping.
    //
    // max-height is deliberately left in place rather than cleared: dropping
    // it would snap the drawer back to full height mid-slide. openOverdueSheet
    // re-syncs against the current viewport before it is shown again.
    dom.overdueSheet.style.bottom = '';
    dom.overdueSheetBackdrop.classList.add('hidden');
    unlockBodyScroll();
    if (wasOpen) {
        isOverdueSheetOpen = false;
    } else if (isOverdueSheetOpen) {
        // Closed via badge auto-close path while already flagged open
        isOverdueSheetOpen = false;
    }
    overdueRetainedIds.clear();
    drawerRenderedIds = new Set();
    // Hand focus back to whatever opened the sheet. Skipped when there is
    // nothing worth restoring to, e.g. the badge auto-close path, and when the
    // opener has since left the document.
    //
    // Background inert must be gone before the focus call: an inert subtree
    // cannot take focus, so clearing it afterwards would make the restore a
    // no-op. The opener can also have been hidden by the final confirmation
    // (the badge goes display:none with the last overdue child), in which case
    // fall back to a visible header control rather than leaving focus on body.
    setSheetBackgroundInert(false);
    const returnFocus = overdueSheetReturnFocus;
    overdueSheetReturnFocus = null;
    if (wasOpen) {
        const focusTarget = isVisibleFocusTarget(returnFocus)
            ? returnFocus
            : getSheetCloseFocusFallback();
        if (focusTarget) focusTarget.focus({ preventScroll: true });
    }
    // Set after the focus restore above, never before: an inert subtree cannot
    // take focus, so marking it first would make that restore a no-op and
    // strand focus on <body>.
    //
    // translate-y-full alone does not hide this drawer from the tab order. The
    // sheet keeps visibility:visible and pointer-events:auto while parked below
    // the viewport, so all ~60 row checkboxes stay focusable and Space on one
    // confirms a real checkout the user cannot see. inert drops the subtree
    // from tab order, blocks pointer events, and hides it from the a11y tree in
    // one attribute; aria-hidden above only covers assistive tech and does not
    // affect focusability.
    dom.overdueSheet.setAttribute('inert', '');
}

function syncConfirmedStates() {
    if (!childrenData.length) return;

    const confirmedById = new Map();
    childrenData.forEach((child) => {
        const childId = getChildId(child);
        if (!childId) return;
        const override = getConfirmationOverride(childId);
        const confirmed = override ? override.confirmed : Boolean(child.checked_out_confirmed_at);
        confirmedById.set(childId, confirmed);
    });

    const roots = [dom.childrenList, dom.overdueSheetList].filter(Boolean);
    roots.forEach((root) => {
        root.querySelectorAll('.child-confirmed-checkbox[data-child-id]').forEach((checkbox) => {
            const childId = checkbox.dataset.childId;
            if (!childId || !confirmedById.has(childId)) return;
            const confirmed = confirmedById.get(childId);
            if (checkbox.checked !== confirmed) {
                checkbox.checked = confirmed;
            }
            const label = checkbox.closest('[data-confirmed-label]');
            if (label) {
                label.dataset.confirmedState = confirmed ? 'confirmed' : 'unconfirmed';
            }
        });
    });
}

function clampChildrenListScroll() {
    if (!dom.childrenList) return;
    const maxScrollTop = Math.max(0, dom.childrenList.scrollHeight - dom.childrenList.clientHeight);
    if (dom.childrenList.scrollTop > maxScrollTop) {
        dom.childrenList.scrollTop = maxScrollTop;
    }
}

async function confirmCheckedOut(source, planningCenterId, publicId, checkbox, confirmed, previousConfirmed) {
    if (checkbox.dataset.confirming === 'true') return;
    const childId = checkbox.dataset.childId || '';
    setConfirmationOverride(childId, confirmed);
    let endpoint = '';
    if (source === 'manual') {
        if (!publicId) {
            console.error('Missing public_id for manual confirmation');
            checkbox.checked = previousConfirmed;
            updateConfirmedIcon(checkbox);
            clearConfirmationOverride(childId);
            return;
        }
        endpoint = `${API_URL}/v1/checkins/manual-checkins/${encodeURIComponent(publicId)}/checked_out_confirmed`;
    } else {
        if (source && source !== 'planning_center') {
            console.warn(`Skipping confirmation for source: ${source}`);
            checkbox.checked = previousConfirmed;
            updateConfirmedIcon(checkbox);
            clearConfirmationOverride(childId);
            return;
        }
        if (!planningCenterId) {
            console.error('Missing planning_center_id for confirmation');
            checkbox.checked = previousConfirmed;
            updateConfirmedIcon(checkbox);
            clearConfirmationOverride(childId);
            return;
        }
        endpoint = `${API_URL}/v1/checkins/${encodeURIComponent(planningCenterId)}/checked_out_confirmed`;
    }
    checkbox.dataset.confirming = 'true';
    try {
        const response = await fetch(endpoint, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmed })
        });

        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }

        checkbox.checked = Boolean(confirmed);
    } catch (error) {
        console.error('Error confirming checkout:', error);
        checkbox.checked = previousConfirmed;
        updateConfirmedIcon(checkbox);
        clearConfirmationOverride(childId);
    } finally {
        delete checkbox.dataset.confirming;
    }
}

const GRAY_UNASSIGNED = '#9CA3AF';
const PAUL_TOL_MUTED = [
    '#332288',
    '#117733',
    '#CC6677',
    '#44AA99',
    '#882255',
    '#88CCEE',
    '#DDCC77',
    '#AA4499',
];

function getLocationGroupColor(locationGroupId) {
    if (locationGroupId == null) return GRAY_UNASSIGNED;
    const id = Number(locationGroupId);
    if (!Number.isFinite(id)) return GRAY_UNASSIGNED;
    const idx = Math.abs(id - 1) % PAUL_TOL_MUTED.length;
    return PAUL_TOL_MUTED[idx];
}

if (typeof window !== 'undefined') {
    window.GRAY_UNASSIGNED = GRAY_UNASSIGNED;
    window.PAUL_TOL_MUTED = PAUL_TOL_MUTED;
    window.getLocationGroupColor = getLocationGroupColor;
}

function getSelectedFromURL() {
    const params = new URLSearchParams(window.location.search);
    const ids = new Set();
    const rawValues = params.getAll('location_group_id');
    rawValues.forEach((v) => {
        v.split(',').forEach((part) => {
            const trimmed = part.trim();
            if (!trimmed) return;
            const n = Number(trimmed);
            if (Number.isFinite(n) && n > 0) ids.add(n);
        });
    });
    const inc = params.get('include_unassigned');
    const includeUnassigned = inc === '1' || inc === 'true';
    const nameValues = params.getAll('location_group_name');
    const names = new Set();
    nameValues.forEach((v) => {
        v.split(',').forEach((part) => {
            const trimmed = part.trim();
            if (trimmed) names.add(trimmed);
        });
    });
    const hasLocationGroupParam = params.has('location_group_id') || params.has('location_group_name') || params.has('include_unassigned');
    const isEmpty = hasLocationGroupParam && ids.size === 0 && names.size === 0 && !includeUnassigned;
    if (names.size > 0 && locationGroups.length > 0) {
        locationGroups.forEach((g) => {
            const gid = Number(g.id);
            if (names.has(g.name) && Number.isFinite(gid) && gid > 0) ids.add(gid);
        });
    }
    return { ids, includeUnassigned, names, isEmpty };
}

function pushURLFromSelection(idsSet, includeUnassigned) {
    const params = new URLSearchParams(window.location.search);
    params.delete('location_group_id');
    params.delete('location_group_name');
    params.delete('include_unassigned');
    if (idsSet && idsSet.size) {
        idsSet.forEach((id) => params.append('location_group_id', String(id)));
    }
    if (includeUnassigned) {
        params.append('include_unassigned', '1');
    }
    const newSearch = params.toString();
    const newUrl = newSearch ? '?' + newSearch : window.location.pathname;
    history.replaceState(null, '', newUrl);
    syncLocationGroupUIFromURL();
    updateUI();
    fetchChildrenData();
}

// The panel animates through a fixed pixel height, so anything added after the
// expand -- location groups load in parallel with the first checkouts poll --
// would be clipped by overflow:hidden until the next resize.
function resizeExpandedSearchControls() {
    const controls = document.getElementById('search-controls');
    if (!controls || !controls.classList.contains('is-expanded')) return;
    controls.style.height = `${controls.scrollHeight}px`;
}

function renderLocationGroupSettings(groups) {
    const container = document.getElementById('location-group-checkboxes');
    if (!container) return;
    locationGroups = groups || [];
    const parts = [];
    (groups || []).forEach((g) => {
        const color = getLocationGroupColor(g.id);
        const name = escapeHtml(g.name || '');
        parts.push(`<label class="inline-flex items-center gap-1.5 text-sm cursor-pointer"><input type="checkbox" data-lg-id="${escapeHtml(String(g.id))}" class="h-4 w-4 rounded border-slate-300 cursor-pointer"> <span style="background-color:${color}" class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"></span> ${name}</label>`);
    });
    const unassignedColor = GRAY_UNASSIGNED;
    parts.push(`<label class="inline-flex items-center gap-1.5 text-sm cursor-pointer"><input type="checkbox" data-lg-id="unassigned" class="h-4 w-4 rounded border-slate-300 cursor-pointer"> <span style="background-color:${unassignedColor}" class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"></span> Unassigned</label>`);
    container.innerHTML = parts.join('');
    syncLocationGroupUIFromURL();
    resizeExpandedSearchControls();
}

function syncLocationGroupUIFromURL() {
    const container = document.getElementById('location-group-checkboxes');
    const selectAll = document.getElementById('location-group-select-all');
    if (!container) return;
    const { ids, includeUnassigned, names, isEmpty } = getSelectedFromURL();
    const hasFilter = ids.size > 0 || names.size > 0 || includeUnassigned;
    const checkboxes = container.querySelectorAll('input[type="checkbox"][data-lg-id]');
    if (isEmpty) {
        checkboxes.forEach((cb) => { cb.checked = false; });
        if (selectAll) {
            selectAll.textContent = 'Select all';
            selectAll.disabled = false;
        }
        return;
    }
    if (!hasFilter) {
        checkboxes.forEach((cb) => { cb.checked = true; });
        if (selectAll) {
            selectAll.textContent = 'Deselect all';
            selectAll.disabled = false;
        }
        return;
    }
    checkboxes.forEach((cb) => {
        const val = cb.getAttribute('data-lg-id');
        if (val === 'unassigned') {
            cb.checked = includeUnassigned;
        } else {
            cb.checked = ids.has(Number(val));
        }
    });
    if (selectAll) {
        const allChecked = checkboxes.length > 0 && [...checkboxes].every((cb) => cb.checked);
        selectAll.textContent = allChecked ? 'Deselect all' : 'Select all';
        selectAll.disabled = false;
    }
}

async function fetchLocationGroups() {
    try {
        const response = await fetch(`${API_URL}/v1/location_groups`, { credentials: 'same-origin' });
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        const data = await response.json();
        let groups = [];
        if (Array.isArray(data)) groups = data;
        else if (Array.isArray(data.location_groups)) groups = data.location_groups;
        else if (Array.isArray(data.checkins)) groups = [];
        renderLocationGroupSettings(groups);
        syncLocationGroupUIFromURL();
    } catch (error) {
        console.error('Error fetching location groups:', error);
    }
}

if (typeof window !== 'undefined') {
    window.getSelectedFromURL = getSelectedFromURL;
    window.pushURLFromSelection = pushURLFromSelection;
    window.renderLocationGroupSettings = renderLocationGroupSettings;
    window.syncLocationGroupUIFromURL = syncLocationGroupUIFromURL;
    window.fetchLocationGroups = fetchLocationGroups;
    window.getOverdueChildren = getOverdueChildren;
    window.updateOverdueUI = updateOverdueUI;
    window.jiggleOverdueBadge = jiggleOverdueBadge;
    window.openOverdueSheet = openOverdueSheet;
    window.closeOverdueSheet = closeOverdueSheet;
    window.OVERDUE_MINUTES = OVERDUE_MINUTES;
}

const PILL_BG_CLASSES = ['bg-gray-400', 'bg-green-500', 'bg-yellow-500', 'bg-red-500'];

function getTimePillClass(checkedOutAtMs, confirmed, nowMs) {
    if (confirmed) return 'bg-gray-400';
    if (!checkedOutAtMs) return 'bg-green-500';

    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const diffInMinutes = Math.max(0, (now - checkedOutAtMs) / (1000 * 60));

    if (diffInMinutes >= 8) {
        return 'bg-red-500';
    }
    if (diffInMinutes >= 4) {
        return 'bg-yellow-500';
    }
    return 'bg-green-500';
}

function applyPillColor(pill, child, confirmed, nowMs) {
    if (!pill || !child) return;
    const checkedOutAtMs = child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at);
    const nextClass = getTimePillClass(checkedOutAtMs, confirmed, nowMs);
    if (pill.classList.contains(nextClass)) return;
    PILL_BG_CLASSES.forEach((className) => pill.classList.remove(className));
    pill.classList.add(nextClass);
}

// Function to calculate minutes ago
function getCheckedOutTimestamp(value) {
    if (!value) return 0;
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return 0;
    return parsed;
}

function calculateMinutesAgoFromTimestamp(checkedOutAtMs, nowMs) {
    if (!checkedOutAtMs) return '0 min ago';

    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const diffInMinutes = Math.max(0, Math.floor((now - checkedOutAtMs) / (1000 * 60)));

    return `${diffInMinutes} min ago`;
}

// Function to update time display for all children
function cacheChildTimeElements(container) {
    // Merge, don't replace: both childrenList and overdueSheetList share the
    // map, but childrenList is the primary surface — never let an overdue-sheet
    // pill overwrite a main-list entry for the same child.
    if (!container) return;
    const timeElements = container.querySelectorAll('.child-time[data-child-id]');
    timeElements.forEach((element) => {
        const id = element.dataset.childId;
        if (!id) return;
        if (container === dom.childrenList || !childTimeElementsById.has(id)) {
            childTimeElementsById.set(id, element);
        }
    });
}

function cacheAllTimeElements() {
    childTimeElementsById = new Map();
    if (dom.childrenList) cacheChildTimeElements(dom.childrenList);
    if (dom.overdueSheetList) cacheChildTimeElements(dom.overdueSheetList);
}

function updateTimes() {
    if (!childrenData.length) {
        return;
    }
    const nowMs = Date.now();
    childrenData.slice(0, 100).forEach((child) => {
        const id = getChildId(child);
        const element = childTimeElementsById.get(id);
        if (!element) return;
        const checkedOutAtMs = child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at);
        const nextValue = calculateMinutesAgoFromTimestamp(checkedOutAtMs, nowMs);
        if (element.textContent !== nextValue) {
            element.textContent = nextValue;
        }
        const override = getConfirmationOverride(id);
        const confirmed = override ? override.confirmed : Boolean(child.checked_out_confirmed_at);
        applyPillColor(element, child, confirmed, nowMs);
    });
    // Also update any overdue-sheet pills that share the same child id
    if (dom.overdueSheetList) {
        dom.overdueSheetList.querySelectorAll('.child-time[data-child-id]').forEach((el) => {
            const child = childrenData.find((c) => getChildId(c) === el.dataset.childId);
            if (!child) return;
            const checkedOutAtMs = child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at);
            const nextValue = calculateMinutesAgoFromTimestamp(checkedOutAtMs, nowMs);
            if (el.textContent !== nextValue) el.textContent = nextValue;
            applyPillColor(el, child, isChildConfirmed(child), nowMs);
        });
    }
}

// Resolve the URL's limit once. An invalid value is replaced for the poll and
// the page offers to fix the URL; declining still polls with the safe value.
function limitForPoll() {
    const params = new URLSearchParams(window.location.search);
    const resolved = window.NWKidsApi.resolveLimit(params.get('limit'));
    if (resolved.suggested && !limitPrompted) {
        limitPrompted = true;
        const original = params.get('limit');
        if (window.confirm(`This link asks for limit=${original}, which isn't valid. Use ${resolved.suggested} instead?`)) {
            params.set('limit', resolved.suggested);
            const query = params.toString();
            window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
        }
    }
    return resolved.limit;
}

// Function to fetch data from API
async function fetchChildrenData() {
    if (isApiCallBlocked('fetchChildrenData')) return;

    let controller = null;
    try {
        API_CALL_BLOCKS.fetchChildrenData = true;
        if (childrenFetchController) {
            childrenFetchController.abort();
        }
        controller = new AbortController();
        childrenFetchController = controller;
        let params = new URLSearchParams(window.location.search)
        let outParams = new URLSearchParams();

        const limit = limitForPoll()
        outParams.append('limit', limit || String(window.NWKidsApi.defaultLimit()));

        // Single unfiltered poll: location-group filtering is done client-side
        // so the overdue badge can see all kids regardless of filter. Only
        // non-group params are forwarded.
        const checkedOutAfter = window.NWKidsApi.safeCheckedOutAfter(params.get('checked_out_after'))
        if (checkedOutAfter) outParams.append('checked_out_after', checkedOutAfter);

        const fetchSignature = window.location.search;
        const filterChanged = fetchSignature !== lastFetchParams;

        const headers = {};
        if (checkoutsEtag) {
            headers['If-None-Match'] = checkoutsEtag;
        }

        const result = await globalThis.fetchJsonWithETag(
            `${API_URL}/v1/checkins/checkouts/?${outParams.toString()}`,
            {
                signal: controller.signal,
                headers
            }
        );
        if (result.etag) checkoutsEtag = result.etag;

        if (result.notModified) {
            // The HTTP cache is disabled (no-store), so the page holds the
            // validator. Reuse the current data, but re-apply filters and
            // refresh the relative timestamps the 304 did not resend.
            lastPollFailed = false;
            if (filterChanged) {
                knownChildIds = new Set(childrenData.map(getChildId).filter(Boolean));
                clearFlashStyles();
                lastFetchParams = fetchSignature;
            }
            updateUI();
            updateOverdueUI();
            updateTimes();
            if (DEBUG) {
                console.log('Checkouts unchanged (304)');
            }
            return;
        }

        const data = result.data;
        const combined = normalizeCheckoutsResponse(data).map((child) => {
            const checkedOutAtMs = getCheckedOutTimestamp(child.checked_out_at);
            return {
                ...child,
                checked_out_at_ms: checkedOutAtMs
            };
        });

        // Sort by checked_out_at (most recent first)
        const sortedData = combined
            .filter(child => child.checked_out_at_ms) // Only include children who have been called
            .sort((a, b) => (b.checked_out_at_ms - a.checked_out_at_ms) || compareByCheckoutId(a, b));

        childrenData = sortedData;
        lastPollFailed = false;
        if (filterChanged) {
            // Filter changed: treat this response as the new baseline rather
            // than a set of arrivals, so existing children don't flash.
            knownChildIds = new Set(childrenData.map(getChildId).filter(Boolean));
            clearFlashStyles();
            lastFetchParams = fetchSignature;
        } else {
            const newIds = computeNewChildIds(childrenData);
            if (newIds.size > 0) {
                flashChildIds = newIds;
                clearTimeout(flashTimeoutId);
                flashTimeoutId = setTimeout(clearFlashStyles, FLASH_RESET_DELAY_MS);
            }
        }
        const confirmedById = new Map();
        childrenData.forEach((child) => {
            const childId = getChildId(child);
            if (!childId) return;
            confirmedById.set(childId, Boolean(child.checked_out_confirmed_at));
        });
        confirmationOverrides.forEach((value, childId) => {
            const current = confirmedById.get(childId);
            if (typeof current === 'boolean' && current === value.confirmed) {
                confirmationOverrides.delete(childId);
            }
        });
        updateUI();
        updateOverdueUI();
        updateTimes(); // Initialize times

        if (DEBUG) {
            console.log(`Fetched ${sortedData.length} children`);
        }
    } catch (error) {
        if (error?.name === 'AbortError') return;
        console.error('Error fetching children data:', error);
        if (error instanceof window.SessionExpiredError) {
            window.location.href = '/login?next=' + encodeURIComponent(
                window.location.pathname + window.location.search
            );
            return;
        }
        // The data is discarded below, so the old validator no longer matches
        // anything we can render. Fetch a full body on the next poll.
        checkoutsEtag = null;
        childrenData = [];
        lastPollFailed = true;
        lastListSignature = '';
        if (!dom.childrenList) {
            dom.childrenList = document.getElementById('children-list');
        }
        if (dom.childrenList) {
            dom.childrenList.innerHTML =
                '<div class="text-center text-red-500 py-8">Error loading data. Please try again.</div>';
            dom.childrenList.scrollTop = 0;
        }
    } finally {
        // Only the request that still owns the slot may release the guard: an
        // aborted predecessor settling late must not let the 3s interval abort
        // the replacement fetch the restore just started.
        if (childrenFetchController === controller) {
            API_CALL_BLOCKS.fetchChildrenData = false;
            childrenFetchController = null;
        }
    }
}

// Function to update the UI with fetched data
function updateUI() {
    if (!dom.childrenList) {
        dom.childrenList = document.getElementById('children-list');
    }

    const nowMs = Date.now();
    const visibleChildren = getVisibleChildren();
    const listSignature = hideConfirmed + '||' + searchQuery + '||' + window.location.search + '||' + visibleChildren.slice(0, 100).map(getChildSignature).join('||');
    if (dom.childrenList && listSignature !== lastListSignature) {
        const previousScrollTop = dom.childrenList.scrollTop;
        resetFlashClasses(dom.childrenList);
        const markup = renderChildren(visibleChildren.slice(0, 100), nowMs, Boolean(searchQuery));
        morphChildren(dom.childrenList, markup);
        cacheAllTimeElements();
        requestAnimationFrame(() => {
            if (!dom.childrenList) return;
            const maxScrollTop = Math.max(0, dom.childrenList.scrollHeight - dom.childrenList.clientHeight);
            dom.childrenList.scrollTop = Math.min(previousScrollTop, maxScrollTop);
        });
        lastListSignature = listSignature;
    }
    syncConfirmedStates();
    // Keep overdue badge in sync when filter changes (no extra fetch needed)
    if (dom.overdueBadge) updateOverdueUI();
}

function renderChildren(children, nowMs, searchActive) {
    if (children.length === 0) {
        if (searchActive) {
            return '<div class="text-center py-12 text-3xl text-slate-500">No matching children</div>';
        }
        if (hideConfirmed) {
            return '<div class="text-center py-12 text-3xl text-slate-500">No unconfirmed children</div>';
        }
        return '<div class="text-center py-12 text-3xl text-slate-500">No children called yet</div>';
    }

    return children.map((child) => {
        const name = `${escapeHtml(child.first_name)} ${escapeHtml(child.last_name)}`;
        const code = child.source === 'manual' ? '---' : escapeHtml(child.security_code || '----');
        const confirmed = Boolean(child.checked_out_confirmed_at);
        const planningCenterId = escapeHtml(child.planning_center_id || '');
        const publicId = escapeHtml(child.public_id || '');
        const source = escapeHtml(child.source || '');
        const starMarkup = getManualCheckinStarMarkup(child.source);
        const childId = escapeHtml(getChildId(child));
        const checkedOutAtMs = child.checked_out_at_ms ?? getCheckedOutTimestamp(child.checked_out_at);
        const flashClass = flashChildIds.has(childId) ? ' child-card-flash' : '';
        const barColor = getLocationGroupColor(child.location_group_id);

        return `<div class="bg-white rounded-lg shadow-[0_0_10px_rgba(0,0,0,0.25)] flex${flashClass}">` +
            `<div class="rounded-l-lg" style="background-color:${barColor}; width:6px; flex-shrink:0" aria-hidden="true"></div>` +
            `<div class="flex-1 py-2.5 px-4 flex flex-col justify-center">` +
            `<div class="font-bold text-gray-800 text-2xl mb-0">${name}${starMarkup}</div>` +
            `<div class="flex justify-between items-center">` +
            `<div class="text-black text-xl">${code}</div>` +
            `<div class="flex items-center gap-3">` +
            `<div class="text-white transition-colors duration-1000 px-1.5 py-0 rounded-md text-base child-time ${getTimePillClass(checkedOutAtMs, confirmed, nowMs)}" data-child-id="${childId}">${calculateMinutesAgoFromTimestamp(checkedOutAtMs, nowMs)}</div>` +
            `<label class="relative flex items-center text-xs text-gray-600 cursor-pointer leading-none" data-confirmed-label data-confirmed-state="${confirmed ? 'confirmed' : 'unconfirmed'}">` +
            `<input type="checkbox" class="sr-only child-confirmed-checkbox" aria-label="Mark ${name} as confirmed" data-child-id="${childId}" data-planning-center-id="${planningCenterId}" data-public-id="${publicId}" data-source="${source}" ${confirmed ? 'checked' : ''}>` +
            `<img src="${CONFIRMED_ICON_SRC}" alt="" class="h-10 w-10 block" data-confirmed-icon>` +
            `</label></div></div></div></div>`;
    }).join('');
}

function morphChildren(target, html) {
    const template = document.createElement('div');
    template.innerHTML = html;
    if (DEBUG) {
        const start = performance.now();
        morphdom(target, template, { childrenOnly: true });
        const end = performance.now();
        console.log(`[morphdom] ${target.id || target.className || target.tagName} updated in ${(end - start).toFixed(2)}ms`);
        return;
    }
    morphdom(target, template, { childrenOnly: true });
}

// Function to update current time display
function updateCurrentTime() {
    if (!dom.currentTime) {
        dom.currentTime = document.getElementById('current-time');
    }
    if (!dom.currentTime) {
        return;
    }
    const now = new Date();
    const timeString = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (dom.currentTime.textContent !== timeString) {
        dom.currentTime.textContent = timeString;
    }
}

// Function to update all times (current time and minutes ago)
function updateAllTimes() {
    updateCurrentTime();
    updateTimes();
    updateOverdueUI();
}

// The board's render surfaces, wiped to a blank slate. Both bfcache handlers
// call it, so the list of state cleared for a restore lives in one place.
function resetBoardState() {
    childrenData = [];
    knownChildIds = new Set();
    lastListSignature = null;
    clearFlashStyles();
    // The validator describes the pre-navigation payload, which is no longer
    // what is on screen. Sending it would earn a 304 and leave the cleared
    // board showing "No children called yet".
    checkoutsEtag = null;
    // An optimistic confirm outranks the server in isChildConfirmed. It belongs
    // to the payload being discarded, and the PATCH it stood in for can have
    // died with the navigation it was racing.
    confirmationOverrides.clear();
    if (dom.childrenList) dom.childrenList.replaceChildren();

    // The overdue drawer keeps its own DOM and render state; clearing only the
    // main list would leave the restored rows visible in the drawer. Close it
    // first: a drawer left flagged open would later filter a fresh poll against
    // the emptied render set and claim "No overdue" while the badge counts one.
    if (isOverdueSheetOpen) closeOverdueSheet();
    if (dom.overdueSheetList) dom.overdueSheetList.replaceChildren();
    lastSheetSignature = null;
    drawerRenderedIds = new Set();
    overdueRetainedIds.clear();
    lastOverdueCount = 0;
    const countEl = document.getElementById('overdue-sheet-count');
    if (countEl) countEl.textContent = 'No overdue';
    if (dom.overdueBadge) {
        dom.overdueBadge.classList.add('hidden');
        dom.overdueBadge.classList.remove('overdue-badge-jiggle');
        dom.overdueBadge.textContent = 'overdue';
        dom.overdueBadge.setAttribute('aria-label', 'No overdue checkouts');
    }
}

// pagehide with persisted fires before the browser freezes the page, and DOM
// changes made there are part of the frozen snapshot. Wiping here, not only on
// pageshow, is what stops the restored frame painting the pre-navigation board
// until pageshow runs.
function handlePagehide(event) {
    if (!event || !event.persisted) return;
    resetBoardState();
}

// A back/forward cache restore brings back the DOM from before the navigation,
// including children's names and checkout data. The response headers cannot
// reach the bfcache, so drop the rendered rows and let the API decide whether
// the session is still valid.
function handlePageshow(event) {
    if (!event || !event.persisted) return;
    // Idempotent after handlePagehide, and the fallback for a browser that
    // restores a page without firing pagehide with persisted.
    resetBoardState();
    if (childrenFetchController) childrenFetchController.abort();
    API_CALL_BLOCKS.fetchChildrenData = false;
    fetchChildrenData();
}

window.addEventListener('pagehide', handlePagehide);
window.addEventListener('pageshow', handlePageshow);

// Initialize and start periodic updates
document.addEventListener('DOMContentLoaded', function () {
    if (window.__checkoutsInitialized) return;
    window.__checkoutsInitialized = true;
    dom.childrenList = document.getElementById('children-list');
    dom.currentTime = document.getElementById('current-time');
    dom.overdueBadge = document.getElementById('overdue-badge');
    dom.overdueSheet = document.getElementById('overdue-sheet');
    dom.overdueSheetList = document.getElementById('overdue-sheet-list');
    dom.overdueSheetBackdrop = document.getElementById('overdue-sheet-backdrop');
    // Seed the cap so the first open transitions from a length, not `none`.
    syncOverdueSheetToViewport({ lift: false });

    if (dom.overdueBadge) {
        dom.overdueBadge.addEventListener('click', openOverdueSheet);
    }
    const overdueClose = document.getElementById('overdue-sheet-close');
    if (overdueClose) overdueClose.addEventListener('click', closeOverdueSheet);
    if (dom.overdueSheetBackdrop) dom.overdueSheetBackdrop.addEventListener('click', closeOverdueSheet);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && dom.overdueSheet && !dom.overdueSheet.classList.contains('translate-y-full')) {
            closeOverdueSheet();
        }
        trapSheetTab(event);
    });
    // focusin rather than focusout: it reports where focus actually landed, the
    // only way to catch focus arriving behind the dialog by a route Tab does not
    // govern. Both handlers no-op while the sheet is closed, so the board stays
    // fully keyboard-navigable the rest of the time.
    document.addEventListener('focusin', containSheetFocus);

    if (typeof window.initKebabMenu === "function") {
        window.initKebabMenu();
    } else if (window.NWKidsKebabMenu && typeof window.NWKidsKebabMenu.initKebabMenu === "function") {
        window.NWKidsKebabMenu.initKebabMenu();
    }

    window.addEventListener('resize', () => {
        requestAnimationFrame(clampChildrenListScroll);
        requestAnimationFrame(() => {
            // Gate read inside the frame, not when the event fired: a resize
            // landing just before close queues this callback, and close must
            // win -- writing viewport geometry mid-slide would snap the drawer.
            if (isOverdueSheetOpen) syncOverdueSheetToViewport();
        });
    });
    if (window.visualViewport) {
        // The one that matters on iOS: the toolbar collapsing fires this, and
        // not always window.resize. Throttled to a frame like its sibling above,
        // because both fire continuously through the toolbar's animation.
        window.visualViewport.addEventListener('resize', () => {
            requestAnimationFrame(() => {
                if (isOverdueSheetOpen) syncOverdueSheetToViewport();
            });
        });
    }

    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.addEventListener('input', () => setSearchQuery(searchInput.value));

    const hideConfirmedToggle = document.getElementById('hide-confirmed-toggle');
    if (hideConfirmedToggle) hideConfirmedToggle.addEventListener('change', () => setHideConfirmed(hideConfirmedToggle.checked));

    const searchToggleButton = document.getElementById('search-toggle-button');
    const searchControls = document.getElementById('search-controls');
    if (searchToggleButton && searchControls) {
        const searchToggleIcon = searchToggleButton.querySelector('[data-search-toggle-icon]');
        function animateSearchControls(expanded) {
            searchControls.classList.toggle('is-expanded', expanded);
            if (expanded) {
                // The collapsed panel is inert so its input, switch and group
                // checkboxes stay out of the tab order. Clear that before the
                // height animation, which ends with a focus() on the input.
                searchControls.removeAttribute('inert');
                searchControls.setAttribute('aria-hidden', 'false');
                searchControls.style.height = '0px';
                void searchControls.offsetHeight;
                searchControls.style.height = `${searchControls.scrollHeight}px`;
            } else {
                // Collapsing around a focused control would drop focus to <body>
                // once the ancestor goes inert; hand focus to the toggle first.
                if (searchControls.contains(document.activeElement)) {
                    searchToggleButton.focus({ preventScroll: true });
                }
                searchControls.setAttribute('inert', '');
                searchControls.setAttribute('aria-hidden', 'true');
                searchControls.style.height = `${searchControls.scrollHeight}px`;
                void searchControls.offsetHeight;
                searchControls.style.height = '0px';
            }
        }
        searchToggleButton.addEventListener('click', () => {
            const expanded = !searchControls.classList.contains('is-expanded');
            animateSearchControls(expanded);
            searchToggleButton.setAttribute('aria-expanded', String(expanded));
            searchToggleIcon?.classList.toggle('rotate-180', expanded);
            if (expanded) {
                searchInput?.focus();
            }
        });
        window.addEventListener('resize', resizeExpandedSearchControls);
    }

    const locationGroupCheckboxes = document.getElementById('location-group-checkboxes');
    if (locationGroupCheckboxes) {
        locationGroupCheckboxes.addEventListener('change', function (event) {
            const target = event.target;
            if (!target.matches('input[type="checkbox"][data-lg-id]')) return;
            const ids = new Set();
            let includeUnassigned = false;
            locationGroupCheckboxes.querySelectorAll('input[type="checkbox"][data-lg-id]').forEach((cb) => {
                if (!cb.checked) return;
                const val = cb.getAttribute('data-lg-id');
                if (val === 'unassigned') includeUnassigned = true;
                else {
                    const n = Number(val);
                    if (Number.isFinite(n) && n > 0) ids.add(n);
                }
            });
            if (ids.size === 0 && !includeUnassigned) {
                const params = new URLSearchParams(window.location.search);
                params.delete('location_group_id');
                params.delete('location_group_name');
                params.delete('include_unassigned');
                params.append('location_group_id', '');
                const newSearch = params.toString();
                const newUrl = newSearch ? '?' + newSearch : window.location.pathname;
                history.replaceState(null, '', newUrl);
                syncLocationGroupUIFromURL();
                updateUI();
                fetchChildrenData();
                return;
            }
            pushURLFromSelection(ids, includeUnassigned);
        });
    }

    const locationGroupSelectAll = document.getElementById('location-group-select-all');
    if (locationGroupSelectAll) {
        locationGroupSelectAll.addEventListener('click', function () {
            const isDeselect = locationGroupSelectAll.textContent.trim() === 'Deselect all';
            const params = new URLSearchParams(window.location.search);
            params.delete('location_group_id');
            params.delete('location_group_name');
            params.delete('include_unassigned');
            if (isDeselect) {
                params.append('location_group_id', '');
            }
            const newSearch = params.toString();
            const newUrl = newSearch ? '?' + newSearch : window.location.pathname;
            history.replaceState(null, '', newUrl);
            syncLocationGroupUIFromURL();
            fetchChildrenData();
        });
    }

    document.addEventListener('change', function (event) {
        const checkbox = event.target;
        if (!checkbox.classList.contains('child-confirmed-checkbox')) return;

        const childId = checkbox.dataset.childId;
        const wasOverdue = getOverdueChildren().some((c) => getChildId(c) === childId);
        const planningCenterId = checkbox.dataset.planningCenterId;
        const publicId = checkbox.dataset.publicId;
        const source = checkbox.dataset.source;
        const label = checkbox.closest('[data-confirmed-label]');
        const previousConfirmed = label?.dataset.confirmedState === 'confirmed';
        // No retention bookkeeping here. An un-ticked child is immediately live
        // overdue again, and the retention loop in updateOverdueUI drops any
        // retained id that is in the live set on the very next tick -- which
        // this path always reaches, since it calls updateOverdueUI() below.
        // Deleting a matching statement here changed nothing observable.
        updateConfirmedIcon(checkbox);
        confirmCheckedOut(source, planningCenterId, publicId, checkbox, checkbox.checked, previousConfirmed);
        const child = childrenData.find((item) => getChildId(item) === childId);
        // Update the pill everywhere (main list + overdue sheet), since the
        // cached single entry may point at either.
        [dom.childrenList, dom.overdueSheetList].filter(Boolean).forEach((root) => {
            root.querySelectorAll('.child-time[data-child-id]').forEach((element) => {
                if (element.dataset.childId === childId) {
                    applyPillColor(element, child, checkbox.checked, Date.now());
                }
            });
        });
        if (checkbox.checked && wasOverdue) {
            // Optimistically update pill + badge; full sync on next poll
            updateOverdueUI();
        } else if (!checkbox.checked) {
            updateOverdueUI();
        }
    });

    // Initial fetch
    fetchLocationGroups();
    fetchChildrenData();

    // Fetch new data from API every 3 seconds
    setInterval(fetchChildrenData, 3000);

    updateAllTimes();
    setInterval(updateAllTimes, 1000);
});
