// Eyewitness, geotagged media (/api/eyewitness/geo): licensed, geotagged
// photos and video near a point from Wikimedia Commons (keyless) and Flickr
// (FLICKR_API_KEY; without it the answer says `keyRequired`).
//
// GET /api/eyewitness/geo?lat=&lon=&radiusKm=&since=<ISO>&until=<ISO>&q=&limit=
//   → { items: MediaItem[], source: 'geo', fetchedAt, keyRequired?: true,
//       sources: { wikimedia: {status, count}, flickr: {status, count} } }
//
// Each source's answer is kept in memory for a few minutes per rounded point,
// radius and window, and one read runs per key at a time.

import {
  readResponseJsonCapped,
  coalesceProxyRequest,
} from '../common/http.js';
import { clampInt, requiredFiniteQueryNumber } from '../common/query.js';
import { clientKey, makeRateLimiter } from '../common/rate-limit.js';
import { sameSiteGated } from '../common/same-site.js';
import { providerUserAgent } from '../common/userAgent.js';
import {
  FlickrKeyError,
  FLICKR_MAX_RADIUS_KM,
  searchFlickr,
} from './geoFlickr.js';
import { inWindow } from './geoText.js';
import { searchWikimedia } from './geoWikimedia.js';

export const GEO_ROUTE = '/api/eyewitness/geo';
export const GEO_DEFAULT_LIMIT = 60;
export const GEO_MAX_LIMIT = 200;
export const GEO_DEFAULT_RADIUS_KM = 5;
export const GEO_MAX_RADIUS_KM = FLICKR_MAX_RADIUS_KM;
export const GEO_CACHE_TTL_MS = 5 * 60 * 1000;
const GEO_CACHE_MAX_ENTRIES = 200;
const GEO_QUERY_TEXT_MAX = 200;
const UPSTREAM_TIMEOUT_MS = 10_000;
const UPSTREAM_MAX_BYTES = 4 * 1024 * 1024;
/** Requests per client a minute: a person moving between events, not a crawler. */
export const GEO_ROUTE_MAX_PER_MIN = 30;

/** Text for the log: no address (the Flickr key rides in one), one short line. */
const logText = (error) =>
  `${error?.name || 'Error'}: ${String(error?.message ?? '')}`
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '<url>')
    .replace(/api_key=\S*/gi, 'api_key=<key>')
    .replace(/\s+/g, ' ')
    .slice(0, 200);

/** An instant from a query value: null when absent, NaN when unreadable. */
function queryInstant(params, key) {
  const raw = params.get(key);
  if (raw === null || raw.trim() === '') return null;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : Number.NaN;
}

/**
 * The route's query, validated, or `{error}` naming what is wrong. The point
 * is rounded to 4 decimals (about 11 m), which is also the cache's grain.
 * @param {URLSearchParams} params
 */
export function parseGeoQuery(params) {
  const lat = requiredFiniteQueryNumber(params, 'lat');
  const lon = requiredFiniteQueryNumber(params, 'lon');
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return { error: 'lat and lon must be a WGS-84 point' };
  let radiusKm = GEO_DEFAULT_RADIUS_KM;
  if (params.has('radiusKm') && params.get('radiusKm').trim() !== '') {
    radiusKm = requiredFiniteQueryNumber(params, 'radiusKm');
    if (radiusKm === null || radiusKm <= 0)
      return { error: 'radiusKm must be a positive number' };
  }
  radiusKm = Math.min(GEO_MAX_RADIUS_KM, Math.max(0.05, radiusKm));
  const sinceMs = queryInstant(params, 'since');
  const untilMs = queryInstant(params, 'until');
  if (Number.isNaN(sinceMs) || Number.isNaN(untilMs))
    return { error: 'since and until must be ISO 8601 times' };
  if (sinceMs !== null && untilMs !== null && sinceMs > untilMs)
    return { error: 'since must not be after until' };
  const q = String(params.get('q') ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, GEO_QUERY_TEXT_MAX);
  return {
    query: {
      lat: Math.round(lat * 1e4) / 1e4,
      lon: Math.round(lon * 1e4) / 1e4,
      radiusKm: Math.round(radiusKm * 100) / 100,
      sinceMs,
      untilMs,
      q,
      limit: clampInt(params.get('limit'), 1, GEO_MAX_LIMIT, GEO_DEFAULT_LIMIT),
    },
  };
}

/** The time an item is sorted by: taken, else posted; unknown sorts last. */
const itemTime = (item) => {
  const ms = Date.parse(item.takenAt ?? item.postedAt ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
};

/**
 * The sources' items in one list: inside the window, one per id and per
 * picture address, newest first (ties by id, so the order is stable), at
 * most `limit`.
 * @param {object[][]} lists
 * @param {{sinceMs: number|null, untilMs: number|null, limit: number}} query
 */
export function mergeMedia(lists, { sinceMs, untilMs, limit }) {
  const seen = new Set();
  const out = [];
  for (const item of lists.flat()) {
    if (!inWindow(item, sinceMs, untilMs)) continue;
    const keys = [item.id, item.mediaUrl, item.thumbUrl].filter(Boolean);
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    out.push(item);
  }
  out.sort(
    (a, b) =>
      itemTime(b) - itemTime(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return out.slice(0, limit);
}

/** A small TTL cache with insertion-order eviction. */
function ttlCache({ ttlMs, maxEntries, now }) {
  const entries = new Map();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now() - entry.at > ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { at: now(), value });
      while (entries.size > maxEntries)
        entries.delete(entries.keys().next().value);
    },
  };
}

