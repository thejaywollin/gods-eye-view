import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyLoiter,
  detectLoiter,
  distanceM,
  emergencySquawk,
  nearestAirport,
  wrapDegrees,
} from './detect.js';
import { HOLDING_AIRPORTS } from './airports.js';

const T0 = Date.parse('2026-12-04T12:00:00Z');
const RAD = Math.PI / 180;
const R = 6_371_008.8;

/**
 * Sample a path given in metres east/north of a centre every `stepS`
 * seconds for `durationS`, as tracker points.
 */
function sample(centre, path, { durationS, stepS = 30, altM = 3000 } = {}) {
  const points = [];
  for (let s = 0; s <= durationS; s += stepS) {
    const [x, y] = path(s);
    points.push({
      t: T0 + s * 1000,
      lat: centre.lat + y / (R * RAD),
      lon: centre.lon + x / (R * RAD * Math.cos(centre.lat * RAD)),
      altM,
    });
  }
  return points;
}

/** A circle of radius `r`, flown at `v` m/s, clockwise. */
const circle = (r, v) => (s) => {
  const a = (v / r) * s;
  return [r * Math.sin(a), r * Math.cos(a)];
};

/**
 * A racetrack (two straight legs of `leg` metres joined by half circles of
 * radius `r`), flown at `v` m/s, clockwise, its legs running north-south.
 */
const racetrack = (leg, r, v) => {
  const turn = Math.PI * r;
  const lap = 2 * leg + 2 * turn;
  return (s) => {
    let d = (v * s) % lap;
    if (d < leg) return [r, leg / 2 - d]; // southbound on the east side
    d -= leg;
    if (d < turn) {
      const a = d / r;
      return [r * Math.cos(a), -leg / 2 - r * Math.sin(a)];
    }
    d -= turn;
    if (d < leg) return [-r, -leg / 2 + d]; // northbound on the west side
    d -= leg;
    const a = d / r;
    return [-r * Math.cos(a), leg / 2 + r * Math.sin(a)];
  };
};

const straight = (v, bearingDeg) => (s) => [
  v * s * Math.sin(bearingDeg * RAD),
  v * s * Math.cos(bearingDeg * RAD),
];

// Over open ocean, far from any airport.
const MID_ATLANTIC = { lat: 45, lon: -30 };
// Over the Libyan desert.
const SAHARA = { lat: 25.5, lon: 18.5 };
// The Bovingdon (BNN) stack, about 30 km north-west of Heathrow.
const BOVINGDON = { lat: 51.726, lon: -0.55 };

test('a circling aircraft is an orbit, with its laps, centre and path', () => {
  const points = sample(MID_ATLANTIC, circle(8000, 120), {
    durationS: 25 * 60,
  });
  const loiter = detectLoiter(points);
  assert.ok(loiter, 'detected');
  assert.equal(loiter.shape, 'orbit');
  assert.equal(loiter.direction, 'right');
  assert.ok(loiter.laps > 3 && loiter.laps < 4, `laps ${loiter.laps}`);
  // One lap of a 8 km circle at 120 m/s takes about 7 minutes.
  assert.ok(Math.abs(loiter.lapMs / 60_000 - 6.98) < 0.5, `${loiter.lapMs}`);
  assert.ok(
    distanceM(
      loiter.centre.lat,
      loiter.centre.lon,
      MID_ATLANTIC.lat,
      MID_ATLANTIC.lon,
    ) < 1500,
  );
  assert.ok(loiter.radiusM > 7000 && loiter.radiusM < 9000);
  assert.equal(loiter.meanAltM, 3000);
  assert.equal(loiter.path.length, points.length);
  assert.equal(loiter.startMs, T0);
  const { kind, airport } = classifyLoiter(loiter, {
    airports: HOLDING_AIRPORTS,
  });
  assert.equal(kind, 'orbit');
  assert.equal(airport, null);
});

test('an anticlockwise orbit turns left', () => {
  const cw = circle(5000, 100);
  const points = sample(
    MID_ATLANTIC,
    (s) => {
      const [x, y] = cw(s);
      return [-x, y];
    },
    { durationS: 20 * 60 },
  );
  const loiter = detectLoiter(points);
  assert.equal(loiter?.direction, 'left');
  assert.ok(loiter.netTurnDeg < -450);
});

