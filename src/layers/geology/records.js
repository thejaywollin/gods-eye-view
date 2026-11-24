import { periodOfSpan } from './timescale.js';

/**
 * Plain-data normalisers for the Paleobiology Database (fossil occurrences)
 * and Macrostrat (stratigraphic columns and geologic map units). No
 * rendering or browser code: tools and tests import these as they are.
 */

const num = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const text = (value, max = 200) => {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
/** PBDB writes "NO_ORDER_SPECIFIED" and the like where a rank is unset. */
const rank = (value) => {
  const clean = text(value, 80);
  return /^NO_[A-Z_]+_SPECIFIED$/.test(clean) ? '' : clean;
};

/**
 * Fossil collections from a PBDB `occs/list` response (vocab=pbdb): the
 * occurrences grouped by the collection (dig site or locality) they come
 * from, one record per collection, its taxa listed. A collection's age is
 * the widest span its occurrences give.
 * @param {unknown} payload
 * @returns {object[]|null} null when the payload is not a PBDB list.
 */
export function normalizeFossilCollections(payload) {
  const rows =
    payload && Array.isArray(payload.records) ? payload.records : null;
  if (!rows) return null;
  const byCollection = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const lat = num(row.lat);
    const lon = num(row.lng);
    if (
      lat === null ||
      lon === null ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    )
      continue;
    const id = text(String(row.collection_no ?? ''), 20) || `${lat},${lon}`;
    let record = byCollection.get(id);
    if (!record) {
      record = {
        id,
        lat,
        lon,
        formation: text(row.formation, 80),
        member: text(row.member, 80),
        place: [text(row.county, 60), text(row.state, 60), text(row.cc, 4)]
          .filter(Boolean)
          .join(', '),
        earlyInterval: text(row.early_interval, 40),
        lateInterval: text(row.late_interval, 40),
        maxMa: num(row.max_ma),
        minMa: num(row.min_ma),
        taxa: [],
        groups: new Set(),
        occurrences: 0,
      };
      byCollection.set(id, record);
    }
    record.occurrences++;
    const maxMa = num(row.max_ma);
    const minMa = num(row.min_ma);
    if (maxMa !== null && (record.maxMa === null || maxMa > record.maxMa)) {
      record.maxMa = maxMa;
      record.earlyInterval =
        text(row.early_interval, 40) || record.earlyInterval;
    }
    if (minMa !== null && (record.minMa === null || minMa < record.minMa)) {
      record.minMa = minMa;
      record.lateInterval =
        text(row.late_interval, 40) ||
        text(row.early_interval, 40) ||
        record.lateInterval;
    }
    const name = text(row.accepted_name, 80) || text(row.identified_name, 80);
    if (name && !record.taxa.includes(name)) record.taxa.push(name);
    const group = rank(row.class) || rank(row.phylum);
    if (group) record.groups.add(group);
  }
  return [...byCollection.values()].map((record) => {
    const period = periodOfSpan(record.minMa, record.maxMa);
    return {
      ...record,
      groups: [...record.groups].sort(),
      period: period?.id ?? null,
    };
  });
}

const lithText = (liths) =>
  Array.isArray(liths)
    ? [...liths]
        .filter((lith) => lith && typeof lith.name === 'string')
        .sort((a, b) => (num(b.prop) ?? 0) - (num(a.prop) ?? 0))
        .slice(0, 3)
        .map((lith) => text(lith.name, 40))
        .filter(Boolean)
    : [];

/**
 * The units of a Macrostrat column (`/api/v2/units?…&response=long`),
 * youngest first.
 * @param {unknown} payload
 * @returns {object[]|null}
 */
export function normalizeStratUnits(payload) {
  const rows = payload?.success?.data;
  if (!Array.isArray(rows)) return null;
  return rows
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const topMa = num(row.t_age);
      const baseMa = num(row.b_age);
      const period = periodOfSpan(topMa, baseMa);
      return {
        id: String(row.unit_id ?? ''),
        columnId: num(row.col_id),
        name: text(row.unit_name, 100) || text(row.strat_name_long, 100),
        formation: text(row.Fm, 80),
        group: text(row.Gp, 80),
        member: text(row.Mbr, 80),
        topMa,
        baseMa,
        topInterval: text(row.t_int_name, 40),
        baseInterval: text(row.b_int_name, 40),
        minThicknessM: num(row.min_thick),
        maxThicknessM: num(row.max_thick),
        lithology: lithText(row.lith),
        environments: Array.isArray(row.environ)
          ? row.environ
              .map((e) => text(e?.name, 40))
              .filter(Boolean)
              .slice(0, 3)
          : [],
        fossilOccurrences: num(row.pbdb_occurrences) ?? 0,
        fossilCollections: num(row.pbdb_collections) ?? 0,
        outcrop: text(row.outcrop, 20),
        period: period?.id ?? null,
      };
    })
    .filter((unit) => unit.id)
    .sort(
      (a, b) =>
        (a.topMa ?? Infinity) - (b.topMa ?? Infinity) ||
        (a.baseMa ?? Infinity) - (b.baseMa ?? Infinity),
    );
}

const SCALE_ORDER = ['large', 'medium', 'small', 'tiny'];

/**
 * The geologic map unit at a point (`/api/v2/geologic_units/map`): of the
 * units the maps at several scales give, the most detailed one.
 * @param {unknown} payload
 * @returns {object|null|undefined} undefined when malformed, null when no map covers the point.
 */
export function normalizeMapUnit(payload) {
  const rows = payload?.success?.data;
  if (!Array.isArray(rows)) return undefined;
  const scaleRank = (row) => {
    const index = SCALE_ORDER.indexOf(row?.scale);
    return index < 0 ? SCALE_ORDER.length : index;
  };
  const row = rows
    .filter((entry) => entry && typeof entry === 'object')
    .sort((a, b) => scaleRank(a) - scaleRank(b))[0];
  if (!row) return null;
  const topMa = num(row.t_age) ?? num(row.t_int_age);
  const baseMa = num(row.b_age) ?? num(row.b_int_age);
  const period = periodOfSpan(topMa, baseMa);
  return {
    id: String(row.map_id ?? ''),
    name: text(row.name, 100),
    stratName: text(row.strat_name, 140),
    lithology: text(row.lith, 140),
    description: text(row.descrip, 420),
    topInterval: text(row.t_int_name, 40),
    baseInterval: text(row.b_int_name, 40),
    topMa,
    baseMa,
    color: /^#[0-9a-f]{6}$/i.test(row.color ?? '') ? row.color : null,
    scale: text(row.scale, 10),
    sourceId: num(row.source_id),
    period: period?.id ?? null,
  };
}

/** The column's name from `/api/v2/columns?lat&lng`, or ''. */
export function normalizeColumnName(payload) {
  const row = payload?.success?.data?.[0];
  return row ? text(row.col_name, 80) : '';
}
