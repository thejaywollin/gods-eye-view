import {
  IODA_API_BASE,
  OUTAGE_ENTITY_TYPES,
  normalizeOutageEvents,
} from '../../src/layers/internetOutages/records.js';
import { coalesceProxyRequest, readResponseJsonCapped } from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import { admitSameSiteKeyless } from './common/same-site.js';
import { providerUserAgent } from './common/userAgent.js';

// Outages that showed in the last day. IODA extends the window back on its
// own (up to two weeks) so a long outage still running is returned whole.
export const OUTAGE_WINDOW_MS = 24 * 60 * 60_000;
// IODA's alerting runs every few minutes, and each events query takes a few
// seconds to answer: ten minutes keeps the map current without leaning on it.
const TTL_MS = 10 * 60_000;
const STALE_MAX_MS = 6 * 60 * 60_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 45_000;
const FAILURE_COOLDOWN_MS = 60_000;
const EVENT_LIMIT = 2000;

/** The IODA `/outages/events` query for one entity type and window. */
export function iodaEventsUrl(entityType, fromMs, untilMs) {
  const url = new URL(`${IODA_API_BASE}/outages/events`);
  url.searchParams.set('from', String(Math.floor(fromMs / 1000)));
  url.searchParams.set('until', String(Math.floor(untilMs / 1000)));
  url.searchParams.set('entityType', entityType);
  url.searchParams.set('format', 'ioda');
  url.searchParams.set('limit', String(EVENT_LIMIT));
  return url.href;
}

/**
 * `/api/internet-outages/events`: the country and regional outage events
 * IODA detected in the last day, folded into one outage per entity and
 * cached.
 */
export function internetOutagesProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  cache = new Map(),
  warn = (...args) => console.warn(...args),
} = {}) {
  const inFlight = new Map();
  const allow = makeRateLimiter({
    windowMs: 60_000,
    max: 30,
    globalMax: 300,
    now,
  });
  let cooldownUntil = 0;

  const unavailable = () =>
    Object.assign(new Error('internet_outages_unavailable'), {
      status: 502,
      retryAfterS: Math.max(1, Math.ceil((cooldownUntil - now()) / 1000)),
    });

  async function fetchEvents(entityType, fromMs, untilMs, signal) {
    const response = await fetchImpl(
      iodaEventsUrl(entityType, fromMs, untilMs),
      {
        signal,
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          'User-Agent': providerUserAgent('internet-outages'),
        },
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await readResponseJsonCapped(
      response,
      MAX_RESPONSE_BYTES,
      signal,
    );
    if (payload?.error) throw new Error(String(payload.error).slice(0, 120));
    return payload;
  }

  async function load() {
    if (now() < cooldownUntil) throw unavailable();
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const untilMs = now();
    const fromMs = untilMs - OUTAGE_WINDOW_MS;
    try {
      const payloads = await Promise.all(
        OUTAGE_ENTITY_TYPES.map((type) =>
          fetchEvents(type, fromMs, untilMs, signal),
        ),
      );
      const outages = normalizeOutageEvents(payloads, { untilMs });
      if (!outages) throw new Error('invalid_snapshot');
      return { fetchedAt: untilMs, windowFrom: fromMs, outages };
    } catch (error) {
      cooldownUntil = now() + FAILURE_COOLDOWN_MS;
      warn('[internet-outages-proxy] upstream refresh failed:', error?.message);
      throw unavailable();
    }
  }

  const age = (entry) => {
    if (!entry) return Infinity;
    const elapsed = now() - entry.savedAt;
    return elapsed < 0 ? Infinity : elapsed;
  };

  async function acquire() {
    const previous = cache.get('events');
    if (age(previous) < TTL_MS) return { value: previous.value, stale: false };
    if (age(previous) > STALE_MAX_MS) cache.delete('events');
    try {
      const { promise } = coalesceProxyRequest(inFlight, 'events', async () => {
        const value = await load();
        cache.set('events', { value, savedAt: now() });
        return value;
      });
      return { value: await promise, stale: false };
    } catch (error) {
      if (age(previous) <= STALE_MAX_MS)
        return { value: previous.value, stale: true };
      throw error;
    }
  }

  async function handler(req, res) {
    const json = (status, value, { stale = false, retryAfterS } = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...(retryAfterS ? { 'Retry-After': String(retryAfterS) } : {}),
        ...(stale ? { 'X-Data-Stale': 'true' } : {}),
      });
      res.end(JSON.stringify(value));
    };
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    const pathname = (req.url || '/').split('?')[0];
    if (pathname !== '/events') return json(404, { error: 'unknown_route' });
    if (!allow(clientKey(req)))
      return json(429, { error: 'rate_limited' }, { retryAfterS: 60 });
    try {
      const { value, stale } = await acquire();
      return json(200, stale ? { ...value, stale: true } : value, { stale });
    } catch (error) {
      return json(
        502,
        { error: 'internet_outages_unavailable' },
        { retryAfterS: error.retryAfterS },
      );
    }
  }

  return {
    name: 'internet-outages',
    configureServer({ middlewares }) {
      middlewares.use('/api/internet-outages', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/internet-outages', handler);
    },
  };
}
