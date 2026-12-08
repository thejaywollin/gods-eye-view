// What a ship has been doing lately, inferred from the reports the dev
// server has heard from it (server/providers/vessels/ais-store.js keeps a
// five-minute history and a finer recent track). A portable, pure module.
//
// Inferences, not facts: the history starts when the server started hearing
// the ship, so a duration that reaches back to its first sample is "at
// least" that long.

import { greatCircleKm } from '../geoDistance.js';

/** Within this of where it is now, a ship has not moved (anchor swing). */
export const STILL_RADIUS_KM = 0.5;
/** Below this, a reported speed is no way on. */
export const STILL_KN = 1;
/** Still for less than this is not worth a line. */
const STILL_MIN_SEC = 20 * 60;
/** The window the moving patterns are read over. */
const PATTERN_WINDOW_SEC = 2 * 3600;

const DEG = Math.PI / 180;

/** Merge history and track samples into one time-ordered list, one per second. */
export function mergeSamples(...lists) {
  const byTime = new Map();
  for (const list of lists)
    for (const sample of list || []) {
      if (!Number.isFinite(sample?.t)) continue;
      if (!Number.isFinite(sample.lat) || !Number.isFinite(sample.lon))
        continue;
      const known = byTime.get(sample.t);
      // A sample with a speed beats one without.
      if (
        !known ||
        (!Number.isFinite(known.sog) && Number.isFinite(sample.sog))
      )
        byTime.set(sample.t, {
          t: sample.t,
          lat: sample.lat,
          lon: sample.lon,
          sog: Number.isFinite(sample.sog) ? sample.sog : null,
        });
    }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Initial bearing from a to b, degrees. */
function bearing(a, b) {
  const y = Math.sin((b.lon - a.lon) * DEG) * Math.cos(b.lat * DEG);
  const x =
    Math.cos(a.lat * DEG) * Math.sin(b.lat * DEG) -
    Math.sin(a.lat * DEG) *
      Math.cos(b.lat * DEG) *
      Math.cos((b.lon - a.lon) * DEG);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

/** The smaller angle between two bearings, 0 to 180. */
export function angleBetween(a, b) {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/**
 * How long a ship has been within STILL_RADIUS_KM of its newest sample with
 * no way on: `{sinceT, sec, atLeast}`, or null when it is moving. `atLeast`
 * is true when that reaches back to the first sample heard.
 */
export function stillSpell(samples) {
  if (!samples.length) return null;
  const last = samples[samples.length - 1];
  if (Number.isFinite(last.sog) && last.sog >= STILL_KN) return null;
  let first = samples.length - 1;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const sample = samples[i];
    if (greatCircleKm(sample, last) > STILL_RADIUS_KM) break;
    if (Number.isFinite(sample.sog) && sample.sog >= STILL_KN) break;
    first = i;
  }
  const sec = last.t - samples[first].t;
  return { sinceT: samples[first].t, sec, atLeast: first === 0 };
}

/**
 * The moving pattern over the last PATTERN_WINDOW_SEC: path length, the
 * distance made good, how far it strayed from where it started, the mean
 * reported speed and the total turning between legs.
 */
export function movementStats(samples, nowT) {
  const recent = samples.filter((s) => s.t >= nowT - PATTERN_WINDOW_SEC);
  if (recent.length < 2) return null;
  let pathKm = 0;
  let turnDeg = 0;
  let previousBearing = null;
  let maxFromStartKm = 0;
  const speeds = [];
  for (let i = 1; i < recent.length; i += 1) {
    const legKm = greatCircleKm(recent[i - 1], recent[i]);
    pathKm += legKm;
    maxFromStartKm = Math.max(
      maxFromStartKm,
      greatCircleKm(recent[0], recent[i]),
    );
    // Legs shorter than GPS jitter have no meaningful bearing.
    if (legKm >= 0.05) {
      const legBearing = bearing(recent[i - 1], recent[i]);
      if (previousBearing !== null)
        turnDeg += angleBetween(legBearing, previousBearing);
      previousBearing = legBearing;
    }
  }
  for (const s of recent) if (Number.isFinite(s.sog)) speeds.push(s.sog);
  const netKm = greatCircleKm(recent[0], recent[recent.length - 1]);
  return {
    spanSec: recent[recent.length - 1].t - recent[0].t,
    samples: recent.length,
    pathKm,
    netKm,
    maxFromStartKm,
    turnDeg,
    meanKn: speeds.length
      ? speeds.reduce((sum, v) => sum + v, 0) / speeds.length
      : pathKm /
        Math.max(1, (recent[recent.length - 1].t - recent[0].t) / 3600) /
        1.852,
  };
}

/**
 * What a ship has been doing lately.
 *
 * Kinds: `moored`, `anchored`, `aground` (still, and its status says so);
 * `stationary` (still, no such status); `drifting` (slow, its course over
 * ground well off its heading, or not under command and making way);
 * `fishing` (it says it is engaged in fishing) or `fishing-pattern` (slow and
 * turning a lot over the window, as a trawler or longliner works);
 * `loitering` (an hour or more going round within a small area); `under-way`
 * otherwise. Null with too little to go on.
 *
 * @param {object} input
 * @param {Array<{t:number,lat:number,lon:number,sog:?number}>} input.samples Time-ordered.
 * @param {?number} [input.navStatus] AIS navigational status.
 * @param {?number} [input.speed] Current speed over ground, knots.
 * @param {?number} [input.course] Course over ground, degrees.
 * @param {?number} [input.heading] True heading, degrees.
 * @returns {null|{kind: string, sec?: number, atLeast?: boolean, declared: boolean, meanKn?: number}}
 */
export function classifyActivity({
  samples = [],
  navStatus = null,
  speed = null,
  course = null,
  heading = null,
}) {
  if (!samples.length) return null;
  const nowT = samples[samples.length - 1].t;
  const still = stillSpell(samples);
  if (still && (still.sec >= STILL_MIN_SEC || [1, 5, 6].includes(navStatus))) {
    const kind =
      navStatus === 5
        ? 'moored'
        : navStatus === 1
          ? 'anchored'
          : navStatus === 6
            ? 'aground'
            : 'stationary';
    return {
      kind,
      sec: still.sec,
      atLeast: still.atLeast,
      declared: kind !== 'stationary',
    };
  }
  const slow = Number.isFinite(speed) && speed >= 0.3 && speed < 3;
  const crabbing =
    Number.isFinite(course) &&
    Number.isFinite(heading) &&
    angleBetween(course, heading) >= 60;
  if (slow && (crabbing || navStatus === 2) && ![1, 5].includes(navStatus))
    return { kind: 'drifting', declared: navStatus === 2 };
  if (navStatus === 7) return { kind: 'fishing', declared: true };
  const stats = movementStats(samples, nowT);
  if (stats && stats.spanSec >= 45 * 60 && stats.samples >= 6) {
    const meanderRatio = stats.pathKm > 0 ? stats.netKm / stats.pathKm : 1;
    if (
      stats.meanKn >= 1.5 &&
      stats.meanKn <= 6 &&
      stats.turnDeg >= 540 &&
      meanderRatio < 0.5
    )
      return {
        kind: 'fishing-pattern',
        sec: stats.spanSec,
        declared: false,
        meanKn: stats.meanKn,
      };
    if (
      stats.spanSec >= 3600 &&
      stats.pathKm >= 2 &&
      stats.maxFromStartKm <= 5 &&
      meanderRatio < 0.25 &&
      stats.meanKn < 5
    )
      return {
        kind: 'loitering',
        sec: stats.spanSec,
        declared: false,
        meanKn: stats.meanKn,
      };
  }
  if (Number.isFinite(speed) && speed >= STILL_KN)
    return {
      kind: 'under-way',
      declared: false,
      ...(stats ? { meanKn: stats.meanKn, sec: stats.spanSec } : {}),
    };
  return null;
}

/**
 * The speed series for the card's sparkline: up to `max` `[t, knots]`
 * points over the last `windowSec`, evenly thinned, newest kept. Samples
 * without a reported speed are left out.
 */
export function speedSeries(samples, { windowSec = 4 * 3600, max = 48 } = {}) {
  if (!samples.length) return [];
  const nowT = samples[samples.length - 1].t;
  const points = samples
    .filter((s) => s.t >= nowT - windowSec && Number.isFinite(s.sog))
    .map((s) => [s.t, Math.round(s.sog * 10) / 10]);
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const thinned = [];
  for (let i = 0; i < max; i += 1) thinned.push(points[Math.round(i * step)]);
  return thinned;
}
