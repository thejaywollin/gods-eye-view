// The Aircraft Anomalies layer's memory: a short track per aircraft built
// from the records Live Flights and Military already hold, and the anomalies
// found on it. Pure: the caller supplies the records and the time.

import { HOLDING_AIRPORTS } from './airports.js';
import {
  LOITER_DEFAULTS,
  classifyLoiter,
  detectLoiter,
  emergencySquawk,
} from './detect.js';

const MINUTE_MS = 60_000;

export const TRACKER_DEFAULTS = Object.freeze({
  /** How much track each aircraft keeps, ms. */
  historyMs: 45 * MINUTE_MS,
  /** An aircraft unseen this long is forgotten, ms. */
  forgetAfterMs: 5 * MINUTE_MS,
  /** Most reports kept per aircraft. */
  maxPoints: 240,
  /**
   * A code that comes back this soon after it cleared is the same
   * emergency: it keeps its start and is not announced again. Codes flicker
   * between polls as crews dial or a feed drops the squawk.
   */
  emergencyMemoryMs: 10 * MINUTE_MS,
});

/** Anomaly kinds, most urgent first. */
export const ANOMALY_KINDS = Object.freeze([
  'squawk-7500',
  'squawk-7700',
  'squawk-7600',
  'orbit',
  'racetrack',
  'holding',
]);

const number = (value) =>
  value === null || value === undefined || value === ''
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null;
const text = (value) => String(value ?? '').trim() || null;

/**
 * @typedef {object} AircraftAnomaly
 * @property {string} id `<icao24>:<emergency|loiter>`
 * @property {'emergency'|'loiter'} type
 * @property {string} kind One of ANOMALY_KINDS.
 * @property {string} icao24
 * @property {string|null} callsign
 * @property {string} layerId The layer that carries the aircraft.
 * @property {boolean} military
 * @property {number} sinceMs When this layer first saw it, epoch ms.
 * @property {number} lat Latest reported position.
 * @property {number} lon
 * @property {number|null} altM
 * @property {string|null} squawk Emergencies: the code broadcast.
 * @property {'squawk'|'ads-b'|null} source Emergencies: what named it.
 * @property {object|null} loiter Loiters: the detectLoiter result.
 * @property {{code: string, name?: string, distanceM: number}|null} airport
 */

/**
 * Remember the aircraft in each batch of records and report the anomalies
 * among them.
 * @param {Partial<typeof TRACKER_DEFAULTS> & {loiter?: object,
 *   holding?: object, airports?: Iterable<object>}} [options]
 */
