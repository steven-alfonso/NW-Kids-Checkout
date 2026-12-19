<script>
    import { onMount, tick } from 'svelte';
    import ChildCard from './components/ChildCard.svelte';
    import OverdueSheet from './components/OverdueSheet.svelte';
    import { searchPanel } from './actions/search-panel.js';
    import { normalizeCheckoutsResponse } from './lib/api.js';
    import { compareByCheckoutId, getChildId, getChildKey, reconcileChildren } from './lib/identity.js';
    import { getLocationGroupColor } from './lib/groups.js';
    import { readSelection, selectionHasFilter, allGroupsSelected } from './lib/selection.js';
    import {
        SessionExpiredError,
        defaultLimit,
        fetchCheckoutsJson,
        resolveLimit,
        safeCheckedOutAfter,
        sessionExpiredRedirect
    } from './lib/poll.js';
    import {
        CONFIRM_OVERRIDE_TTL_MS,
        formatClock,
        getCheckedOutTimestamp,
        isOverdueAt
    } from './lib/time.js';

    let { menuHtml = '' } = $props();

    const API_URL = '';
    const DEBUG = new URLSearchParams(window.location.search).has('debug');
    const FLASH_RESET_DELAY_MS = 4000;
    const FETCH_TIMEOUT_MS = 15000;

    // These collections are always replaced wholesale (poll payload, override
    // update, flash batch) and nothing mutates an entry in place, so raw state
    // keeps assignment reactivity without proxying every row on each poll.
    let childrenData = $state.raw([]);
    let locationGroups = $state.raw([]);
    let groupsLoaded = $state(false);
    let loaded = $state(false);
    let pollFailed = $state(false);
    let nowMs = $state(Date.now());
    let searchQuery = $state('');
    let hideConfirmed = $state(false);
    let searchOpen = $state(false);
    let urlSearch = $state(window.location.search);
    let overrides = $state.raw({});
    let flashIds = $state.raw({});
    let sheetOpen = $state(false);
    let sheetItems = $state.raw([]);
    let sheetCount = $state(0);
    let badgeJiggle = $state(false);

    let childrenListEl;
    let badgeEl;

    // The sheet is a presentational component; resolve its contract ids here
    // so focus and viewport code does not depend on component refs.
    const sheetElement = () => document.getElementById('overdue-sheet');
    const backdropElement = () =>
        document.getElementById('overdue-sheet-backdrop');

    const confirmingIds = new Set();
    let knownChildIds = new Set();
    let lastFetchParams = null;
    let flashTimeoutId = null;
    let fetchController = null;
    let checkoutsEtag = null;
    let limitPrompted = false;
    let requestSeq = 0;
    let previewBlocked = false;
    let sheetSnapshotIds = new Set();
    let returnFocus = null;
    let bodyScrollLock = null;
    let lastOverdueCount = 0;
    let jiggleTimer = null;

    const FOCUSABLE_SELECTOR = [
        'a[href]',
        'button:not([disabled])',
        'input:not([disabled])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])'
    ].join(',');

    const selection = $derived(readSelection(urlSearch, locationGroups));
    const hasGroupFilter = $derived(selectionHasFilter(selection));

    function isChildOverdue(child, now) {
        return Boolean(
            child.checked_out_at_ms &&
                !isChildConfirmed(child) &&
                isOverdueAt(child.checked_out_at_ms, now)
        );
    }

    // Count without building and sorting the row list. The badge is visible
    // every tick; only the open drawer needs the rows.
    const overdueCount = $derived.by(() => {
        const now = nowMs;
        let count = 0;
        for (const child of childrenData) {
            if (isChildOverdue(child, now)) count += 1;
        }
        return count;
    });

    function getLiveOverdue(now = Date.now()) {
        // childrenData is already ordered newest-first, so filtering preserves
        // the drawer order without sorting.
        return childrenData.filter((child) => isChildOverdue(child, now));
    }

    const visibleChildren = $derived.by(() => {
        let children = childrenData;
        if (hideConfirmed) {
            children = children.filter((child) => !child.checked_out_confirmed_at);
        }
        const query = searchQuery.trim().toLowerCase();
        if (query) {
            children = children.filter((child) => {
                const name =
                    `${child.first_name || ''} ${child.last_name || ''}`.toLowerCase();
                const code = (child.security_code || '').toLowerCase();
                return name.includes(query) || code.includes(query);
            });
        }
        if (selection.isEmpty) return [];
        if (selection.ids.size > 0 || selection.includeUnassigned) {
            children = children.filter((child) => {
                if (child.source === 'manual') return true;
                if (child.location_group_id == null) return selection.includeUnassigned;
                return selection.ids.has(Number(child.location_group_id));
            });
        }
        return children.slice(0, 100);
    });

    const searchActive = $derived(searchQuery.trim().length > 0);
    const clockLabel = $derived(formatClock(nowMs));
    const emptyMessage = $derived(
        searchActive
            ? 'No matching children'
            : hideConfirmed
              ? 'No unconfirmed children'
              : 'No children called yet'
    );

    const everyGroupChecked = $derived(
        allGroupsSelected(selection, locationGroups, groupsLoaded)
    );
    const selectAllLabel = $derived(everyGroupChecked ? 'Deselect all' : 'Select all');

    function isGroupChecked(id) {
        if (selection.isEmpty) return false;
        if (!hasGroupFilter) return true;
        if (id === 'unassigned') return selection.includeUnassigned;
        return selection.ids.has(Number(id));
    }

    function isChildConfirmed(child) {
        const childId = getChildId(child);
        if (!childId) return Boolean(child.checked_out_confirmed_at);
        const entry = overrides[childId];
        if (entry && Date.now() - entry.timestamp <= CONFIRM_OVERRIDE_TTL_MS) {
            return Boolean(entry.confirmed);
        }
        return Boolean(child.checked_out_confirmed_at);
    }

    function pruneOverrides() {
        const entries = Object.entries(overrides);
        if (entries.length === 0) return;
        const now = Date.now();
        let next = overrides;
        let changed = false;
        for (const [childId, entry] of entries) {
            if (now - entry.timestamp > CONFIRM_OVERRIDE_TTL_MS) {
                if (!changed) {
                    next = { ...overrides };
                    changed = true;
                }
                delete next[childId];
            }
        }
        if (changed) overrides = next;
    }

    function setOverride(childId, confirmed) {
        if (!childId) return;
        overrides = {
            ...overrides,
            [childId]: { confirmed: Boolean(confirmed), timestamp: Date.now() }
        };
    }

    function clearOverride(childId) {
        if (!childId || !(childId in overrides)) return;
        const next = { ...overrides };
        delete next[childId];
        overrides = next;
    }

    function reconcileOverrides() {
        const confirmedById = new Map();
        childrenData.forEach((child) => {
            const childId = getChildId(child);
            if (!childId) return;
            confirmedById.set(childId, Boolean(child.checked_out_confirmed_at));
        });
        let next = overrides;
        let changed = false;
        Object.entries(overrides).forEach(([childId, entry]) => {
            const current = confirmedById.get(childId);
            if (typeof current === 'boolean' && current === entry.confirmed) {
                if (!changed) {
                    next = { ...overrides };
                    changed = true;
                }
                delete next[childId];
            }
        });
        if (changed) overrides = next;
    }

    function computeNewChildIds(children) {
        const currentIds = new Set(children.map(getChildId).filter(Boolean));
        const newlyAppeared = new Set();
        if (knownChildIds.size > 0) {
            currentIds.forEach((childId) => {
                if (!knownChildIds.has(childId)) newlyAppeared.add(childId);
            });
        }
        knownChildIds = currentIds;
        return newlyAppeared;
    }

    function clearFlashStyles() {
        flashIds = {};
        if (flashTimeoutId) {
            clearTimeout(flashTimeoutId);
            flashTimeoutId = null;
        }
    }

    function flashNewChildren(ids) {
        flashIds = Object.fromEntries([...ids].map((childId) => [childId, true]));
        if (flashTimeoutId) clearTimeout(flashTimeoutId);
        flashTimeoutId = setTimeout(clearFlashStyles, FLASH_RESET_DELAY_MS);
    }

    function updateSheetCount() {
        if (sheetOpen && !pollFailed) sheetCount = overdueCount;
    }

    function syncSheetFromChildren() {
        if (!sheetOpen || pollFailed) return;
        sheetItems = childrenData
            .filter((child) => sheetSnapshotIds.has(getChildId(child)));
        sheetCount = overdueCount;
    }

    // An invalid limit is replaced for the poll and the page offers to fix the
    // URL once. Declining still polls with the safe value, so a hand-edited link
    // cannot 400 every three seconds.
    function limitForPoll() {
        const params = new URLSearchParams(window.location.search);
        const resolved = resolveLimit(params.get('limit'));
        if (resolved.suggested && !limitPrompted) {
            limitPrompted = true;
            const original = params.get('limit');
            if (
                window.confirm(
                    `This link asks for limit=${original}, which isn't valid. Use ${resolved.suggested} instead?`
                )
            ) {
                params.set('limit', resolved.suggested);
                const query = params.toString();
                history.replaceState(
                    null,
                    '',
                    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
                );
                urlSearch = window.location.search;
            }
        }
        return resolved.limit || String(defaultLimit());
    }

    async function fetchChildrenData({ force = false } = {}) {
        if (previewBlocked) return;
        // The periodic poll must not cancel a request that is still in flight:
        // a response slower than the interval would never complete. Explicit
        // refreshes (filter changes) may cancel and replace the current poll.
        if (fetchController) {
            if (!force) return;
            fetchController.abort();
        }
        const controller = new AbortController();
        fetchController = controller;
        // A stalled request must not wedge the poll loop forever.
        const timeoutId = setTimeout(
            () => controller.abort(),
            FETCH_TIMEOUT_MS
        );
        const seq = ++requestSeq;

        const params = new URLSearchParams(window.location.search);
        const outParams = new URLSearchParams();
        outParams.append('limit', limitForPoll());
        const checkedOutAfter = safeCheckedOutAfter(params.get('checked_out_after'));
        if (checkedOutAfter) outParams.append('checked_out_after', checkedOutAfter);

        const fetchSignature = window.location.search;
        const filterChanged = fetchSignature !== lastFetchParams;

        try {
            const result = await fetchCheckoutsJson(
                `${API_URL}/v1/checkins/checkouts/?${outParams.toString()}`,
                { signal: controller.signal, etag: checkoutsEtag }
            );
            if (seq !== requestSeq) return;
            if (result.etag) checkoutsEtag = result.etag;

            if (result.notModified) {
                // The validator is held in memory, so a 304 means the rows on
                // screen are still correct. Re-apply client-side filters when
                // the URL changed; the clock refreshes relative timestamps.
                pollFailed = false;
                if (filterChanged) {
                    knownChildIds = new Set(
                        childrenData.map(getChildId).filter(Boolean)
                    );
                    clearFlashStyles();
                    lastFetchParams = fetchSignature;
                }
                updateSheetCount();
                return;
            }

            const combined = normalizeCheckoutsResponse(result.data)
                .map((child) => ({
                    ...child,
                    checked_out_at_ms: getCheckedOutTimestamp(child.checked_out_at)
                }))
                .filter((child) => child.checked_out_at_ms)
                .sort(
                    (a, b) =>
                        b.checked_out_at_ms - a.checked_out_at_ms ||
                        compareByCheckoutId(a, b)
                );

            childrenData = reconcileChildren(childrenData, combined);
            pollFailed = false;
            loaded = true;

            if (filterChanged) {
                knownChildIds = new Set(childrenData.map(getChildId).filter(Boolean));
                clearFlashStyles();
                lastFetchParams = fetchSignature;
            } else {
                const newIds = computeNewChildIds(childrenData);
                if (newIds.size > 0) flashNewChildren(newIds);
            }

            reconcileOverrides();
            syncSheetFromChildren();
            updateSheetCount();

            if (DEBUG) console.log(`Fetched ${combined.length} children`);
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (seq !== requestSeq) return;
            if (error instanceof SessionExpiredError) {
                sessionExpiredRedirect();
                return;
            }
            console.error('Error fetching children data:', error);
            // The rows are discarded below, so the old validator no longer
            // matches anything on screen. Fetch a full body on the next poll.
            checkoutsEtag = null;
            childrenData = [];
            pollFailed = true;
            loaded = true;
            // The open drawer deliberately keeps its rows on a failed poll.
        } finally {
            clearTimeout(timeoutId);
            if (fetchController === controller) fetchController = null;
        }
    }

    async function fetchLocationGroups() {
        try {
            const response = await fetch(`${API_URL}/v1/location_groups`, {
                credentials: 'same-origin'
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            const data = await response.json();
            if (Array.isArray(data)) locationGroups = data;
            else if (Array.isArray(data?.location_groups)) locationGroups = data.location_groups;
            else locationGroups = [];
            groupsLoaded = true;
        } catch (error) {
            console.error('Error fetching location groups:', error);
        }
    }

    function requestConfirm(child, confirmed) {
        const childId = getChildId(child);
        if (confirmingIds.has(childId)) return false;

        setOverride(childId, confirmed);

        let endpoint = '';
        if (child.source === 'manual') {
            if (!child.public_id) {
                console.error('Missing public_id for manual confirmation');
                clearOverride(childId);
                return false;
            }
            endpoint = `${API_URL}/v1/checkins/manual-checkins/${encodeURIComponent(child.public_id)}/checked_out_confirmed`;
        } else {
            if (child.source && child.source !== 'planning_center') {
                console.warn(`Skipping confirmation for source: ${child.source}`);
                clearOverride(childId);
                return false;
            }
            if (!child.planning_center_id) {
                console.error('Missing planning_center_id for confirmation');
                clearOverride(childId);
                return false;
            }
            endpoint = `${API_URL}/v1/checkins/${encodeURIComponent(child.planning_center_id)}/checked_out_confirmed`;
        }

        confirmingIds.add(childId);
        updateSheetCount();

        (async () => {
            try {
                const response = await fetch(endpoint, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ confirmed })
                });
                if (!response.ok) {
                    throw new Error(`HTTP error! status: ${response.status}`);
                }
                updateSheetCount();
            } catch (error) {
                console.error('Error confirming checkout:', error);
                clearOverride(childId);
                updateSheetCount();
            } finally {
                confirmingIds.delete(childId);
            }
        })();

        return true;
    }

    function writeGroupParams(ids, includeUnassigned, empty) {
        const params = new URLSearchParams(window.location.search);
        params.delete('location_group_id');
        params.delete('location_group_name');
        params.delete('include_unassigned');
        if (empty) {
            params.append('location_group_id', '');
        } else {
            ids.forEach((id) => params.append('location_group_id', String(id)));
            if (includeUnassigned) params.append('include_unassigned', '1');
        }
        const newSearch = params.toString();
        const newUrl = newSearch ? `?${newSearch}` : window.location.pathname;
        history.replaceState(null, '', newUrl);
        urlSearch = window.location.search;
    }

    function onGroupToggle(id, checked) {
        const allSelected = !selection.isEmpty && !hasGroupFilter;
        const ids = new Set(
            allSelected ? locationGroups.map((group) => Number(group.id)) : selection.ids
        );
        let includeUnassigned = allSelected ? true : selection.includeUnassigned;

        if (id === 'unassigned') {
            includeUnassigned = checked;
        } else if (checked) {
            ids.add(Number(id));
        } else {
            ids.delete(Number(id));
        }

        writeGroupParams(ids, includeUnassigned, ids.size === 0 && !includeUnassigned);
        fetchChildrenData({ force: true });
    }

    function onSelectAll() {
        const params = new URLSearchParams(window.location.search);
        params.delete('location_group_id');
        params.delete('location_group_name');
        params.delete('include_unassigned');
        if (everyGroupChecked) params.append('location_group_id', '');
        const newSearch = params.toString();
        const newUrl = newSearch ? `?${newSearch}` : window.location.pathname;
        history.replaceState(null, '', newUrl);
        urlSearch = window.location.search;
        fetchChildrenData({ force: true });
    }

    async function toggleSearch() {
        if (
            searchOpen &&
            document.getElementById('search-controls')?.contains(document.activeElement)
        ) {
            // The collapsed panel becomes inert; move focus out first or the
            // browser drops it to <body>.
            document
                .getElementById('search-toggle-button')
                ?.focus({ preventScroll: true });
        }
        searchOpen = !searchOpen;
        if (searchOpen) {
            await tick();
            document.getElementById('search-input')?.focus();
        }
    }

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
            } catch {
                // jsdom and some embedders do not implement scrollTo.
            }
        }
    }

    function syncSheetViewport({ lift = true } = {}) {
        if (!sheetElement()) return;
        const viewport = window.visualViewport;
        if (viewport && viewport.scale !== 1) return;
        const viewportHeight = (viewport && viewport.height) || window.innerHeight || 0;
        if (viewportHeight <= 0) return;

        sheetElement().style.maxHeight = `${Math.floor(viewportHeight * 0.8)}px`;
        if (!lift) return;

        const overlap =
            document.documentElement.clientHeight -
            (viewport ? viewport.offsetTop : 0) -
            viewportHeight;
        sheetElement().style.bottom = overlap > 0 ? `${Math.floor(overlap)}px` : '';
    }

    function clampChildrenListScroll() {
        if (!childrenListEl) return;
        const maxScrollTop = Math.max(
            0,
            childrenListEl.scrollHeight - childrenListEl.clientHeight
        );
        if (childrenListEl.scrollTop > maxScrollTop) {
            childrenListEl.scrollTop = maxScrollTop;
        }
    }

    async function openSheet(event) {
        if (!sheetElement() || !backdropElement()) return;
        // Safari/iOS do not focus a button on a pointer tap, so activeElement
        // can still be <body>; the clicked element is the reliable trigger.
        returnFocus = event?.currentTarget || document.activeElement;
        const liveOverdue = getLiveOverdue();
        sheetSnapshotIds = new Set(liveOverdue.map(getChildId).filter(Boolean));
        sheetItems = [...liveOverdue];
        sheetCount = liveOverdue.length;
        sheetOpen = true;
        syncSheetViewport();
        lockBodyScroll();
        await tick();
        sheetElement().focus({ preventScroll: true });
    }

    function isVisibleFocusTarget(element) {
        return Boolean(
            element &&
                element !== document.body &&
                element.isConnected &&
                typeof element.focus === 'function' &&
                !element.closest('[inert]') &&
                element.getClientRects().length > 0
        );
    }

    async function closeSheet() {
        if (!sheetOpen) return;
        sheetOpen = false;
        sheetSnapshotIds = new Set();
        if (sheetElement()) sheetElement().style.bottom = '';
        unlockBodyScroll();
        const target = returnFocus;
        returnFocus = null;
        // Let the reactive update clear inert before focusing a background
        // control. The trigger may also have been hidden by the final
        // confirmation (display:none), so fall back to a visible control.
        await tick();
        const next = isVisibleFocusTarget(target)
            ? target
            : document.getElementById('search-toggle-button');
        if (isVisibleFocusTarget(next)) next.focus({ preventScroll: true });
    }

    function getSheetFocusable() {
        if (!sheetElement()) return [];
        return Array.from(sheetElement().querySelectorAll(FOCUSABLE_SELECTOR)).filter(
            (element) => !element.hidden && element.getClientRects().length > 0
        );
    }

    function onResize() {
        requestAnimationFrame(clampChildrenListScroll);
        requestAnimationFrame(() => {
            if (sheetOpen) syncSheetViewport();
        });
    }

    // Tab wrapping alone does not cover programmatic focus or AT virtual-cursor
    // moves; pull focus back if it lands behind the open dialog.
    function onFocusIn(event) {
        if (!sheetOpen || !sheetElement()) return;
        if (sheetElement().contains(event.target)) return;
        sheetElement().focus({ preventScroll: true });
    }

    function onKeydown(event) {
        if (!sheetOpen) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeSheet();
            return;
        }
        if (event.key !== 'Tab') return;

        const focusable = getSheetFocusable();
        if (focusable.length === 0) {
            event.preventDefault();
            sheetElement()?.focus({ preventScroll: true });
            return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (!sheetElement().contains(active) || active === sheetElement()) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus({ preventScroll: true });
            return;
        }
        if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus({ preventScroll: true });
        }
    }

    async function loadPreviewData(previewChildren) {
        let children;
        if (Array.isArray(previewChildren)) {
            children = previewChildren.map((child) => ({
                ...child,
                checked_out_at_ms:
                    child.checked_out_at_ms ??
                    getCheckedOutTimestamp(child.checked_out_at)
            }));
        } else {
            let createPreviewChildren;
            try {
                // A variable keeps Vite from trying to bundle this dev-only module.
                const previewDataUrl = '/static/dev/preview-data.js';
                ({ createPreviewChildren } = await import(
                    /* @vite-ignore */ previewDataUrl
                ));
            } catch (error) {
                console.warn(
                    'Checkouts preview fixture is unavailable outside dev.',
                    error
                );
                return;
            }
            children = createPreviewChildren();
        }

        previewBlocked = true;
        requestSeq += 1;
        if (fetchController) {
            fetchController.abort();
            fetchController = null;
        }
        clearFlashStyles();
        overrides = {};
        childrenData = children;
        loaded = true;
        pollFailed = false;
        knownChildIds = new Set(childrenData.map(getChildId).filter(Boolean));
        if (sheetOpen) {
            const liveOverdue = getLiveOverdue();
            sheetSnapshotIds = new Set(liveOverdue.map(getChildId).filter(Boolean));
            sheetItems = [...liveOverdue];
            sheetCount = liveOverdue.length;
        }
    }

    function stopJiggle() {
        if (jiggleTimer) {
            clearTimeout(jiggleTimer);
            jiggleTimer = null;
        }
        badgeJiggle = false;
        badgeEl?.classList.remove('overdue-badge-jiggle');
    }

    function startJiggle(restart) {
        if (restart && badgeEl?.classList.contains('overdue-badge-jiggle')) {
            badgeEl.classList.remove('overdue-badge-jiggle');
            void badgeEl.offsetWidth;
        }
        badgeJiggle = true;
        badgeEl?.classList.add('overdue-badge-jiggle');
        if (jiggleTimer) clearTimeout(jiggleTimer);
        jiggleTimer = setTimeout(() => {
            jiggleTimer = null;
            badgeJiggle = false;
            badgeEl?.classList.remove('overdue-badge-jiggle');
        }, 1000);
    }

    $effect(() => {
        const count = overdueCount;
        if (count === 0) {
            lastOverdueCount = 0;
            stopJiggle();
            return;
        }
        if (count > lastOverdueCount) {
            const restart = lastOverdueCount > 0;
            lastOverdueCount = count;
            startJiggle(restart);
            return;
        }
        lastOverdueCount = count;
        stopJiggle();
    });

    // The back/forward cache restores the pre-navigation DOM, including child
    // names and security codes, and response headers cannot reach it. Wipe every
    // render surface before the browser snapshots the page and again on restore.
    function resetBoardState() {
        childrenData = [];
        knownChildIds = new Set();
        lastFetchParams = null;
        clearFlashStyles();
        checkoutsEtag = null;
        overrides = {};
        sheetItems = [];
        sheetCount = 0;
        sheetSnapshotIds = new Set();
        pollFailed = false;
        lastOverdueCount = 0;
        stopJiggle();
        if (sheetOpen) closeSheet();
    }

    function onPagehide(event) {
        if (!event || !event.persisted) return;
        resetBoardState();
    }

    function onPageshow(event) {
        if (!event || !event.persisted) return;
        // Idempotent after pagehide, and the fallback for a browser that
        // restores without firing pagehide with persisted.
        resetBoardState();
        if (fetchController) fetchController.abort();
        fetchController = null;
        fetchChildrenData();
    }

    onMount(() => {
        const pollTimer = setInterval(fetchChildrenData, 3000);
        const clockTimer = setInterval(() => {
            nowMs = Date.now();
            pruneOverrides();
            updateSheetCount();
        }, 1000);

        const visualViewport = window.visualViewport;
        const onVisualViewportResize = () => {
            requestAnimationFrame(() => {
                if (sheetOpen) syncSheetViewport();
            });
        };
        visualViewport?.addEventListener('resize', onVisualViewportResize);

        document.addEventListener('keydown', onKeydown);
        document.addEventListener('focusin', onFocusIn);

        const onPreview = (event) => loadPreviewData(event.detail);
        window.addEventListener('checkouts-preview', onPreview);

        if (typeof window.initKebabMenu === 'function') {
            window.initKebabMenu();
        } else if (
            window.NWKidsKebabMenu &&
            typeof window.NWKidsKebabMenu.initKebabMenu === 'function'
        ) {
            window.NWKidsKebabMenu.initKebabMenu();
        }

        fetchLocationGroups();
        fetchChildrenData();

        return () => {
            clearInterval(pollTimer);
            clearInterval(clockTimer);
            visualViewport?.removeEventListener('resize', onVisualViewportResize);
            document.removeEventListener('keydown', onKeydown);
            document.removeEventListener('focusin', onFocusIn);
            window.removeEventListener('checkouts-preview', onPreview);
            if (fetchController) fetchController.abort();
            if (flashTimeoutId) clearTimeout(flashTimeoutId);
            if (jiggleTimer) clearTimeout(jiggleTimer);
        };
    });
