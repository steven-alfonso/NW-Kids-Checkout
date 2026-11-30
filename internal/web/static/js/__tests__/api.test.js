import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const scriptPath = path.resolve(process.cwd(), 'internal/web/static/js/api.js');
const script = fs.readFileSync(scriptPath, 'utf8');

function loadWindow() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'dangerously',
    url: 'http://localhost/'
  });
  // The server injects this before loading api.js; mirror that here.
  dom.window.NWKidsConfig = {
    maxCheckedOutAfterMs: 24 * 60 * 60 * 1000,
    maxLimit: 1000,
    defaultLimit: 100,
    checkedOutAfterBypass: false
  };
  dom.window.eval(script);
  return dom.window;
}

describe('api', () => {
  describe('fetchJsonWithETag', () => {
    it('is exported to window', () => {
      const window = loadWindow();
      expect(typeof window.fetchJsonWithETag).toBe('function');
    });

    it('returns data and the ETag for a 200 response', async () => {
      const window = loadWindow();
      const mockData = { foo: 'bar' };
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockData,
        clone: () => ({ text: async () => JSON.stringify(mockData) }),
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : 'application/json') }
      });

      const result = await window.fetchJsonWithETag('/api');
      expect(result).toEqual({ notModified: false, etag: 'W/"v1"', data: mockData });
    });

    it('returns notModified without parsing a 304 response', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 304,
        json: async () => {
          throw new Error('304 must not be parsed');
        },
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: (name) => (name === 'ETag' ? 'W/"v1"' : null) }
      });

      const result = await window.fetchJsonWithETag('/api');
      expect(result).toEqual({ notModified: true, etag: 'W/"v1"', data: null });
    });

    it('maps a 401 JSON response to SessionExpiredError', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        redirected: false,
        url: 'http://localhost/v1/checkins/checkouts',
        headers: { get: () => 'application/json' }
      });

      await expect(window.fetchJsonWithETag('/api')).rejects.toThrow('Session expired');
    });

    it('does not treat a non-login HTML error page as session expiry', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        redirected: false,
        url: 'http://localhost/v1/checkins/checkouts',
        headers: { get: () => 'text/html' },
        json: async () => {
          throw new Error('not JSON');
        }
      });

      await expect(window.fetchJsonWithETag('/api')).rejects.toThrow(
        'Request failed with status 503'
      );
    });

    it('does not treat an empty 5xx as unchanged', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        redirected: false,
        url: 'http://localhost/v1/checkins/checkouts',
        headers: { get: () => null },
        clone: () => ({ text: async () => '' }),
        json: async () => {
          throw new Error('not JSON');
        }
      });

      await expect(
        window.fetchJsonWithETag('/api', { headers: { 'If-None-Match': 'W/"old"' } })
      ).rejects.toThrow('Request failed with status 503');
    });

    it('returns an empty validator when a 200 has no ETag', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => null },
        json: async () => ({ ok: true })
      });

      const result = await window.fetchJsonWithETag('/api');
      expect(result).toEqual({ notModified: false, etag: '', data: { ok: true } });
    });

    it('keeps the sent validator when an intermediary returns an empty 200', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: (name) => (name === 'ETag' ? 'W/"new"' : 'application/json') },
        clone: () => ({ text: async () => '' }),
        json: async () => {
          throw new Error('an empty 200 must not be parsed');
        }
      });

      const result = await window.fetchJsonWithETag('/api', {
        headers: { 'If-None-Match': 'W/"old"' }
      });

      expect(result).toEqual({ notModified: true, etag: 'W/"old"', data: null });
    });

    it('retries without the validator when a 304 carries a different ETag', async () => {
      const window = loadWindow();
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({
          status: 304,
          headers: { get: (name) => (name === 'ETag' ? 'W/"other"' : null) }
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          redirected: false,
          url: 'http://localhost/api',
          headers: { get: (name) => (name === 'ETag' ? 'W/"good"' : 'application/json') },
          json: async () => ({ ok: true })
        });
      window.fetch = fetchMock;

      const result = await window.fetchJsonWithETag('/api', {
        headers: { 'If-None-Match': 'W/"old"' }
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1].headers).not.toHaveProperty('If-None-Match');
      expect(result).toEqual({ notModified: false, etag: 'W/"good"', data: { ok: true } });
    });
  });

  describe('fetchJson', () => {
    it('is exported to window', () => {
      const window = loadWindow();
      expect(typeof window.fetchJson).toBe('function');
    });

    it('returns parsed JSON for 2xx responses', async () => {
      const window = loadWindow();
      const mockData = { foo: 'bar' };
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockData,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' }
      });

      const result = await window.fetchJson('/api');
      expect(result).toEqual(mockData);
    });

    it('throws SessionExpiredError on redirect to /login', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        redirected: true,
        url: 'http://localhost/login',
        headers: { get: () => 'text/html' }
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Session expired');
      try {
        await window.fetchJson('/api');
      } catch (e) {
        expect(e).toBeInstanceOf(window.SessionExpiredError);
      }
    });

    it('throws SessionExpiredError when response URL ends with /login', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/login',
        headers: { get: () => 'text/html' }
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Session expired');
    });

    it('reports a non-login HTML error page as a status error', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'text/html; charset=utf-8' },
        json: async () => {
          throw new Error('not JSON');
        }
      });

      await expect(window.fetchJson('/api')).rejects.toThrow(
        'Request failed with status 503'
      );
    });

    it('parses data.sorry for error messages', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' },
        status: 400,
        json: async () => ({ sorry: 'Invalid status transition' })
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Invalid status transition');
    });

    it('parses data.error for 403 responses', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' },
        status: 403,
        json: async () => ({ error: 'Forbidden: Insufficient permissions' })
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Forbidden: Insufficient permissions');
    });

    it('falls back to data.message', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' },
        status: 500,
        json: async () => ({ message: 'Server error message' })
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Server error message');
    });

    it('falls back to generic status message when no error body', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' },
        status: 500,
        json: async () => ({})  // Empty body
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Request failed with status 500');
    });

    it('passes through fetch options', async () => {
      const window = loadWindow();
      const mockData = { success: true };
      window.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => mockData,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'application/json' }
      });

      const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foo: 'bar' })
      };

      await window.fetchJson('/api', options);
      expect(window.fetch).toHaveBeenCalledWith('/api', options);
    });

    it('handles non-JSON error responses gracefully', async () => {
      const window = loadWindow();
      window.fetch = vi.fn().mockResolvedValue({
        ok: false,
        redirected: false,
        url: 'http://localhost/api',
        headers: { get: () => 'text/plain' },
        status: 400,
        json: async () => { throw new Error('Not JSON'); }
      });

      await expect(window.fetchJson('/api')).rejects.toThrow('Request failed with status 400');
    });
  });

  describe('safeCheckedOutAfter', () => {
    const now = Date.parse('2026-11-29T15:00:00Z');

    it('is exported to window', () => {
      const window = loadWindow();
      expect(typeof window.safeCheckedOutAfter).toBe('function');
      expect(window.safeCheckedOutAfter).toBe(window.NWKidsApi.safeCheckedOutAfter);
    });

    it.each(['-31m', '-12h', '-23h', '-0s', ' -31m '])('keeps %s', (value) => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter(value, now)).toBe(value.trim());
    });

    it.each(['-1h30m', '-2h45m', '-500ms', '.5h', '0', '-0', '+0', '0s'])('keeps %s', (value) => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter(value, now)).toBe(value);
    });

    it('keeps an absolute time inside the window', () => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter('2026-11-29T14:30:00Z', now)).toBe('2026-11-29T14:30:00Z');
      expect(window.safeCheckedOutAfter('2026-11-29T16:00:00+02:00', now)).toBe('2026-11-29T16:00:00+02:00');
    });

    it('keeps a future time', () => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter('2026-11-29T16:00:00Z', now)).toBe('2026-11-29T16:00:00Z');
      expect(window.safeCheckedOutAfter('+1h', now)).toBe('+1h');
    });

    it('drops the stale -31000m bookmark', () => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter('-31000m', now)).toBeNull();
    });

    it('keeps an out-of-window value when the server bypass is on', () => {
      const window = loadWindow();
      window.NWKidsConfig = { checkedOutAfterBypass: true };
      expect(window.safeCheckedOutAfter('-31000m', now)).toBe('-31000m');
      expect(window.safeCheckedOutAfter('2026-11-01T00:00:00Z', now)).toBe('2026-11-01T00:00:00Z');
    });

    it('still drops unparseable values when the bypass is on', () => {
      const window = loadWindow();
      window.NWKidsConfig = { checkedOutAfterBypass: true };
      expect(window.safeCheckedOutAfter('yesterday', now)).toBeNull();
    });

    it('uses the max window the server injected', () => {
      const window = loadWindow();
      window.NWKidsConfig = { maxCheckedOutAfterMs: 60 * 60 * 1000, checkedOutAfterBypass: false };
      expect(window.safeCheckedOutAfter('-31m', now)).toBe('-31m');
      expect(window.safeCheckedOutAfter('-2h', now)).toBeNull();
    });

    it('forwards the value when the page has no server config', () => {
      const window = loadWindow();
      window.NWKidsConfig = undefined;
      expect(window.safeCheckedOutAfter('-31m', now)).toBe('-31m');
    });

    it('drops an absolute time older than 24 hours', () => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter('2026-11-27T15:00:00Z', now)).toBeNull();
    });

    it('drops values the server cannot parse', () => {
      const window = loadWindow();
      expect(window.safeCheckedOutAfter('yesterday', now)).toBeNull();
      expect(window.safeCheckedOutAfter('2026-11-29', now)).toBeNull();
      expect(window.safeCheckedOutAfter('', now)).toBeNull();
      expect(window.safeCheckedOutAfter(null, now)).toBeNull();
      // time.ParseDuration and time.Parse reject these; Date.parse normalizes
      // the date ones, so the page has to range-check them itself.
      expect(window.safeCheckedOutAfter('100000000000000000000h', now)).toBeNull();
      // The largest duration int64 nanoseconds can hold is still valid.
      expect(window.safeCheckedOutAfter('9223372036854ms', now)).toBe('9223372036854ms');
      expect(window.safeCheckedOutAfter('2026-02-31T10:00:00Z', now)).toBeNull();
      expect(window.safeCheckedOutAfter('2026-11-29T24:00:00Z', now)).toBeNull();
    });

    it('mirrors the server for durations and leaves a margin for absolute times', () => {
      const window = loadWindow();
      // The server re-anchors a duration to its own clock, so -24h is accepted.
      expect(window.safeCheckedOutAfter('-24h', now)).toBe('-24h');
      expect(window.safeCheckedOutAfter('-24h1s', now)).toBeNull();
      // An absolute timestamp depends on both clocks.
      expect(window.safeCheckedOutAfter('2026-11-28T15:00:00Z', now)).toBeNull();
    });
  });

  describe('resolveLimit', () => {
    it('is exported to window', () => {
      const window = loadWindow();
      expect(typeof window.NWKidsApi.resolveLimit).toBe('function');
    });

    it.each(['1', '50', '1000', '+25'])('keeps valid %s', (value) => {
      const window = loadWindow();
      expect(window.NWKidsApi.resolveLimit(value)).toEqual({ limit: value, suggested: null });
    });

    it('suggests the default for non-integers and values below 1', () => {
      const window = loadWindow();
      for (const value of ['abc', '1.5', '0', '-5', '1e3']) {
        expect(window.NWKidsApi.resolveLimit(value)).toEqual({ limit: '100', suggested: '100' });
      }
    });

    it('clamps values above the max', () => {
      const window = loadWindow();
      expect(window.NWKidsApi.resolveLimit('5000')).toEqual({ limit: '1000', suggested: '1000' });
    });

    it('omits a missing limit', () => {
      const window = loadWindow();
      expect(window.NWKidsApi.resolveLimit(null)).toEqual({ limit: null, suggested: null });
    });

    it('forwards the value when no range is injected', () => {
      const window = loadWindow();
      window.NWKidsConfig = undefined;
      expect(window.NWKidsApi.resolveLimit('abc')).toEqual({ limit: 'abc', suggested: null });
    });

    it('handles signs, leading zeros, whitespace, and overflow like the server', () => {
      const window = loadWindow();
      expect(window.NWKidsApi.resolveLimit('050')).toEqual({ limit: '050', suggested: null });
      expect(window.NWKidsApi.resolveLimit('-0')).toEqual({ limit: '100', suggested: '100' });
      expect(window.NWKidsApi.resolveLimit(' 5')).toEqual({ limit: '100', suggested: '100' });
      expect(window.NWKidsApi.resolveLimit('999999999999999999999')).toEqual({ limit: '1000', suggested: '1000' });
    });

    it('caps the default and the fallback to the max', () => {
      const window = loadWindow();
      window.NWKidsConfig = { maxLimit: 50, defaultLimit: 100 };
      expect(window.NWKidsApi.defaultLimit()).toBe(50);
      expect(window.NWKidsApi.resolveLimit('abc')).toEqual({ limit: '50', suggested: '50' });
      window.NWKidsConfig = undefined;
      expect(window.NWKidsApi.defaultLimit()).toBe(100);
    });

    it('floors a fractional max and keeps suggestions in range', () => {
      const window = loadWindow();
      window.NWKidsConfig = { maxLimit: 50.7, defaultLimit: 100 };
      expect(window.NWKidsApi.defaultLimit()).toBe(50);
      expect(window.NWKidsApi.resolveLimit('abc')).toEqual({ limit: '50', suggested: '50' });
      expect(window.NWKidsApi.resolveLimit('100')).toEqual({ limit: '50', suggested: '50' });
    });

    it('sanitizes invalid values when the config has no usable max', () => {
      const window = loadWindow();
      window.NWKidsConfig = { maxLimit: 0, defaultLimit: 100 };
      expect(window.NWKidsApi.resolveLimit('abc')).toEqual({ limit: '100', suggested: '100' });
      expect(window.NWKidsApi.resolveLimit('500')).toEqual({ limit: '500', suggested: null });
    });
  });
});