test('a long racetrack far from airports is a racetrack', () => {
  // A tanker track: 40 km legs, 6 km turns, 200 m/s.
  const points = sample(SAHARA, racetrack(40_000, 6000, 200), {
    durationS: 30 * 60,
    stepS: 15,
    altM: 8000,
  });
  const loiter = detectLoiter(points);
  assert.ok(loiter, 'detected');
  assert.equal(loiter.shape, 'racetrack');
  assert.ok(loiter.aspect > 2, `aspect ${loiter.aspect}`);
  assert.ok(
    loiter.lengthM > 45_000 && loiter.lengthM < 56_000,
    `${loiter.lengthM}`,
  );
  // Legs run north-south.
  assert.ok(loiter.axisDeg < 10 || loiter.axisDeg > 170, `${loiter.axisDeg}`);
  assert.equal(
    classifyLoiter(loiter, { airports: HOLDING_AIRPORTS }).kind,
    'racetrack',
  );
});

test('a straight line, a gentle curve and a zig-zag survey are not loiters', () => {
  assert.equal(
    detectLoiter(
      sample(MID_ATLANTIC, straight(230, 75), { durationS: 30 * 60 }),
    ),
    null,
  );
  // A long left curve through 180 degrees.
  assert.equal(
    detectLoiter(
      sample(MID_ATLANTIC, circle(60_000, 230), { durationS: 13 * 60 }),
    ),
    null,
  );
  // A survey grid: back and forth, turning left then right.
  const legM = 12_000;
  const v = 70;
  const lawnmower = (s) => {
    const d = v * s;
    const lane = Math.floor(d / legM);
    const along = d % legM;
    return [lane * 1500, lane % 2 ? legM - along : along];
  };
  assert.equal(
    detectLoiter(sample(MID_ATLANTIC, lawnmower, { durationS: 30 * 60 })),
    null,
  );
});

test('too few reports, or a gap in them, finds nothing', () => {
  const points = sample(MID_ATLANTIC, circle(3000, 100), {
    durationS: 10 * 60,
  });
  assert.equal(detectLoiter(points.slice(0, 4)), null);
  assert.equal(detectLoiter([]), null);
  assert.equal(detectLoiter(null), null);
  // A ten minute gap before the last two reports: only those count.
  const gapped = points.map((p, i) =>
    i >= points.length - 2 ? { ...p, t: p.t + 10 * 60_000 } : p,
  );
  assert.equal(detectLoiter(gapped), null);
});

test('an orbit flown far wider than the bounded area is not a loiter', () => {
  const points = sample(MID_ATLANTIC, circle(90_000, 250), {
    durationS: 30 * 60,
  });
  assert.equal(detectLoiter(points, { windowMs: 60 * 60_000 }), null);
});

test('the orbit starts where the aircraft arrived, not where it came from', () => {
  // Twenty minutes inbound from the west, then fifteen minutes circling.
  const inboundS = 20 * 60;
  const orbit = circle(6000, 120);
  const path = (s) => {
    if (s < inboundS) return [-6000 * 0 - 120 * (inboundS - s), 6000];
    const [x, y] = orbit(s - inboundS);
    return [x, y];
  };
  const points = sample(MID_ATLANTIC, path, { durationS: inboundS + 15 * 60 });
  const loiter = detectLoiter(points, { windowMs: 40 * 60_000 });
  assert.ok(loiter, 'detected');
  assert.equal(loiter.shape, 'orbit');
  // Within a report or two of joining the circle.
  assert.ok(
    Math.abs(loiter.startMs - (T0 + inboundS * 1000)) <= 90_000,
    `${(loiter.startMs - T0) / 1000}s`,
  );
  assert.ok(loiter.radiusM < 8000, `${loiter.radiusM}`);
});

test('a hold near Heathrow is a holding pattern, not a suspicious loiter', () => {
  // A standard hold: one-minute legs at 110 m/s, rate-one turns (3°/s).
  const v = 110;
  const r = v / (3 * RAD);
  const points = sample(BOVINGDON, racetrack(v * 60, r, v), {
    durationS: 20 * 60,
    altM: 2400,
  });
  const loiter = detectLoiter(points);
  assert.ok(loiter, 'detected');
  assert.ok(loiter.lapMs > 3.5 * 60_000 && loiter.lapMs < 4.5 * 60_000);
  const { kind, airport } = classifyLoiter(loiter, {
    airports: HOLDING_AIRPORTS,
  });
  assert.equal(kind, 'holding');
  assert.equal(airport.code, 'EGLL');
  assert.ok(airport.distanceM > 25_000 && airport.distanceM < 35_000);
});

