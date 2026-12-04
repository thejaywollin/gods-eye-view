// Vessel anomaly detection over AIS position reports: pure functions over a
// vessel's recent track, or over every vessel's latest position, that return
// inferences with a confidence level. Nothing here is proof: AIS is
// self-reported, terrestrial receivers have gaps, and every rule below has
// innocent explanations as well as the ones it looks for. A portable module:
// no i18n, no renderer, no clock (times are passed in).
//
// A fix is `{t, lat, lon, sog, navStatus}`: `t` epoch seconds, `sog` knots or
// null, `navStatus` the AIS navigational status (0-15) or null.

import { greatCircleKm } from '../../geoDistance.js';
import { mmsiIdentityProblem } from './mid.js';
import { DARK_GAP_THRESHOLD_SEC } from './records.js';

const KM_PER_NM = 1.852;
/** A jump shorter than this is GNSS noise, not a teleport. */
export const TELEPORT_MIN_KM = 5;
/** Position error allowed for at each end of a jump, km. */
const POSITION_SLACK_KM = 1;
/** AIS times are whole seconds; a step is never taken as shorter than this. */
const MIN_STEP_SEC = 10;
/** No sea within this distance: deep on land. */
export const DEEP_LAND_KM = 15;
/** No sea within this distance either: well inland. */
export const FAR_INLAND_KM = 30;
/** Terrestrial AIS reaches about 40 nautical miles from a shore receiver. */
export const SHORE_RECEIVER_RANGE_KM = 40 * KM_PER_NM;
/** Reports heard from other vessels nearby during a gap that show coverage. */
export const COVERAGE_MIN_REPORTS = 10;
/** Separation between two positions one MMSI alternates between, km. */
export const SHARED_MMSI_MIN_KM = 50;
/** Distinct vessels on one spot that make a stack. */
export const STACK_MIN_VESSELS = 5;
/** Distinct vessels on one ring that make a ring. */
export const RING_MIN_VESSELS = 8;

const STATIONARY_KN = 1;
// AIS navigational status: 1 at anchor, 5 moored, 6 aground.
const BERTHED_STATUS = new Set([1, 5, 6]);

