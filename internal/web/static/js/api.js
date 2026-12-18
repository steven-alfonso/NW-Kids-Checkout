// Shared fetch wrapper for handling session expiry and error envelopes
// Matches the pattern used by kebab-menu.js for script tag inclusion and consumption

/**
 * Custom error for session expiration
 */
class SessionExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

/**
 * Validate a response for session expiry or an error envelope, then parse JSON.
 * @param {Response} response
 * @returns {Promise<Object>} Parsed JSON response
 */
async function readJsonResponse(response) {
  const responseUrl = response.url || '';
  const contentType = response.headers ? (response.headers.get('content-type') || '') : '';
  const isHtml = contentType.includes('text/html');
  const isServerError = response.status >= 500;

  // A login URL or 401 means the session expired. An HTML response below 500
  // is the login page served without a redirect; a 5xx HTML page is an outage.
  if (/\/login(?:\/|\?|$)/.test(responseUrl) || response.status === 401 || (isHtml && !isServerError)) {
    throw new SessionExpiredError('Session expired');
  }

  // Handle non-2xx responses
  if (!response.ok) {
    let errorData = {};
    try {
      errorData = await response.json();
    } catch {
      // Not JSON, continue with empty object
    }

    // Build error message from various possible fields
    const message =
      errorData.sorry ||
      errorData.error ||
      errorData.message ||
      `Request failed with status ${response.status}`;

    throw new Error(message);
  }

  return response.json();
}

/**
 * Fetch JSON with automatic session expiry detection and error envelope parsing
 * @param {string} url - The URL to fetch
 * @param {Object} options - Fetch options (defaults to {})
 * @returns {Promise<Object>} Parsed JSON response
 * @throws {SessionExpiredError} When session expires (redirect to /login or HTML response)
 * @throws {Error} For other HTTP errors with parsed error message
 */
async function fetchJson(url, options = {}) {
  return readJsonResponse(await fetch(url, options));
}

/**
 * Fetch JSON while preserving the ETag and treating 304 as "no changes".
 * The caller holds the validator in memory; responses stay no-store.
 * An empty 200 for a request that already carried a validator is treated as
 * unchanged, covering intermediaries that normalize 304 to 200.
 * @param {string} url
 * @param {Object} options
 * @returns {Promise<{notModified: boolean, etag: string, data: Object|null}>}
 */
async function fetchJsonWithETag(url, options = {}) {
  const sentEtag = headerValue(options.headers, 'If-None-Match');
  let response = await fetch(url, options);
  let etag = response.headers ? (response.headers.get('ETag') || '') : '';

  if (response.status === 304) {
    // A 304 carrying a different validator did not answer the request we sent.
    // Retry once without the conditional header rather than trusting it.
    if (etag && sentEtag && etag !== sentEtag) {
      response = await fetch(url, withoutHeader(options, 'If-None-Match'));
      etag = response.headers ? (response.headers.get('ETag') || '') : '';
    }
    if (response.status === 304) {
      if (etag && sentEtag && etag !== sentEtag) {
        throw new Error('unexpected 304 response');
      }
      return { notModified: true, etag: etag || sentEtag, data: null };
    }
  }

  if (response.ok && sentEtag && response.status !== 204) {
    const bodyText = await peekResponseText(response);
    if (bodyText === '') {
      return { notModified: true, etag: sentEtag, data: null };
    }
  }

  return { notModified: false, etag, data: await readJsonResponse(response) };
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const key = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase()
  );
  return key ? String(headers[key]) : '';
}

function withoutHeader(options, name) {
  const headers = options.headers;
  if (!headers) return options;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const copy = new Headers(headers);
    copy.delete(name);
    return { ...options, headers: copy };
  }
  const copy = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name.toLowerCase()) copy[key] = value;
  }
  return { ...options, headers: copy };
}

async function peekResponseText(response) {
  if (typeof response.clone !== 'function') return null;
  try {
    return await response.clone().text();
  } catch {
    return null;
  }
}

// The API rejects a checked_out_after window older than its configured max. A
// stale bookmark or a mistyped duration then makes the 3-second poll return 400
// forever. Drop a value the API would reject so the server default applies.
// The max comes from window.NWKidsConfig, not this file.
// Leave room for the browser and server clocks to disagree, and for the delay
// between this page computing a duration and the server anchoring the same
// window to its own clock.
const CHECKED_OUT_AFTER_CLOCK_SKEW_MS = 60 * 1000;
// time.ParseDuration rejects a value that overflows int64 nanoseconds.
const MAX_GO_DURATION_MS = (2 ** 63 - 1) / 1e6;
const DURATION_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h)(?:(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))*$/;
const DURATION_PART_RE = /(\d+(?:\.\d+)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g;
const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/;
const DURATION_UNIT_MS = {
  ns: 1e-6,
  us: 1e-3,
  'µs': 1e-3,
  'μs': 1e-3,
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000
};

/**
 * Parse a Go duration (-31m, -1h30m, .5s, 0) to milliseconds. Mirrors
 * time.ParseDuration closely enough to reject what the server rejects.
 */
function parseGoDurationMs(value) {
  if (/^[+-]?0$/.test(value)) return 0;
  if (!DURATION_RE.test(value)) return null;
  let total = 0;
  for (const part of value.matchAll(DURATION_PART_RE)) {
    total += Number(part[1]) * DURATION_UNIT_MS[part[2]];
  }
  if (value.startsWith('-')) total = -total;
  if (!Number.isFinite(total) || Math.abs(total) > MAX_GO_DURATION_MS) return null;
  return total;
}

/**
 * Parse an RFC3339 timestamp to epoch milliseconds, rejecting out-of-range
 * fields the way Go does. Date.parse alone normalizes 2026-02-31 to March 3.
 */
function parseRFC3339Ms(value) {
  const match = RFC3339_RE.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, , sign, offsetHour, offsetMinute] = match;
  if (Number(offsetHour) > 23 || Number(offsetMinute) > 59) return null;

  const millis = fraction ? Number(`0.${fraction}`) * 1000 : 0;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), Math.floor(millis));

  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== Number(second)
  ) {
    return null;
  }

  let offsetMs = 0;
  if (sign) {
    offsetMs = (sign === '-' ? -1 : 1) *
      (Number(offsetHour) * 60 + Number(offsetMinute)) * 60 * 1000;
  }
  return date.getTime() - offsetMs;
}

