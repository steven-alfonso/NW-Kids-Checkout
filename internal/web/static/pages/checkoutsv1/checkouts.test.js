import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { stubJsdomGaps } from '../../../../../test-support/jsdom-shims.js';

const scriptPath = path.resolve(process.cwd(), 'internal/web/static/pages/checkoutsv1/checkouts.js');
const script = fs.readFileSync(scriptPath, 'utf8');
const apiScriptPath = path.resolve(process.cwd(), 'internal/web/static/js/api.js');
const apiScript = fs.readFileSync(apiScriptPath, 'utf8');
const morphdomScriptPath = path.resolve(process.cwd(), 'internal/web/static/js/morphdom-umd.min.js');
const morphdomScript = fs.readFileSync(morphdomScriptPath, 'utf8');
const exposeInternals = `
window.__test = {
    setChildrenData: (value) => { childrenData = value; },
    setDom: () => {
        dom.childrenList = document.getElementById('children-list');
    },
    syncConfirmedStates: () => syncConfirmedStates(),
    updateUI: () => updateUI(),
    // The real 1s tick, rather than updateTimes() alone: exercising the tick is
    // what production actually does between polls.
    updateAllTimes: () => updateAllTimes(),
    setConfirmationOverride: (childId, confirmed) => setConfirmationOverride(childId, confirmed),
    setSearchQuery: (query) => setSearchQuery(query),
    setHideConfirmed: (hidden) => setHideConfirmed(hidden),
    getVisibleChildren: () => getVisibleChildren(),
    getChildrenData: () => childrenData,
    computeNewChildIds: (children) => computeNewChildIds(children),
    getFlashChildIds: () => flashChildIds,
    setFlashChildIds: (ids) => { flashChildIds = ids; },
    clearFlashStyles: () => clearFlashStyles(),
    isVisibleFocusTarget: (element) => isVisibleFocusTarget(element),
    handlePageshow: (event) => handlePageshow(event)
};
`;

function loadWindow({ html, url = 'http://localhost/', fetchImpl, navigationLog } = {}) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (error) => {
        // jsdom cannot follow a cross-document navigation, so a redirect shows
        // up here. The test collects it instead of letting it print.
        if (error.message.includes('Not implemented: navigation')) {
            if (navigationLog) navigationLog.push(error.message);
            return;
        }
        console.error(error);
    });
    const dom = new JSDOM(html || '<!doctype html><html><body></body></html>', {
        runScripts: 'dangerously',
        url,
        virtualConsole
    });
    dom.window.fetch = fetchImpl || (async () => ({
        ok: true,
        json: async () => [],
        text: async () => ''
    }));
    dom.window.setInterval = () => 0;
    dom.window.requestAnimationFrame = () => 0;
    // The server injects this into the page shell before the scripts run.
    dom.window.NWKidsConfig = {
        maxCheckedOutAfterMs: 24 * 60 * 60 * 1000,
        maxLimit: 1000,
        defaultLimit: 100,
        checkedOutAfterBypass: false
    };
    // Before eval, so the script below captures the stub rather than jsdom's
    // unimplemented window.scrollTo, which prints "Not implemented" to stderr
    // every time the overdue sheet opens or closes.
    stubJsdomGaps(dom);
    dom.window.eval(morphdomScript);
    dom.window.eval(apiScript);
    dom.window.eval(`${script}\n${exposeInternals}`);
    return dom.window;
}

function pcChild(id) {
    return {
        source: 'planning_center',
        planning_center_id: id,
        first_name: id,
        last_name: 'X',
        security_code: id,
        location_group_id: 1,
        checked_out_at: new Date().toISOString()
    };
}

function childrenListWindow() {
    return loadWindow({ html: '<!doctype html><html><body><div id="children-list"></div></body></html>' });
}

function locationGroupWindow() {
    return loadWindow({ html: `<!doctype html><html><body>
        <div id="children-list"></div>
        <div id="location-group-filter">
            <div class="flex items-center justify-between mb-2">
                <span class="text-sm font-medium text-slate-700">Location groups</span>
                <button id="location-group-select-all" type="button">Select all</button>
            </div>
            <div id="location-group-checkboxes"></div>
        </div>
    </body></html>` });
}

function cardFor(window, id) {
    return window.document.querySelector(`.child-time[data-child-id="${id}"]`).closest('.bg-white.rounded-lg');
}

function boardWithFlashedChild(window) {
    window.__test.setChildrenData([pcChild('a'), pcChild('b')]);
    window.__test.updateUI();
    window.__test.setChildrenData([pcChild('d'), pcChild('a'), pcChild('b')]);
    window.__test.setFlashChildIds(new Set(['pc:d']));
    window.__test.updateUI();
}

