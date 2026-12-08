import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { mergeMediaItems, normalizeRoutePayload } from './records.js';

const MAX_BYTES = 2 * 1024 * 1024;
const LIMIT = 100;

/** The two read routes the eyewitness layer calls, for a host's allowlist. */
export const EYEWITNESS_API_PATHS = Object.freeze({
  social: '/api/eyewitness/social',
  geo: '/api/eyewitness/geo',
});
// Each route's query keys, in the order the contract lists them.
const ROUTE_KEYS = Object.freeze({
  social: ['q', 'since', 'lat', 'lon', 'radiusKm', 'limit'],
  geo: ['lat', 'lon', 'radiusKm', 'since', 'until', 'q', 'limit'],
});

/** A route's query string from a search (`eventSearch`); empty values drop. */
export function eyewitnessQuery(route, search = {}) {
  const params = new URLSearchParams();
  const values = { limit: LIMIT, ...search };
  for (const key of ROUTE_KEYS[route] || []) {
    const value = values[key];
    if (value !== undefined && value !== null && value !== '')
      params.set(key, String(value));
  }
  return params.toString();
}

/**
 * What one route answered: `{status, items, keyRequired}`. `status` is
 * 'ok', 'unavailable' (the server has no such route), 'skipped' (the search
 * lacks what the route needs) or 'error'. A route whose provider needs a key
 * says so with `keyRequired` and may still send what keyless providers found.
 */
async function readRoute(fetchImpl, route, search, signal, timeoutMs) {
  if (route === 'geo' && (search.lat === null || search.lon === null))
    return { status: 'skipped', items: [], keyRequired: false };
  if (route === 'social' && !search.q)
    return { status: 'skipped', items: [], keyRequired: false };
  const timeout = AbortSignal.timeout(timeoutMs);
  const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetchImpl(
      `${EYEWITNESS_API_PATHS[route]}?${eyewitnessQuery(route, search)}`,
      { signal: request, cache: 'no-store', redirect: 'error' },
    );
    if (response.status === 404) {
      await response.body?.cancel?.().catch?.(() => {});
      return { status: 'unavailable', items: [], keyRequired: false };
    }
    let body = null;
    try {
      body = await readResponseJsonCapped(response, MAX_BYTES, request);
    } catch (cause) {
      if (signal?.aborted) throw cause;
    }
    const payload = normalizeRoutePayload(body);
    if (!response.ok && !payload?.keyRequired)
      return { status: 'error', items: [], keyRequired: false };
    if (!payload) return { status: 'error', items: [], keyRequired: false };
    return {
      status: 'ok',
      items: payload.items,
      keyRequired: payload.keyRequired,
    };
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return { status: 'error', items: [], keyRequired: false };
  }
}

/**
 * Same-origin client for the eyewitness routes: social posts (Bluesky,
 * Reddit) and geotagged archives (Wikimedia Commons, Flickr). `getMedia`
 * reads both at once and merges them; one route failing leaves the other's.
 */
export function createEyewitnessSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = 20_000,
} = {}) {
  return {
    /**
     * @param {{q, since, until, lat, lon, radiusKm}} search
     * @returns {Promise<{items: object[], routes: {social: object, geo: object}}>}
     */
    async getMedia(search, { signal } = {}) {
      signal?.throwIfAborted();
      const [social, geo] = await Promise.all([
        readRoute(fetchImpl, 'social', search, signal, timeoutMs),
        readRoute(fetchImpl, 'geo', search, signal, timeoutMs),
      ]);
      signal?.throwIfAborted();
      const strip = ({ items, ...rest }) => ({ ...rest, count: items.length });
      return {
        items: mergeMediaItems(social.items, geo.items),
        routes: { social: strip(social), geo: strip(geo) },
      };
    },
  };
}