/**
 * Return value when the API will accept it as a checked_out_after window,
 * otherwise null. Callers omit null so the request falls back to the
 * server's default window instead of failing every poll with a 400.
 * @param {string|null|undefined} value
 * @param {number} now epoch milliseconds, for tests
 * @returns {string|null}
 */
function safeCheckedOutAfter(value, now = Date.now()) {
  if (!value) return null;
  const trimmed = value.trim();
  const durationMs = parseGoDurationMs(trimmed);
  const at = durationMs !== null ? now + durationMs : parseRFC3339Ms(trimmed);
  if (at === null) return null;
  // The server sets these from its max window and
  // BYPASS_CHECKED_OUT_AFTER_LIMIT. If it injected no max (for example, the
  // page is served without the Go handler), forward the value unchanged: the
  // server still enforces its own cap.
  const maxMs = Number(globalThis.NWKidsConfig?.maxCheckedOutAfterMs);
  const bypass = globalThis.NWKidsConfig?.checkedOutAfterBypass === true;
  if (!bypass && Number.isFinite(maxMs) && maxMs > 0) {
    // A duration is sent as text and re-anchored to the server's clock on
    // arrival, so the comparison needs no margin. An absolute timestamp does:
    // the two clocks disagree and the request takes time to arrive.
    const floor = durationMs !== null
      ? now - maxMs
      : now - maxMs + CHECKED_OUT_AFTER_CLOCK_SKEW_MS;
    if (at < floor) return null;
  }
  return trimmed;
}

/**
 * The server's default limit, capped to its max. Falls back to 100 only when
 * the page has no injected config.
 */
function defaultLimit(config = globalThis.NWKidsConfig) {
  const max = Math.floor(Number(config?.maxLimit));
  const fallback = Number(config?.defaultLimit);
  const ceiling = Number.isFinite(max) && max > 0 ? max : Number.POSITIVE_INFINITY;
  if (Number.isInteger(fallback) && fallback >= 1) return Math.min(fallback, ceiling);
  return Math.min(100, ceiling);
}

/**
 * Resolve a URL limit against the server's configured range. Returns the value
 * to send and, when the original is invalid, the value to offer in its place.
 * A missing config (the page is served without the Go handler) forwards the
 * value unchanged.
 * @param {string|null|undefined} value
 * @param {object} [config]
 * @returns {{limit: string|null, suggested: string|null}}
 */
function resolveLimit(value, config = globalThis.NWKidsConfig) {
  if (!config) {
    return { limit: value ?? null, suggested: null };
  }
  if (value === null || value === undefined || value === '') {
    return { limit: null, suggested: null };
  }

  const max = Math.floor(Number(/** @type {any} */ (config).maxLimit));
  const hasMax = Number.isFinite(max) && max > 0;
  const fallbackLimit = defaultLimit(config);
  const parsed = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;

  if (Number.isInteger(parsed) && parsed >= 1 && (!hasMax || parsed <= max)) {
    return { limit: value, suggested: null };
  }
  const suggested = String(hasMax && Number.isInteger(parsed) && parsed > max
    ? max
    : fallbackLimit);
  return { limit: suggested, suggested };
}

// Export for browser usage (via script tag)
if (typeof globalThis !== "undefined") {
  if (!globalThis.NWKidsApi) {
    globalThis.NWKidsApi = {};
  }
  globalThis.NWKidsApi.fetchJson = fetchJson;
  globalThis.fetchJson = fetchJson;
  globalThis.NWKidsApi.fetchJsonWithETag = fetchJsonWithETag;
  globalThis.fetchJsonWithETag = fetchJsonWithETag;
  globalThis.NWKidsApi.SessionExpiredError = SessionExpiredError;
  globalThis.SessionExpiredError = SessionExpiredError;
  globalThis.NWKidsApi.safeCheckedOutAfter = safeCheckedOutAfter;
  globalThis.NWKidsApi.resolveLimit = resolveLimit;
  globalThis.NWKidsApi.defaultLimit = defaultLimit;
}

if (typeof window !== "undefined") {
  const win = /** @type {any} */ (window);
  win.NWKidsApi = globalThis.NWKidsApi;
  win.fetchJson = globalThis.NWKidsApi.fetchJson;
  win.fetchJsonWithETag = globalThis.NWKidsApi.fetchJsonWithETag;
  win.SessionExpiredError = globalThis.NWKidsApi.SessionExpiredError;
  win.safeCheckedOutAfter = globalThis.NWKidsApi.safeCheckedOutAfter;
}

// Export for Node.js/test usage
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    fetchJson,
    fetchJsonWithETag,
    SessionExpiredError,
    safeCheckedOutAfter,
    resolveLimit,
    defaultLimit
  };
}