/**
 * The route's answers, without HTTP: `answer(params)` → `{status, body}`.
 * @param {{env?: () => object, fetchImpl?: typeof fetch, now?: () => number, ttlMs?: number, timeoutMs?: number, log?: (message: string) => void}} [options]
 */
export function createGeoMedia({
  env = () => process.env,
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  ttlMs = GEO_CACHE_TTL_MS,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  log = (message) => console.warn(message),
} = {}) {
  const cache = ttlCache({ ttlMs, maxEntries: GEO_CACHE_MAX_ENTRIES, now });
  const inFlight = new Map();

  async function getJson(url) {
    const response = await fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        // Wikimedia's policy asks for a descriptive agent with a contact;
        // the project's page is that contact, never a person's.
        'User-Agent': providerUserAgent('eyewitness'),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = new Error(`upstream answered ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return readResponseJsonCapped(response, UPSTREAM_MAX_BYTES);
  }

  /** One source's items through the cache; failures are not kept. */
  async function cached(key, read) {
    const hit = cache.get(key);
    if (hit) return hit;
    return coalesceProxyRequest(inFlight, key, async () => {
      const items = await read();
      cache.set(key, items);
      return items;
    }).promise;
  }

  async function wikimedia(query) {
    const radiusKm = Math.min(10, query.radiusKm);
    try {
      const items = await cached(
        `wikimedia|${query.lat}|${query.lon}|${radiusKm}`,
        () => searchWikimedia({ ...query, radiusKm }, { getJson }),
      );
      return { status: 'ok', items };
    } catch (error) {
      log(`[eyewitness] Wikimedia Commons read failed: ${logText(error)}`);
      return { status: 'error', items: [] };
    }
  }

  async function flickr(query) {
    const apiKey = String(env().FLICKR_API_KEY ?? '').trim();
    if (!apiKey) return { status: 'no_key', items: [] };
    const window = `${query.sinceMs ?? 'default'}|${query.untilMs ?? ''}`;
    try {
      const items = await cached(
        `flickr|${query.lat}|${query.lon}|${query.radiusKm}|${window}|${query.q}`,
        () =>
          searchFlickr(
            { ...query, limit: GEO_MAX_LIMIT },
            { apiKey, getJson, now },
          ),
      );
      return { status: 'ok', items };
    } catch (error) {
      if (error instanceof FlickrKeyError || [401, 403].includes(error?.status))
        return { status: 'key_rejected', items: [] };
      log(`[eyewitness] Flickr read failed: ${logText(error)}`);
      return { status: 'error', items: [] };
    }
  }

  async function answer(params) {
    const { query, error } = parseGeoQuery(params);
    if (!query)
      return { status: 400, body: { error: 'invalid_query', detail: error } };
    const [commons, photos] = await Promise.all([
      wikimedia(query),
      flickr(query),
    ]);
    const body = {
      items: mergeMedia([commons.items, photos.items], query),
      source: 'geo',
      fetchedAt: new Date(now()).toISOString(),
      ...(photos.status === 'no_key' ? { keyRequired: true } : {}),
      sources: {
        wikimedia: { status: commons.status, count: commons.items.length },
        flickr: { status: photos.status, count: photos.items.length },
      },
    };
    // Unavailable only when no source answered at all.
    if (commons.status !== 'ok' && photos.status !== 'ok')
      return {
        status: 502,
        body: { ...body, error: 'eyewitness_geo_unavailable' },
      };
    return { status: 200, body };
  }

  return { answer };
}

/**
 * Vite plugin for GET /api/eyewitness/geo. The route spends the Flickr key,
 * so it sits behind the cross-site gate for key-spending routes and a
 * per-client rate limit.
 * @param {Parameters<typeof createGeoMedia>[0] & {geo?: ReturnType<typeof createGeoMedia>, maxPerMin?: number}} [options]
 */
export function eyewitnessGeoProxy({
  geo,
  maxPerMin = GEO_ROUTE_MAX_PER_MIN,
  ...options
} = {}) {
  const media = geo ?? createGeoMedia(options);
  const allow = makeRateLimiter({
    windowMs: 60_000,
    max: maxPerMin,
    globalMax: maxPerMin * 4,
  });
  const json = (res, status, value, headers = {}) => {
    if (res.destroyed) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify(value));
  };

  async function handler(req, res) {
    if (req.method !== 'GET')
      return json(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    let local;
    try {
      local = new URL(req.url || '/', 'http://local');
    } catch {
      return json(res, 400, { error: 'invalid_query' });
    }
    if (local.pathname !== '/' && local.pathname !== '')
      return json(res, 404, { error: 'not_found' });
    if (!allow(clientKey(req)))
      return json(
        res,
        429,
        { error: 'rate_limited', retryAfter: 10 },
        { 'Retry-After': '10' },
      );
    try {
      const { status, body } = await media.answer(local.searchParams);
      return json(res, status, body);
    } catch {
      return json(res, 502, { error: 'eyewitness_geo_unavailable' });
    }
  }

  const gated = sameSiteGated(handler);
  return {
    name: 'eyewitness-geo',
    configureServer({ middlewares }) {
      middlewares.use(GEO_ROUTE, gated);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use(GEO_ROUTE, gated);
    },
  };
}