test('the same hold over the desert is a racetrack', () => {
  const v = 110;
  const r = v / (3 * RAD);
  const points = sample(SAHARA, racetrack(v * 60, r, v), {
    durationS: 20 * 60,
    altM: 2400,
  });
  const loiter = detectLoiter(points);
  assert.equal(
    classifyLoiter(loiter, { airports: HOLDING_AIRPORTS }).kind,
    'racetrack',
  );
});

test("a hold near the flight's own destination airport is holding", () => {
  const v = 110;
  const r = v / (3 * RAD);
  const points = sample(SAHARA, racetrack(v * 60, r, v), {
    durationS: 20 * 60,
    altM: 2400,
  });
  const loiter = detectLoiter(points);
  const destination = { code: 'HLKF', name: 'Kufra', lat: 25.3, lon: 18.7 };
  const { kind, airport } = classifyLoiter(loiter, {
    airports: [destination, ...HOLDING_AIRPORTS],
  });
  assert.equal(kind, 'holding');
  assert.equal(airport.code, 'HLKF');
});

test('low circles, or wide slow orbits, near an airport are not holds', () => {
  // A police helicopter circling low just outside Heathrow.
  const low = sample(BOVINGDON, circle(1500, 45), {
    durationS: 15 * 60,
    altM: 300,
  });
  const lowLoiter = detectLoiter(low);
  assert.ok(lowLoiter);
  assert.equal(
    classifyLoiter(lowLoiter, { airports: HOLDING_AIRPORTS }).kind,
    'orbit',
  );
  // A survey aircraft's wide circle: one lap every 15 minutes.
  const wide = sample(BOVINGDON, circle(10_000, 70), {
    durationS: 30 * 60,
    altM: 3000,
  });
  const wideLoiter = detectLoiter(wide, { windowMs: 40 * 60_000 });
  assert.ok(wideLoiter);
  assert.ok(wideLoiter.lapMs > 12 * 60_000);
  assert.equal(
    classifyLoiter(wideLoiter, { airports: HOLDING_AIRPORTS }).kind,
    'orbit',
  );
});

test('an orbit across the antimeridian is found and centred on it', () => {
  const points = sample({ lat: -20, lon: 179.98 }, circle(8000, 120), {
    durationS: 25 * 60,
  });
  assert.ok(points.some((p) => p.lon > 180));
  const wrapped = points.map((p) => ({ ...p, lon: wrapDegrees(p.lon) }));
  const loiter = detectLoiter(wrapped);
  assert.equal(loiter?.shape, 'orbit');
  assert.ok(Math.abs(Math.abs(loiter.centre.lon) - 180) < 0.2);
});

test('emergency squawks name their code; priority statuses do not', () => {
  assert.deepEqual(
    emergencySquawk({
      squawk: '7700',
      emergency: true,
      emergencyKind: 'general',
    }),
    {
      code: '7700',
      squawk: '7700',
      source: 'squawk',
    },
  );
  assert.equal(emergencySquawk({ squawk: '7500' }).code, '7500');
  assert.equal(emergencySquawk({ squawk: '7600' }).code, '7600');
  // ADS-B emergency status without the squawk.
  assert.deepEqual(
    emergencySquawk({
      squawk: '2000',
      emergency: true,
      emergencyKind: 'nordo',
    }),
    {
      code: '7600',
      squawk: '2000',
      source: 'ads-b',
    },
  );
  assert.equal(
    emergencySquawk({ emergency: true, emergencyKind: 'unlawful' }).code,
    '7500',
  );
  assert.equal(
    emergencySquawk({ emergency: true, emergencyKind: 'downed' }).code,
    '7700',
  );
  assert.equal(
    emergencySquawk({ emergency: false, emergencyKind: 'minfuel' }),
    null,
  );
  assert.equal(
    emergencySquawk({ emergency: false, emergencyKind: 'lifeguard' }),
    null,
  );
  assert.equal(emergencySquawk({ squawk: '1200' }), null);
  assert.equal(emergencySquawk(null), null);
});

test('the nearest airport is found within a distance', () => {
  assert.equal(
    nearestAirport(51.47, -0.45, HOLDING_AIRPORTS, 5000).airport.code,
    'EGLL',
  );
  assert.equal(nearestAirport(0, -140, HOLDING_AIRPORTS, 100_000), null);
  assert.equal(nearestAirport(0, 0, [{ code: 'X', lat: null, lon: 0 }]), null);
  assert.equal(
    HOLDING_AIRPORTS.every(({ code }) => /^[A-Z]{4}$/.test(code)),
    true,
  );
  assert.equal(
    new Set(HOLDING_AIRPORTS.map(({ code }) => code)).size,
    HOLDING_AIRPORTS.length,
  );
});
