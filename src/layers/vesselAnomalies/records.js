// Pure records for the Vessel Anomalies layer, shared by the local tracker
// (server/providers/vessels/anomalies.js) and the browser. A portable module:
// no i18n, no renderer.

/** Anomaly kinds, in the order the legend lists them. */
export const VESSEL_ANOMALY_KINDS = Object.freeze([
  Object.freeze({ id: 'teleport', group: 'spoofing', color: '#ff5d73' }),
  Object.freeze({ id: 'on-land', group: 'spoofing', color: '#ff9f43' }),
  Object.freeze({ id: 'stack', group: 'spoofing', color: '#f368e0' }),
  Object.freeze({ id: 'ring', group: 'spoofing', color: '#c56cf0' }),
  Object.freeze({ id: 'dark-gap', group: 'dark', color: '#54a0ff' }),
  Object.freeze({ id: 'invalid-mmsi', group: 'identity', color: '#feca57' }),
  Object.freeze({ id: 'shared-mmsi', group: 'identity', color: '#1dd1a1' }),
]);

export const VESSEL_ANOMALY_KIND_IDS = Object.freeze(
  VESSEL_ANOMALY_KINDS.map((kind) => kind.id),
);

/** Confidence levels, lowest first. */
export const VESSEL_ANOMALY_CONFIDENCE = Object.freeze([
  'low',
  'medium',
  'high',
]);

/** Rank of a confidence level (low 0, medium 1, high 2), -1 when unknown. */
export function confidenceRank(level) {
  return VESSEL_ANOMALY_CONFIDENCE.indexOf(level);
}

export const VESSEL_ANOMALY_PROVENANCE = Object.freeze({
  source: 'AISStream.io',
  derived: true,
  note: 'Inferred from public AIS reports heard by terrestrial receivers; not proof of intent or of any event.',
});

/**
 * Sent on the window to select a vessel in the Vessels layer by MMSI (a
 * card's action): `detail: {mmsi, name?, lat?, lon?}`. The application shell
 * switches Vessels on if need be and selects it (src/ui/vesselSelect.js).
 */
export const VESSEL_SELECT_EVENT = 'gev:select-vessel';

/** Default silence that counts as a dark gap, seconds. */
export const DARK_GAP_THRESHOLD_SEC = 6 * 3600;

const finite = (value) => Number.isFinite(value);

const validPoint = (point) =>
  point &&
  finite(point.lat) &&
  finite(point.lon) &&
  Math.abs(point.lat) <= 90 &&
  Math.abs(point.lon) <= 180 &&
  finite(point.t);

/**
 * An anomaly row as the browser keeps it, or null for one it cannot draw.
 * @returns {?{id: string, kind: string, confidence: string, mmsi: ?string,
 *   name: string, shipType: string, at: {lat: number, lon: number, t: number},
 *   from: ?{lat: number, lon: number, t: number},
 *   to: ?{lat: number, lon: number, t: number},
 *   open: boolean, facts: object, members: string[], detectedAt: ?number}}
 */
export function normalizeAnomalyRow(row) {
  if (!row || typeof row.id !== 'string') return null;
  if (!VESSEL_ANOMALY_KIND_IDS.includes(row.kind)) return null;
  if (confidenceRank(row.confidence) < 0) return null;
  if (!validPoint(row.at)) return null;
  const point = (value) =>
    validPoint(value) ? { lat: value.lat, lon: value.lon, t: value.t } : null;
  return {
    id: row.id,
    kind: row.kind,
    confidence: row.confidence,
    mmsi: typeof row.mmsi === 'string' ? row.mmsi : null,
    name: typeof row.name === 'string' ? row.name : '',
    shipType: typeof row.shipType === 'string' ? row.shipType : '',
    at: point(row.at),
    from: point(row.from),
    to: point(row.to),
    open: row.open === true,
    facts: row.facts && typeof row.facts === 'object' ? { ...row.facts } : {},
    members: Array.isArray(row.members)
      ? row.members.filter((m) => typeof m === 'string').slice(0, 64)
      : [],
    detectedAt: finite(row.detectedAt) ? row.detectedAt : null,
  };
}