</script>

<svelte:window
    onresize={onResize}
    onpagehide={onPagehide}
    onpageshow={onPageshow}
/>

<!-- Background images -->
<div class="fixed inset-0 z-0 overflow-hidden pointer-events-none">
    <img
        src="/static/img/bg-left.svg"
        alt=""
        class="absolute left-0 bottom-0 h-[300px] w-auto m:h-auto object-cover object-bottom lg:h-auto lg:w-[100%] z-10"
    />
    <img
        src="/static/img/bg-right.svg"
        alt=""
        class="absolute right-0 bottom-0 h-[200px] w-auto m:h-auto object-cover object-bottom lg:h-auto lg:w-[40%] z-0"
    />
</div>

<header
    class="relative flex justify-between items-center w-full z-20 px-6 pt-4 lg:fixed"
    inert={sheetOpen ? true : undefined}
>
    <div class="flex justify-between items-center">
        <a href="/">
            <picture>
                <source type="image/avif" srcset="/static/img/NWKids-logo-320.avif" />
                <source type="image/webp" srcset="/static/img/NWKids-logo-320.webp" />
                <img
                    src="/static/img/NWKids-logo-320.png"
                    alt="NWKids Logo"
                    class="h-16 md:h-24 w-auto"
                />
            </picture>
        </a>
    </div>

    <div
        class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-4xl md:text-6xl font-bold text-gray-800"
    >
        <span id="current-time">{clockLabel}</span>
    </div>

    <div class="hidden lg:block w-16 md:w-24"></div>

    <div class="absolute top-6 right-6 flex items-center gap-2">
        <button
            id="search-toggle-button"
            type="button"
            aria-expanded={searchOpen}
            aria-controls="search-controls"
            aria-label="Toggle search"
            class="cursor-pointer rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
            onclick={toggleSearch}
        >
            <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="2"
                stroke="currentColor"
                class="h-5 w-5 transition-transform duration-300"
                class:rotate-180={searchOpen}
                data-search-toggle-icon
            >
                <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.111-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"
                />
                <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
                />
            </svg>
        </button>

        <div class="relative z-50">
            <button
                id="menu-button"
                type="button"
                aria-haspopup="true"
                aria-expanded="false"
                aria-controls="kebab-menu"
                class="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-sm transition hover:border-slate-300 hover:text-slate-900"
            >
                <span class="sr-only">Open menu</span>
                <svg aria-hidden="true" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <rect x="3" y="4" width="14" height="2" rx="1"></rect>
                    <rect x="3" y="9" width="14" height="2" rx="1"></rect>
                    <rect x="3" y="14" width="14" height="2" rx="1"></rect>
                </svg>
            </button>
            <div
                id="kebab-menu"
                class="absolute right-0 mt-2 hidden w-56 rounded-md border border-slate-200 bg-white py-2 text-sm text-slate-700 shadow-lg z-50"
            >
                {@html menuHtml}
            </div>
        </div>
    </div>
