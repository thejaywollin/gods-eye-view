import { readResponseJsonCapped } from '../../sources/httpBody.js';

// A portable export: no i18n here. Failures stay English data; the Layers
// panel shows them translated (ui/statusText.js matches "<source> HTTP <n>").

/** FAA TFRs through the bounded, same-origin `/api/faa-tfr` proxy. */
export function createFaaTfrSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  url = '/api/faa-tfr',
} = {}) {
  /** `{rows, unmapped, stale, fetchedAt}`: TFRs with shapes, and how many have none. */
  async function getSnapshotDetail({ signal } = {}) {
    signal?.throwIfAborted();
    const response = await fetchImpl(url, { signal });
    if (!response.ok) throw new Error(`FAA TFR HTTP ${response.status}`);
    const payload = await readResponseJsonCapped(
      response,
      16 * 1024 * 1024,
      signal,
    );
    signal?.throwIfAborted();
    if (!Array.isArray(payload?.rows))
      throw new Error('Malformed FAA TFR snapshot');
    return {
      rows: payload.rows,
      unmapped: Number.isInteger(payload.unmapped) ? payload.unmapped : 0,
      stale: payload.stale === true,
      fetchedAt: Number.isFinite(payload.fetchedAt) ? payload.fetchedAt : null,
    };
  }

  return {
    /** The TFR rows (see getSnapshotDetail for staleness and unmapped TFRs). */
    async getSnapshot(options = {}) {
      return (await getSnapshotDetail(options)).rows;
    },
    getSnapshotDetail,
  };
}
