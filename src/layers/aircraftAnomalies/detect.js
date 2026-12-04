// Pure detectors for the Aircraft Anomalies layer: emergency squawks, and
// loiter patterns (orbits and racetracks) told apart from airport holding.
// A portable module: no i18n, no renderer, no clock.

const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;
const MINUTE_MS = 60_000;

/** The emergency squawk each transponder emergency kind is shown as. */
const EMERGENCY_SQUAWKS = Object.freeze({
  unlawful: '7500',
  nordo: '7600',
  general: '7700',
  downed: '7700',
});
const SQUAWK_CODES = new Set(['7500', '7600', '7700']);

/** Tuning for loiter detection, all overridable per call. */
export const LOITER_DEFAULTS = Object.freeze({
  /** Only this much of the newest history is searched, ms. */
  windowMs: 30 * MINUTE_MS,
  /** Net heading change that makes a loiter: one and a quarter turns. */
  minTurnDeg: 450,
  /** The loiter must stay within this distance of its centre, metres. */
  maxRadiusM: 75_000,
  /** Fewest reports to judge a track by. */
  minPoints: 6,
  /** Reports closer than this are one place: their bearing is noise. */
  minSegmentM: 150,
  /** A gap longer than this between reports breaks the track. */
  maxGapMs: 5 * MINUTE_MS,
  /** Principal-axis ratio at and above which a loiter is a racetrack. */
  racetrackAspect: 1.6,
});

/** Tuning for telling a holding pattern from any other loiter. */
export const HOLDING_DEFAULTS = Object.freeze({
  /** Holds sit within this distance of the airport they feed, metres. */
  maxAirportDistanceM: 60_000,
  /** Holds are flown above this height, metres (about 2,000 ft). */
  minAltitudeM: 600,
  /** A hold's long axis stays under this, metres. */
  maxLengthM: 40_000,
  /** One lap of a hold takes this long, ms (published holds: 4 to 6 min). */
  minLapMs: 2.5 * MINUTE_MS,
  maxLapMs: 12 * MINUTE_MS,
});

/**
 * The emergency squawk an aircraft record is broadcasting, from the flights
 * and military layers' analyst records (`squawk`, `emergency`,
 * `emergencyKind`). Priority statuses (minimum fuel, lifeguard) are not
 * emergencies and give null.
 * @param {{squawk?: string|null, emergency?: boolean,
 *   emergencyKind?: string|null}} record
 * @returns {{code: '7500'|'7600'|'7700', squawk: string|null,
 *   source: 'squawk'|'ads-b'}|null} `code` is the emergency it stands for;
 *   `squawk` the Mode A code actually broadcast, when there is one.
 */
export function emergencySquawk(record) {
  const squawk = String(record?.squawk ?? '').trim();
  if (SQUAWK_CODES.has(squawk))
    return { code: squawk, squawk, source: 'squawk' };
  if (record?.emergency !== true) return null;
  const code = EMERGENCY_SQUAWKS[String(record?.emergencyKind ?? '')];
  if (!code) return null;
  return {
    code,
    squawk: /^[0-7]{4}$/.test(squawk) ? squawk : null,
    source: 'ads-b',
  };
}

/** Wrap an angle to (-180, 180]. */
export function wrapDegrees(angle) {
  let a = angle % 360;
  if (a <= -180) a += 360;
  else if (a > 180) a -= 360;
  return a;
}

/** Great-circle distance between two positions, metres. */
export function distanceM(aLat, aLon, bLat, bLon) {
  const dLat = (bLat - aLat) * RAD;
  const dLon = wrapDegrees(bLon - aLon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * A flat east/north frame around a reference position, good to well under a
 * percent over the few tens of kilometres a loiter spans.
 */
function localFrame(lat0, lon0) {
  const kx = Math.cos(lat0 * RAD) * EARTH_RADIUS_M * RAD;
  const ky = EARTH_RADIUS_M * RAD;
  return {
    toXY: (lat, lon) => [wrapDegrees(lon - lon0) * kx, (lat - lat0) * ky],
    toLatLon: (x, y) => [lat0 + y / ky, wrapDegrees(lon0 + x / kx)],
  };
}

/** The newest run of a track without a gap longer than `maxGapMs`. */
function lastContinuousRun(points, maxGapMs) {
  let start = points.length - 1;
  while (start > 0 && points[start].t - points[start - 1].t <= maxGapMs)
    start -= 1;
  return points.slice(start);
}

/** Mean position of some points, through their unit vectors (antimeridian-safe). */
function meanPosition(points) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const { lat, lon } of points) {
    const cl = Math.cos(lat * RAD);
    x += cl * Math.cos(lon * RAD);
    y += cl * Math.sin(lon * RAD);
    z += Math.sin(lat * RAD);
  }
  return {
    lat: Math.atan2(z, Math.hypot(x, y)) / RAD,
    lon: Math.atan2(y, x) / RAD,
  };
}