</header>

<!-- Main Content -->
<div
    class="relative z-10 min-h-screen flex flex-col box-border lg:h-screen lg:pt-28 pb-20"
    inert={sheetOpen ? true : undefined}
>
    <div
        class="relative z-10 flex flex-col items-center gap-2 px-4 md:flex-row md:justify-center md:gap-3"
    >
        <div
            id="search-controls"
            class="w-full max-w-md md:flex-1 md:max-w-2xl"
            use:searchPanel={{ expanded: searchOpen, groupsLoaded }}
            aria-hidden={searchOpen ? 'false' : 'true'}
            inert={searchOpen ? undefined : true}
        >
            <div class="overflow-hidden search-controls-panel pb-2 md:pt-4">
                <div
                    class="flex flex-col items-center gap-2 md:flex-row md:items-center md:gap-3"
                >
                    <input
                        id="search-input"
                        type="search"
                        autocomplete="off"
                        placeholder="Search by name or code"
                        class="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-base shadow-sm focus:border-slate-500 focus:outline-none md:flex-1 md:min-w-0"
                        value={searchQuery}
                        oninput={(event) => (searchQuery = event.currentTarget.value)}
                    />
                    <label
                        class="inline-flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-slate-700"
                    >
                        Hide confirmed
                        <span class="relative inline-flex h-5 w-9 shrink-0 items-center">
                            <input
                                id="hide-confirmed-toggle"
                                type="checkbox"
                                role="switch"
                                aria-label="Hide confirmed children"
                                class="peer absolute h-0 w-0 opacity-0"
                                checked={hideConfirmed}
                                onchange={(event) =>
                                    (hideConfirmed = event.currentTarget.checked)}
                            />
                            <span
                                class="pointer-events-none absolute inset-0 rounded-full bg-slate-200 transition-colors duration-200 peer-checked:bg-emerald-500"
                            ></span>
                            <span
                                class="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-200 peer-checked:translate-x-4"
                            ></span>
                        </span>
                    </label>
                </div>
                <div id="location-group-filter" class="mt-3 border-t border-slate-200 pt-3">
                    <div class="flex items-center justify-between mb-2">
                        <span class="text-sm font-medium text-slate-700">Location groups</span>
                        <button
                            id="location-group-select-all"
                            type="button"
                            class="cursor-pointer text-xs font-semibold text-blue-600 hover:text-blue-700"
                            onclick={onSelectAll}
                        >
                            {selectAllLabel}
                        </button>
                    </div>
                    <div id="location-group-checkboxes" class="flex flex-wrap gap-2">
                        {#if groupsLoaded}
                            {#each locationGroups as group (group.id)}
                                <label
                                    class="inline-flex items-center gap-1.5 text-sm cursor-pointer"
                                >
                                    <input
                                        type="checkbox"
                                        data-lg-id={String(group.id)}
                                        class="h-4 w-4 rounded border-slate-300 cursor-pointer"
                                        checked={isGroupChecked(group.id)}
                                        onchange={(event) =>
                                            onGroupToggle(
                                                group.id,
                                                event.currentTarget.checked
                                            )}
                                    />
                                    <span
                                        style={`background-color:${getLocationGroupColor(group.id)}`}
                                        class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"
                                    ></span>
                                    {group.name}
                                </label>
                            {/each}
                            <label class="inline-flex items-center gap-1.5 text-sm cursor-pointer">
                                <input
                                    type="checkbox"
                                    data-lg-id="unassigned"
                                    class="h-4 w-4 rounded border-slate-300 cursor-pointer"
                                    checked={isGroupChecked('unassigned')}
                                    onchange={(event) =>
                                        onGroupToggle('unassigned', event.currentTarget.checked)}
                                />
                                <span
                                    style={`background-color:${getLocationGroupColor(null)}`}
                                    class="inline-block h-3 w-3 rounded-sm border border-black/10 shrink-0"
                                ></span>
                                Unassigned
                            </label>
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    </div>

    <!-- Scrollable children list (list on mobile, grid on desktop) -->
    <div
        id="children-list"
        bind:this={childrenListEl}
        class="grid grid-cols-1 gap-3 px-4 py-4 md:grid-cols-2 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:content-start lg:grid-cols-3"
    >
        {#if pollFailed}
            <div class="text-center text-red-500 py-8">
                Error loading data. Please try again.
            </div>
        {:else if !loaded}
            <div class="text-center text-gray-500 py-8">Loading children data...</div>
        {:else if visibleChildren.length === 0}
            <div class="text-center py-12 text-3xl text-slate-500">{emptyMessage}</div>
        {:else}
            {#each visibleChildren as child (getChildKey(child))}
                <ChildCard
                    {child}
                    {nowMs}
                    confirmed={isChildConfirmed(child)}
                    flash={Boolean(flashIds[getChildId(child)])}
                    onRequestConfirm={requestConfirm}
                />
            {/each}
        {/if}
    </div>
</div>

<!-- Overdue floating badge (phone-friendly, zero cost when no overdue) -->
<button
    id="overdue-badge"
    bind:this={badgeEl}
    type="button"
    inert={sheetOpen ? true : undefined}
    class="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 rounded-full bg-red-600 text-white px-5 py-2.5 text-sm font-bold shadow-[0_4px_12px_rgba(0,0,0,0.3)] hover:bg-red-700 active:bg-red-700 transition-colors cursor-pointer whitespace-nowrap w-max"
    class:hidden={overdueCount === 0}
    class:overdue-badge-jiggle={badgeJiggle}
    aria-label={overdueCount > 0
        ? `${overdueCount} overdue checkouts, tap to view`
        : 'No overdue checkouts'}
    onclick={openSheet}
>
    {overdueCount > 0 ? `${overdueCount} overdue. Tap to view` : 'overdue'}
</button>

<OverdueSheet
    open={sheetOpen}
    items={sheetItems}
    count={sheetCount}
    {nowMs}
    {locationGroups}
    {isChildConfirmed}
    onRequestConfirm={requestConfirm}
    onClose={closeSheet}
/>
