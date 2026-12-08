import { readFileSync } from 'node:fs';
import {
  analyzeTrack,
  findDarkGaps,
  findIdentityProblem,
  findRings,
  findStacks,
  isNullIsland,
  TELEPORT_MIN_KM,
  fixDistanceKm,
} from '../../../src/layers/vesselAnomalies/detect.js';
import { createCoverageGrid } from '../../../src/layers/vesselAnomalies/coverage.js';
import {
  createLandMask,
  packPolygons,
  rasterizeLand,
} from '../../../src/layers/vesselAnomalies/landMask.js';
import {
  confidenceRank,
  DARK_GAP_THRESHOLD_SEC,
} from '../../../src/layers/vesselAnomalies/records.js';

// The vessel anomaly tracker. It reads the ship position reports the AIS
// store already takes from AISStream (ais-store.js `setAisFixObserver`), keeps
// a short thinned track a ship for two days, and runs the pure rules in
// src/layers/vesselAnomalies/detect.js over them. Everything is in memory and
// lasts only while the dev server runs: the tracker knows nothing from before
// it started, so a gap is only seen once the tracker heard the ship before it.

/** Fixes kept a ship: enough for the regular-reporting test before a gap. */
const TRACK_MAX = 48;
/** A fix is kept at most once a minute, unless it moved far. */
const TRACK_MIN_STEP_SEC = 60;
/** Ships not heard for this long are forgotten (and their open gaps end). */
const VESSEL_RETAIN_SEC = 48 * 3600;
/** Anomalies not seen again for this long are dropped. */
const ANOMALY_RETAIN_SEC = 24 * 3600;
const VESSEL_MAX = 60_000;
const ANOMALY_MAX = 5_000;
/** Latest fixes newer than this take part in the stack and ring checks. */
const FLEET_WINDOW_SEC = 15 * 60;

const pointOf = (fix) =>
  fix ? { lat: fix.lat, lon: fix.lon, t: fix.t } : null;
const finiteOrNull = (value) => (Number.isFinite(value) ? value : null);

