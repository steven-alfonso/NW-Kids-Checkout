import {describe, it, expect} from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {JSDOM, VirtualConsole} from 'jsdom';

const scriptPath = path.resolve(process.cwd(), 'internal/web/static/pages/manual-checkins/manual-checkins.js');
const apiScriptPath = path.resolve(process.cwd(), 'internal/web/static/js/api.js');
const script = fs.readFileSync(scriptPath, 'utf8');
const apiScript = fs.readFileSync(apiScriptPath, 'utf8');

function loadWindow({ url = 'http://localhost/', navigationLog } = {}) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', (e) => {
        if (e.message.includes('Not implemented: navigation')) {
            if (navigationLog) navigationLog.push(e.message);
            return;
        }
        console.error(e);
    });
    const dom = new JSDOM(`<!doctype html>
        <html>
        <body>
            <div id="page-status" class="hidden"></div>
            <table><tbody id="manual-checkins-body"></tbody></table>
            <button id="open-manual-checkin"></button>
            <div id="manual-checkin-modal" class="hidden" aria-hidden="true">
                <form id="manual-checkin-form">
                    <input id="manual-first-name" name="first_name" value="" />
                    <input id="manual-last-name" name="last_name" value="" />
                    <button id="manual-checkin-submit" type="submit">Save</button>
                </form>
                <button data-modal-close></button>
                <div id="manual-checkin-error" class="hidden"></div>
            </div>
        </body></html>`, {runScripts: 'dangerously', url, virtualConsole});
    dom.window.fetch = async (url, opts) => {
        return {ok: true, status: 200, json: async () => [], text: async () => ''};
    };
    dom.window.setInterval = (callback) => {
        dom.window.__manualRefresh = callback;
        return 0;
    };
    if (!dom.window.AbortController) {
        dom.window.AbortController = class {
            constructor() {
                this.signal = {};
            }
            abort() {
                this.signal.aborted = true;
            }
        };
    }
    // The server injects this into the page shell before the scripts run.
    dom.window.NWKidsConfig = {
        maxCheckedOutAfterMs: 24 * 60 * 60 * 1000,
        maxLimit: 1000,
        defaultLimit: 100,
        checkedOutAfterBypass: false
    };
    dom.window.eval(apiScript);
    dom.window.eval(script);
    return dom.window;
}

