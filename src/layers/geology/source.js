import { readResponseJsonCapped } from '../../sources/httpBody.js';
import {
  normalizeColumnName,
  normalizeFossilCollections,
  normalizeMapUnit,
  normalizeStratUnits,
} from './records.js';

const PBDB_ORIGIN = 'https://paleobiodb.org';
const MACROSTRAT_ORIGIN = 'https://macrostrat.org';
/** Occurrences asked for per view; a capped answer reads as partial. */
export const FOSSIL_OCCURRENCE_LIMIT = 5000;
const MAX_BYTES = 12 * 1024 * 1024;

const round = (value) => Math.round(value * 1e4) / 1e4;

async function getJson(fetchImpl, url, signal, label) {
  signal?.throwIfAborted();
  const response = await fetchImpl(url, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok)
    throw new Error(`${label} unavailable (HTTP ${response.status})`);
  const payload = await readResponseJsonCapped(response, MAX_BYTES, signal);
  signal?.throwIfAborted();
  return payload;
}

/**
 * Fossil collections from the Paleobiology Database, which answers browsers
 * directly (CORS) and needs no key.
 */
export function createFossilSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  origin = PBDB_ORIGIN,
  limit = FOSSIL_OCCURRENCE_LIMIT,
} = {}) {
  return {
    /**
     * @param {{west: number, south: number, east: number, north: number}} box
     *   Not crossing the antimeridian.
     */
    async getCollections(box, { signal } = {}) {
      const params = new URLSearchParams({
        lngmin: String(round(box.west)),
        lngmax: String(round(box.east)),
        latmin: String(round(box.south)),
        latmax: String(round(box.north)),
        show: 'coords,class,strat,loc',
        vocab: 'pbdb',
        limit: String(limit),
      });
      const payload = await getJson(
        fetchImpl,
        `${origin}/data1.2/occs/list.json?${params}`,
        signal,
        'Paleobiology Database',
      );
      const collections = normalizeFossilCollections(payload);
      if (!collections)
        throw new Error('Malformed Paleobiology Database response');
      const occurrences = Array.isArray(payload.records)
        ? payload.records.length
        : 0;
      return { collections, occurrences, capped: occurrences >= limit };
    },
  };
}

/**
 * Macrostrat's stratigraphic column and geologic map unit at a point. Both
 * answer browsers directly (CORS) and need no key.
 */
export function createStratigraphySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  origin = MACROSTRAT_ORIGIN,
} = {}) {
  return {
    async getColumnAt(lat, lon, { signal } = {}) {
      const at = `lat=${round(lat)}&lng=${round(lon)}`;
      const [units, mapUnit, column] = await Promise.allSettled([
        getJson(
          fetchImpl,
          `${origin}/api/v2/units?${at}&response=long`,
          signal,
          'Macrostrat',
        ),
        getJson(
          fetchImpl,
          `${origin}/api/v2/geologic_units/map?${at}`,
          signal,
          'Macrostrat',
        ),
        getJson(
          fetchImpl,
          `${origin}/api/v2/columns?${at}`,
          signal,
          'Macrostrat',
        ),
      ]);
      signal?.throwIfAborted();
      if (units.status === 'rejected' && mapUnit.status === 'rejected')
        throw units.reason;
      const unitList =
        units.status === 'fulfilled' ? normalizeStratUnits(units.value) : [];
      const map =
        mapUnit.status === 'fulfilled' ? normalizeMapUnit(mapUnit.value) : null;
      if (unitList === null && map === undefined)
        throw new Error('Malformed Macrostrat response');
      return {
        lat,
        lon,
        units: unitList ?? [],
        mapUnit: map ?? null,
        columnName:
          column.status === 'fulfilled'
            ? normalizeColumnName(column.value)
            : '',
        partial: units.status === 'rejected' || mapUnit.status === 'rejected',
      };
    },
  };
}
