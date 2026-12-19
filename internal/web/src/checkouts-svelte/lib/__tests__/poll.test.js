import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SessionExpiredError,
  defaultLimit,
  fetchCheckoutsJson,
  resolveLimit,
  safeCheckedOutAfter
} from '../poll.js';

const NOW = Date.parse('2026-12-02T12:00:00.000Z');
const CONFIG = { maxCheckedOutAfterMs: 24 * 60 * 60 * 1000, maxLimit: 1000, defaultLimit: 100 };

function response({ status = 200, etag = null, url = 'http://localhost/api', contentType = 'application/json', body = '', json } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {
      get: (name) => {
        if (name === 'ETag') return etag;
        if (name === 'content-type') return contentType;
        return null;
      }
    },
    clone: () => ({ text: async () => body }),
    json: async () => {
      if (json !== undefined) return json;
      throw new Error('unexpected JSON parse');
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('safeCheckedOutAfter', () => {
  it('forwards a duration inside the injected window', () => {
    expect(safeCheckedOutAfter('-31m', { now: NOW, config: CONFIG })).toBe('-31m');
    expect(safeCheckedOutAfter('-24h', { now: NOW, config: CONFIG })).toBe('-24h');
  });

  it('drops a duration older than the window', () => {
    expect(safeCheckedOutAfter('-31h', { now: NOW, config: CONFIG })).toBeNull();
  });

  it('honours the dev bypass', () => {
    expect(
      safeCheckedOutAfter('-31h', {
        now: NOW,
        config: { ...CONFIG, checkedOutAfterBypass: true }
      })
    ).toBe('-31h');
  });

  it('forwards when the server injected no config', () => {
    expect(safeCheckedOutAfter('-31000m', { now: NOW, config: undefined })).toBe('-31000m');
  });

  it('handles compound durations, fractions, and bare zero', () => {
    expect(safeCheckedOutAfter('-1h30m', { now: NOW, config: CONFIG })).toBe('-1h30m');
    expect(safeCheckedOutAfter('0', { now: NOW, config: CONFIG })).toBe('0');
    expect(safeCheckedOutAfter('.5s', { now: NOW, config: CONFIG })).toBe('.5s');
  });

  it('rejects values Go would reject', () => {
    expect(safeCheckedOutAfter('yesterday', { now: NOW, config: CONFIG })).toBeNull();
    expect(safeCheckedOutAfter('-31', { now: NOW, config: CONFIG })).toBeNull();
    expect(safeCheckedOutAfter('', { now: NOW, config: CONFIG })).toBeNull();
  });

  it('accepts an RFC3339 timestamp inside the window and rejects one outside it', () => {
    expect(
      safeCheckedOutAfter('2026-12-02T10:00:00Z', { now: NOW, config: CONFIG })
    ).toBe('2026-12-02T10:00:00Z');
    expect(
      safeCheckedOutAfter('2026-11-30T10:00:00Z', { now: NOW, config: CONFIG })
    ).toBeNull();
    expect(
      safeCheckedOutAfter('2026-02-31T10:00:00Z', { now: NOW, config: CONFIG })
    ).toBeNull();
  });
});

describe('resolveLimit', () => {
  it('forwards a value inside the configured range', () => {
    expect(resolveLimit('50', CONFIG)).toEqual({ limit: '50', suggested: null });
  });

  it('clamps a value above the max and offers the cap', () => {
    expect(resolveLimit('5000', CONFIG)).toEqual({ limit: '1000', suggested: '1000' });
  });

  it('falls back to the default for a non-integer', () => {
    expect(resolveLimit('abc', CONFIG)).toEqual({ limit: '100', suggested: '100' });
    expect(resolveLimit('-5', CONFIG)).toEqual({ limit: '100', suggested: '100' });
  });

  it('forwards when the server injected no config', () => {
    expect(resolveLimit('5000', undefined)).toEqual({ limit: '5000', suggested: null });
    expect(resolveLimit(undefined, undefined)).toEqual({ limit: null, suggested: null });
  });

  it('omits an absent limit', () => {
    expect(resolveLimit(null, CONFIG)).toEqual({ limit: null, suggested: null });
  });

  it('caps the fallback to the configured max', () => {
    expect(defaultLimit({ maxLimit: 40, defaultLimit: 100 })).toBe(40);
    expect(defaultLimit(undefined)).toBe(100);
  });
});

describe('fetchCheckoutsJson', () => {
  it('returns the payload and validator for a 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response({ etag: 'W/"v1"', json: { checkins: [] } }))
    );

    await expect(fetchCheckoutsJson('/api')).resolves.toEqual({
      notModified: false,
      etag: 'W/"v1"',
      data: { checkins: [] }
    });
  });

  it('sends the validator and treats a 304 as unchanged', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({ status: 304, etag: 'W/"v1"' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchCheckoutsJson('/api', { etag: 'W/"v1"' })).resolves.toEqual({
      notModified: true,
      etag: 'W/"v1"',
      data: null
    });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'If-None-Match': 'W/"v1"' });
  });

  it('treats an empty 200 for a conditional request as unchanged', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response({ etag: 'W/"new"', body: '', json: undefined }))
    );

    await expect(fetchCheckoutsJson('/api', { etag: 'W/"old"' })).resolves.toEqual({
      notModified: true,
      etag: 'W/"old"',
      data: null
    });
  });

  it('retries once without the validator when a 304 carries another ETag', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ status: 304, etag: 'W/"other"' }))
      .mockResolvedValueOnce(
        response({ etag: 'W/"good"', body: JSON.stringify({ ok: true }), json: { ok: true } })
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchCheckoutsJson('/api', { etag: 'W/"old"' })).resolves.toEqual({
      notModified: false,
      etag: 'W/"good"',
      data: { ok: true }
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers).toEqual({});
  });

  it('maps a 401 to a session-expired error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ status: 401 })));

    await expect(fetchCheckoutsJson('/api')).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('maps an HTML login response below 500 to a session-expired error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response({ status: 200, url: 'http://localhost/login', contentType: 'text/html' }))
    );

    await expect(fetchCheckoutsJson('/api')).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('does not treat a 5xx HTML outage as a session expiry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response({ status: 503, contentType: 'text/html' }))
    );

    await expect(fetchCheckoutsJson('/api')).rejects.toThrow(
      'Request failed with status 503'
    );
  });
});