/** Great-circle distance between two fixes, km. */
export function fixDistanceKm(a, b) {
  return greatCircleKm({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
}

const typeCode = (type) => {
  const text = String(type ?? '').trim();
  return /^\d+$/.test(text) ? Number(text) : null;
};

/**
 * The highest speed a vessel of this AIS ship type plausibly makes, knots,
 * set generously: the check is for positions no ship could join, not for
 * fast ships.
 * @param {string|number|null} type AIS ship-type code or type text.
 * @returns {number}
 */
export function maxPlausibleSpeedKn(type) {
  const code = typeCode(type);
  const text = String(type ?? '').toUpperCase();
  if ((code >= 40 && code <= 49) || /HIGH[- ]?SPEED|WIG/.test(text)) return 70;
  if ([35, 51, 55].includes(code) || /MILITARY|SAR|LAW/.test(text)) return 60;
  if (code === 36 || code === 37 || /PLEASURE|SAILING|YACHT/.test(text))
    return 55;
  if ((code >= 60 && code <= 69) || code === 50 || /PASSENGER|PILOT/.test(text))
    return 45;
  if (
    (code >= 70 && code <= 89) ||
    [30, 31, 32, 33, 52].includes(code) ||
    /CARGO|TANKER|FISHING|TUG|TOWING|DREDG/.test(text)
  )
    return 35;
  // An unknown type could be a speedboat.
  return 55;
}

/** A position AIS sends when its receiver has no fix: 0°, 0°. */
export function isNullIsland(fix) {
  return Math.abs(fix.lat) < 1e-6 && Math.abs(fix.lon) < 1e-6;
}

const impliedKnots = (km, seconds) =>
  Math.max(0, km - 2 * POSITION_SLACK_KM) /
  KM_PER_NM /
  (Math.max(seconds, MIN_STEP_SEC) / 3600);

/**
 * Jumps between consecutive fixes that no vessel of this type could make:
 * at least TELEPORT_MIN_KM and faster than its plausible top speed. A jump
 * whose next fix is back within reach of where it left from is a `spike`: a
 * single position that does not belong to the track.
 * High confidence when the implied speed is at least three times the limit
 * over 20 km or more; medium otherwise.
 * @param {object[]} track Fixes, oldest first.
 * @param {{type?: string|number|null}} [vessel]
 */
export function findTeleports(track, vessel = {}) {
  const limit = maxPlausibleSpeedKn(vessel.type);
  const found = [];
  for (let i = 1; i < track.length; i += 1) {
    const from = track[i - 1];
    const to = track[i];
    const seconds = to.t - from.t;
    if (seconds < 0) continue;
    const km = fixDistanceKm(from, to);
    if (km < TELEPORT_MIN_KM) continue;
    const knots = impliedKnots(km, seconds);
    if (knots <= limit) continue;
    const next = track[i + 1];
    const spike =
      Boolean(next) &&
      impliedKnots(fixDistanceKm(from, next), next.t - from.t) <= limit;
    found.push({
      kind: 'teleport',
      from,
      to,
      distanceKm: km,
      seconds,
      impliedKn: knots,
      limitKn: limit,
      spike,
      confidence: knots >= 3 * limit && km >= 20 ? 'high' : 'medium',
    });
  }
  return found;
}

/**
 * One MMSI heard alternately at two places too far apart for one vessel to
 * shuttle between: two transmitters sharing an identity (a cloned or
 * misconfigured MMSI). Each fix joins the first place it could have been
 * reached from at the vessel's top speed, or starts a new one. Shared when
 * two places at least SHARED_MMSI_MIN_KM apart each hold two fixes or more
 * and the track switches between them three times or more (A B A B); high
 * confidence from four switches with three fixes at each.
 * @returns {?{kind: 'shared-mmsi', places: object[], switches: number,
 *   distanceKm: number, confidence: string}}
 */
export function findSharedMmsi(track, vessel = {}) {
  if (track.length < 4) return null;
  const limit = maxPlausibleSpeedKn(vessel.type);
  const places = [];
  const labels = [];
  for (const fix of track) {
    let place = places.find((candidate) => {
      const last = candidate.last;
      const km = fixDistanceKm(last, fix);
      return km < TELEPORT_MIN_KM || impliedKnots(km, fix.t - last.t) <= limit;
    });
    if (!place) {
      place = { first: fix, last: fix, count: 0, index: places.length };
      places.push(place);
    }
    place.last = fix;
    place.count += 1;
    labels.push(place.index);
  }
  const busy = places.filter((place) => place.count >= 2);
  if (busy.length < 2) return null;
  // The two busiest places, apart enough to matter.
  busy.sort((a, b) => b.count - a.count);
  const [a, b] = busy;
  const distanceKm = fixDistanceKm(a.last, b.last);
  if (distanceKm < SHARED_MMSI_MIN_KM) return null;
  let switches = 0;
  let previous = null;
  for (const label of labels) {
    if (label !== a.index && label !== b.index) continue;
    if (previous !== null && label !== previous) switches += 1;
    previous = label;
  }
  if (switches < 3) return null;
  return {
    kind: 'shared-mmsi',
    places: [a.last, b.last],
    switches,
    distanceKm,
    confidence:
      switches >= 4 && a.count >= 3 && b.count >= 3 ? 'high' : 'medium',
  };
}

/**
 * A step from the sea to a position deep on land (no sea within
 * DEEP_LAND_KM), as GNSS spoofing puts ships at airports and inland. A
 * vessel whose track stays on what the coarse land outline calls land (a
 * river barge, a ship on a lake) never steps from the sea, so it is not
 * flagged; one that sails up a river is seen near the coast first. High
 * confidence when the position is FAR_INLAND_KM or more from the sea.
 * @param {object[]} track
 * @param {{isLand: Function, distanceKm: Function}} landMask
 */
export function findLandings(track, landMask) {
  if (!landMask) return [];
  const found = [];
  for (let i = 1; i < track.length; i += 1) {
    const from = track[i - 1];
    const to = track[i];
    if (landMask.isLand(from.lat, from.lon)) continue;
    const seaKm = landMask.distanceKm(to.lat, to.lon, {
      land: false,
      maxKm: FAR_INLAND_KM,
    });
    if (seaKm < DEEP_LAND_KM) continue;
    found.push({
      kind: 'on-land',
      from,
      to,
      inlandKm: Number.isFinite(seaKm) ? seaKm : FAR_INLAND_KM,
      confidence: Number.isFinite(seaKm) ? 'medium' : 'high',
    });
  }
  return found;
}

const median = (values) => {
  if (!values.length) return Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Whether the vessel was reporting regularly up to fix `index`: four fixes
 * or more in the two hours before it, a median of ten minutes or less apart.
 */
export function wasReportingRegularly(track, index) {
  const end = track[index];
  const recent = [];
  for (let i = index; i >= 0 && end.t - track[i].t <= 2 * 3600; i -= 1)
    recent.unshift(track[i]);
  if (recent.length < 4) return false;
  const steps = recent.slice(1).map((fix, i) => fix.t - recent[i].t);
  return median(steps) <= 600;
}

/**
 * Whether a vessel was berthed or stopped at fix `index`: its status says at
 * anchor, moored or aground, its speed is under a knot, or (with no speed)
 * it moved under a knot since the fix before.
 */
export function wasStationary(track, index) {
  const fix = track[index];
  if (BERTHED_STATUS.has(fix.navStatus)) return true;
  if (Number.isFinite(fix.sog)) return fix.sog < STATIONARY_KN;
  const before = track[index - 1];
  if (!before) return false;
  return (
    impliedKnots(
      fixDistanceKm(before, fix) + 2 * POSITION_SLACK_KM,
      fix.t - before.t,
    ) < STATIONARY_KN
  );
}

/**
 * How much a dark gap's silence means, from two pieces of evidence: whether
 * other vessels kept being heard around the last-seen point during it
 * (`heard`, reports from a coverage grid), and whether that point is within
 * a shore receiver's reach (`shoreKm`). Both: high. One: medium. Neither: low,
 * the vessel probably sailed out of what terrestrial receivers can hear.
 */
export function darkGapConfidence({ heard, shoreKm }) {
  const covered = Number.isFinite(heard) && heard >= COVERAGE_MIN_REPORTS;
  const nearShore =
    Number.isFinite(shoreKm) && shoreKm <= SHORE_RECEIVER_RANGE_KM;
  if (covered && nearShore) return 'high';
  if (covered || nearShore) return 'medium';
  return 'low';
}

/**
 * Silences of `thresholdSec` or more in a track: between two fixes (closed,
 * with where it reappeared) and after the last fix until `now` (open). Only
 * a vessel that was reporting regularly, under way, counts: one that was
 * berthed, at anchor or stopped is a port stay, not a dark gap.
 * @param {object[]} track
 * @param {object} options
 * @param {number} options.now Epoch seconds.
 * @param {number} [options.thresholdSec]
 * @param {?{heardBetween: Function}} [options.coverage]
 * @param {?{distanceKm: Function}} [options.landMask]
 */
export function findDarkGaps(
  track,
  {
    now,
    thresholdSec = DARK_GAP_THRESHOLD_SEC,
    coverage = null,
    landMask = null,
  } = {},
) {
  const found = [];
  const assess = (index, to, end) => {
    const from = track[index];
    if (!wasReportingRegularly(track, index)) return;
    if (wasStationary(track, index)) return;
    const heard = coverage
      ? coverage.heardBetween(from.lat, from.lon, from.t, end)
      : null;
    const shoreKm = landMask
      ? landMask.distanceKm(from.lat, from.lon, { land: true, maxKm: 200 })
      : null;
    const gap = {
      kind: 'dark-gap',
      from,
      to,
      open: !to,
      seconds: end - from.t,
      heard,
      shoreKm,
      confidence: darkGapConfidence({ heard, shoreKm }),
    };
    if (to) {
      gap.distanceKm = fixDistanceKm(from, to);
      gap.impliedKn = impliedKnots(gap.distanceKm, gap.seconds);
    }
    found.push(gap);
  };
  for (let i = 1; i < track.length; i += 1)
    if (track[i].t - track[i - 1].t >= thresholdSec)
      assess(i - 1, track[i], track[i].t);
  const last = track[track.length - 1];
  if (last && Number.isFinite(now) && now - last.t >= thresholdSec)
    assess(track.length - 1, null, now);
  return found;
}

/**
 * Every per-vessel anomaly in a track: jumps, landings, a shared MMSI and
 * dark gaps. Jumps between the places of a shared MMSI are that, not
 * teleports, and are left out.
 * @param {object[]} track Fixes, oldest first.
 * @param {{mmsi?: string, type?: string|number|null}} vessel
 * @param {{now: number, thresholdSec?: number, coverage?: object,
 *   landMask?: object}} options
 */
export function analyzeTrack(track, vessel = {}, options = {}) {
  const clean = track.filter((fix) => !isNullIsland(fix));
  const shared = findSharedMmsi(clean, vessel);
  const teleports = shared ? [] : findTeleports(clean, vessel);
  return [
    ...teleports,
    ...findLandings(clean, options.landMask ?? null),
    ...(shared ? [shared] : []),
    ...findDarkGaps(clean, options),
  ];
}

/**
 * A malformed broadcast identity: an MMSI whose MID no administration was
 * allocated, a placeholder, or one not nine digits. The identity is wrong
 * for certain (high confidence); why is another matter.
 */
export function findIdentityProblem(mmsi) {
  const problem = mmsiIdentityProblem(mmsi);
  return problem
    ? { kind: 'invalid-mmsi', ...problem, confidence: 'high' }
    : null;
}

const KM_PER_DEG = 111.32;

/** Positions grouped by grid buckets of `cellDeg`, joined across neighbours. */
function bucketComponents(positions, cellDeg) {
  const buckets = new Map();
  const keyOf = (r, c) => `${r}:${c}`;
  for (const position of positions) {
    const r = Math.floor(position.lat / cellDeg);
    const c = Math.floor(position.lon / cellDeg);
    const key = keyOf(r, c);
    let bucket = buckets.get(key);
    if (!bucket) buckets.set(key, (bucket = { r, c, items: [], seen: false }));
    bucket.items.push(position);
  }
  const components = [];
  for (const bucket of buckets.values()) {
    if (bucket.seen) continue;
    bucket.seen = true;
    const items = [];
    const queue = [bucket];
    while (queue.length) {
      const next = queue.pop();
      items.push(...next.items);
      for (let dr = -1; dr <= 1; dr += 1)
        for (let dc = -1; dc <= 1; dc += 1) {
          const neighbour = buckets.get(keyOf(next.r + dr, next.c + dc));
          if (neighbour && !neighbour.seen) {
            neighbour.seen = true;
            queue.push(neighbour);
          }
        }
    }
    components.push(items);
  }
  return components;
}

/**
 * Many distinct vessels reporting one spot (within about 100 m), which ships
 * cannot share: a spoofed position handed to every receiver in an area. High
 * confidence when five or more report the identical coordinates, or most
 * report moving on a spot deep on land; medium when most report moving; low
 * when they are stopped, wherever they are: ships berthed side by side and
 * boats rafted at a pontoon look like this, and the coarse land outline
 * counts inland harbours (Amsterdam, Hamburg) as land.
 * @param {Array<{mmsi: string, lat: number, lon: number, sog: ?number}>} positions
 *   Each vessel's latest fix.
 * @param {{landMask?: object}} [options]
 */
export function findStacks(positions, { landMask = null } = {}) {
  const found = [];
  const centreOf = (members) => ({
    lat: members.reduce((sum, m) => sum + m.lat, 0) / members.length,
    lon: members.reduce((sum, m) => sum + m.lon, 0) / members.length,
  });
  const tight = (members) => {
    const centre = centreOf(members);
    return members.every((m) => fixDistanceKm(m, centre) <= 0.1);
  };
  const groups = [];
  for (const items of bucketComponents(positions, 0.0005)) {
    const members = [...new Map(items.map((m) => [m.mmsi, m])).values()];
    if (members.length < STACK_MIN_VESSELS) continue;
    if (tight(members)) {
      groups.push(members);
      continue;
    }
    // A busy anchorage chains into one wide group: look for a spot within it.
    const spots = new Map();
    for (const m of members) {
      const key = `${m.lat.toFixed(4)},${m.lon.toFixed(4)}`;
      if (!spots.has(key)) spots.set(key, []);
      spots.get(key).push(m);
    }
    for (const spot of spots.values())
      if (spot.length >= STACK_MIN_VESSELS) groups.push(spot);
  }
  for (const members of groups) {
    const { lat, lon } = centreOf(members);
    const identical = new Map();
    for (const m of members) {
      const key = `${m.lat.toFixed(5)},${m.lon.toFixed(5)}`;
      identical.set(key, (identical.get(key) || 0) + 1);
    }
    const mostIdentical = Math.max(...identical.values());
    const moving =
      members.filter((m) => Number.isFinite(m.sog) && m.sog >= STATIONARY_KN)
        .length / members.length;
    const deepLand =
      landMask &&
      landMask.distanceKm(lat, lon, { land: false, maxKm: DEEP_LAND_KM }) >=
        DEEP_LAND_KM;
    found.push({
      kind: 'stack',
      lat,
      lon,
      members: members.map((m) => m.mmsi).sort(),
      identical: mostIdentical,
      movingShare: moving,
      onLand: Boolean(deepLand),
      confidence:
        mostIdentical >= STACK_MIN_VESSELS || (deepLand && moving >= 0.5)
          ? 'high'
          : moving >= 0.5
            ? 'medium'
            : 'low',
    });
  }
  return found;
}

/**
 * Distinct vessels reporting positions on a circle (a known GNSS-spoofing
 * pattern: positions laid around a point): eight or more vessels whose
 * distances from their centre vary by under 10% around a radius of 300 m or
 * more, spread round at least 270°. High confidence with twelve or more
 * vessels within 5%.
 */
export function findRings(positions) {
  const found = [];
  for (const items of bucketComponents(positions, 0.1)) {
    const members = [...new Map(items.map((m) => [m.mmsi, m])).values()];
    if (members.length < RING_MIN_VESSELS) continue;
    const lat = members.reduce((sum, m) => sum + m.lat, 0) / members.length;
    const lon = members.reduce((sum, m) => sum + m.lon, 0) / members.length;
    const centre = { lat, lon };
    const radii = members.map((m) => fixDistanceKm(centre, m));
    const radiusKm = radii.reduce((a, b) => a + b, 0) / radii.length;
    if (radiusKm < 0.3) continue;
    const spread =
      Math.sqrt(
        radii.reduce((sum, r) => sum + (r - radiusKm) ** 2, 0) / radii.length,
      ) / radiusKm;
    if (spread > 0.1) continue;
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const angles = members
      .map((m) =>
        Math.atan2(
          (m.lat - lat) * KM_PER_DEG,
          (m.lon - lon) * KM_PER_DEG * cosLat,
        ),
      )
      .sort((a, b) => a - b);
    let widestGap = 2 * Math.PI - (angles[angles.length - 1] - angles[0]);
    for (let i = 1; i < angles.length; i += 1)
      widestGap = Math.max(widestGap, angles[i] - angles[i - 1]);
    if (widestGap > Math.PI / 2) continue;
    found.push({
      kind: 'ring',
      lat,
      lon,
      radiusKm,
      spread,
      members: members.map((m) => m.mmsi).sort(),
      confidence: members.length >= 12 && spread <= 0.05 ? 'high' : 'medium',
    });
  }
  return found;
}