export function createAnomalyTracker({
  airports = HOLDING_AIRPORTS,
  loiter: loiterOptions = {},
  holding: holdingOptions = {},
  ...options
} = {}) {
  const o = { ...TRACKER_DEFAULTS, ...options };
  const loiterSettings = { ...LOITER_DEFAULTS, ...loiterOptions };
  /** @type {Map<string, object>} */
  const aircraft = new Map();

  function observe(record, layerId, nowMs) {
    const icao24 = text(record?.icao24)?.toLowerCase();
    if (!icao24) return;
    let entry = aircraft.get(icao24);
    if (!entry) {
      entry = {
        icao24,
        layerId,
        points: [],
        emergency: null,
        loiter: null,
        routeAirports: [],
      };
      aircraft.set(icao24, entry);
    }
    // The first layer to carry it this refresh keeps it (Live Flights before
    // Military); a second copy only fills in what the first lacked.
    const again = entry.seenAtMs === nowMs;
    if (!again) {
      entry.layerId = layerId;
      entry.callsign = null;
      entry.military = false;
      entry.routeAirports = [];
    }
    entry.seenAtMs = nowMs;
    entry.callsign ??= text(record.callsign);
    entry.military ||= record.military === true;
    if (!entry.routeAirports.length)
      entry.routeAirports = [record.routeFrom, record.routeTo].filter(
        (airport) =>
          Number.isFinite(airport?.lat) && Number.isFinite(airport?.lon),
      );

    const lat = number(record.lat);
    const lon = number(record.lon);
    if (
      lat !== null &&
      lon !== null &&
      !(again && Number.isFinite(entry.lat))
    ) {
      entry.lat = lat;
      entry.lon = lon;
      entry.altM = number(record.altitudeM);
      entry.onGround = record.onGround === true;
      const t = number(record.lastContactAtMs) ?? nowMs;
      const last = entry.points[entry.points.length - 1];
      const fresh =
        !entry.onGround &&
        (!last || (t > last.t && (last.lat !== lat || last.lon !== lon)));
      if (fresh) {
        entry.points.push({ t, lat, lon, altM: entry.altM });
        entry.dirty = true;
      }
    }

    const squawk = emergencySquawk(record);
    if (!squawk) {
      if (!again) clearEmergency(entry, nowMs);
    } else if (entry.emergency?.code === squawk.code)
      entry.emergency = { ...entry.emergency, ...squawk };
    else {
      const recent = entry.lastEmergency;
      entry.emergency =
        recent?.code === squawk.code &&
        nowMs - recent.clearedAtMs <= o.emergencyMemoryMs
          ? { ...recent, ...squawk }
          : { ...squawk, sinceMs: nowMs, announced: false };
      entry.lastEmergency = null;
    }
  }

  /** Stop showing an emergency, remembering it in case the code returns. */
  function clearEmergency(entry, nowMs) {
    if (!entry.emergency) return;
    entry.lastEmergency = { ...entry.emergency, clearedAtMs: nowMs };
    entry.emergency = null;
  }

  function judgeLoiter(entry) {
    const cutoff = entry.points[entry.points.length - 1]?.t - o.historyMs;
    while (entry.points.length && entry.points[0].t < cutoff)
      entry.points.shift();
    if (entry.points.length > o.maxPoints)
      entry.points.splice(0, entry.points.length - o.maxPoints);
    if (!entry.dirty) return;
    entry.dirty = false;
    const found = detectLoiter(entry.points, loiterSettings);
    if (!found) {
      entry.loiter = null;
      return;
    }
    const { kind, airport } = classifyLoiter(found, {
      airports: [...entry.routeAirports, ...airports],
      ...holdingOptions,
    });
    // A loiter that carries on keeps the time it was first seen.
    const sinceMs = entry.loiter
      ? Math.min(entry.loiter.sinceMs, found.startMs)
      : found.startMs;
    entry.loiter = { ...found, kind, airport, sinceMs };
  }

  function anomaliesOf(entry) {
    const base = {
      icao24: entry.icao24,
      callsign: entry.callsign ?? null,
      layerId: entry.layerId,
      military: entry.military === true,
      lat: entry.lat,
      lon: entry.lon,
      altM: entry.altM ?? null,
    };
    const result = [];
    if (entry.emergency && Number.isFinite(entry.lat))
      result.push({
        ...base,
        id: `${entry.icao24}:emergency`,
        type: 'emergency',
        kind: `squawk-${entry.emergency.code}`,
        sinceMs: entry.emergency.sinceMs,
        squawk: entry.emergency.squawk,
        source: entry.emergency.source,
        loiter: null,
        airport: null,
      });
    if (entry.loiter && Number.isFinite(entry.lat))
      result.push({
        ...base,
        id: `${entry.icao24}:loiter`,
        type: 'loiter',
        kind: entry.loiter.kind,
        sinceMs: entry.loiter.sinceMs,
        squawk: null,
        source: null,
        loiter: entry.loiter,
        airport: entry.loiter.airport,
      });
    return result;
  }

  return {
    /**
     * Take one refresh of every source layer's records.
     * @param {Array<{layerId: string, records: Array<object>}>} batches In
     *   preference order: an aircraft in two layers belongs to the first.
     * @param {number} nowMs
     * @returns {{anomalies: AircraftAnomaly[], started: AircraftAnomaly[]}}
     *   `started`: emergencies not reported as started before.
     */
    ingest(batches, nowMs) {
      for (const { layerId, records } of batches ?? [])
        for (const record of records ?? []) observe(record, layerId, nowMs);
      const anomalies = [];
      const started = [];
      for (const [icao24, entry] of aircraft) {
        if (nowMs - entry.seenAtMs > o.forgetAfterMs) {
          aircraft.delete(icao24);
          continue;
        }
        // Unseen this refresh (out of view, or between feeds): it keeps
        // its track, but a broadcast is only what was heard just now.
        if (entry.seenAtMs !== nowMs) clearEmergency(entry, nowMs);
        judgeLoiter(entry);
        for (const anomaly of anomaliesOf(entry)) {
          anomalies.push(anomaly);
          if (anomaly.type === 'emergency' && !entry.emergency.announced) {
            entry.emergency.announced = true;
            started.push(anomaly);
          }
        }
      }
      anomalies.sort(
        (a, b) =>
          ANOMALY_KINDS.indexOf(a.kind) - ANOMALY_KINDS.indexOf(b.kind) ||
          a.sinceMs - b.sinceMs ||
          a.id.localeCompare(b.id),
      );
      return { anomalies, started };
    },

    /** Forget every aircraft. */
    clear() {
      aircraft.clear();
    },

    /** How many aircraft are remembered. */
    get size() {
      return aircraft.size;
    },
  };
}