/**
 * Bearings of the moves between reports, each with the time it ends: reports
 * closer together than `minSegmentM` are merged into one place first.
 */
function moves(points, frame, minSegmentM) {
  const result = [];
  let anchor = points[0];
  let [ax, ay] = frame.toXY(anchor.lat, anchor.lon);
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = frame.toXY(points[i].lat, points[i].lon);
    const dx = x - ax;
    const dy = y - ay;
    if (Math.hypot(dx, dy) < minSegmentM) continue;
    result.push({
      bearing: Math.atan2(dx, dy) / RAD,
      from: anchor,
      to: points[i],
    });
    anchor = points[i];
    ax = x;
    ay = y;
  }
  return result;
}

/** Spread of points along their principal axes, metres. */
function principalExtent(points, frame, centre) {
  const [cx, cy] = frame.toXY(centre.lat, centre.lon);
  const xy = points.map(({ lat, lon }) => {
    const [x, y] = frame.toXY(lat, lon);
    return [x - cx, y - cy];
  });
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of xy) {
    sxx += x * x;
    syy += y * y;
    sxy += x * y;
  }
  const n = xy.length;
  sxx /= n;
  syy /= n;
  sxy /= n;
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  let minA = Infinity;
  let maxA = -Infinity;
  let minB = Infinity;
  let maxB = -Infinity;
  let radius = 0;
  for (const [x, y] of xy) {
    const a = x * ux + y * uy;
    const b = -x * uy + y * ux;
    minA = Math.min(minA, a);
    maxA = Math.max(maxA, a);
    minB = Math.min(minB, b);
    maxB = Math.max(maxB, b);
    radius = Math.max(radius, Math.hypot(x, y));
  }
  const tr = sxx + syy;
  const det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const major = tr / 2 + disc;
  const minor = Math.max(tr / 2 - disc, 1e-9);
  return {
    lengthM: maxA - minA,
    widthM: maxB - minB,
    radiusM: radius,
    aspect: Math.sqrt(major / minor),
    // Compass bearing of the long axis, 0..180.
    axisDeg: (((90 - angle / RAD) % 180) + 180) % 180,
  };
}

/**
 * Find a loiter at the end of an aircraft's track: a run of reports whose
 * heading turns the same way by at least `minTurnDeg` in all while staying
 * inside `maxRadiusM` of their centre. Circles and racetracks turn steadily
 * one way; a straight line, a curving route or a zig-zag survey grid does
 * not add up.
 *
 * @param {Array<{t: number, lat: number, lon: number, altM?: number|null}>}
 *   points Reports, oldest first (`t` epoch ms).
 * @param {Partial<typeof LOITER_DEFAULTS>} [options]
 * @returns {null|{shape: 'orbit'|'racetrack', startMs: number,
 *   endMs: number, netTurnDeg: number, laps: number, lapMs: number,
 *   direction: 'left'|'right', centre: {lat: number, lon: number},
 *   radiusM: number, lengthM: number, widthM: number, aspect: number,
 *   axisDeg: number, meanAltM: number|null,
 *   path: Array<{t: number, lat: number, lon: number, altM: number|null}>}}
 */