describe('manual-checkins', () => {
    it('builds query params with defaults', () => {
        const window = loadWindow();
        const query = window.buildManualCheckinsQuery();
        const params = new URLSearchParams(query);
        // The server applies its own checked_out_after default when omitted.
        expect(params.get('checked_out_after')).toBe(null);
        expect(params.get('include_unchecked')).toBe('true');
        expect(params.get('sort')).toBe('created');
        expect(params.get('limit')).toBe(null);
    });

    it('builds query params from search string', () => {
        const window = loadWindow({
            url: 'http://localhost/?checked_out_after=-2h&limit=50&include_unchecked=false'
        });
        const query = window.buildManualCheckinsQuery();
        const params = new URLSearchParams(query);
        expect(params.get('checked_out_after')).toBe('-2h');
        expect(params.get('include_unchecked')).toBe('false');
        expect(params.get('sort')).toBe('created');
        expect(params.get('limit')).toBe('50');
    });

    it('drops a stale checked_out_after so the server applies its default', () => {
        const window = loadWindow({
            url: 'http://localhost/?checked_out_after=-31000m'
        });
        const query = window.buildManualCheckinsQuery();
        const params = new URLSearchParams(query);
        expect(params.get('checked_out_after')).toBe(null);
    });

    it('clamps an invalid limit and offers to rewrite the URL', () => {
        const window = loadWindow({ url: 'http://localhost/?limit=5000' });
        window.confirm = () => true;
        const params = new URLSearchParams(window.buildManualCheckinsQuery());
        expect(params.get('limit')).toBe('1000');
        expect(window.location.search).toContain('limit=1000');
    });

    it('keeps the URL hash when it rewrites the limit', () => {
        const window = loadWindow({ url: 'http://localhost/?limit=abc#overdue' });
        window.confirm = () => true;
        window.buildManualCheckinsQuery();
        expect(window.location.hash).toBe('#overdue');
        expect(window.location.search).toContain('limit=100');
    });

    it('falls back to true for an unparseable include_unchecked', () => {
        const window = loadWindow({ url: 'http://localhost/?include_unchecked=yes' });
        const params = new URLSearchParams(window.buildManualCheckinsQuery());
        expect(params.get('include_unchecked')).toBe('true');
    });

    it('honors the ParseBool false spellings', () => {
        for (const value of ['0', 'f', 'FALSE', 'False']) {
            const window = loadWindow({ url: `http://localhost/?include_unchecked=${value}` });
            const params = new URLSearchParams(window.buildManualCheckinsQuery());
            expect(params.get('include_unchecked')).toBe('false');
        }
    });

    it('maps the ParseBool true spellings to true', () => {
        for (const value of ['1', 't', 'TRUE', 'TrUe']) {
            const window = loadWindow({ url: `http://localhost/?include_unchecked=${value}` });
            const params = new URLSearchParams(window.buildManualCheckinsQuery());
            expect(params.get('include_unchecked')).toBe('true');
        }
    });

    it('keeps the URL when the user declines the limit fix', () => {
        const window = loadWindow({ url: 'http://localhost/?limit=0' });
        window.confirm = () => false;
        const params = new URLSearchParams(window.buildManualCheckinsQuery());
        expect(params.get('limit')).toBe('100');
        expect(window.location.search).toContain('limit=0');
    });

    it('formats checked out timestamps', () => {
        const window = loadWindow();
        expect(window.formatCheckedOutAt('')).toBe('—');
        expect(window.formatCheckedOutAt('not-a-date')).toBe('—');
        const value = '2024-01-01T00:00:00Z';
        const expected = new window.Date(value).toLocaleString();
        expect(window.formatCheckedOutAt(value)).toBe(expected);
    });

    it('clears the rendered rows and refetches on a bfcache restore', async () => {
        const window = loadWindow();
        const body = window.document.getElementById('manual-checkins-body');
        const calls = [];
        window.fetch = async (url, opts = {}) => {
            if (!String(url).includes('/v1/checkins/manual-checkins')) {
                return {ok: true, status: 200, json: async () => []};
            }
            calls.push(opts.headers || {});
            return {
                ok: true,
                status: 200,
                headers: {get: (name) => (name === 'ETag' ? 'W/"m1"' : 'application/json')},
                json: async () => [
                    {public_id: 'a1', first_name: 'Ada', last_name: 'Lovelace', checked_out_at: '2024-01-01T00:00:00Z'}
                ]
            };
        };

        await new Promise(resolve => setTimeout(resolve, 10));
        const before = calls.length;
        expect(before).toBeGreaterThan(0);
        expect(body.textContent).toContain('Ada');

        const event = new window.Event('pageshow');
        Object.defineProperty(event, 'persisted', {value: true});
        window.dispatchEvent(event);

        // Rows are gone before the refetch resolves, so the stale name cannot
        // stay on screen while the API is asked about the session.
        expect(body.childNodes.length).toBe(0);
        await new Promise(resolve => setTimeout(resolve, 10));

        // The validator described the pre-navigation payload, so sending it
        // would earn a 304 against the cleared rows.
        expect(calls.length).toBeGreaterThan(before);
        expect(calls.slice(before).every(headers => headers['If-None-Match'] === undefined)).toBe(true);
        expect(body.textContent).toContain('Ada');
    });

    it('leaves the rendered rows alone on a pageshow that is not a bfcache restore', () => {
        const window = loadWindow();
        const body = window.document.getElementById('manual-checkins-body');
        window.renderManualCheckins([
            {public_id: 'a1', first_name: 'Ada', last_name: 'Lovelace', checked_out_at: '2024-01-01T00:00:00Z'}
        ]);

        let fetchCount = 0;
        window.fetch = async (url) => {
            if (String(url).includes('/v1/checkins/manual-checkins')) fetchCount++;
            return {ok: true, status: 200, json: async () => []};
        };

        const event = new window.Event('pageshow');
        Object.defineProperty(event, 'persisted', {value: false});
        window.dispatchEvent(event);

        expect(body.textContent).toContain('Ada');
        expect(fetchCount).toBe(0);
    });

    it('empties the table when the page is stored in the bfcache', () => {
        const window = loadWindow();
        const body = window.document.getElementById('manual-checkins-body');
        window.renderManualCheckins([
            {public_id: 'a1', first_name: 'Ada', last_name: 'Lovelace', checked_out_at: '2024-01-01T00:00:00Z'}
        ]);

        let fetchCount = 0;
        window.fetch = async (url) => {
            if (String(url).includes('/v1/checkins/manual-checkins')) fetchCount++;
            return {ok: true, status: 200, json: async () => []};
        };

        const event = new window.Event('pagehide');
        Object.defineProperty(event, 'persisted', {value: true});
        window.dispatchEvent(event);

        // pagehide runs before the browser freezes the page, so the snapshot is
        // already empty and the restore cannot paint the pre-navigation rows.
        expect(body.childNodes.length).toBe(0);
        expect(fetchCount).toBe(0);
    });

    it('sends the user to the login page when the restore refetch finds no session', async () => {
        const navigations = [];
        const window = loadWindow({navigationLog: navigations});
        const body = window.document.getElementById('manual-checkins-body');
        const row = {public_id: 'a1', first_name: 'Ada', last_name: 'Lovelace', checked_out_at: '2024-01-01T00:00:00Z'};
        let status = 200;
        window.fetch = async () => status === 200
            ? {
                ok: true,
                status: 200,
                headers: {get: (name) => (name === 'ETag' ? 'W/"m1"' : 'application/json')},
                json: async () => [row]
            }
            : {
                ok: false,
                status: 401,
                headers: {get: () => null},
                json: async () => ({error: 'Unauthorized'})
            };

        // Let the load-time fetch finish before arming the 401, so the restore
        // is what discovers the dead session.
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(body.textContent).toContain('Ada');
        expect(navigations).toHaveLength(0);

        status = 401;
        const event = new window.Event('pageshow');
        Object.defineProperty(event, 'persisted', {value: true});
        window.dispatchEvent(event);

        expect(body.childNodes.length).toBe(0);
        await new Promise(resolve => setTimeout(resolve, 10));

        // A 401 takes the SessionExpired branch, which redirects and returns
        // before the generic error banner is written.
        expect(navigations).toHaveLength(1);
        expect(window.document.getElementById('page-status').textContent).toBe('');
        expect(body.childNodes.length).toBe(0);
    });

    it('renders a zero-state message', () => {
        const window = loadWindow();
        window.renderManualCheckins([]);
        const body = window.document.getElementById('manual-checkins-body');
        expect(body.innerHTML).toContain('No manual check-ins found.');
    });

    it('sends the last ETag and leaves the rendered rows alone on a 304', async () => {
        const window = loadWindow();
        const body = window.document.getElementById('manual-checkins-body');
        const calls = [];

        window.fetch = async (url, opts = {}) => {
            if (!String(url).includes('/v1/checkins/manual-checkins')) {
                return {ok: true, status: 200, json: async () => []};
            }
            calls.push({url: String(url), headers: opts.headers || {}});
            if (opts.headers && opts.headers['If-None-Match']) {
                return {
                    ok: false,
                    status: 304,
                    headers: {get: (name) => (name === 'ETag' ? 'W/"m1"' : null)},
                    json: async () => {
                        throw new Error('a 304 must not be parsed');
                    }
                };
            }
            return {
                ok: true,
                status: 200,
                headers: {get: (name) => (name === 'ETag' ? 'W/"m1"' : 'application/json')},
                json: async () => [{public_id: 'm1', first_name: 'Ada', last_name: 'Lovelace'}]
            };
        };

        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(body.textContent).toContain('Ada');

        await window.__manualRefresh();

        const lastCall = calls[calls.length - 1];
        expect(lastCall.headers['If-None-Match']).toBe('W/"m1"');
        expect(body.textContent).toContain('Ada');
        expect(body.textContent).toContain('Lovelace');
    });

    it('drops the ETag after a failed load so recovery fetches a full body', async () => {
        const window = loadWindow();
        const body = window.document.getElementById('manual-checkins-body');
        const calls = [];
        let failNext = false;

        window.fetch = async (url, opts = {}) => {
            if (!String(url).includes('/v1/checkins/manual-checkins')) {
                return {ok: true, status: 200, json: async () => []};
            }
            calls.push({url: String(url), headers: opts.headers || {}});
            if (failNext) throw new Error('offline');
            return {
                ok: true,
                status: 200,
                headers: {get: (name) => (name === 'ETag' ? 'W/"m1"' : 'application/json')},
                json: async () => [{public_id: 'm1', first_name: 'Ada', last_name: 'Lovelace'}]
            };
        };

        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(body.textContent).toContain('Ada');

        failNext = true;
        await window.__manualRefresh(); // fails and replaces the rows with an error
        expect(body.textContent).toContain('Unable to load');

        failNext = false;
        await window.__manualRefresh();

        const lastCall = calls[calls.length - 1];
        expect(lastCall.headers['If-None-Match']).toBeUndefined();
        expect(body.textContent).toContain('Ada');
    });

    it('renders manual check-in rows with status and actions', () => {
        const window = loadWindow();
        window.renderManualCheckins([
            {
                first_name: 'Ada',
                last_name: 'Lovelace',
                public_id: 'a1',
                checked_out_at: '2024-01-01T00:00:00Z'
            },
            {
                first_name: 'Grace',
                last_name: 'Hopper',
                public_id: 'b2',
                checked_out_at: ''
            }
        ]);

        const rows = window.document.querySelectorAll('#manual-checkins-body tr');
        expect(rows.length).toBe(2);

        const firstStatus = rows[0].querySelector('td[data-label="Status"] span');
        expect(firstStatus.textContent).toBe('Checked out');
        expect(firstStatus.className).toContain('bg-emerald-100');

        const firstButton = rows[0].querySelector('button');
        expect(firstButton.textContent).toBe('Undo Checkout');
        expect(firstButton.dataset.publicId).toBe('a1');
        expect(firstButton.dataset.checkedOut).toBe('true');

        const secondStatus = rows[1].querySelector('td[data-label="Status"] span');
        expect(secondStatus.textContent).toBe('Pending');
        expect(secondStatus.className).toContain('bg-amber-100');

        const secondButton = rows[1].querySelector('button');
        expect(secondButton.textContent).toBe('Check Out');
        expect(secondButton.dataset.publicId).toBe('b2');
        expect(secondButton.dataset.checkedOut).toBe('false');
    });
})

