import { readResponseJsonCapped } from '../../sources/httpBody.js';

// A portable export: no i18n here. Failures stay English data; the Layers
// panel shows them translated (ui/statusText.js matches "<source> HTTP <n>").

/**
 * Vessel anomalies the local AIS tracker infers, through the same-origin
 * `/api/vessel-anomalies` route (server/providers/vessels/anomalies.js). It
 * reads the AISStream feed the Vessels layer already uses; no other source.
 */
export function createVesselAnomalySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  url = '/api/vessel-anomalies',
} = {}) {
  return {
    async getSnapshot({ signal } = {}) {
      signal?.throwIfAborted();
      let response;
      try {
        response = await fetchImpl(url, { signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw Object.assign(new Error('AISStream network error'), {
          retryable: true,
          cause: error,
        });
      }
      if (response.status === 503) {
        // No AISStream key: the tracker has nothing to read.
        throw Object.assign(new Error('AISSTREAM_API_KEY not set'), {
          status: 503,
          retryable: false,
        });
      }
      if (!response.ok)
        throw Object.assign(new Error(`AISStream HTTP ${response.status}`), {
          status: response.status,
          retryable: response.status === 429 || response.status >= 500,
        });
      const payload = await readResponseJsonCapped(
        response,
        8 * 1024 * 1024,
        signal,
      );
      if (!Array.isArray(payload?.rows))
        throw new Error('Malformed AISStream response');
      return {
        rows: payload.rows,
        status: typeof payload.status === 'string' ? payload.status : null,
        error: typeof payload.error === 'string' ? payload.error : null,
        trackedVessels: Number.isFinite(payload.trackedVessels)
          ? payload.trackedVessels
          : null,
        trackingSince: Number.isFinite(payload.trackingSince)
          ? payload.trackingSince
          : null,
        fetchedAt: Number.isFinite(payload.generatedAt)
          ? payload.generatedAt
          : null,
      };
    },
  };
}