describe('checkoutsv1/checkouts', () => {
    it('exposes core helper functions', () => {
        const window = loadWindow();
        expect(typeof window.getChildId).toBe('function');
        expect(typeof window.normalizeCheckoutsResponse).toBe('function');
        expect(typeof window.getCheckedOutTimestamp).toBe('function');
        expect(typeof window.calculateMinutesAgoFromTimestamp).toBe('function');
        expect(typeof window.renderChildren).toBe('function');
    });

    it('builds child ids by source', () => {
        const window = loadWindow();
        expect(window.getChildId({ source: 'manual', public_id: '123' })).toBe('manual:123');
        expect(window.getChildId({ source: 'manual' })).toBe('');
        expect(window.getChildId({ source: 'planning_center', planning_center_id: 'pc-1' })).toBe('pc:pc-1');
        expect(window.getChildId({ planning_center_id: 'pc-2' })).toBe('pc:pc-2');
        expect(window.getChildId({ public_id: 'pub-1' })).toBe('public:pub-1');
    });

    it('normalizes checkout payloads into a single list', () => {
        const window = loadWindow();
        const combined = window.normalizeCheckoutsResponse({
            checkins: [{ id: 'a' }],
            manual_checkins: [{ id: 'b' }]
        });
        expect(combined).toEqual([{ id: 'a' }, { id: 'b' }]);

        const nested = window.normalizeCheckoutsResponse({
            checkins: { checkins: [{ id: 'c' }] },
            manual_checkins: { checkins: [{ id: 'd' }] }
        });
        expect(nested).toEqual([{ id: 'c' }, { id: 'd' }]);
    });

    it('parses timestamps and formats minutes ago', () => {
        const window = loadWindow();
        const ts = window.getCheckedOutTimestamp('2024-01-01T00:00:00Z');
        expect(ts).toBe(Date.parse('2024-01-01T00:00:00Z'));
        expect(window.getCheckedOutTimestamp('not-a-date')).toBe(0);
        expect(window.calculateMinutesAgoFromTimestamp(0, 123)).toBe('0 min ago');
        expect(window.calculateMinutesAgoFromTimestamp(2 * 60 * 1000, 5 * 60 * 1000)).toBe('3 min ago');
    });

    it('renders children with escaped text, ids, manual star, and timing', () => {
        const window = loadWindow();
        const html = window.renderChildren([
            {
                first_name: '<Ada>',
                last_name: 'Lovelace',
                security_code: '1234',
                checked_out_at_ms: 3 * 60 * 1000,
                checked_out_confirmed_at: '2024-01-01T00:05:00Z',
                planning_center_id: 'pc-1',
                public_id: 'pub-1',
                source: 'manual'
            },
            {
                first_name: 'Sam',
                last_name: '<Test>',
                security_code: '9999',
                checked_out_at_ms: 60 * 1000,
                planning_center_id: '11',
                source: 'planning_center'
            }
        ], 5 * 60 * 1000);

        expect(html).toContain('&lt;Ada&gt;');
        expect(html).toContain('/static/img/star.svg');
        expect(html).toContain('data-confirmed-state="confirmed"');
        expect(html).toContain('data-child-id="manual:pub-1"');
        expect(html).toContain('---');
        expect(html).toContain('data-child-id="pc:11"');
        expect(html).toContain('&lt;Test&gt;');
        expect(html).toContain('2 min ago');
    });

    it('renders child card markup without whitespace text nodes', () => {
        const window = loadWindow();
        const container = window.document.createElement('div');
        container.innerHTML = window.renderChildren([pcChild('a'), pcChild('b')], Date.now());

        expect(container.children).toHaveLength(2);
        const walker = window.document.createTreeWalker(container, window.NodeFilter.SHOW_TEXT);
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(walker.currentNode);
        expect(textNodes.length).toBeGreaterThan(0);
        for (const node of textNodes) {
            expect(node.nodeValue.trim()).not.toBe('');
        }
    });

    it('steps pill color green to yellow at 4 min and red at 8 min', () => {
        const window = loadWindow();
        const base = 1000;
        const at = (minutes) => base + minutes * 60 * 1000;
        expect(window.getTimePillClass(base, false, at(0))).toBe('bg-green-500');
        expect(window.getTimePillClass(base, false, at(3))).toBe('bg-green-500');
        expect(window.getTimePillClass(base, false, at(4))).toBe('bg-yellow-500');
        expect(window.getTimePillClass(base, false, at(7))).toBe('bg-yellow-500');
        expect(window.getTimePillClass(base, false, at(8))).toBe('bg-red-500');
        expect(window.getTimePillClass(base, false, at(30))).toBe('bg-red-500');
    });

    it('uses gray for confirmed checkouts and green when no timestamp', () => {
        const window = loadWindow();
        expect(window.getTimePillClass(0, true, 30 * 60 * 1000)).toBe('bg-gray-400');
        expect(window.getTimePillClass(0, true, 0)).toBe('bg-gray-400');
        expect(window.getTimePillClass(0, false, Date.now())).toBe('bg-green-500');
    });

    it('swaps the pill class when confirmed state changes', () => {
        const html = `<!doctype html>
            <html>
                <body>
                    <div id="children-list">
                        <div class="child-time bg-green-500" data-child-id="pc:11">0 min ago</div>
                    </div>
                </body>
            </html>`;
        const window = loadWindow({ html });
        const pill = window.document.querySelector('.child-time');
        const child = {
            source: 'planning_center',
            planning_center_id: '11',
            checked_out_at_ms: 1000,
            checked_out_confirmed_at: null
        };

        window.applyPillColor(pill, child, true, Date.now());
        expect(pill.className).toContain('bg-gray-400');
        expect(pill.className).not.toContain('bg-green-500');

        window.applyPillColor(pill, child, false, 1000);
        expect(pill.className).toContain('bg-green-500');
        expect(pill.className).not.toContain('bg-gray-400');
    });

    it('renders pill with stepped background class', () => {
        const window = loadWindow();
        const html = window.renderChildren([
            {
                first_name: 'Ada',
                last_name: 'Lovelace',
                security_code: '1234',
                checked_out_at_ms: 3 * 60 * 1000,
                checked_out_confirmed_at: '2024-01-01T00:05:00Z',
                planning_center_id: 'pc-1',
                source: 'planning_center'
            },
            {
                first_name: 'Sam',
                last_name: 'Test',
                security_code: '9999',
                checked_out_at_ms: 60 * 1000,
                planning_center_id: '11',
                source: 'planning_center'
            }
        ], 5 * 60 * 1000);

        expect(html).toContain('bg-gray-400');
        expect(html).toContain('bg-yellow-500');
        expect(html).toContain('transition-colors');
        // bar uses inline background-color; pill still uses bg-* classes
        expect(html).toContain('background-color:');
        expect(html).toContain('aria-hidden="true"');
    });

    it('renders empty state when no checkouts are active', () => {
        const window = loadWindow();
        const html = window.renderChildren([], Date.now());
        expect(html).toContain('No children called yet');
    });

    it('shows error state in children list on fetch error', async () => {
        const html = `<!doctype html>
            <html>
                <body>
                    <div id="children-list">
                        <div class="child-time" data-child-id="pc:1">5 min ago</div>
                    </div>
                </body>
            </html>`;
        const window = loadWindow({
            html,
            fetchImpl: async () => {
                throw new Error('offline');
            }
        });

        const originalConsoleError = window.console.error;
        window.console.error = () => { };

        try {
            await window.fetchChildrenData();
        } finally {
            window.console.error = originalConsoleError;
        }

        expect(window.document.getElementById('children-list').innerHTML)
            .toContain('Error loading data. Please try again.');
    });

    it('keeps confirmation overrides applied until data catches up', () => {
        const html = `<!doctype html>
            <html>
                <body>
                    <div id="children-list">
                        <label data-confirmed-label data-confirmed-state="unconfirmed">
                            <input type="checkbox" class="child-confirmed-checkbox" data-child-id="manual:pub-1">
                        </label>
                    </div>
                </body>
            </html>`;
        const window = loadWindow({ html });

        window.__test.setDom();
        window.__test.setChildrenData([
            {
                source: 'manual',
                public_id: 'pub-1',
                checked_out_confirmed_at: null,
                checked_out_at: '2024-01-01T00:00:00Z'
            }
        ]);

        window.__test.setConfirmationOverride('manual:pub-1', true);
        window.__test.syncConfirmedStates();

        const checkboxes = window.document.querySelectorAll('.child-confirmed-checkbox');
        checkboxes.forEach((checkbox) => {
            expect(checkbox.checked).toBe(true);
            const label = checkbox.closest('[data-confirmed-label]');
            expect(label?.dataset.confirmedState).toBe('confirmed');
        });
    });

    it('filters visible children by name and code', () => {
        const window = loadWindow();
        window.__test.setChildrenData([
            { id: 'pc:1', first_name: 'Alice', last_name: 'Smith', security_code: '1234', source: 'planning_center' },
            { id: 'pc:2', first_name: 'Bob', last_name: 'Jones', security_code: '5678', source: 'planning_center' }
        ]);
        window.__test.setSearchQuery('ali');
        expect(window.__test.getVisibleChildren().map((c) => c.id)).toEqual(['pc:1']);
        window.__test.setSearchQuery('5678');
        expect(window.__test.getVisibleChildren().map((c) => c.id)).toEqual(['pc:2']);
        window.__test.setSearchQuery('');
        expect(window.__test.getVisibleChildren()).toHaveLength(2);
    });

    it('renders no-matching message for empty search results', () => {
        const window = loadWindow({ html: '<!doctype html><html><body><ul id="children-list"></ul></body></html>' });
        window.__test.setChildrenData([]);
        window.__test.setDom();
        window.__test.setSearchQuery('zzz');
        expect(window.document.getElementById('children-list').innerHTML).toContain('No matching children');
    });

    it('setHideConfirmed filters confirmed children from view without deleting them', () => {
        const window = loadWindow();
        window.__test.setChildrenData([
            { id: 'pc:1', first_name: 'A', last_name: 'B', security_code: '1', source: 'planning_center', checked_out_confirmed_at: '2026-08-18T10:00:00Z' },
            { id: 'pc:2', first_name: 'C', last_name: 'D', security_code: '2', source: 'planning_center', checked_out_confirmed_at: null }
        ]);
        window.__test.setHideConfirmed(true);
        const visible = window.__test.getVisibleChildren();
        expect(visible.map((c) => c.id)).toEqual(['pc:2']);
        expect(window.__test.getChildrenData()).toHaveLength(2);
    });

    it('setHideConfirmed(false) shows confirmed children again', () => {
        const window = loadWindow();
        window.__test.setChildrenData([
            { id: 'pc:1', first_name: 'A', last_name: 'B', security_code: '1', source: 'planning_center', checked_out_confirmed_at: '2026-08-18T10:00:00Z' },
            { id: 'pc:2', first_name: 'C', last_name: 'D', security_code: '2', source: 'planning_center', checked_out_confirmed_at: null }
        ]);
        window.__test.setHideConfirmed(true);
        window.__test.setHideConfirmed(false);
        expect(window.__test.getVisibleChildren()).toHaveLength(2);
    });

    function hideConfirmedToggleWindow() {
        return loadWindow({ html: '<!doctype html><html><body><input id="hide-confirmed-toggle" type="checkbox" role="switch" aria-label="Hide confirmed children"></body></html>' });
    }

    it('setHideConfirmed keeps the hide-confirmed toggle checked state in sync', () => {
        const window = hideConfirmedToggleWindow();
        const toggle = window.document.getElementById('hide-confirmed-toggle');

        window.__test.setHideConfirmed(true);
        expect(toggle.checked).toBe(true);

        window.__test.setHideConfirmed(false);
        expect(toggle.checked).toBe(false);
    });

    it('changing the hide-confirmed toggle updates the confirmed filter', () => {
        const window = hideConfirmedToggleWindow();
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        window.__test.setChildrenData([
            { id: 'pc:1', first_name: 'A', last_name: 'B', security_code: '1', source: 'planning_center', checked_out_confirmed_at: '2026-08-18T10:00:00Z' },
            { id: 'pc:2', first_name: 'C', last_name: 'D', security_code: '2', source: 'planning_center', checked_out_confirmed_at: null }
        ]);

        const toggle = window.document.getElementById('hide-confirmed-toggle');
        toggle.checked = true;
        toggle.dispatchEvent(new window.Event('change'));
        expect(window.__test.getVisibleChildren().map((c) => c.id)).toEqual(['pc:2']);

        toggle.checked = false;
        toggle.dispatchEvent(new window.Event('change'));
        expect(window.__test.getVisibleChildren()).toHaveLength(2);
    });

    it('search toggle button expands and collapses the search controls', () => {
        const window = loadWindow({
            html: '<!doctype html><html><body><button id="search-toggle-button" aria-expanded="false" aria-controls="search-controls"><svg data-search-toggle-icon></svg></button><div id="search-controls" class="w-full max-w-md"></div></body></html>'
        });
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        const toggle = window.document.getElementById('search-toggle-button');
        const controls = window.document.getElementById('search-controls');
        const icon = toggle.querySelector('[data-search-toggle-icon]');

        expect(controls.classList.contains('is-expanded')).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(icon.classList.contains('rotate-180')).toBe(false);

        toggle.click();
        expect(controls.classList.contains('is-expanded')).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(icon.classList.contains('rotate-180')).toBe(true);

        toggle.click();
        expect(controls.classList.contains('is-expanded')).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(icon.classList.contains('rotate-180')).toBe(false);
    });

    it('re-measures expanded search controls height on window resize', () => {
        const window = loadWindow({
            html: '<!doctype html><html><body><button id="search-toggle-button" aria-expanded="false"><svg data-search-toggle-icon></svg></button><div id="search-controls"></div></body></html>'
        });
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        const toggle = window.document.getElementById('search-toggle-button');
        const controls = window.document.getElementById('search-controls');

        toggle.click();
        const measuredHeight = controls.style.height;

        controls.style.height = '123px';
        window.dispatchEvent(new window.Event('resize'));
        expect(controls.style.height).toBe(measuredHeight);

        toggle.click();
        controls.style.height = '456px';
        window.dispatchEvent(new window.Event('resize'));
        expect(controls.style.height).toBe('456px');
    });

    it('keeps the collapsed search controls out of the tab order with inert and aria-hidden', () => {
        const window = loadWindow({
            html: `<!doctype html><html><body>
                <button id="search-toggle-button" aria-expanded="false" aria-controls="search-controls"><svg data-search-toggle-icon></svg></button>
                <div id="search-controls" inert aria-hidden="true">
                    <input id="search-input" type="search">
                    <input id="hide-confirmed-toggle" type="checkbox" role="switch">
                </div>
            </body></html>`
        });
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        const toggle = window.document.getElementById('search-toggle-button');
        const controls = window.document.getElementById('search-controls');
        const input = window.document.getElementById('search-input');

        // The shipped page starts collapsed, so the first paint must already be
        // out of the tab ring -- height:0/opacity:0 hides it visually only.
        expect(controls.hasAttribute('inert')).toBe(true);
        expect(controls.getAttribute('aria-hidden')).toBe('true');

        toggle.click();
        expect(controls.hasAttribute('inert')).toBe(false);
        expect(controls.getAttribute('aria-hidden')).toBe('false');
        expect(window.document.activeElement).toBe(input);

        toggle.click();
        expect(controls.hasAttribute('inert')).toBe(true);
        expect(controls.getAttribute('aria-hidden')).toBe('true');
        // Collapsing around a focused control hands focus to the toggle rather
        // than letting inert drop it on <body>.
        expect(window.document.activeElement).toBe(toggle);
    });

    it('re-measures the expanded search controls when location groups arrive late', () => {
        const window = loadWindow({
            html: `<!doctype html><html><body>
                <button id="search-toggle-button" aria-expanded="false" aria-controls="search-controls"><svg data-search-toggle-icon></svg></button>
                <div id="search-controls">
                    <div class="search-controls-panel">
                        <input id="search-input" type="search">
                        <div id="location-group-checkboxes"></div>
                    </div>
                </div>
            </body></html>`
        });
        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        const toggle = window.document.getElementById('search-toggle-button');
        const controls = window.document.getElementById('search-controls');

        let scrollHeight = 120;
        Object.defineProperty(controls, 'scrollHeight', {
            configurable: true,
            get: () => scrollHeight
        });

        toggle.click();
        expect(controls.style.height).toBe('120px');

        // The groups fetch runs in parallel with the checkouts fetch. If it
        // lands after the expand, the new checkboxes must not stay clipped by
        // the fixed pixel height measured before they existed.
        scrollHeight = 240;
        window.renderLocationGroupSettings([{ id: 1, name: 'Nursery' }]);
        expect(controls.querySelectorAll('#location-group-checkboxes input').length).toBe(2);
        expect(controls.style.height).toBe('240px');

        toggle.click();
        scrollHeight = 300;
        window.renderLocationGroupSettings([{ id: 1, name: 'Nursery' }, { id: 2, name: 'Toddlers' }]);
        expect(controls.style.height).toBe('0px');
    });

    it('renders no-unconfirmed message when hiding confirmed empties the board', () => {
        const window = loadWindow();
        window.__test.setChildrenData([
            { id: 'pc:1', first_name: 'A', last_name: 'B', security_code: '1', source: 'planning_center', checked_out_confirmed_at: '2026-08-18T10:00:00Z' }
        ]);
        window.__test.setHideConfirmed(true);
        const html = window.renderChildren(window.__test.getVisibleChildren(), Date.now(), false);
        expect(html).toContain('No unconfirmed children');
    });

    it('computeNewChildIds seeds on first call and detects later additions', () => {
        const window = loadWindow();
        const pc1 = { source: 'planning_center', planning_center_id: 'pc1' };
        const pc2 = { source: 'planning_center', planning_center_id: 'pc2' };
        const first = window.__test.computeNewChildIds([pc1]);
        expect(first.size).toBe(0);
        const second = window.__test.computeNewChildIds([pc1, pc2]);
        expect(Array.from(second)).toEqual(['pc:pc2']);
    });

    it('does not flash children when the location group filter changes', async () => {
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            url: 'http://localhost/?location_group_id=1',
            fetchImpl: async (url) => {
                if (String(url).includes('location_group_id=1')) {
                    return { ok: true, json: async () => [pcChild('a')] };
                }
                if (String(url).includes('location_group_id=2')) {
                    return { ok: true, json: async () => [pcChild('b'), pcChild('c')] };
                }
                return { ok: true, json: async () => [] };
            }
        });
        await w.fetchChildrenData();
        expect(w.__test.getFlashChildIds().size).toBe(0);

        w.history.replaceState(null, '', '?location_group_id=2');
        await w.fetchChildrenData();

        expect(w.__test.getFlashChildIds().size).toBe(0);
        expect(w.document.querySelectorAll('.child-card-flash').length).toBe(0);
    });

    it('still flashes net-new children when the filter is unchanged', async () => {
        const children = [pcChild('a'), pcChild('b')];
        const w = loadWindow({
            url: 'http://localhost/?location_group_id=1',
            fetchImpl: async () => ({ ok: true, json: async () => children.slice() })
        });
        await w.fetchChildrenData();
        expect(w.__test.getFlashChildIds().size).toBe(0);

        children.push(pcChild('c'));
        await w.fetchChildrenData();

        expect(Array.from(w.__test.getFlashChildIds())).toEqual(['pc:c']);
    });

    it('clears an in-flight flash when the filter changes', async () => {
        const children = [pcChild('a'), pcChild('b')];
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            url: 'http://localhost/?location_group_id=1',
            fetchImpl: async () => ({ ok: true, json: async () => children.slice() })
        });
        await w.fetchChildrenData();
        children.push(pcChild('d'));
        await w.fetchChildrenData();
        expect(Array.from(w.__test.getFlashChildIds())).toEqual(['pc:d']);

        w.history.replaceState(null, '', '?location_group_id=2');
        await w.fetchChildrenData();
        expect(w.__test.getFlashChildIds().size).toBe(0);
    });

    it('omits a checked_out_after the API would reject', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?checked_out_after=-31000m',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        await w.fetchChildrenData();
        const pollUrl = urls.find((url) => url.includes('/v1/checkins/checkouts'));
        expect(pollUrl).toBeDefined();
        expect(pollUrl).not.toContain('checked_out_after');
    });

    it('forwards a checked_out_after inside the window', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?checked_out_after=-31m',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        await w.fetchChildrenData();
        const pollUrl = urls.find((url) => url.includes('/v1/checkins/checkouts'));
        expect(pollUrl).toContain('checked_out_after=-31m');
    });

    it('uses the default limit the server injected when the URL omits one', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        w.NWKidsConfig = { ...w.NWKidsConfig, defaultLimit: 50 };
        await w.fetchChildrenData();
        const pollUrl = urls.find((url) => url.includes('/v1/checkins/checkouts'));
        expect(pollUrl).toContain('limit=50');
    });

    it('prompts only once across polls', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?limit=0',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        let prompts = 0;
        w.confirm = () => { prompts += 1; return false; };
        await w.fetchChildrenData();
        await w.fetchChildrenData();
        expect(prompts).toBe(1);
        const polls = urls.filter((url) => url.includes('/v1/checkins/checkouts'));
        expect(polls).toHaveLength(2);
        expect(polls[1]).toContain('limit=100');
    });

    it('uses the rewritten URL on the next poll after accepting', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?limit=abc',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        w.confirm = () => true;
        await w.fetchChildrenData();
        await w.fetchChildrenData();
        const polls = urls.filter((url) => url.includes('/v1/checkins/checkouts'));
        expect(polls).toHaveLength(2);
        expect(polls[0]).toContain('limit=100');
        expect(polls[1]).toContain('limit=100');
        expect(w.location.search).toContain('limit=100');
    });

    it('does not prompt when the URL limit is valid', async () => {
        const w = loadWindow({
            url: 'http://localhost/?limit=50',
            fetchImpl: async () => ({ ok: true, json: async () => [] })
        });
        let prompts = 0;
        w.confirm = () => { prompts += 1; return false; };
        await w.fetchChildrenData();
        expect(prompts).toBe(0);
    });

    it('uses the default limit when the URL limit is invalid and the user accepts', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?limit=abc',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        w.confirm = () => true;
        await w.fetchChildrenData();
        const pollUrl = urls.find((url) => url.includes('/v1/checkins/checkouts'));
        expect(pollUrl).toContain('limit=100');
        expect(w.location.search).toContain('limit=100');
    });

    it('clamps an oversized limit and keeps the URL when the user declines', async () => {
        const urls = [];
        const w = loadWindow({
            url: 'http://localhost/?limit=5000',
            fetchImpl: async (url) => {
                urls.push(String(url));
                return { ok: true, json: async () => [] };
            }
        });
        w.confirm = () => false;
        await w.fetchChildrenData();
        const pollUrl = urls.find((url) => url.includes('/v1/checkins/checkouts'));
        expect(pollUrl).toContain('limit=1000');
        expect(w.location.search).toContain('limit=5000');
    });

    it('renders child-card-flash class for flashing ids', () => {
        const window = loadWindow();
        const child = pcChild('pc1');
        const html = window.renderChildren([child], Date.now(), false);
        expect(html).not.toContain('child-card-flash');
        window.__test.setFlashChildIds(new Set(['pc:pc1']));
        const flashing = window.renderChildren([child], Date.now(), false);
        expect(flashing).toContain('child-card-flash');
    });

    it('clearFlashStyles removes flash class from the board and resets flash ids', () => {
        const window = childrenListWindow();
        window.__test.setChildrenData([pcChild('pc1')]);
        window.__test.setDom();
        window.__test.setFlashChildIds(new Set(['pc:pc1']));
        window.__test.updateUI();
        expect(window.document.querySelector('.child-card-flash')).not.toBeNull();
        window.__test.clearFlashStyles();
        expect(window.document.querySelector('.child-card-flash')).toBeNull();
        expect(window.__test.getFlashChildIds().size).toBe(0);
    });

    it('strips stale flash classes before morphing so a new child re-flashes', () => {
        const window = childrenListWindow();
        window.__test.setDom();
        boardWithFlashedChild(window);
        expect(cardFor(window, 'pc:d').className).toContain('child-card-flash');
        let classesAtMorph = null;
        const realMorphdom = window.morphdom;
        window.morphdom = (target, template, opts) => {
            classesAtMorph = [...target.querySelectorAll('.bg-white.rounded-lg')].map((el) => el.className);
            realMorphdom(target, template, opts);
        };
        window.__test.setChildrenData([pcChild('e'), pcChild('d'), pcChild('a'), pcChild('b')]);
        window.__test.setFlashChildIds(new Set(['pc:e']));
        window.__test.updateUI();
        expect(classesAtMorph.length).toBeGreaterThan(0);
        expect(classesAtMorph.every((className) => !className.includes('child-card-flash'))).toBe(true);
    });

    it('forces a reflow after clearing stale flash classes so the animation restarts', () => {
        const window = childrenListWindow();
        window.__test.setDom();
        boardWithFlashedChild(window);
        expect(cardFor(window, 'pc:d').className).toContain('child-card-flash');
        let reflowCount = 0;
        Object.defineProperty(window.document.getElementById('children-list'), 'offsetHeight', {
            configurable: true,
            get: () => {
                reflowCount += 1;
                return 0;
            }
        });
        window.__test.setChildrenData([pcChild('e'), pcChild('d'), pcChild('a'), pcChild('b')]);
        window.__test.setFlashChildIds(new Set(['pc:e']));
        window.__test.updateUI();
        expect(reflowCount).toBeGreaterThan(0);
    });

    it('maps location_group_id deterministically to Paul Tol muted, gray for null', () => {
        const w = loadWindow();
        expect(w.getLocationGroupColor(null)).toBe('#9CA3AF');
        expect(w.getLocationGroupColor(undefined)).toBe('#9CA3AF');
        const c1 = w.getLocationGroupColor(1);
        expect(c1).toBe(w.getLocationGroupColor(1));
        expect(w.PAUL_TOL_MUTED).not.toContain('#9CA3AF');
        expect(w.getLocationGroupColor(2)).not.toBe(c1);
    });

    it('renders color bar matching location_group_id', () => {
        const w = loadWindow();
        const html = w.renderChildren([{ first_name: 'A', last_name: 'B', location_group_id: 1, planning_center_id: '1', checked_out_at_ms: Date.now() }], Date.now());
        expect(html).toContain('background-color:' + w.getLocationGroupColor(1));
        expect(html).toContain('width:6px');
        expect(html).toContain('flex-shrink:0');
        expect(html).toContain('aria-hidden="true"');
        expect(html).toContain('rounded-l-lg');
        expect(html).not.toContain('overflow-hidden');
        expect(html).toContain('flex-1');
        const htmlNull = w.renderChildren([{ first_name: 'C', last_name: 'D', location_group_id: null, planning_center_id: '2', checked_out_at_ms: Date.now() }], Date.now());
        expect(htmlNull).toContain('#9CA3AF');
        expect(htmlNull).toContain('background-color:#9CA3AF');
    });

    it('renders color bar with flash class on outer container', () => {
        const w = loadWindow();
        w.__test.setFlashChildIds(new Set(['pc:1']));
        const html = w.renderChildren([{ first_name: 'A', last_name: 'B', location_group_id: 1, planning_center_id: '1', checked_out_at_ms: Date.now() }], Date.now());
        expect(html).toContain('child-card-flash');
        expect(html).toContain('flex child-card-flash');
    });

    it('syncLocationGroupUIFromURL Select All toggles text and hides/shows children', async () => {
        const w = locationGroupWindow();
        w.fetchChildrenData = async () => {};
        w.__test.setChildrenData([
            { source: 'planning_center', planning_center_id: '1', first_name: 'A', last_name: 'B', location_group_id: 1 },
            { source: 'planning_center', planning_center_id: '2', first_name: 'C', last_name: 'D', location_group_id: 2 }
        ]);
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        let btn = w.document.getElementById('location-group-select-all');
        let checks = w.document.querySelectorAll('#location-group-checkboxes input');
        // Initially all checked (no filter params) => text should be Deselect all
        expect(btn.textContent.trim()).toBe('Deselect all');
        expect([...checks].every(c=>c.checked)).toBe(true);
        // isEmpty should be false when no params
        expect(w.getSelectedFromURL().isEmpty).toBe(false);
        // visible should show all children
        expect(w.__test.getVisibleChildren().length).toBe(2);

        // Click Deselect all
        btn.click();
        expect(btn.textContent.trim()).toBe('Select all');
        expect(w.getSelectedFromURL().isEmpty).toBe(true);
        expect(w.__test.getVisibleChildren().length).toBe(0);

        // Click Select all
        btn.click();
        expect(btn.textContent.trim()).toBe('Deselect all');
        expect(w.getSelectedFromURL().isEmpty).toBe(false);
        expect(w.__test.getVisibleChildren().length).toBe(2);
    });

    it('manual checkbox uncheck all hides all children via sentinel URL', async () => {
        const w = locationGroupWindow();
        w.fetchChildrenData = async () => {};
        w.__test.setChildrenData([
            { source: 'planning_center', planning_center_id: '1', first_name: 'A', last_name: 'B', location_group_id: 1 },
            { source: 'planning_center', planning_center_id: '2', first_name: 'C', last_name: 'D', location_group_id: 2 }
        ]);
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        let btn = w.document.getElementById('location-group-select-all');
        let checks = w.document.querySelectorAll('#location-group-checkboxes input');

        // Uncheck all checkboxes manually
        checks.forEach(c => { c.checked = false; c.dispatchEvent(new w.Event('change', {bubbles:true})); });
        await new Promise(r=>setTimeout(r,10));

        expect(btn.textContent.trim()).toBe('Select all');
        expect(w.getSelectedFromURL().isEmpty).toBe(true);
        expect(w.__test.getVisibleChildren().length).toBe(0);
    });

    it('select all when URL has empty location_group_id param shows Select all and hides all children', async () => {
        const w = locationGroupWindow();
        w.fetchChildrenData = async () => {};
        w.window.history.replaceState(null, '', '?location_group_id=');
        w.__test.setChildrenData([
            { source: 'planning_center', planning_center_id: '1', first_name: 'A', last_name: 'B', location_group_id: 1 },
            { source: 'planning_center', planning_center_id: '2', first_name: 'C', last_name: 'D', location_group_id: 2 }
        ]);
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        let btn = w.document.getElementById('location-group-select-all');
        let checks = w.document.querySelectorAll('#location-group-checkboxes input');
        expect(btn.textContent.trim()).toBe('Select all');
        expect([...checks].every(c=>c.checked)).toBe(false);
        expect(w.getSelectedFromURL().isEmpty).toBe(true);
        expect(w.__test.getVisibleChildren().length).toBe(0);
    });

    it('still fetches (unfiltered) while the location group selection is empty but hides filtered children', async () => {
        let checkoutsFetchCount = 0;
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div><button id="overdue-badge" class="hidden"></button><div id="overdue-sheet" class="translate-y-full"></div><div id="overdue-sheet-backdrop" class="hidden"></div><div id="overdue-sheet-list"></div><div id="toast-stack"></div></body></html>',
            url: 'http://localhost/?location_group_id=',
            fetchImpl: async (url) => {
                if (String(url).includes('/v1/checkins/checkouts')) checkoutsFetchCount++;
                return { ok: true, json: async () => [pcChild('a')] };
            }
        });
        await w.fetchChildrenData();
        // Single unfiltered poll: still hits the server so the overdue badge can be fed
        expect(checkoutsFetchCount).toBe(1);
        // Board is empty due to client-side isEmpty filter
        expect(w.document.getElementById('children-list').textContent).toContain('No children called yet');
        expect(w.__test.getVisibleChildren().length).toBe(0);
        // But childrenData still holds the fetched record (for overdue badge)
        expect(w.__test.getChildrenData().length).toBe(1);

        await w.fetchChildrenData();
        expect(checkoutsFetchCount).toBe(2);
    });

    it('re-applies filters when a filter change revalidates to 304', async () => {
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            url: 'http://localhost/?location_group_id=',
            fetchImpl: async (url, options = {}) => {
                if (!String(url).includes('/v1/checkins/checkouts')) {
                    return { ok: true, status: 200, json: async () => [] };
                }
                if (options.headers && options.headers['If-None-Match']) {
                    return {
                        ok: false,
                        status: 304,
                        headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : null) },
                        json: async () => {
                            throw new Error('a 304 must not be parsed');
                        }
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : 'application/json') },
                    json: async () => [pcChild('a')]
                };
            }
        });

        await w.fetchChildrenData();
        expect(w.__test.getVisibleChildren().length).toBe(0);

        w.history.replaceState(null, '', '?location_group_id=1');
        await w.fetchChildrenData();

        expect(w.__test.getVisibleChildren().length).toBe(1);
        expect(w.document.getElementById('children-list').textContent).toContain('a');
    });

    it('sends the last ETag and keeps the current data on a 304', async () => {
        const calls = [];
        let poll = 0;
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            fetchImpl: async (url, options = {}) => {
                if (!String(url).includes('/v1/checkins/checkouts')) {
                    return { ok: true, status: 200, json: async () => [] };
                }
                calls.push({ url: String(url), headers: options.headers || {} });
                poll++;
                if (poll === 1) {
                    return {
                        ok: true,
                        status: 200,
                        headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : 'application/json') },
                        json: async () => [pcChild('a')]
                    };
                }
                return {
                    ok: false,
                    status: 304,
                    headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : null) },
                    json: async () => {
                        throw new Error('a 304 must not be parsed');
                    }
                };
            }
        });

        await w.fetchChildrenData();
        expect(w.__test.getChildrenData().length).toBe(1);
        expect(w.document.getElementById('children-list').textContent).toContain('a');

        await w.fetchChildrenData();

        expect(calls[1].headers['If-None-Match']).toBe('W/"v1"');
        expect(w.__test.getChildrenData().length).toBe(1);
        expect(w.document.getElementById('children-list').textContent).toContain('a');
    });

    it('drops the ETag after a failed poll so recovery fetches a full body', async () => {
        const calls = [];
        let poll = 0;
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            fetchImpl: async (url, options = {}) => {
                if (!String(url).includes('/v1/checkins/checkouts')) {
                    return { ok: true, status: 200, json: async () => [] };
                }
                calls.push(options.headers || {});
                poll++;
                if (poll === 2) throw new Error('offline');
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : 'application/json') },
                    json: async () => [pcChild('a')]
                };
            }
        });

        await w.fetchChildrenData();
        expect(w.__test.getChildrenData().length).toBe(1);

        await w.fetchChildrenData(); // fails and clears the board
        expect(w.__test.getChildrenData().length).toBe(0);

        await w.fetchChildrenData();

        expect(calls[2]['If-None-Match']).toBeUndefined();
        expect(w.__test.getChildrenData().length).toBe(1);
        expect(w.document.getElementById('children-list').textContent).toContain('a');
    });

    const overdueChild = (id, minutesAgo) => ({
        source: 'planning_center',
        planning_center_id: id,
        first_name: id,
        last_name: 'X',
        security_code: id,
        checked_out_at_ms: Date.now() - minutesAgo * 60 * 1000,
        checked_out_confirmed_at: null
    });

    function overdueBadgeWindow() {
        return loadWindow({
            html: '<!doctype html><html><body><span id="current-time"></span><div id="children-list"></div><button id="overdue-badge" class="hidden"></button><div id="overdue-sheet" class="translate-y-full"></div><div id="overdue-sheet-backdrop" class="hidden"></div><span id="overdue-sheet-count"></span><div id="overdue-sheet-list"></div></body></html>',
            fetchImpl: async () => ({ ok: true, json: async () => [] })
        });
    }

    it('jiggles the overdue badge when the overdue count increases', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const badge = w.document.getElementById('overdue-badge');
        w.__test.setChildrenData([overdueChild('a', 6)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('hidden')).toBe(false);
        expect(badge.textContent).toContain('1 overdue');
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);

        // Same count: animation must not restart
        badge.classList.remove('overdue-badge-jiggle');
        w.updateOverdueUI();
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(false);

        // Count increases again: jiggle restarts
        w.__test.setChildrenData([overdueChild('a', 6), overdueChild('b', 7)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);
    });

    it('does not jiggle the overdue badge when the count decreases', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const badge = w.document.getElementById('overdue-badge');
        w.__test.setChildrenData([overdueChild('a', 6), overdueChild('b', 7)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);
        badge.classList.remove('overdue-badge-jiggle');

        w.__test.setChildrenData([overdueChild('a', 6)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(false);
    });

    it('jiggles without a reflow on first show and only reflows to restart an existing animation', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const badge = w.document.getElementById('overdue-badge');
        let reads = 0;
        let classAtRead = null;
        Object.defineProperty(badge, 'offsetWidth', {
            configurable: true,
            get() {
                reads += 1;
                classAtRead = badge.classList.contains('overdue-badge-jiggle');
                return 0;
            }
        });

        // First show: the class is absent, so no forced reflow is needed.
        w.__test.setChildrenData([overdueChild('a', 6)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);
        expect(reads).toBe(0);

        // Count falls to zero: the badge is hidden and the class is dropped.
        w.__test.setChildrenData([]);
        w.updateOverdueUI();
        expect(badge.classList.contains('hidden')).toBe(true);
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(false);

        // Overdue returns: the class was dropped while hidden, so showing it
        // again must not read offsetWidth.
        reads = 0;
        w.__test.setChildrenData([overdueChild('b', 7)]);
        w.updateOverdueUI();
        expect(badge.classList.contains('hidden')).toBe(false);
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);
        expect(reads).toBe(0);

        // A visible count increase restarts the animation: remove the class
        // first, force the reflow, then re-add it.
        reads = 0;
        classAtRead = null;
        w.__test.setChildrenData([overdueChild('b', 7), overdueChild('c', 8)]);
        w.updateOverdueUI();
        expect(reads).toBe(1);
        expect(classAtRead).toBe(false);
        expect(badge.classList.contains('overdue-badge-jiggle')).toBe(true);
    });

    it('reports the same overdue count on the closed badge and in the drawer', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const badge = w.document.getElementById('overdue-badge');
        w.__test.setChildrenData([overdueChild('a', 6)]);
        w.updateOverdueUI();
        expect(badge.textContent).toContain('1 overdue');
        expect(w.getOverdueChildren()).toHaveLength(1);

        // A confirmation override removes the child from both surfaces.
        w.__test.setConfirmationOverride('pc:a', true);
        w.updateOverdueUI();
        expect(badge.classList.contains('hidden')).toBe(true);
        expect(w.getOverdueChildren()).toHaveLength(0);

        w.openOverdueSheet();
        w.updateOverdueUI();
        expect(w.document.querySelectorAll('#overdue-sheet-list .child-time')).toHaveLength(0);
        expect(w.getOverdueChildren()).toHaveLength(0);
        w.closeOverdueSheet();
    });

    it('does not mutate the DOM on a steady-state 1s tick', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const fixedMs = Date.now();
        const RealDate = w.Date;
        class FixedDate extends RealDate {
            constructor(...args) {
                if (args.length === 0) super(fixedMs);
                else super(...args);
            }
            static now() { return fixedMs; }
        }
        w.Date = FixedDate;
        const overdue = {
            ...overdueChild('a', 6),
            checked_out_at_ms: fixedMs - 6 * 60 * 1000
        };
        w.__test.setChildrenData([overdue]);
        w.updateUI();
        w.__test.updateAllTimes();

        const mutationsOnNextTick = async () => {
            const mutations = [];
            const watcher = new w.MutationObserver((records) => {
                for (const record of records) {
                    mutations.push(`${record.type}:${record.attributeName || ''}`);
                }
            });
            watcher.observe(w.document.body, {
                subtree: true, childList: true, attributes: true, characterData: true
            });
            w.__test.updateAllTimes();
            await Promise.resolve();
            watcher.disconnect();
            return mutations;
        };

        // Drawer closed, one overdue (badge visible).
        expect(await mutationsOnNextTick()).toEqual([]);

        // Drawer closed, count drops to zero.
        w.__test.setChildrenData([]);
        w.updateUI();
        expect(await mutationsOnNextTick()).toEqual([]);

        // Drawer open, one overdue row.
        w.__test.setChildrenData([overdue]);
        w.updateUI();
        w.openOverdueSheet();
        expect(await mutationsOnNextTick()).toEqual([]);

        // Drawer open, count drops to zero: header switches to "No overdue".
        w.__test.setChildrenData([]);
        w.updateOverdueUI();
        expect(await mutationsOnNextTick()).toEqual([]);
        w.closeOverdueSheet();
    });

    it('closes the overdue sheet when clicking the backdrop', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        w.__test.setChildrenData([overdueChild('a', 6)]);
        w.updateOverdueUI();
        w.openOverdueSheet();

        const sheet = w.document.getElementById('overdue-sheet');
        const backdrop = w.document.getElementById('overdue-sheet-backdrop');
        expect(sheet.classList.contains('translate-y-full')).toBe(false);
        expect(backdrop.classList.contains('hidden')).toBe(false);
        expect(w.document.body.style.overflow).toBe('hidden');

        backdrop.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

        expect(sheet.classList.contains('translate-y-full')).toBe(true);
        expect(backdrop.classList.contains('hidden')).toBe(true);
        expect(w.document.body.style.overflow).toBe('');
    });

    it('updates the main-list pill color when confirming via the overdue sheet', async () => {
        const w = overdueBadgeWindow();
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        const child = overdueChild('a', 9);
        w.__test.setChildrenData([child]);
        w.updateUI();
        // The drawer only renders while open, and a child can only be confirmed
        // from it while it is open.
        w.openOverdueSheet();

        const mainPill = w.document.querySelector('#children-list .child-time[data-child-id="pc:a"]');
        const sheetPill = w.document.querySelector('#overdue-sheet-list .child-time[data-child-id="pc:a"]');
        expect(mainPill).not.toBeNull();
        expect(sheetPill).not.toBeNull();
        expect(mainPill.className).toContain('bg-red-500');
        expect(sheetPill.className).toContain('bg-red-500');

        const sheetCheckbox = w.document.querySelector('#overdue-sheet-list .child-confirmed-checkbox[data-child-id="pc:a"]');
        sheetCheckbox.checked = true;
        sheetCheckbox.dispatchEvent(new w.Event('change', { bubbles: true }));
        await new Promise(r=>setTimeout(r,10));

        // Main-list pill must flip to confirmed gray even though the cached
        // single entry pointed at the sheet pill.
        const updatedMainPill = w.document.querySelector('#children-list .child-time[data-child-id="pc:a"]');
        expect(updatedMainPill.className).toContain('bg-gray-400');
        expect(updatedMainPill.className).not.toContain('bg-red-500');
    });

    describe('overdue drawer viewport sync', () => {
        // jsdom has no layout engine, so documentElement.clientHeight is always
        // 0. Model the layout viewport a real browser reports instead.
        function stubLayoutViewport(w, height) {
            Object.defineProperty(w.document.documentElement, 'clientHeight', {
                configurable: true,
                get: () => height
            });
        }

        // loadWindow replaces requestAnimationFrame with a no-op, so resize
        // handlers that schedule work would never run. Queue the callbacks and
        // flush them the way the next paint would.
        function flushableFrameQueue(w) {
            const queued = [];
            w.requestAnimationFrame = (cb) => { queued.push(cb); return 0; };
            return () => { while (queued.length) queued.shift()(); };
        }

        // The visualViewport listener only attaches if the property exists at
        // DOMContentLoaded, so the fixture installs an EventTarget first.
        async function drawerWithViewport(viewport = {}) {
            const w = overdueBadgeWindow();
            const visualViewport = new w.EventTarget();
            Object.assign(visualViewport, { height: 0, offsetTop: 0, scale: 1 }, viewport);
            w.visualViewport = visualViewport;
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise(r => setTimeout(r, 10));
            return w;
        }

        function sheetOf(w) {
            return w.document.getElementById('overdue-sheet');
        }

        it('seeds the cap at load, before any open has run the sync', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });

            expect(sheetOf(w).style.maxHeight).toBe('560px');
        });

        it('leaves a closed drawer on the bottom edge, never lifted', async () => {
            const w = overdueBadgeWindow();
            const visualViewport = new w.EventTarget();
            Object.assign(visualViewport, { height: 700, offsetTop: 0, scale: 1 });
            w.visualViewport = visualViewport;
            stubLayoutViewport(w, 800);
            // One overdue child, so the load-time auto-close can't mask the seed.
            w.__test.setChildrenData([overdueChild('a', 6)]);
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

            expect(sheetOf(w).style.bottom).toBe('');
            await new Promise(r => setTimeout(r, 10));
        });

        it('caps the drawer at 80% of the visual viewport when it opens', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 700);

            w.openOverdueSheet();

            expect(sheetOf(w).style.maxHeight).toBe('560px');
        });

        it('lifts the drawer above chrome overlapping the layout viewport', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            // 800px of layout viewport behind 700px of visible area: the bottom
            // 100px of the sheet would sit under the browser toolbar.
            stubLayoutViewport(w, 800);

            w.openOverdueSheet();

            expect(sheetOf(w).style.bottom).toBe('100px');
        });

        it('drops the lift again once that chrome collapses', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            const flushFrames = flushableFrameQueue(w);
            w.openOverdueSheet();
            expect(sheetOf(w).style.bottom).toBe('100px');

            w.visualViewport.height = 800;
            w.dispatchEvent(new w.Event('resize'));
            flushFrames();

            expect(sheetOf(w).style.bottom).toBe('');
            expect(sheetOf(w).style.maxHeight).toBe('640px');
        });

        it('re-syncs on window resize while the drawer is open', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            const flushFrames = flushableFrameQueue(w);
            w.openOverdueSheet();

            w.visualViewport.height = 500;
            w.dispatchEvent(new w.Event('resize'));
            flushFrames();

            expect(sheetOf(w).style.maxHeight).toBe('400px');
            expect(sheetOf(w).style.bottom).toBe('300px');
        });

        it('re-syncs when the visual viewport resizes', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            const flushFrames = flushableFrameQueue(w);
            w.openOverdueSheet();

            w.visualViewport.height = 640;
            w.visualViewport.dispatchEvent(new w.Event('resize'));
            flushFrames();

            expect(sheetOf(w).style.maxHeight).toBe('512px');
            expect(sheetOf(w).style.bottom).toBe('160px');
        });

        it('holds the last sync while pinch-zoomed', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            const flushFrames = flushableFrameQueue(w);
            w.openOverdueSheet();

            // Pinch to 2x: the visual viewport halves in CSS px while the layout
            // viewport does not move, so re-syncing would both make the drawer
            // smaller and lift it by half the screen.
            w.visualViewport.height = 350;
            w.visualViewport.scale = 2;
            w.visualViewport.dispatchEvent(new w.Event('resize'));
            flushFrames();

            expect(sheetOf(w).style.maxHeight).toBe('560px');
            expect(sheetOf(w).style.bottom).toBe('100px');
        });

        it('keeps max-height through the slide but drops the lift', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            w.openOverdueSheet();

            w.closeOverdueSheet();

            // max-height stays so the drawer cannot snap to full height
            // mid-slide; the lift goes so translate-y-full can clear the
            // viewport, easing down with the slide since bottom is transitioned.
            expect(sheetOf(w).style.maxHeight).toBe('560px');
            expect(sheetOf(w).style.bottom).toBe('');
        });

        it('re-syncs on the next open after the viewport changed', async () => {
            const w = await drawerWithViewport({ height: 700, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            w.openOverdueSheet();
            w.closeOverdueSheet();

            w.visualViewport.height = 500;
            w.openOverdueSheet();

            expect(sheetOf(w).style.maxHeight).toBe('400px');
        });

        it('ignores a viewport resize that was queued before the close', async () => {
            const w = await drawerWithViewport({ height: 800, offsetTop: 0, scale: 1 });
            stubLayoutViewport(w, 800);
            const flushFrames = flushableFrameQueue(w);
            w.openOverdueSheet();
            expect(sheetOf(w).style.maxHeight).toBe('640px');
            expect(sheetOf(w).style.bottom).toBe('');

            // A resize landing just before the tap queues the sync for the next
            // frame; close then runs first. The sync must lose: applying it
            // mid-slide would snap max-height and bottom while the drawer moves.
            w.visualViewport.height = 700;
            w.dispatchEvent(new w.Event('resize'));
            w.closeOverdueSheet();
            flushFrames();

            expect(sheetOf(w).style.maxHeight).toBe('640px');
            expect(sheetOf(w).style.bottom).toBe('');
        });

        // The style-block contracts read the shipped page: the fixture has no <style>.
        function shippedSheetRule() {
            const html = fs.readFileSync(
                path.resolve(process.cwd(), 'internal/web/static/pages/checkoutsv1/checkouts.html'),
                'utf8'
            );
            const dom = new JSDOM(html);
            return [...dom.window.document.styleSheets]
                .flatMap(sheet => [...sheet.cssRules])
                .find(rule => rule.selectorText === '#overdue-sheet');
        }

        it('declares a max-height in the shipped style, so the sync never starts from none', () => {
            const sheetRule = shippedSheetRule();
            expect(sheetRule).toBeTruthy();
            expect(sheetRule.style.getPropertyValue('max-height')).not.toBe('');
        });

        it('transitions the drawer geometry with the slide, not just the slide', () => {
            const sheetRule = shippedSheetRule();
            expect(sheetRule).toBeTruthy();
            const transition = sheetRule.style.transition;
            // Tokenized: `max-height` contains `height`, so a substring check
            // stays green with `height 300ms` deleted.
            const transitioned = transition.split(',').map(
                part => part.trim().split(/\s+/)[0]
            );
            for (const property of ['translate', 'height', 'max-height', 'bottom']) {
                expect(transitioned).toContain(property);
            }
        });
    });

    describe('overdue drawer rendering', () => {
        // Mirrors the real page: checkouts.html ships a placeholder child in
        // #overdue-sheet-list and a #location-group-checkboxes container.
        function drawerWindow() {
            return loadWindow({
                html: `<!doctype html><html><body>
                    <div id="children-list"></div>
                    <button id="overdue-badge" class="hidden"></button>
                    <div id="overdue-sheet" class="translate-y-full" role="dialog" tabindex="-1" inert></div>
                    <div id="overdue-sheet-backdrop" class="hidden"></div>
                    <div id="location-group-checkboxes"></div>
                    <span id="overdue-sheet-count"></span>
                    <div id="overdue-sheet-list"><div class="text-center py-6 text-sm text-slate-500">No overdue checkouts</div></div>
                </body></html>`,
                fetchImpl: async () => ({ ok: true, json: async () => ({ checkins: [], manual_checkins: [] }) })
            });
        }

        // Absolute-timestamp fixture so minute labels are exact regardless of
        // when the suite runs.
        function childAt(id, minutesAgo, nowMs, extra = {}) {
            return {
                source: 'planning_center',
                planning_center_id: id,
                first_name: 'Kida',
                last_name: 'Test',
                security_code: 'CODE' + id,
                location_group_id: 1,
                checked_out_at_ms: nowMs - minutesAgo * 60 * 1000,
                checked_out_confirmed_at: null,
                ...extra
            };
        }

        // The page reads Date.now() from its own window, so the clock has to be
        // patched there rather than with fake timers.
        function freezeClock(w, startMs) {
            let nowMs = startMs;
            w.Date.now = () => nowMs;
            return {
                advance: (ms) => { nowMs += ms; },
                at: () => nowMs
            };
        }

        function sheetList(w) {
            return w.document.getElementById('overdue-sheet-list');
        }
        function sheetRows(w) {
            return [...sheetList(w).querySelectorAll(':scope > div')];
        }
        function sheetRowFor(w, id) {
            return w.document.querySelector(`#overdue-sheet-list .child-time[data-child-id="pc:${id}"]`)?.closest('div.bg-white');
        }
        function sheetPill(w, id) {
            return w.document.querySelector(`#overdue-sheet-list .child-time[data-child-id="pc:${id}"]`);
        }
        function sheetBox(w, id) {
            return w.document.querySelector(`#overdue-sheet-list .child-confirmed-checkbox[data-child-id="pc:${id}"]`);
        }
        function mainBox(w, id) {
            return w.document.querySelector(`#children-list .child-confirmed-checkbox[data-child-id="pc:${id}"]`);
        }
        // Counts DOM mutations in the drawer. Behaviour-level on purpose: it
        // catches an innerHTML rebuild, a morph that changes something, and any
        // future approach alike, where spying on `morphdom` alone would only
        // prove that one particular function was not called.
        function watchSheetMutations(w) {
            const seen = { count: 0 };
            const observer = new w.MutationObserver((records) => { seen.count += records.length; });
            observer.observe(w.document.getElementById('overdue-sheet-list'), {
                childList: true, subtree: true, attributes: true, characterData: true,
            });
            return {
                mutations: () => seen.count,
                stop: () => observer.disconnect(),
            };
        }

        // Records which drawer row each mutation landed in, so a test can assert
        // a re-render was confined to the rows that actually changed rather than
        // asserting on a mock or on a node count.
        function watchSheetRowTouches(w) {
            const touched = new Set();
            const observer = new w.MutationObserver((records) => {
                for (const record of records) {
                    const target = record.target;
                    const element = target.nodeType === 3 ? target.parentElement : target;
                    const row = element && element.closest ? element.closest('div.bg-white') : null;
                    const pill = row && row.querySelector('.child-time[data-child-id]');
                    if (pill) touched.add(pill.dataset.childId);
                }
            });
            observer.observe(w.document.getElementById('overdue-sheet-list'), {
                childList: true, subtree: true, attributes: true, characterData: true,
            });
            return {
                touched: () => [...touched].sort(),
                stop: () => observer.disconnect(),
            };
        }

        async function ready(children, nowMs = 1_700_000_000_000) {
            const w = drawerWindow();
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise(r => setTimeout(r, 10));
            const clock = freezeClock(w, nowMs);
            w.__test.setChildrenData(children);
            w.updateUI();
            return { w, clock };
        }

        // "untouched" means the markup: no rebuild while nobody is looking. The
        // 1s tick still refreshes the closed drawer's labels in place -- see the
        // companion test below.
        it('leaves the hidden drawer markup untouched while it is closed', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
            const before = sheetList(w).innerHTML;

            w.updateOverdueUI();

            // The badge is the visible surface while closed, so it updates...
            expect(w.document.getElementById('overdue-badge').textContent).toContain('2 overdue');
            // ...but the hidden drawer must not be rebuilt for an audience of nobody.
            expect(before).toContain('No overdue checkouts');
            expect(sheetList(w).innerHTML).toBe(before);
        });

        // Companion to the test above: the closed drawer is not frozen, only
        // un-rebuilt. updateTimes walks the drawer every tick regardless of
        // visibility, which is what keeps it fresh for the next open.
        it('still refreshes the closed drawer labels on the 1s tick', async () => {
            const now0 = 1_700_000_000_000;
            const { w, clock } = await ready([childAt('a', 6, now0)], now0);
            w.openOverdueSheet();
            w.closeOverdueSheet();
            expect(sheetPill(w, 'a').textContent.trim()).toBe('6 min ago');

            clock.advance(90_000);
            w.__test.updateAllTimes();

            expect(sheetPill(w, 'a').textContent.trim()).toBe('7 min ago');
        });

        // Guards the invariant the closed-drawer skip depends on: whatever the
        // drawer shows must be a fresh snapshot taken when it becomes visible.
        it('renders the current overdue set when the drawer is opened', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
            expect(sheetList(w).textContent).toContain('No overdue checkouts');

            w.openOverdueSheet();

            expect(sheetRows(w).length).toBe(2);
            expect(sheetPill(w, 'a')).not.toBeNull();
        });

        it('reuses untouched drawer rows when a sibling row does change', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0), childAt('b', 7, now0)], now0);
            w.openOverdueSheet();
            // Grab 'b' by identity, and confirm the drawer is ordered oldest
            // first so the row we mutate is not the one we assert on.
            expect(sheetRows(w).length).toBe(2);
            const untouchedRow = sheetRowFor(w, 'b');

            // Rename 'a' so the signature changes and a re-render actually runs.
            w.__test.setChildrenData([childAt('a', 6, now0, { first_name: 'Renamed' }), childAt('b', 7, now0)]);
            w.updateOverdueUI();

            expect(sheetRowFor(w, 'a').textContent).toContain('Renamed');
            // A keyed morph leaves the untouched row's DOM node in place; an
            // innerHTML assignment would have replaced it.
            expect(sheetRowFor(w, 'b')).toBe(untouchedRow);
        });

        it('does not rebuild the drawer when only time has passed', async () => {
            const now0 = 1_700_000_000_000;
            const { w, clock } = await ready([childAt('a', 6, now0), childAt('b', 6, now0)], now0);
            w.openOverdueSheet();
            // 6.0 and 7.5 minutes are both in the yellow band, so the pill class
            // cannot be what makes the text differ.
            expect(sheetPill(w, 'a').className).toContain('bg-yellow-500');
            expect(sheetPill(w, 'a').textContent.trim()).toBe('6 min ago');

            const watcher = watchSheetMutations(w);
            clock.advance(90_000);
            w.updateOverdueUI();
            // MutationObserver delivers on a microtask. Without this the count is
            // read before any record can have been queued, so the assertion below
            // holds no matter what the render did.
            await Promise.resolve();

            // Unchanged row set: nothing on screen may be touched at all.
            expect(watcher.mutations()).toBe(0);
            expect(sheetPill(w, 'a').textContent.trim()).toBe('6 min ago');
            watcher.stop();

            // updateTimes owns the labels, so they must still advance without
            // any rebuild. This is what lets the signature omit them.
            w.__test.updateAllTimes();
            expect(sheetPill(w, 'a').textContent.trim()).toBe('7 min ago');
            expect(sheetPill(w, 'b').textContent.trim()).toBe('7 min ago');
        });

        // Companion to the test above. That one covers "the guard skipped the
        // work", which no observer can tell apart from "the work happened a
        // different way" -- with the signature unchanged nothing runs at all.
        // This one forces a render by changing the signature and asserts the
        // render was confined to the row that actually changed, which an
        // innerHTML rebuild cannot pass.
        it('touches only the changed row when a re-render is genuinely required', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0), childAt('b', 7, now0)], now0);
            w.openOverdueSheet();
            expect(sheetRows(w).length).toBe(2);
            const rowB = sheetRowFor(w, 'b');

            const watcher = watchSheetRowTouches(w);
            w.__test.setChildrenData([childAt('a', 6, now0, { first_name: 'Renamed' }), childAt('b', 7, now0)]);
            w.updateOverdueUI();
            await Promise.resolve();

            expect(sheetRowFor(w, 'a').textContent).toContain('Renamed');
            // Bravo's row is neither replaced nor written to.
            expect(sheetRowFor(w, 'b')).toBe(rowB);
            expect(watcher.touched()).toEqual(['pc:a']);
            watcher.stop();
        });

        it('paints the drawer row confirmed when the child is confirmed from the main list', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0), childAt('b', 7, now0)], now0);
            w.openOverdueSheet();

            // Confirming in the main list never touches the drawer's own
            // checkbox, so only a re-render can paint the drawer row.
            const box = mainBox(w, 'a');
            expect(box).not.toBeNull();
            box.checked = true;
            box.dispatchEvent(new w.Event('change', { bubbles: true }));
            await new Promise(r => setTimeout(r, 10));

            expect(sheetRows(w).length).toBe(2);
            expect(sheetBox(w, 'a').checked).toBe(true);
            expect(sheetBox(w, 'a').closest('[data-confirmed-label]').dataset.confirmedState).toBe('confirmed');
            expect(sheetPill(w, 'a').className).toContain('bg-gray-400');
        });




        it('updates the drawer group label when location groups load late', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0)], now0);
            w.openOverdueSheet();
            expect(sheetRowFor(w, 'a').textContent).toContain('Group 1');

            // locationGroups is fetched asynchronously, so it can land after the
            // drawer has already rendered.
            w.renderLocationGroupSettings([{ id: 1, name: 'Room A' }]);
            w.updateOverdueUI();

            expect(sheetRowFor(w, 'a').textContent).toContain('Room A');
            expect(sheetRowFor(w, 'a').textContent).not.toContain('Group 1');
        });

        it('re-renders the drawer when a child\'s name changes', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0)], now0);
            w.openOverdueSheet();
            expect(sheetRowFor(w, 'a').textContent).toContain('Kida');

            w.__test.setChildrenData([childAt('a', 6, now0, { first_name: 'Renamed' })]);
            w.updateOverdueUI();

            expect(sheetRowFor(w, 'a').textContent).toContain('Renamed');
        });

        // The signature decides whether a re-render happens, so it has to be
        // injective: two different children must never produce the same one. A
        // '|' inside a name is what breaks that when the fields are joined.
        it('re-renders when a name shift would otherwise collide in the signature', async () => {
            const now0 = 1_700_000_000_000;
            const { w } = await ready([childAt('a', 6, now0, { first_name: 'Ada', last_name: 'B|C' })], now0);
            w.openOverdueSheet();
            expect(sheetRowFor(w, 'a').textContent).toContain('Ada B|C');

            // 'Ada|B' + 'C' is indistinguishable from 'Ada' + 'B|C' once the
            // fields are '|'-joined, so the drawer would skip the render and
            // keep showing the old name on screen.
            w.__test.setChildrenData([childAt('a', 6, now0, { first_name: 'Ada|B', last_name: 'C' })]);
            w.updateOverdueUI();

            expect(sheetRowFor(w, 'a').textContent).toContain('Ada|B C');
            expect(sheetRowFor(w, 'a').textContent).not.toContain('Ada B|C');
        });

        it('moves focus into the sheet on open and restores it on close', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
            const badge = w.document.getElementById('overdue-badge');
            badge.focus();
            expect(w.document.activeElement).toBe(badge);

            w.openOverdueSheet();

            // The sheet is a role="dialog". Leaving focus on the badge -- which
            // the open sheet occludes -- strands keyboard and screen-reader users
            // on an invisible control with a dialog on screen.
            const sheet = w.document.getElementById('overdue-sheet');
            expect(sheet.contains(w.document.activeElement)).toBe(true);

            w.closeOverdueSheet();

            expect(w.document.activeElement).toBe(badge);
        });

        // translate-y-full parks the sheet below the viewport but leaves it
        // visibility:visible and pointer-events:auto, so every row checkbox stays
        // in the tab order. Tabbing in from the board lands on the closed drawer's
        // controls, and Space there confirms a real checkout the user cannot see.
        // inert is what takes the subtree out of the tab order; aria-hidden does
        // not, because it only informs assistive tech.
        //
        // These assert the attribute rather than the focus behavior on purpose:
        // jsdom reflects `inert` but does not implement it, so a focus-based
        // assertion here would pass no matter what the code did. The behavior is
        // covered by the browser regression noted on the commit.
        it('marks the sheet inert when closed so it leaves the tab order', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000)]);
            const sheet = w.document.getElementById('overdue-sheet');

            // Closed is the state the page ships in, so it must ship inert.
            expect(sheet.hasAttribute('inert')).toBe(true);

            w.openOverdueSheet();
            expect(sheet.hasAttribute('inert')).toBe(false);

            w.closeOverdueSheet();
            expect(sheet.hasAttribute('inert')).toBe(true);
        });

        it('clears inert before focusing the sheet on open', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000)]);
            const sheet = w.document.getElementById('overdue-sheet');
            expect(sheet.hasAttribute('inert')).toBe(true);

            w.openOverdueSheet();

            // Order matters: an inert element cannot take focus, so removing the
            // attribute after focus() would leave focus stranded on the badge.
            expect(sheet.hasAttribute('inert')).toBe(false);
            expect(sheet.contains(w.document.activeElement)).toBe(true);
        });

        it('restores focus on close even though the sheet goes inert', async () => {
            const { w } = await ready([childAt('a', 6, 1_700_000_000_000)]);
            const badge = w.document.getElementById('overdue-badge');
            badge.focus();

            w.openOverdueSheet();
            w.closeOverdueSheet();

            // Order matters here too: marking the sheet inert first would make
            // the focus restore a no-op and strand focus on <body>.
            expect(w.document.getElementById('overdue-sheet').hasAttribute('inert')).toBe(true);
            expect(w.document.activeElement).toBe(badge);
        });

        // ---- the sheet is a modal dialog ----
        // role="dialog" alone is non-modal by definition. Nothing stopped focus
        // leaving the sheet, and the main list's .child-confirmed-checkbox
        // inputs are sr-only-but-focusable, so a keyboard user could land on a
        // real control behind the sheet and confirm a child they never saw.
        describe('the sheet as a modal dialog', () => {
            // Mirrors the shipped page: the list and close button live INSIDE
            // #overdue-sheet, and the page has a header and board to inert.
            function modalWindow() {
                return loadWindow({
                    html: `<!doctype html><html><body>
                        <header id="page-header">
                            <button id="search-toggle-button" type="button">Toggle search</button>
                            <button id="menu-button" type="button">Menu</button>
                        </header>
                        <div id="board-content">
                            <div id="children-list"></div>
                            <button id="behind-control" type="button">Behind</button>
                        </div>
                        <button id="overdue-badge" class="hidden"></button>
                        <div id="overdue-sheet-backdrop" class="hidden"></div>
                        <div id="overdue-sheet" class="translate-y-full" role="dialog" aria-modal="true" tabindex="-1" inert>
                            <button id="overdue-sheet-close" type="button" aria-label="Close overdue list">x</button>
                            <div id="overdue-sheet-list"><div class="text-center py-6 text-sm text-slate-500">No overdue checkouts</div></div>
                        </div>
                    </body></html>`,
                    fetchImpl: async () => ({ ok: true, json: async () => ({ checkins: [], manual_checkins: [] }) })
                });
            }

            async function modalReady(children, nowMs = 1_700_000_000_000) {
                const w = modalWindow();
                w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
                await new Promise(r => setTimeout(r, 10));
                freezeClock(w, nowMs);
                w.__test.setChildrenData(children);
                w.updateUI();
                return w;
            }

            // jsdom implements neither Tab navigation nor inert behaviour, so
            // the handler is driven directly and judged by where focus ended up
            // and whether the handler claimed the event.
            function pressTab(w, target, { shift = false } = {}) {
                const event = new w.KeyboardEvent('keydown', {
                    key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true
                });
                target.dispatchEvent(event);
                return event;
            }

            function sheetFocusables(w) {
                const sheet = w.document.getElementById('overdue-sheet');
                return [...sheet.querySelectorAll('button, input, [tabindex]')]
                    .filter(el => el.tabIndex >= 0);
            }

            it('inerts the page behind the sheet but keeps the sheet operable', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000)]);
                const header = w.document.getElementById('page-header');
                const board = w.document.getElementById('board-content');
                const badge = w.document.getElementById('overdue-badge');
                const sheet = w.document.getElementById('overdue-sheet');

                w.openOverdueSheet();

                // aria-modal alone does not stop a screen reader swiping to a
                // main-list checkbox behind the sheet; inert removes the page
                // from both the tab ring and the accessibility tree.
                expect(header.hasAttribute('inert')).toBe(true);
                expect(board.hasAttribute('inert')).toBe(true);
                expect(badge.hasAttribute('inert')).toBe(true);
                expect(sheet.hasAttribute('inert')).toBe(false);
                expect(sheet.getAttribute('aria-modal')).toBe('true');

                w.closeOverdueSheet();

                // Leaking inert would brick the board after one dismissal.
                expect(header.hasAttribute('inert')).toBe(false);
                expect(board.hasAttribute('inert')).toBe(false);
                expect(badge.hasAttribute('inert')).toBe(false);
                expect(sheet.hasAttribute('inert')).toBe(true);
            });

            it('wraps Tab from the last control back to the first', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
                w.openOverdueSheet();
                const focusable = sheetFocusables(w);
                expect(focusable.length).toBeGreaterThan(1);

                focusable[focusable.length - 1].focus();
                const event = pressTab(w, focusable[focusable.length - 1]);

                expect(event.defaultPrevented).toBe(true);
                expect(w.document.activeElement === focusable[0]).toBe(true);
            });

            it('wraps Shift+Tab from the first control back to the last', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
                w.openOverdueSheet();
                const focusable = sheetFocusables(w);

                focusable[0].focus();
                const event = pressTab(w, focusable[0], { shift: true });

                expect(event.defaultPrevented).toBe(true);
                expect(w.document.activeElement === focusable[focusable.length - 1]).toBe(true);
            });

            it('leaves an ordinary Tab to the browser', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000), childAt('b', 7, 1_700_000_000_000)]);
                w.openOverdueSheet();
                const focusable = sheetFocusables(w);

                // Mid-ring Tab is the browser's to perform. Claiming it without
                // wrapping would strand the user on the first control.
                const fromFirst = pressTab(w, focusable[0]);
                expect(fromFirst.defaultPrevented).toBe(false);

                focusable[1].focus();
                const fromMiddle = pressTab(w, focusable[1]);
                expect(fromMiddle.defaultPrevented).toBe(false);
            });

            it('pulls focus back when it lands behind the open sheet', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000)]);
                w.openOverdueSheet();
                const sheet = w.document.getElementById('overdue-sheet');

                // What a click, a programmatic focus, or assistive tech moving
                // its virtual cursor can do without a Tab event.
                w.document.getElementById('behind-control').focus();

                expect(sheet.contains(w.document.activeElement)).toBe(true);
            });

            it('does not trap focus once the sheet is closed', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000)]);
                w.openOverdueSheet();
                w.closeOverdueSheet();
                const behind = w.document.getElementById('behind-control');

                behind.focus();

                expect(w.document.activeElement).toBe(behind);
            });

            it('restores focus to the search toggle when the opener badge was hidden', async () => {
                const now0 = 1_700_000_000_000;
                const w = await modalReady([childAt('a', 6, now0)], now0);
                const badge = w.document.getElementById('overdue-badge');
                const searchToggle = w.document.getElementById('search-toggle-button');
                const header = w.document.getElementById('page-header');
                expect(badge.classList.contains('hidden')).toBe(false);

                badge.focus();
                w.openOverdueSheet();
                expect(w.document.activeElement).not.toBe(badge);

                // Confirming the last overdue child hides the badge while the
                // sheet stays open, so the opener is no longer a valid focus
                // target by the time close runs.
                w.__test.setChildrenData([
                    childAt('a', 6, now0, { checked_out_confirmed_at: new Date(now0).toISOString() })
                ]);
                w.updateOverdueUI();
                expect(badge.classList.contains('hidden')).toBe(true);

                let headerInertAtFocus = null;
                searchToggle.addEventListener('focus', () => {
                    headerInertAtFocus = header.hasAttribute('inert');
                });

                w.closeOverdueSheet();

                // Not <body>: the fallback keeps the keyboard user on a visible
                // control, and background inert is gone before focus lands.
                expect(w.document.activeElement).toBe(searchToggle);
                expect(headerInertAtFocus).toBe(false);
            });

            it('restores focus to the badge when the opener click did not focus it', async () => {
                const now0 = 1_700_000_000_000;
                const w = await modalReady([childAt('a', 6, now0)], now0);
                const badge = w.document.getElementById('overdue-badge');
                expect(badge.classList.contains('hidden')).toBe(false);

                // Safari/iOS do not move focus to a button on a pointer tap, so
                // activeElement is still <body> when the click handler runs.
                expect(w.document.activeElement.tagName).toBe('BODY');
                badge.click();
                expect(
                    w.document.getElementById('overdue-sheet').contains(w.document.activeElement)
                ).toBe(true);

                w.closeOverdueSheet();

                // The opener is the element that was clicked, not whatever
                // happened to have focus when the sheet opened.
                expect(w.document.activeElement.id).toBe('overdue-badge');
            });

            it('rejects a focus target hidden by an ancestor class or aria-hidden', async () => {
                const w = await modalReady([childAt('a', 6, 1_700_000_000_000)]);
                const isVisible = w.__test.isVisibleFocusTarget;
                const wrapper = w.document.createElement('div');
                const target = w.document.createElement('button');
                wrapper.appendChild(target);
                w.document.body.appendChild(wrapper);

                wrapper.className = 'hidden';
                expect(isVisible(target)).toBe(false);

                // aria-hidden is hidden from assistive tech but still focusable
                // in the DOM, so restoring focus there strands screen readers.
                wrapper.className = '';
                wrapper.setAttribute('aria-hidden', 'true');
                expect(isVisible(target)).toBe(false);

                wrapper.removeAttribute('aria-hidden');
                expect(isVisible(target)).toBe(true);
            });
        });

        // ---- the drawer is a frozen snapshot ----
        // Three properties, together, make the list unable to move under the
        // reader: no row is ever inserted, the only removals are children aging
        // out of the polled window, and newest-first puts those at the tail.
        describe('the drawer as a frozen snapshot', () => {
            const T0 = 1_700_000_000_000;
            // Newest first: Charlie (10m), Bravo (15m), Alpha (20m)
            const kids = () => [
                childAt('a', 20, T0, { first_name: 'Alpha' }),
                childAt('b', 15, T0, { first_name: 'Bravo' }),
                childAt('c', 10, T0, { first_name: 'Charlie' }),
            ];
            const names = (w) => sheetRows(w).map((r) => r.querySelector('.font-bold')?.textContent.trim());

            it('sorts newest first', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();

                expect(names(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
            });

            it('does not add a child that becomes overdue while it is open', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                expect(names(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);

                // Delta crosses the 5-minute threshold while the drawer is open.
                w.__test.setChildrenData([...kids(), childAt('d', 6, T0, { first_name: 'Delta' })]);
                w.updateOverdueUI();

                // A snapshot of who was already overdue when it opened.
                expect(names(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
            });

            it('picks up the newly overdue child after a close and reopen', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                w.__test.setChildrenData([...kids(), childAt('d', 6, T0, { first_name: 'Delta' })]);

                w.closeOverdueSheet();
                w.openOverdueSheet();
                w.updateOverdueUI();

                expect(names(w)).toEqual(['Delta Test', 'Charlie Test', 'Bravo Test', 'Alpha Test']);
            });

            it('drops a child that leaves the payload from the tail, leaving the rest in place', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                expect(names(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                const rowC = sheetRowFor(w, 'c');
                const rowB = sheetRowFor(w, 'b');

                // Alpha is the oldest, so it is the one that ages out of the
                // -31m window -- and newest-first puts it at the tail, so the two
                // rows above it must not move.
                w.__test.setChildrenData([kids()[1], kids()[2]]);
                w.updateOverdueUI();

                expect(names(w)).toEqual(['Charlie Test', 'Bravo Test']);
                expect(sheetRowFor(w, 'c')).toBe(rowC);
                expect(sheetRowFor(w, 'b')).toBe(rowB);
                expect(sheetRowFor(w, 'a')).toBeUndefined();
            });

            it('does not keep a row the payload no longer has', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();

                w.__test.setChildrenData([kids()[1], kids()[2]]);
                w.updateOverdueUI();

                // Nothing is cached, so a confirmed child that leaves the payload
                // goes too. It cannot be held in place without inventing data.
                expect(sheetRowFor(w, 'a')).toBeUndefined();
            });
        });

        // ---- cross-device confirmation ----
        // Another staff member confirming arrives as poll data, with no local
        // change event. The row must not vanish from under the reader's finger.
        describe('when another device confirms a child', () => {
            const T0 = 1_700_000_000_000;
            // drawer sorts oldest first: Alpha, Bravo, Charlie
            const trio = () => [
                childAt('a', 20, T0, { first_name: 'Alpha' }),
                childAt('b', 15, T0, { first_name: 'Bravo' }),
                childAt('c', 10, T0, { first_name: 'Charlie' }),
            ];
            const withBravoConfirmed = () => [
                trio()[0],
                { ...trio()[1], checked_out_confirmed_at: new Date(T0).toISOString() },
                trio()[2],
            ];
            const sheetNames = (w) => sheetRows(w).map((r) => r.querySelector('.font-bold')?.textContent.trim());

            it('keeps the row, checked and with a gray pill', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);

                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                expect(sheetBox(w, 'b').checked).toBe(true);
                expect(sheetBox(w, 'b').closest('[data-confirmed-label]').dataset.confirmedState).toBe('confirmed');
                expect(sheetPill(w, 'b').className).toContain('bg-gray-400');
            });


            it('keeps the confirmed row in its original position', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                const rowB = sheetRowFor(w, 'b');

                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();

                // Same node, same index: the list must not reflow.
                expect(sheetRows(w).indexOf(sheetRowFor(w, 'b'))).toBe(1);
                expect(sheetRowFor(w, 'b')).toBe(rowB);
            });

            it('drops the row once the drawer is closed and reopened', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();
                expect(sheetRows(w).length).toBe(3);

                w.closeOverdueSheet();
                w.openOverdueSheet();
                // Pruning runs on the next update, not during openOverdueSheet,
                // so without this tick a stale tombstone survives the reopen.
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(['Charlie Test', 'Alpha Test']);
            });

            // Reopening with NO data change in between. The board polls every 3s,
            // so in a quiet room this is the common case, not a race. The drawer
            // rebuilds its "rows on screen" state on open -- but that rebuild must
            // not sit behind the signature guard, or the state stays empty after
            // closeOverdueSheet cleared it, and the reopened drawer holds nothing
            // steady for the whole of that session.
            it('keeps the row when the drawer is reopened and the data has not changed', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.closeOverdueSheet();
                w.openOverdueSheet();
                // Bravo is not confirmed yet, so he is correctly listed.
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                const rowB = sheetRowFor(w, 'b');

                // The drawer is open. Another device confirms Bravo, seconds later.
                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                expect(sheetRows(w).indexOf(sheetRowFor(w, 'b'))).toBe(1);
                expect(sheetRowFor(w, 'b')).toBe(rowB);
                expect(sheetBox(w, 'b').checked).toBe(true);
                expect(sheetPill(w, 'b').className).toContain('bg-gray-400');
            });

            it('re-renders the drawer when only the location group id changes', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                // Two groups sharing a name: the label the signature carries is
                // identical either way, so only the raw location_group_id in
                // getChildSignature can tell the signature that the bar colour
                // (and the group dot) are now stale.
                w.renderLocationGroupSettings([{ id: 1, name: 'Dup' }, { id: 2, name: 'Dup' }]);
                w.updateOverdueUI();
                const barOf = (id) => sheetRowFor(w, id).querySelector('div[aria-hidden="true"]').style.backgroundColor;
                const before = barOf('b');
                expect(sheetRowFor(w, 'b').textContent).toContain('Dup');

                w.__test.setChildrenData([trio()[0], { ...trio()[1], location_group_id: 2 }, trio()[2]]);
                w.updateOverdueUI();

                expect(barOf('b')).not.toBe(before);
            });

            it('escapes a location group name in the drawer', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.renderLocationGroupSettings([{ id: 1, name: '<b class="x">Room</b>' }]);
                w.updateOverdueUI();

                // Admin-entered name must not reach the drawer as live markup.
                expect(sheetRowFor(w, 'a').querySelector('b.x')).toBeNull();
                expect(sheetRowFor(w, 'a').textContent).toContain('<b class="x">Room</b>');
            });

            it('keeps tied rows in a stable order', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();

                // Same checkout instant for two children: the drawer is sorted
                // oldest-first, so a tie must still resolve deterministically or
                // the two rows would swap between polls.
                const tied = [trio()[0], childAt('b', 15, T0, { first_name: 'Bravo' }), trio()[2]].map(
                    (c) => ({ ...c, checked_out_at_ms: T0 - 15 * 60 * 1000 })
                );
                w.__test.setChildrenData(tied);
                w.updateOverdueUI();
                const first = sheetNames(w);

                w.__test.setChildrenData([...tied].reverse());
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(first);
            });

            it('re-renders the drawer when a pickup code changes', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                const codeOf = (id) => [...sheetRowFor(w, id).querySelectorAll('div')].map((d) => d.textContent).join('');
                expect(codeOf('b')).toContain('CODEb');

                w.__test.setChildrenData([trio()[0], { ...trio()[1], security_code: 'NEWCODE' }, trio()[2]]);
                w.updateOverdueUI();

                expect(codeOf('b')).toContain('NEWCODE');
            });

            // The un-tick direction. confirmCheckedOut re-applies the checkbox
            // state and sets a confirmation override, so the row re-enters the
            // live overdue set and the retention loop releases it.
            it('returns a tombstone to live when un-ticked from inside the drawer', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();
                const rowB = sheetRowFor(w, 'b');
                expect(sheetBox(w, 'b').checked).toBe(true);

                const box = w.document.querySelector('#overdue-sheet-list .child-confirmed-checkbox[data-child-id="pc:b"]');
                box.checked = false;
                box.dispatchEvent(new w.Event('change', { bubbles: true }));
                await new Promise((r) => setTimeout(r, 10));
                w.updateOverdueUI();

                // Back in his chronological slot, not appended and not shifted.
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                expect(sheetRowFor(w, 'b')).toBe(rowB);
                expect(sheetRows(w).indexOf(sheetRowFor(w, 'b'))).toBe(1);
                expect(sheetBox(w, 'b').checked).toBe(false);
                expect(sheetPill(w, 'b').className).not.toContain('bg-gray-400');
                expect(w.document.getElementById('overdue-sheet-count').textContent.trim()).toBe('3 overdue');
            });

            // Same release, but arriving as poll data with no local change event:
            // another device cleared the confirmation.
            it('returns a tombstone to live when another device un-confirms', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();
                expect(sheetBox(w, 'b').checked).toBe(true);

                w.__test.setChildrenData(trio());
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
                expect(sheetRows(w).indexOf(sheetRowFor(w, 'b'))).toBe(1);
                expect(sheetBox(w, 'b').checked).toBe(false);
                expect(sheetPill(w, 'b').className).not.toContain('bg-gray-400');
            });

            it('re-renders a retained tombstone when it is renamed upstream', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);

                w.__test.setChildrenData(withBravoConfirmed().map(
                    (c) => (c.planning_center_id === 'b' ? { ...c, first_name: 'Renamed' } : c)
                ));
                w.updateOverdueUI();

                expect(sheetNames(w)).toEqual(['Charlie Test', 'Renamed Test', 'Alpha Test']);
            });

            // A row kept from the cache is not confirmed, so unlike a tombstone
            // its pill still ages through the colour bands off the back of the
            // clock while it sits there.
            it('stops the badge claiming overdue once the last one is confirmed', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                const badge = w.document.getElementById('overdue-badge');
                expect(badge.textContent).toContain('3 overdue');

                w.__test.setChildrenData(trio().map((c) => ({ ...c, checked_out_confirmed_at: new Date(T0).toISOString() })));
                w.updateOverdueUI();

                // Three rows are on screen as tombstones but nothing is
                // outstanding. Leaving the badge on its last non-zero value put
                // "3 overdue. Tap to view" directly above a header reading
                // "No overdue" -- the contradiction the header fix removed.
                expect(sheetRows(w).length).toBe(3);
                expect(w.document.getElementById('overdue-sheet-count').textContent.trim()).toBe('No overdue');
                expect(badge.className).toContain('hidden');
                expect(badge.textContent).not.toContain('3 overdue');
                expect(badge.getAttribute('aria-label')).not.toContain('3 overdue');
            });

            it('reports the live overdue count in the header, matching the badge', async () => {
                const { w } = await ready(trio(), T0);
                w.openOverdueSheet();
                const header = () => w.document.getElementById('overdue-sheet-count').textContent.trim();
                expect(header()).toBe('3 overdue');

                w.__test.setChildrenData(withBravoConfirmed());
                w.updateOverdueUI();

                // Three rows are on screen but only two are still overdue, and
                // the badge 40px above says so. The header must not disagree.
                expect(sheetRows(w).length).toBe(3);
                expect(header()).toBe('2 overdue');
                expect(w.document.getElementById('overdue-badge').textContent).toContain('2 overdue');
            });
        });

        // ---- failed poll ----
        // fetchChildrenData's catch empties childrenData. Retention is keyed off
        // childrenData, so a wifi blip used to empty the whole open drawer and
        // then rebuild it from scratch -- the exact reflow this feature exists
        // to prevent.
        describe('when a poll fails while the drawer is open', () => {
            const T0 = 1_700_000_000_000;
            const kids = () => [
                childAt('a', 20, T0, { first_name: 'Alpha' }),
                childAt('b', 15, T0, { first_name: 'Bravo' }),
                childAt('c', 10, T0, { first_name: 'Charlie' }),
            ];
            const sheetNames = (w) => sheetRows(w).map((r) => r.querySelector('.font-bold')?.textContent.trim());

            async function failTheNextPoll(w) {
                w.fetch = async () => { throw new Error('offline'); };
                await w.fetchChildrenData();
                expect(w.__test.getChildrenData()).toEqual([]);
            }

            it('leaves every row on screen', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);

                await failTheNextPoll(w);
                w.updateOverdueUI();

                expect(sheetRows(w).length).toBe(3);
                expect(sheetNames(w)).toEqual(['Charlie Test', 'Bravo Test', 'Alpha Test']);
            });

            it('keeps the same DOM nodes, so nothing moves under the reader', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                const rowB = sheetRowFor(w, 'b');

                await failTheNextPoll(w);
                w.updateOverdueUI();

                expect(sheetRowFor(w, 'b')).toBe(rowB);
            });

            it('does not rewrite the header count', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                const header = w.document.getElementById('overdue-sheet-count');
                expect(header.textContent.trim()).toBe('3 overdue');

                await failTheNextPoll(w);
                w.updateOverdueUI();

                // We have no data, so the count is unknown, not zero. Freezing
                // it keeps the header consistent with the badge.
                expect(header.textContent.trim()).toBe('3 overdue');
            });
        });

        // ---- successful but empty poll ----
        // The failed-poll guard must key off whether the poll FAILED, not off
        // childrenData happening to be empty. The production entry links pin
        // checked_out_after=-31m, so a successful poll legitimately reports
        // nothing once every checkout has aged out of the window, and the two
        // cases must not be conflated.
        describe('when a successful poll reports no checkouts while the drawer is open', () => {
            const T0 = 1_700_000_000_000;
            const kids = () => [
                childAt('a', 20, T0, { first_name: 'Alpha' }),
                childAt('b', 15, T0, { first_name: 'Bravo' }),
                childAt('c', 10, T0, { first_name: 'Charlie' }),
            ];

            async function succeedWithNothing(w) {
                w.fetch = async () => ({ ok: true, json: async () => ({ checkins: [], manual_checkins: [] }) });
                await w.fetchChildrenData();
                expect(w.__test.getChildrenData()).toEqual([]);
            }

            // A successful empty payload means no row has payload backing any
            // more, so the drawer empties. That is the same outcome as the
            // failed-poll case, which is why the guard keys on lastPollFailed
            // rather than on emptiness: a blip must NOT empty the drawer, and
            // these three tests are the ones that keep the two apart.
            it('reports zero in the header rather than freezing the old count', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                expect(w.document.getElementById('overdue-sheet-count').textContent.trim()).toBe('3 overdue');

                await succeedWithNothing(w);
                w.updateOverdueUI();

                expect(w.document.getElementById('overdue-sheet-count').textContent.trim()).toBe('No overdue');
            });

            it('reports zero on the badge rather than freezing the old count', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                const badge = w.document.getElementById('overdue-badge');
                expect(badge.textContent).toContain('3 overdue');

                await succeedWithNothing(w);
                w.updateOverdueUI();

                expect(badge.textContent).not.toContain('3 overdue');
                expect(badge.getAttribute('aria-label')).not.toContain('3 overdue');
            });

            it('empties the drawer, since no row has payload backing any more', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();
                expect(sheetRows(w).length).toBe(3);

                await succeedWithNothing(w);
                w.updateOverdueUI();

                expect(sheetList(w).textContent).toContain('No overdue checkouts');
            });

            it('leaves the drawer frozen but still recomputes the counts', async () => {
                const { w } = await ready(kids(), T0);
                w.openOverdueSheet();

                await succeedWithNothing(w);
                w.updateOverdueUI();
                expect(sheetList(w).textContent).toContain('No overdue checkouts');

                w.__test.setChildrenData([...kids(), childAt('d', 6, T0, { first_name: 'Delta' })]);
                w.updateOverdueUI();

                // Delta is not in the snapshot, so the row set does not change --
                // but the count surfaces are not frozen at zero, because that is
                // what told a blip apart from a real result in the first place.
                expect(sheetList(w).textContent).toContain('No overdue checkouts');
                expect(w.document.getElementById('overdue-sheet-count').textContent.trim()).toBe('4 overdue');
                expect(w.document.getElementById('overdue-badge').textContent).toContain('4 overdue');
            });
        });
    });

    it('refetches and reseeds the flash baseline after re-selecting a group', async () => {
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            url: 'http://localhost/?location_group_id=',
            fetchImpl: async () => ({ ok: true, json: async () => [pcChild('a')] })
        });
        await w.fetchChildrenData();
        expect(w.__test.getFlashChildIds().size).toBe(0);

        w.history.replaceState(null, '', '?location_group_id=1');
        await w.fetchChildrenData();

        expect(Array.from(w.__test.getFlashChildIds())).toEqual([]);
        expect(w.document.querySelectorAll('.child-time').length).toBe(1);
    });

    it('unchecking all groups via the UI hides visible children but polling continues for overdue badge', async () => {
        let checkoutsFetchCount = 0;
        const w = locationGroupWindow();
        w.window.fetch = async (url) => {
            if (String(url).includes('/v1/checkins/checkouts')) checkoutsFetchCount++;
            return { ok: true, json: async () => [] };
        };
        w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
        await new Promise(r=>setTimeout(r,10));

        expect(checkoutsFetchCount).toBe(1); // initial children fetch
        w.renderLocationGroupSettings([{ id: 1, name: 'A' }, { id: 2, name: 'B' }]);

        const checks = w.document.querySelectorAll('#location-group-checkboxes input');
        checks.forEach(c => { c.checked = false; c.dispatchEvent(new w.Event('change', {bubbles:true})); });
        await new Promise(r=>setTimeout(r,10));

        expect(w.getSelectedFromURL().isEmpty).toBe(true);
        expect(w.__test.getVisibleChildren().length).toBe(0);

        // While empty, scheduled polls still hit the API (so overdue badge sees all groups)
        const before = checkoutsFetchCount;
        await w.fetchChildrenData();
        await w.fetchChildrenData();
        expect(checkoutsFetchCount).toBe(before + 2);

        // Re-selecting a group shows children again
        w.document.querySelector('#location-group-checkboxes input[data-lg-id="1"]').checked = true;
        w.document.querySelector('#location-group-checkboxes input[data-lg-id="1"]').dispatchEvent(new w.Event('change', {bubbles:true}));
        await new Promise(r=>setTimeout(r,10));
        expect(w.getSelectedFromURL().isEmpty).toBe(false);
    });

    it('resolves location_group_name filters to ids once groups are known', () => {
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="location-group-checkboxes"></div></body></html>',
            url: 'http://localhost/?location_group_name=Grace'
        });
        const sel = w.getSelectedFromURL();
        expect(sel.names.has('Grace')).toBe(true);
        expect(sel.ids.size).toBe(0);

        w.renderLocationGroupSettings([{ id: 1, name: 'Grace' }, { id: 2, name: 'Ada' }]);

        const resolved = w.getSelectedFromURL();
        expect(resolved.ids.has(1)).toBe(true);
        expect(resolved.ids.has(2)).toBe(false);
    });

    it('keeps name-filtered children visible when ids are also selected', () => {
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="location-group-checkboxes"></div></body></html>',
            url: 'http://localhost/?location_group_id=2&location_group_name=Grace'
        });
        w.renderLocationGroupSettings([{ id: 1, name: 'Grace' }, { id: 2, name: 'Ada' }]);
        w.__test.setChildrenData([
            { source: 'planning_center', planning_center_id: '1', location_group_id: 1 },
            { source: 'planning_center', planning_center_id: '2', location_group_id: 2 }
        ]);
        const visible = w.__test.getVisibleChildren().map((c) => c.planning_center_id);
        expect(visible).toEqual(['1', '2']);
    });

    it('escapes location group ids in the settings markup', () => {
        const w = locationGroupWindow();
        w.renderLocationGroupSettings([{ id: '1" onmouseover="alert(1)', name: 'Sneaky' }]);
        const html = w.document.getElementById('location-group-checkboxes').innerHTML;
        expect(html).not.toContain('data-lg-id="1" onmouseover=');
        expect(html).toContain('&quot;');
    });

    it('keeps tied-row order stable across polls with varying API row order', async () => {
        const stamp = new Date().toISOString();
        const rows = () => [
            { ...pcChild('b'), checked_out_at: stamp },
            { ...pcChild('a'), checked_out_at: stamp }
        ];
        let flip = false;
        const w = loadWindow({
            html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
            fetchImpl: async () => {
                flip = !flip;
                const r = rows();
                return { ok: true, json: async () => (flip ? r : [...r].reverse()) };
            }
        });
        await w.fetchChildrenData();
        const first = w.__test.getVisibleChildren().map((c) => c.planning_center_id);
        expect(first).toEqual(['a', 'b']);
        await w.fetchChildrenData();
        expect(w.__test.getVisibleChildren().map((c) => c.planning_center_id)).toEqual(first);
    });

    describe('back/forward cache restore', () => {
        function bfcacheEvent(w, type, persisted) {
            const event = new w.Event(type);
            Object.defineProperty(event, 'persisted', { value: persisted });
            return event;
        }

        function persistedEvent(w, persisted) {
            return bfcacheEvent(w, 'pageshow', persisted);
        }

        function seededWindow() {
            let fetchCount = 0;
            const w = loadWindow({
                html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
                fetchImpl: async () => {
                    fetchCount++;
                    return { ok: true, json: async () => [] };
                }
            });
            w.__test.setDom();
            w.__test.setChildrenData([pcChild('a')]);
            w.__test.updateUI();
            expect(w.document.getElementById('children-list').textContent).toContain('a');
            return { w, fetchCount: () => fetchCount };
        }

        it('empties the board when the page is stored in the bfcache', () => {
            const { w, fetchCount } = seededWindow();

            w.dispatchEvent(bfcacheEvent(w, 'pagehide', true));

            // pagehide runs before the browser freezes the page, so the frozen
            // snapshot is already empty and the restore cannot paint the
            // pre-navigation rows while pageshow is still to come.
            expect(w.__test.getChildrenData()).toEqual([]);
            expect(w.document.getElementById('children-list').childNodes.length).toBe(0);
            expect(fetchCount()).toBe(0);
        });

        it('leaves the board alone on a pagehide that is not a bfcache store', () => {
            const { w } = seededWindow();

            w.dispatchEvent(bfcacheEvent(w, 'pagehide', false));

            expect(w.__test.getChildrenData()).toHaveLength(1);
            expect(w.document.getElementById('children-list').textContent).toContain('a');
        });

        it('clears the rendered children and refetches when persisted', async () => {
            const { w, fetchCount } = seededWindow();

            w.dispatchEvent(persistedEvent(w, true));

            // Data and DOM are gone before the refetch resolves, so the stale
            // names cannot stay on screen while the API is asked about the
            // session.
            expect(w.__test.getChildrenData()).toEqual([]);
            expect(w.document.getElementById('children-list').childNodes.length).toBe(0);
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(fetchCount()).toBeGreaterThan(0);
        });

        it('leaves the rendered children alone when not persisted', () => {
            const { w, fetchCount } = seededWindow();

            w.dispatchEvent(persistedEvent(w, false));

            expect(w.__test.getChildrenData()).toHaveLength(1);
            expect(w.document.getElementById('children-list').textContent).toContain('a');
            expect(fetchCount()).toBe(0);
        });

        it('drops the validator so the refetch gets a full body', async () => {
            const calls = [];
            const w = loadWindow({
                html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
                fetchImpl: async (url, options = {}) => {
                    calls.push(options.headers || {});
                    // Make the failure mode explicit: replaying the stale
                    // validator earns a 304 and would leave the cleared board
                    // showing "No children called yet".
                    if (options.headers && options.headers['If-None-Match'] === 'W/"v1"') {
                        return {
                            ok: false,
                            status: 304,
                            headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : null) },
                            json: async () => {
                                throw new Error('a 304 must not be parsed');
                            }
                        };
                    }
                    return {
                        ok: true,
                        status: 200,
                        headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : 'application/json') },
                        json: async () => [pcChild('a')]
                    };
                }
            });

            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise((resolve) => setTimeout(resolve, 10));
            const before = calls.length;
            expect(before).toBeGreaterThan(0);
            expect(w.document.getElementById('children-list').textContent).toContain('a');

            w.dispatchEvent(persistedEvent(w, true));
            await new Promise((resolve) => setTimeout(resolve, 10));

            // The pre-navigation validator no longer describes what is on
            // screen, so sending it would earn a 304 against the cleared board.
            expect(calls).toHaveLength(before + 1);
            expect(calls[calls.length - 1]['If-None-Match']).toBeUndefined();
            expect(w.document.getElementById('children-list').textContent).toContain('a');
        });

        it('clears the overdue drawer and badge state', async () => {
            const w = loadWindow({
                html: `<!doctype html><html><body>
                    <div id="children-list"></div>
                    <button id="overdue-badge" class="hidden"></button>
                    <div id="overdue-sheet" class="translate-y-full" role="dialog" tabindex="-1" inert></div>
                    <div id="overdue-sheet-backdrop" class="hidden"></div>
                    <div id="overdue-sheet-list"></div>
                    <span id="overdue-sheet-count"></span>
                </body></html>`,
                fetchImpl: async () => ({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => []
                })
            });
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise((resolve) => setTimeout(resolve, 10));

            w.__test.setChildrenData([overdueChild('a', 6)]);
            w.updateUI();
            w.updateOverdueUI();
            w.openOverdueSheet();
            expect(w.document.getElementById('overdue-sheet-list').childNodes.length).toBeGreaterThan(0);
            expect(w.document.getElementById('overdue-badge').classList.contains('hidden')).toBe(false);

            w.dispatchEvent(persistedEvent(w, true));

            // Synchronously, before the refetch resolves: the drawer must be
            // closed and purged, and the badge/count reset, so the restored
            // rows cannot linger behind a stale "open" flag.
            const sheet = w.document.getElementById('overdue-sheet');
            expect(sheet.classList.contains('translate-y-full')).toBe(true);
            expect(sheet.getAttribute('aria-hidden')).toBe('true');
            expect(w.document.getElementById('overdue-sheet-list').childNodes.length).toBe(0);
            const badge = w.document.getElementById('overdue-badge');
            expect(badge.classList.contains('hidden')).toBe(true);
            expect(badge.getAttribute('aria-label')).toBe('No overdue checkouts');
            expect(w.document.getElementById('overdue-sheet-count').textContent).toBe('No overdue');

            // The empty refetch must not repopulate the closed drawer.
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(w.document.getElementById('overdue-sheet-list').childNodes.length).toBe(0);
        });

        it('holds the fetch guard until the restore refetch settles', async () => {
            const requests = [];
            const isCheckouts = (url) => String(url).includes('/v1/checkins/checkouts');
            const w = loadWindow({
                html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
                fetchImpl: (url, options = {}) => {
                    if (!isCheckouts(url)) {
                        return Promise.resolve({
                            ok: true,
                            status: 200,
                            headers: { get: () => null },
                            json: async () => []
                        });
                    }
                    return new Promise((resolve, reject) => {
                        const request = { url: String(url), options, aborted: false, resolve, reject };
                        requests.push(request);
                        if (options.signal) {
                            options.signal.addEventListener('abort', () => {
                                request.aborted = true;
                                const error = new Error('aborted');
                                error.name = 'AbortError';
                                reject(error);
                            });
                        }
                    });
                }
            });
            w.__test.setDom();
            w.__test.setChildrenData([pcChild('a')]);
            w.__test.updateUI();

            const firstPoll = w.fetchChildrenData();
            expect(requests).toHaveLength(1);

            w.dispatchEvent(persistedEvent(w, true));
            expect(requests).toHaveLength(2);
            expect(requests[0].aborted).toBe(true);

            // Let the aborted request's finally run. It no longer owns the
            // controller, so the replacement fetch must keep the guard held.
            await firstPoll;
            w.fetchChildrenData();
            expect(requests).toHaveLength(2);

            requests[1].resolve({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => []
            });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(w.__test.getChildrenData()).toEqual([]);
        });

        it('renders the drawer again on reopen after a restore cleared its signature', async () => {
            const checkedOutAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
            const row = () => ({
                source: 'planning_center',
                planning_center_id: 'a',
                first_name: 'Alpha',
                last_name: 'Test',
                security_code: 'A1',
                location_group_id: 1,
                checked_out_at: checkedOutAt
            });
            const w = loadWindow({
                html: `<!doctype html><html><body>
                    <div id="children-list"></div>
                    <button id="overdue-badge" class="hidden"></button>
                    <div id="overdue-sheet" class="translate-y-full" role="dialog" tabindex="-1" inert></div>
                    <div id="overdue-sheet-backdrop" class="hidden"></div>
                    <div id="overdue-sheet-list"></div>
                    <span id="overdue-sheet-count"></span>
                </body></html>`,
                fetchImpl: async () => ({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => [row()]
                })
            });
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise((resolve) => setTimeout(resolve, 10));

            w.openOverdueSheet();
            expect(w.document.getElementById('overdue-sheet-list').textContent).toContain('Alpha');
            w.closeOverdueSheet();

            w.dispatchEvent(persistedEvent(w, true));
            await new Promise((resolve) => setTimeout(resolve, 10));

            // Same rows come back. Without clearing lastSheetSignature the
            // cleared drawer's signature still matches and the reopen renders
            // nothing.
            w.openOverdueSheet();
            expect(w.document.getElementById('overdue-sheet-list').textContent).toContain('Alpha');
        });

        it('drops optimistic confirmations that belong to the discarded payload', async () => {
            const checkedOutAtMs = Date.now() - 10 * 60 * 1000;
            const row = {
                ...pcChild('a'),
                checked_out_at: new Date(checkedOutAtMs).toISOString()
            };
            const w = loadWindow({
                html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
                fetchImpl: async () => ({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => [row]
                })
            });
            w.__test.setDom();
            w.__test.setChildrenData([{ ...row, checked_out_at_ms: checkedOutAtMs }]);
            // A tick the store never confirmed hides the child from the badge.
            w.__test.setConfirmationOverride('pc:a', true);
            expect(w.getOverdueChildren()).toHaveLength(0);

            w.dispatchEvent(persistedEvent(w, true));
            await new Promise((resolve) => setTimeout(resolve, 10));

            // The override described the discarded payload. The API just said
            // the child is unconfirmed, so the child is overdue again.
            expect(w.getOverdueChildren()).toHaveLength(1);
        });

        it('sends the user to the login page when the restore refetch finds no session', async () => {
            const navigations = [];
            let status = 200;
            const w = loadWindow({
                html: '<!doctype html><html><body><div id="children-list"></div></body></html>',
                navigationLog: navigations,
                fetchImpl: async () => status === 200
                    ? {
                        ok: true,
                        status: 200,
                        headers: { get: () => null },
                        json: async () => [pcChild('a')]
                    }
                    : {
                        ok: false,
                        status: 401,
                        headers: { get: () => null },
                        json: async () => ({ error: 'Unauthorized' })
                    }
            });
            w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(w.document.getElementById('children-list').textContent).toContain('a');
            expect(navigations).toHaveLength(0);

            status = 401;
            w.dispatchEvent(persistedEvent(w, true));
            await new Promise((resolve) => setTimeout(resolve, 10));

            // The board is blank before the refetch resolves and stays blank
            // when the API says the session is gone. jsdom cannot follow the
            // navigation, so the redirect is observed as the attempted one.
            expect(w.document.getElementById('children-list').childNodes.length).toBe(0);
            expect(navigations).toHaveLength(1);
        });
    });

    describe('shipped checkouts page', () => {
        function shippedPage() {
            return fs.readFileSync(
                path.resolve(process.cwd(), 'internal/web/static/pages/checkoutsv1/checkouts.html'),
                'utf8'
            );
        }

        // The boot watchdog lives in the page's inline script, so executing it
        // means parsing the shipped page with scripting on. beforeParse swaps
        // the timer for a handle the test can fire without waiting.
        function watchdogWindow() {
            const dom = new JSDOM(shippedPage(), {
                runScripts: 'dangerously',
                beforeParse(window) {
                    window.setTimeout = (callback) => {
                        window.__runBootWatchdog = callback;
                        return 0;
                    };
                }
            });
            return dom.window;
        }

        it('shows a no-JS message and hides the loading row when scripting is disabled', () => {
            // jsdom's scripting flag is off by default, which is exactly the
            // no-JS state: <noscript> children are parsed as real elements.
            const dom = new JSDOM(shippedPage());
            const doc = dom.window.document;
            const loading = doc.getElementById('checkouts-loading');

            expect(loading).not.toBeNull();
            expect(loading.textContent).toContain('Loading children data');

            // <style> is metadata content, so it cannot live in a body-level
            // <noscript> (transparent, flow content). The rule belongs in head.
            const style = doc.head.querySelector('noscript style');
            expect(style).not.toBeNull();
            expect(style.textContent).toContain('#checkouts-loading');
            expect(style.textContent).toContain('display: none');

            const message = [...doc.querySelectorAll('noscript')]
                .find((element) => element.textContent.includes('This page requires JavaScript.'));
            expect(message).toBeDefined();
        });

        it('replaces the loading row when checkouts.js never boots', () => {
            const w = watchdogWindow();
            expect(typeof w.__runBootWatchdog).toBe('function');

            w.__runBootWatchdog();

            // The no-JS message only renders when scripting is disabled. If the
            // script 404s or is blocked, the reader otherwise stares at a
            // placeholder that will never resolve.
            expect(w.document.getElementById('checkouts-loading').textContent)
                .toContain('Unable to load checkouts');
        });

        it('leaves the loading row alone once checkouts.js has booted', () => {
            const w = watchdogWindow();
            w.__checkoutsInitialized = true;

            w.__runBootWatchdog();

            // A slow first poll is not a load failure: boot marks the script as
            // alive before any request, so the watchdog must stand down.
            expect(w.document.getElementById('checkouts-loading').textContent)
                .toContain('Loading children data');
        });

        it('ships the search panel collapsed, inert, and hidden from assistive tech', () => {
            const dom = new JSDOM(shippedPage());
            const controls = dom.window.document.getElementById('search-controls');

            // height:0/opacity:0 is visual only; without inert the input,
            // switch and group checkboxes stay in the tab order.
            expect(controls).not.toBeNull();
            expect(controls.hasAttribute('inert')).toBe(true);
            expect(controls.getAttribute('aria-hidden')).toBe('true');
        });

        it('ships the overdue sheet as a modal dialog', () => {
            const dom = new JSDOM(shippedPage());
            const sheet = dom.window.document.getElementById('overdue-sheet');

            expect(sheet).not.toBeNull();
            expect(sheet.getAttribute('role')).toBe('dialog');
            expect(sheet.getAttribute('aria-modal')).toBe('true');
            expect(sheet.hasAttribute('inert')).toBe(true);
        });
    });
});