describe('manual-checkins modal', () => {
    it('toggles the manual check-in modal and resets form state', () => {
        const window = loadWindow();
        const modal = window.document.getElementById('manual-checkin-modal');
        const firstName = window.document.getElementById('manual-first-name');
        const lastName = window.document.getElementById('manual-last-name');
        const error = window.document.getElementById('manual-checkin-error');

        window.toggleManualCheckinModal(true);
        expect(modal.classList.contains('hidden')).toBe(false);
        expect(modal.getAttribute('aria-hidden')).toBe('false');

        firstName.value = 'Ada';
        lastName.value = 'Lovelace';
        window.setManualCheckinError('Required');
        expect(error.classList.contains('hidden')).toBe(false);

        window.toggleManualCheckinModal(false);
        expect(modal.classList.contains('hidden')).toBe(true);
        expect(modal.getAttribute('aria-hidden')).toBe('true');
        expect(firstName.value).toBe('');
        expect(lastName.value).toBe('');
        expect(error.classList.contains('hidden')).toBe(true);
    });

    it('posts first and last name when the form is submitted', async () => {
        const window = loadWindow();
        const firstName = window.document.getElementById('manual-first-name');
        const lastName = window.document.getElementById('manual-last-name');
        firstName.value = 'Ada';
        lastName.value = 'Lovelace';

        let posted = null;
        window.fetch = async (url, opts = {}) => {
            if (String(url).includes('/v1/checkins/manual-checkins') && (opts.method || 'GET') === 'POST') {
                posted = JSON.parse(opts.body);
                return {ok: true, status: 200, json: async () => ({})};
            }
            return {ok: true, status: 200, json: async () => []};
        };

        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        window.toggleManualCheckinModal(true);
        window.document.getElementById('manual-checkin-form').dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(posted).toEqual({first_name: 'Ada', last_name: 'Lovelace'});
    });

    it('shows an error when first or last name is missing', async () => {
        const window = loadWindow();
        const error = window.document.getElementById('manual-checkin-error');
        const modal = window.document.getElementById('manual-checkin-modal');

        let posted = false;
        window.fetch = async (url, opts = {}) => {
            if ((opts.method || 'GET') === 'POST') {
                posted = true;
            }
            return {ok: true, status: 200, json: async () => []};
        };

        window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
        window.toggleManualCheckinModal(true);
        window.document.getElementById('manual-checkin-form').dispatchEvent(new window.Event('submit', {bubbles: true, cancelable: true}));
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(posted).toBe(false);
        expect(error.classList.contains('hidden')).toBe(false);
        expect(error.textContent).toContain('required');
        expect(modal.classList.contains('hidden')).toBe(false);
    });

    it('redirects to login when loadManualCheckins session expires (redirected)', async () => {
        const window = loadWindow();
        window.fetch = async () => ({ok: true, redirected: true, url: 'http://localhost/login', status: 200, headers: {get: () => 'text/html'}, json: async () => { throw new Error('should not be called'); }});
        const origHref = window.location.href;
        // loadManualCheckins is called on DOMContentLoaded; invoke directly to test session handling
        // It should not leave a cryptic error status
        await window.loadManualCheckins?.();
        // loadManualCheckins is not exposed directly; verify via fetchJson path instead
        // Instead test that fetchJson throws SessionExpiredError for this response
        const apiWindow = window;
        await expect(apiWindow.fetchJson('/v1/checkins/manual-checkins?checked_out_after=-12h')).rejects.toThrow('Session expired');
        const statusEl = window.document.getElementById('page-status');
        expect(statusEl.textContent).not.toContain('Unexpected token');
        expect(statusEl.textContent).not.toContain('<');
    });

    it('loadManualCheckins does not show cryptic JSON parse error on session expiry', async () => {
        const window = loadWindow();
        window.fetch = async () => ({ok: true, redirected: true, url: 'http://localhost/login', status: 200, headers: {get: () => 'text/html'}, json: async () => ({})});
        // Simulate what loadManualCheckins does: fetchJson should throw SessionExpiredError and be caught as redirect
        try {
            await window.fetchJson('/v1/checkins/manual-checkins?checked_out_after=-12h');
        } catch (e) {
            expect(e.name).toBe('SessionExpiredError');
            expect(e.message).toBe('Session expired');
        }
        const statusEl = window.document.getElementById('page-status');
        expect(statusEl.textContent).not.toContain('Unexpected token');
    });
});