export function detectLoiter(points, options = {}) {
  const o = { ...LOITER_DEFAULTS, ...options };
  if (!Array.isArray(points) || points.length < o.minPoints) return null;
  const valid = points.filter(
    (p) =>
      Number.isFinite(p?.t) &&
      Number.isFinite(p?.lat) &&
      Number.isFinite(p?.lon) &&
      Math.abs(p.lat) <= 90,
  );
  if (valid.length < o.minPoints) return null;
  const endMs = valid[valid.length - 1].t;
  const recent = lastContinuousRun(
    valid.filter((p) => p.t >= endMs - o.windowMs),
    o.maxGapMs,
  );
  if (recent.length < o.minPoints) return null;

  const last = recent[recent.length - 1];
  const frame = localFrame(last.lat, last.lon);
  const legs = moves(recent, frame, o.minSegmentM);
  if (legs.length < 3) return null;

  // Walk back from the newest move until the turning adds up, the shortest
  // trailing run that loiters.
  let net = 0;
  let first = -1;
  for (let i = legs.length - 1; i > 0; i -= 1) {
    net += wrapDegrees(legs[i].bearing - legs[i - 1].bearing);
    if (Math.abs(net) >= o.minTurnDeg) {
      first = i - 1;
      break;
    }
  }
  if (first < 0) return null;
  const sign = Math.sign(net);
  let core = recent.slice(recent.indexOf(legs[first].from));
  let centre = meanPosition(core);
  let extent = principalExtent(core, frame, centre);
  if (extent.radiusM > o.maxRadiusM) return null;

  // Reach back over earlier laps of the same loiter: moves that keep turning
  // the same way (or fly straight, as racetrack legs do) inside the area.
  const reach = Math.max(extent.radiusM * 1.25, 2_000);
  let start = first;
  while (start > 0) {
    const turn = wrapDegrees(legs[start].bearing - legs[start - 1].bearing);
    const from = legs[start - 1].from;
    if (Math.sign(turn) === -sign && Math.abs(turn) > 30) break;
    if (distanceM(centre.lat, centre.lon, from.lat, from.lon) > reach) break;
    net += turn;
    start -= 1;
  }
  if (start < first) {
    core = recent.slice(recent.indexOf(legs[start].from));
    centre = meanPosition(core);
    extent = principalExtent(core, frame, centre);
    if (extent.radiusM > o.maxRadiusM) return null;
  }

  const startMs = core[0].t;
  const laps = Math.abs(net) / 360;
  const altitudes = core
    .map((p) => p.altM)
    .filter((value) => Number.isFinite(value));
  return {
    shape: extent.aspect >= o.racetrackAspect ? 'racetrack' : 'orbit',
    startMs,
    endMs,
    netTurnDeg: net,
    laps,
    lapMs: (endMs - startMs) / laps,
    direction: net > 0 ? 'right' : 'left',
    centre,
    radiusM: extent.radiusM,
    lengthM: extent.lengthM,
    widthM: extent.widthM,
    aspect: extent.aspect,
    axisDeg: extent.axisDeg,
    meanAltM: altitudes.length
      ? altitudes.reduce((sum, value) => sum + value, 0) / altitudes.length
      : null,
    path: core.map(({ t, lat, lon, altM }) => ({
      t,
      lat,
      lon,
      altM: Number.isFinite(altM) ? altM : null,
    })),
  };
}

/**
 * The airport nearest a position, among `airports`, within `maxM`.
 * @param {number} lat
 * @param {number} lon
 * @param {Iterable<{code: string, lat: number, lon: number}>} airports
 * @param {number} [maxM=Infinity]
 * @returns {{airport: object, distanceM: number}|null}
 */
export function nearestAirport(lat, lon, airports, maxM = Infinity) {
  let best = null;
  for (const airport of airports ?? []) {
    if (!Number.isFinite(airport?.lat) || !Number.isFinite(airport?.lon))
      continue;
    // A cheap latitude cut before the trigonometry.
    if (Math.abs(airport.lat - lat) * 111_000 > maxM) continue;
    const d = distanceM(lat, lon, airport.lat, airport.lon);
    if (d <= maxM && (!best || d < best.distanceM))
      best = { airport, distanceM: d };
  }
  return best;
}

/**
 * What a loiter most likely is. A compact pattern flown at height near an
 * airport, one lap every few minutes, is a holding pattern: routine traffic
 * waiting to land, not a suspicious loiter. Anything else keeps its shape:
 * `orbit` (circling) or `racetrack`.
 * @param {NonNullable<ReturnType<typeof detectLoiter>>} loiter
 * @param {{airports?: Iterable<{code: string, lat: number, lon: number}>}
 *   & Partial<typeof HOLDING_DEFAULTS>} [options]
 * @returns {{kind: 'holding'|'orbit'|'racetrack',
 *   airport: {code: string, name?: string, distanceM: number}|null}}
 */
export function classifyLoiter(loiter, { airports = [], ...options } = {}) {
  const o = { ...HOLDING_DEFAULTS, ...options };
  const near = nearestAirport(
    loiter.centre.lat,
    loiter.centre.lon,
    airports,
    o.maxAirportDistanceM,
  );
  const airport = near
    ? {
        code: near.airport.code,
        ...(near.airport.name ? { name: near.airport.name } : {}),
        distanceM: near.distanceM,
      }
    : null;
  const holding =
    airport !== null &&
    (loiter.meanAltM === null || loiter.meanAltM >= o.minAltitudeM) &&
    loiter.lengthM <= o.maxLengthM &&
    loiter.lapMs >= o.minLapMs &&
    loiter.lapMs <= o.maxLapMs;
  return { kind: holding ? 'holding' : loiter.shape, airport };
}