/** The land mask from the bundled Natural Earth countries, built once. */
export function loadBundledLandMask() {
  const pack = JSON.parse(
    readFileSync(
      new URL(
        '../../../src/data/local_data/natural_earth/countries.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  return createLandMask(rasterizeLand(packPolygons(pack)));
}

/**
 * A tracker. `observe(fix)` takes one ship position report; `sweep(nowSec)`
 * runs the checks that need no new report (open gaps, stacks, rings) and
 * forgets what is old; `snapshot()` lists the anomalies.
 * @param {object} [options]
 * @param {() => ?object} [options.landMask] The land mask, or null without one.
 * @param {number} [options.thresholdSec] Silence that makes a dark gap.
 */
export function createVesselAnomalyTracker({
  landMask = () => null,
  thresholdSec = DARK_GAP_THRESHOLD_SEC,
} = {}) {
  /** @type {Map<string, {mmsi: string, name: string, type: string, track: object[], lastT: number}>} */
  const vessels = new Map();
  /** @type {Map<string, object>} */
  const anomalies = new Map();
  const coverage = createCoverageGrid();
  let startedAt = null;
  let newestT = 0;

  function upsert(id, vessel, finding, row) {
    const previous = anomalies.get(id);
    anomalies.set(id, {
      id,
      kind: finding.kind,
      confidence: finding.confidence,
      mmsi: vessel?.mmsi ?? null,
      name: vessel?.name ?? '',
      shipType: vessel?.type ?? '',
      from: null,
      to: null,
      open: false,
      members: [],
      ...row,
      detectedAt: previous?.detectedAt ?? row.at.t,
      seenAt: Math.max(newestT, row.at.t),
    });
  }

  function record(vessel, finding) {
    const { mmsi } = vessel;
    switch (finding.kind) {
      case 'teleport':
        return upsert(`teleport:${mmsi}:${finding.to.t}`, vessel, finding, {
          at: pointOf(finding.to),
          from: pointOf(finding.from),
          to: pointOf(finding.to),
          facts: {
            distanceKm: finding.distanceKm,
            seconds: finding.seconds,
            impliedKn: finding.impliedKn,
            limitKn: finding.limitKn,
            spike: finding.spike,
          },
        });
      case 'on-land':
        return upsert(`on-land:${mmsi}:${finding.to.t}`, vessel, finding, {
          at: pointOf(finding.to),
          from: pointOf(finding.from),
          to: pointOf(finding.to),
          facts: { inlandKm: finding.inlandKm },
        });
      case 'shared-mmsi': {
        const [a, b] = finding.places;
        return upsert(`shared-mmsi:${mmsi}`, vessel, finding, {
          at: pointOf(b.t >= a.t ? b : a),
          from: pointOf(a),
          to: pointOf(b),
          facts: { distanceKm: finding.distanceKm, switches: finding.switches },
        });
      }
      case 'dark-gap':
        return upsert(`dark-gap:${mmsi}:${finding.from.t}`, vessel, finding, {
          at: pointOf(finding.from),
          from: pointOf(finding.from),
          to: pointOf(finding.to),
          open: finding.open,
          facts: {
            seconds: finding.seconds,
            distanceKm: finiteOrNull(finding.distanceKm),
            impliedKn: finiteOrNull(finding.impliedKn),
            heard: finiteOrNull(finding.heard),
            shoreKm: finiteOrNull(finding.shoreKm),
          },
        });
      default:
        return undefined;
    }
  }

  function observe(fix) {
    if (!fix || fix.kind !== null) return;
    const { mmsi } = fix;
    if (typeof mmsi !== 'string' || !mmsi) return;
    if (![fix.lat, fix.lon, fix.t].every(Number.isFinite)) return;
    if (isNullIsland(fix)) return;
    startedAt ??= fix.t;
    if (fix.t > newestT) newestT = fix.t;
    let vessel = vessels.get(mmsi);
    if (!vessel) {
      vessel = { mmsi, name: '', type: '', track: [], lastT: -Infinity };
      const problem = findIdentityProblem(mmsi);
      if (problem) vessel.identity = problem;
    }
    // Delete then set: the map's order is least recently heard first.
    vessels.delete(mmsi);
    vessels.set(mmsi, vessel);
    if (fix.name && !/^MMSI \d+$/.test(fix.name)) vessel.name = fix.name;
    if (fix.type) vessel.type = String(fix.type);
    if (fix.t <= vessel.lastT) return;
    const last = vessel.track[vessel.track.length - 1];
    const entry = {
      t: fix.t,
      lat: fix.lat,
      lon: fix.lon,
      sog: Number.isFinite(fix.sog) ? fix.sog : null,
      navStatus: Number.isInteger(fix.navStatus) ? fix.navStatus : null,
    };
    vessel.lastT = fix.t;
    if (vessel.identity)
      upsert(`invalid-mmsi:${mmsi}`, vessel, vessel.identity, {
        at: pointOf(entry),
        facts: { reason: vessel.identity.reason, mid: vessel.identity.mid },
      });
    // Thin to a fix a minute, but never drop a jump.
    if (
      last &&
      fix.t - last.t < TRACK_MIN_STEP_SEC &&
      fixDistanceKm(last, entry) < TELEPORT_MIN_KM
    ) {
      vessel.latest = entry;
      return;
    }
    vessel.latest = entry;
    vessel.track.push(entry);
    if (vessel.track.length > TRACK_MAX) vessel.track.shift();
    coverage.record(entry.lat, entry.lon, entry.t);
    for (const finding of analyzeTrack(vessel.track, vessel, {
      now: entry.t,
      thresholdSec,
      coverage,
      landMask: landMask(),
    }))
      record(vessel, finding);
    while (vessels.size > VESSEL_MAX)
      vessels.delete(vessels.keys().next().value);
  }

  function sweep(nowSec) {
    const mask = landMask();
    // Forget ships not heard for two days: their open gaps go with them.
    for (const [mmsi, vessel] of vessels) {
      if (vessel.lastT >= nowSec - VESSEL_RETAIN_SEC) break;
      vessels.delete(mmsi);
      for (const [id, anomaly] of anomalies)
        if (anomaly.open && anomaly.mmsi === mmsi) anomalies.delete(id);
    }
    const fleet = [];
    for (const vessel of vessels.values()) {
      const latest = vessel.latest;
      if (!latest) continue;
      if (nowSec - latest.t <= FLEET_WINDOW_SEC)
        fleet.push({ mmsi: vessel.mmsi, ...latest });
      if (nowSec - vessel.lastT < thresholdSec) continue;
      // Still silent: an open gap, reported only when there is evidence the
      // silence is not just the ship leaving what receivers can hear.
      for (const gap of findDarkGaps(vessel.track, {
        now: nowSec,
        thresholdSec,
        coverage,
        landMask: mask,
      })) {
        if (!gap.open) continue;
        if (confidenceRank(gap.confidence) < confidenceRank('medium')) continue;
        record(vessel, gap);
      }
    }
    for (const stack of findStacks(fleet, { landMask: mask }))
      upsert(
        `stack:${stack.lat.toFixed(3)},${stack.lon.toFixed(3)}`,
        null,
        stack,
        {
          at: { lat: stack.lat, lon: stack.lon, t: nowSec },
          members: stack.members,
          facts: {
            count: stack.members.length,
            identical: stack.identical,
            movingShare: stack.movingShare,
            onLand: stack.onLand,
          },
        },
      );
    for (const ring of findRings(fleet))
      upsert(`ring:${ring.lat.toFixed(2)},${ring.lon.toFixed(2)}`, null, ring, {
        at: { lat: ring.lat, lon: ring.lon, t: nowSec },
        members: ring.members,
        facts: { count: ring.members.length, radiusKm: ring.radiusKm },
      });
    for (const [id, anomaly] of anomalies)
      if (!anomaly.open && anomaly.seenAt < nowSec - ANOMALY_RETAIN_SEC)
        anomalies.delete(id);
    if (anomalies.size > ANOMALY_MAX) {
      const oldest = [...anomalies.values()].sort(
        (a, b) => a.seenAt - b.seenAt,
      );
      for (const anomaly of oldest.slice(0, anomalies.size - ANOMALY_MAX))
        anomalies.delete(anomaly.id);
    }
    coverage.prune();
  }

  /**
   * The anomalies, newest first, at `minConfidence` or above.
   * @param {{minConfidence?: string}} [options]
   */
  function snapshot({ minConfidence = 'low' } = {}) {
    const floor = Math.max(0, confidenceRank(minConfidence));
    return [...anomalies.values()]
      .filter((anomaly) => confidenceRank(anomaly.confidence) >= floor)
      .sort((a, b) => b.at.t - a.at.t)
      .map(({ seenAt, ...anomaly }) => anomaly);
  }

  return {
    observe,
    sweep,
    snapshot,
    stats: () => ({
      vessels: vessels.size,
      anomalies: anomalies.size,
      startedAt,
      newestFixAt: newestT || null,
    }),
  };
}

let _landMask;

/** The bundled land mask, built on first use; null when it cannot load. */
export function sharedLandMask() {
  if (_landMask !== undefined) return _landMask;
  try {
    _landMask = loadBundledLandMask();
  } catch (error) {
    _landMask = null;
    console.warn(
      '[vessel-anomalies] land outline unavailable; land checks are off.',
      error?.message || '',
    );
  }
  return _landMask;
}

/** The dev server's one tracker, fed by the AIS store. */
export const vesselAnomalyTracker = createVesselAnomalyTracker({
  landMask: sharedLandMask,
});

/** How often a request may run the sweep, ms. */
const SWEEP_MIN_INTERVAL_MS = 30_000;

/**
 * `/api/vessel-anomalies`: the tracker's anomalies, after a sweep at most
 * every thirty seconds. `?minConfidence=medium` leaves out the low ones.
 * Answers 503 while the AIS feed has no key, as /api/vessels does.
 * @param {object} options
 * @param {ReturnType<typeof createVesselAnomalyTracker>} options.tracker
 * @param {() => void} [options.ensureFeed] Opens the AIS stream if need be.
 * @param {() => {status: string, error: ?string, lastMessageAt: ?number}} options.feedStatus
 * @param {() => boolean} options.hasKey
 * @param {() => number} [options.now] Epoch ms.
 */
export function vesselAnomalyRoute({
  tracker,
  ensureFeed = () => {},
  feedStatus,
  hasKey,
  now = () => Date.now(),
}) {
  let sweptAt = -Infinity;
  const sweepIfDue = () => {
    const at = now();
    if (at - sweptAt < SWEEP_MIN_INTERVAL_MS) return;
    sweptAt = at;
    tracker.sweep(Math.floor(at / 1000));
  };
  function handler(req, res) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Feed-Source', 'AISStream');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET');
      res.end(JSON.stringify({ error: 'method_not_allowed', rows: [] }));
      return;
    }
    try {
      ensureFeed();
      const incoming = new URL(req.url || '', 'http://localhost');
      const minConfidence = incoming.searchParams.get('minConfidence') || 'low';
      sweepIfDue();
      const feed = feedStatus();
      const stats = tracker.stats();
      res.statusCode = hasKey() ? 200 : 503;
      res.end(
        JSON.stringify({
          rows: tracker.snapshot({ minConfidence }),
          source: 'AISStream',
          status: feed.status,
          error: feed.error ?? null,
          lastMessageAt: feed.lastMessageAt ?? null,
          trackedVessels: stats.vessels,
          trackingSince: stats.startedAt,
          generatedAt: now(),
          thresholdSec: DARK_GAP_THRESHOLD_SEC,
        }),
      );
    } catch (error) {
      res.statusCode = 502;
      res.end(
        JSON.stringify({
          error: error?.message || 'Vessel anomaly tracker error',
          rows: [],
        }),
      );
    }
  }
  return { handler, sweepIfDue };
}
