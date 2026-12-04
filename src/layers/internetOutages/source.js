import { readResponseJsonCapped } from '../../sources/httpBody.js';

// A portable export: no i18n here. Failures stay English data; the Layers
// panel shows them translated (ui/statusText.js matches "<source> HTTP <n>").

/**
 * IODA country and regional outages through the same-origin
 * `/api/internet-outages` proxy, which folds IODA's events into one outage
 * per entity and caches them.
 */
export function createInternetOutageSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  url = '/api/internet-outages/events',
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      let response;
      try {
        response = await fetchImpl(url, { signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw Object.assign(new Error('IODA network error'), {
          retryable: true,
          cause: error,
        });
      }
      if (!response.ok)
        throw Object.assign(new Error(`IODA HTTP ${response.status}`), {
          status: response.status,
          retryable: response.status === 429 || response.status >= 500,
        });
      const payload = await readResponseJsonCapped(
        response,
        4 * 1024 * 1024,
        signal,
      );
      if (!Array.isArray(payload?.outages))
        throw new Error('Malformed IODA response');
      return {
        outages: payload.outages,
        fetchedAt: Number.isFinite(payload.fetchedAt)
          ? payload.fetchedAt
          : null,
        stale: payload.stale === true,
      };
    },
  };
}
