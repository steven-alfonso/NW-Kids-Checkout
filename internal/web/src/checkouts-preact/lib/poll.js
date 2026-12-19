// The checkouts poll contract, kept out of the components so the cache and
// query-parameter rules are unit-testable. The server injects window.NWKidsConfig
// into the page head; without it (the Playwright harness serves the shell
// directly) the helpers forward the URL values unchanged.

export class SessionExpiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

const CHECKED_OUT_AFTER_CLOCK_SKEW_MS = 60 * 1000;
const MAX_GO_DURATION_MS = (2 ** 63 - 1) / 1e6;
const DURATION_RE =
  /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h)(?:(?:\d+(?:\.\d+)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))*$/;
const DURATION_PART_RE = /(\d+(?:\.\d+)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g;
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/;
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

function parseGoDurationMs(value) {
  if (/^[+-]?0$/.test(value)) return 0;
  if (!DURATION_RE.test(value)) return null;
  let total = 0;
  for (const part of value.matchAll(DURATION_PART_RE)) {
    total += Number(part[1]) * DURATION_UNIT_MS[part[2]];
  }
  if (value.startsWith('-')) total = -total;
  if (!Number.isFinite(total) || Math.abs(total) > MAX_GO_DURATION_MS) {
    return null;
  }
  return total;
}

function parseRFC3339Ms(value) {
  const match = RFC3339_RE.exec(value);
  if (!match) return null;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    fraction,
    ,
    sign,
    offsetHour,
    offsetMinute
  ] = match;
  if (Number(offsetHour) > 23 || Number(offsetMinute) > 59) return null;

  const millis = fraction ? Number(`0.${fraction}`) * 1000 : 0;
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(
    Number(hour),
    Number(minute),
    Number(second),
    Math.floor(millis)
  );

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
    offsetMs =
      (sign === '-' ? -1 : 1) *
      (Number(offsetHour) * 60 + Number(offsetMinute)) *
      60 *
      1000;
  }
  return date.getTime() - offsetMs;
}

/**
 * Return the value when the API will accept it as a checked_out_after window,
 * otherwise null so the request falls back to the server's default window.
 */
export function safeCheckedOutAfter(
  value,
  { now = Date.now(), config = globalThis.NWKidsConfig } = {}
) {
  if (!value) return null;
  const trimmed = String(value).trim();
  const durationMs = parseGoDurationMs(trimmed);
  const at = durationMs !== null ? now + durationMs : parseRFC3339Ms(trimmed);
  if (at === null) return null;

  // A duration is re-anchored to the server's clock, so it needs no margin. An
  // absolute timestamp does: the clocks disagree and the request takes time.
  const maxMs = Number(config?.maxCheckedOutAfterMs);
  const bypass = config?.checkedOutAfterBypass === true;
  if (!bypass && Number.isFinite(maxMs) && maxMs > 0) {
    const floor =
      durationMs !== null
        ? now - maxMs
        : now - maxMs + CHECKED_OUT_AFTER_CLOCK_SKEW_MS;
    if (at < floor) return null;
  }
  return trimmed;
}

export function defaultLimit(config = globalThis.NWKidsConfig) {
  const max = Math.floor(Number(config?.maxLimit));
  const fallback = Number(config?.defaultLimit);
  const ceiling =
    Number.isFinite(max) && max > 0 ? max : Number.POSITIVE_INFINITY;
  if (Number.isInteger(fallback) && fallback >= 1) {
    return Math.min(fallback, ceiling);
  }
  return Math.min(100, ceiling);
}

/**
 * Resolve a URL limit against the server's configured range. A missing config
 * forwards the value unchanged.
 */
export function resolveLimit(value, config = globalThis.NWKidsConfig) {
  if (!config) {
    return { limit: value ?? null, suggested: null };
  }
  if (value === null || value === undefined || value === '') {
    return { limit: null, suggested: null };
  }

  const max = Math.floor(Number(config.maxLimit));
  const hasMax = Number.isFinite(max) && max > 0;
  const fallbackLimit = defaultLimit(config);
  const parsed = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;

  if (Number.isInteger(parsed) && parsed >= 1 && (!hasMax || parsed <= max)) {
    return { limit: value, suggested: null };
  }
  const suggested = String(
    hasMax && Number.isInteger(parsed) && parsed > max ? max : fallbackLimit
  );
  return { limit: suggested, suggested };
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

async function readJsonResponse(response) {
  const responseUrl = response.url || '';
  const contentType = response.headers
    ? response.headers.get('content-type') || ''
    : '';
  const isHtml = contentType.includes('text/html');
  const isServerError = response.status >= 500;

  // A login URL or 401 means the session expired. An HTML response below 500
  // is the login page served without a redirect; a 5xx HTML page is an outage.
  if (
    /\/login(?:\/|\?|$)/.test(responseUrl) ||
    response.status === 401 ||
    (isHtml && !isServerError)
  ) {
    throw new SessionExpiredError('Session expired');
  }

  if (!response.ok) {
    let errorData = {};
    try {
      errorData = await response.json();
    } catch {
      // Not JSON; fall back to the status.
    }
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
 * Fetch the checkouts payload but keep the weak ETag in memory. A 304, or an
 * empty 200 for a conditional request, means the caller keeps its current rows.
 * A 304 carrying a different validator is retried once without the header.
 */
export async function fetchCheckoutsJson(url, { signal, etag } = {}) {
  const headers = etag ? { 'If-None-Match': etag } : {};
  let response = await fetch(url, { signal, headers });
  let nextEtag = response.headers ? response.headers.get('ETag') || '' : '';

  if (response.status === 304) {
    if (nextEtag && etag && nextEtag !== etag) {
      response = await fetch(url, {
        signal,
        ...withoutHeader({ headers }, 'If-None-Match')
      });
      nextEtag = response.headers ? response.headers.get('ETag') || '' : '';
    }
    if (response.status === 304) {
      if (nextEtag && etag && nextEtag !== etag) {
        throw new Error('unexpected 304 response');
      }
      return { notModified: true, etag: nextEtag || etag || '', data: null };
    }
  }

  if (response.ok && etag && response.status !== 204) {
    const bodyText = await peekResponseText(response);
    if (bodyText === '') {
      return { notModified: true, etag, data: null };
    }
  }

  return { notModified: false, etag: nextEtag, data: await readJsonResponse(response) };
}

export function sessionExpiredRedirect() {
  const next = window.location.pathname + window.location.search;
  window.location.href = '/login?next=' + encodeURIComponent(next);
}
