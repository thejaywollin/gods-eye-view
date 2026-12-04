// Vessel anomaly rules over synthetic tracks: what each finds, how sure it
// is, and the innocent tracks each must leave alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeTrack,
  darkGapConfidence,
  findDarkGaps,
  findIdentityProblem,
  findLandings,
  findRings,
  findSharedMmsi,
  findStacks,
  findTeleports,
  maxPlausibleSpeedKn,
  wasReportingRegularly,
} from './detect.js';
import { createCoverageGrid } from './coverage.js';
import { createLandMask, rasterizeLand } from './landMask.js';
import { isAllocatedMid, mmsiIdentityProblem } from './mid.js';

const T0 = 1_780_000_000;
const KM_PER_DEG_LAT = 111.195;

/**
 * A ship steaming north along a meridian at `knots`, one fix every
 * `stepSec`, starting at (lat, lon).
 */
function steaming({
  lat = 10,
  lon = -40,
  knots = 12,
  stepSec = 60,
  count = 20,
  t = T0,
  sog = knots,
  navStatus = 0,
} = {}) {
  const degPerSec = (knots * 1.852) / 3600 / KM_PER_DEG_LAT;
  return Array.from({ length: count }, (_, i) => ({
    t: t + i * stepSec,
    lat: lat + degPerSec * stepSec * i,
    lon,
    sog,
    navStatus,
  }));
}

/** One square island, 2°×2°, centred on 0°N 20°E. */
const island = createLandMask(
  rasterizeLand([
    [
      [
        [19, -1],
        [21, -1],
        [21, 1],
        [19, 1],
        [19, -1],
      ],
    ],
  ]),
);

test('a ship steaming steadily is not a teleport, a landing or a gap', () => {
  const track = steaming();
  assert.deepEqual(
    analyzeTrack(
      track,
      { type: '70' },
      { now: track.at(-1).t + 60, landMask: island },
    ),
    [],
  );
});

test('a jump no cargo ship could make is a teleport, sure when far and fast', () => {
  const track = steaming({ count: 5 });
  // 120 km east a minute later.
  track.push({ ...track.at(-1), t: track.at(-1).t + 60, lon: -38.9 });
  const [jump] = findTeleports(track, { type: '70' });
  assert.equal(jump.kind, 'teleport');
  assert.equal(jump.limitKn, 35);
  assert.ok(jump.distanceKm > 100);
  assert.equal(jump.confidence, 'high');
  assert.equal(jump.spike, false);
});

test('a single stray fix that the track returns from is a spike', () => {
  const track = steaming({ count: 6 });
  track[3] = { ...track[3], lon: track[3].lon + 0.5 };
  const jumps = findTeleports(track, { type: '70' });
  assert.equal(jumps.length, 2);
  assert.equal(jumps[0].spike, true);
});

test('GNSS noise and fast craft at their own speed are not teleports', () => {
  // Two kilometres of scatter is under the minimum jump.
  const noisy = steaming({ count: 4 });
  noisy[2] = { ...noisy[2], lon: noisy[2].lon + 0.018 };
  assert.deepEqual(findTeleports(noisy, { type: '70' }), []);
  // A high-speed craft at 55 knots is fine; the same track as a tanker is not.
  const fast = steaming({ knots: 55, stepSec: 600, count: 4 });
  assert.deepEqual(findTeleports(fast, { type: '40' }), []);
  assert.equal(findTeleports(fast, { type: '80' }).length, 3);
  assert.equal(maxPlausibleSpeedKn('HIGH-SPEED CRAFT'), 70);
});

test('a medium-confidence teleport is plausible-ish: under three times the limit', () => {
  const track = [
    { t: T0, lat: 10, lon: -40, sog: 12 },
    // 80 km in an hour: 43 kn for a 35 kn cargo ship.
    { t: T0 + 3600, lat: 10 + 80 / KM_PER_DEG_LAT, lon: -40, sog: 12 },
  ];
  const [jump] = findTeleports(track, { type: '70' });
  assert.equal(jump.confidence, 'medium');
});

test('null-island fixes are dropped before the rules run', () => {
  const track = steaming({ count: 5 });
  track.splice(2, 0, { ...track[2], lat: 0, lon: 0 });
  assert.deepEqual(
    analyzeTrack(track, { type: '70' }, { now: track.at(-1).t }),
    [],
  );
});

test('one MMSI alternating between two distant places is shared', () => {
  const a = { lat: 51.9, lon: 4.1 };
  const b = { lat: 53.5, lon: 8.5 };
  const track = [a, b, a, b, a, b].map((p, i) => ({
    ...p,
    t: T0 + i * 300,
    sog: 0.2,
  }));
  const shared = findSharedMmsi(track, { type: '70' });
  assert.equal(shared.kind, 'shared-mmsi');
  assert.equal(shared.switches, 5);
  assert.equal(shared.confidence, 'high');
  // A B A B: two fixes at each, three switches.
  assert.equal(
    findSharedMmsi(track.slice(0, 4), { type: '70' }).confidence,
    'medium',
  );
  // The jumps between them are the shared MMSI, not teleports.
  const found = analyzeTrack(track, { type: '70' }, { now: T0 + 1800 });
  assert.deepEqual(
    found.map((f) => f.kind),
    ['shared-mmsi'],
  );
});

test('a voyage, and one stray fix, are not a shared MMSI', () => {
  assert.equal(findSharedMmsi(steaming(), { type: '70' }), null);
  const track = steaming({ count: 6 });
  track[3] = { ...track[3], lon: track[3].lon + 1 };
  assert.equal(findSharedMmsi(track, { type: '70' }), null);
});

test('a step from the sea to deep inland is a landing', () => {
  const track = [
    { t: T0, lat: 0, lon: 18, sog: 10 },
    { t: T0 + 60, lat: 0, lon: 20, sog: 10 },
  ];
  const [landing] = findLandings(track, island);
  assert.equal(landing.kind, 'on-land');
  assert.equal(landing.confidence, 'high');
  // 20 km inside the coast: deep, but not far inland.
  const shallow = [
    { t: T0, lat: 0, lon: 18, sog: 10 },
    { t: T0 + 60, lat: 0, lon: 19.2, sog: 10 },
  ];
  assert.equal(findLandings(shallow, island)[0].confidence, 'medium');
});

test('a barge that stays on what the outline calls land, or nears the coast, is not flagged', () => {
  const barge = steaming({ lat: -0.5, lon: 20, knots: 6, count: 10 });
  assert.deepEqual(findLandings(barge, island), []);
  const coasting = [
    { t: T0, lat: 0, lon: 18.9, sog: 10 },
    { t: T0 + 600, lat: 0, lon: 19.03, sog: 10 },
  ];
  assert.deepEqual(findLandings(coasting, island), []);
});

test('a regular reporter falling silent near shore, with others heard, is a sure dark gap', () => {
  const before = steaming({ lat: 0, lon: 18.5, count: 10 });
  const last = before.at(-1);
  const coverage = createCoverageGrid();
  for (let t = last.t; t < last.t + 8 * 3600; t += 60)
    coverage.record(last.lat + 0.2, last.lon, t);
  const after = {
    t: last.t + 8 * 3600,
    lat: 1.5,
    lon: 18.5,
    sog: 12,
    navStatus: 0,
  };
  const [gap] = findDarkGaps([...before, after], {
    now: after.t + 60,
    coverage,
    landMask: island,
  });
  assert.equal(gap.kind, 'dark-gap');
  assert.equal(gap.open, false);
  assert.equal(gap.to, after);
  assert.equal(gap.seconds, 8 * 3600);
  assert.ok(gap.heard >= 10);
  assert.ok(gap.shoreKm < 74);
  assert.equal(gap.confidence, 'high');
});

test('a silence far from shore with nobody heard is a low-confidence coverage hole', () => {
  const track = steaming({ lat: 30, lon: -40, count: 10 });
  const coverage = createCoverageGrid();
  const now = track.at(-1).t + 10 * 3600;
  const [gap] = findDarkGaps(track, { now, coverage, landMask: island });
  assert.equal(gap.open, true);
  assert.equal(gap.to, null);
  assert.equal(gap.heard, 0);
  assert.equal(gap.shoreKm, Infinity);
  assert.equal(gap.confidence, 'low');
  assert.equal(darkGapConfidence({ heard: 50, shoreKm: Infinity }), 'medium');
  assert.equal(darkGapConfidence({ heard: 0, shoreKm: 20 }), 'medium');
});

test('a port stay is not a dark gap, nor is a silence from an irregular reporter', () => {
  const moored = steaming({ knots: 0, sog: 0, navStatus: 5, count: 10 });
  assert.deepEqual(
    findDarkGaps(moored, { now: moored.at(-1).t + 24 * 3600 }),
    [],
  );
  // Stopped, with no status: a speed under a knot.
  const stopped = steaming({ knots: 0, sog: 0.2, navStatus: null, count: 10 });
  assert.deepEqual(
    findDarkGaps(stopped, { now: stopped.at(-1).t + 24 * 3600 }),
    [],
  );
  // No speed reported either: the positions show it stopped.
  const noSpeed = steaming({
    knots: 0.1,
    sog: null,
    navStatus: null,
    count: 10,
  });
  assert.deepEqual(
    findDarkGaps(noSpeed, { now: noSpeed.at(-1).t + 24 * 3600 }),
    [],
  );
  const sparse = steaming({ stepSec: 1800, count: 4 });
  assert.equal(wasReportingRegularly(sparse, 3), false);
  assert.deepEqual(
    findDarkGaps(sparse, { now: sparse.at(-1).t + 24 * 3600 }),
    [],
  );
});

test('a silence shorter than the threshold is no gap', () => {
  const track = steaming({ count: 10 });
  assert.deepEqual(
    findDarkGaps(track, { now: track.at(-1).t + 3600, thresholdSec: 6 * 3600 }),
    [],
  );
});

test('MMSIs with an unallocated MID or a placeholder are invalid identities', () => {
  assert.equal(isAllocatedMid(366), true);
  assert.equal(isAllocatedMid(200), false);
  assert.equal(findIdentityProblem('366123456'), null);
  assert.equal(findIdentityProblem('970123456'), null, 'an AIS-SART');
  assert.equal(findIdentityProblem('002320001'), null, 'a UK coast station');
  assert.deepEqual(mmsiIdentityProblem('200123456'), {
    reason: 'unallocated-mid',
    mid: '200',
  });
  assert.equal(findIdentityProblem('123456789').reason, 'placeholder');
  assert.equal(findIdentityProblem('111111111').reason, 'placeholder');
  assert.equal(findIdentityProblem('12345').reason, 'format');
  assert.equal(findIdentityProblem('123000000').reason, 'format');
  assert.equal(findIdentityProblem('200123456').confidence, 'high');
});

const fleet = (points, extra = {}) =>
  points.map((p, i) => ({
    mmsi: String(366000000 + i),
    sog: 8,
    ...p,
    ...extra,
  }));

test('vessels stacked on one identical point are a sure stack', () => {
  const stacked = fleet(Array(6).fill({ lat: 44.6, lon: 37.95 }));
  const [stack] = findStacks(stacked);
  assert.equal(stack.kind, 'stack');
  assert.equal(stack.members.length, 6);
  assert.equal(stack.confidence, 'high');
});

test('a raft of stopped boats is a low-confidence stack; an anchorage is none', () => {
  const raft = fleet(
    Array.from({ length: 5 }, (_, i) => ({
      lat: 44.6 + i * 0.0001,
      lon: 37.95,
    })),
    { sog: 0 },
  );
  assert.equal(findStacks(raft)[0].confidence, 'low');
  // Berthed in a harbour the outline calls land: still low; moving there: high.
  const harbour = raft.map((m) => ({ ...m, lat: m.lat - 44.6, lon: 20 }));
  const [berthed] = findStacks(harbour, { landMask: island });
  assert.equal(berthed.onLand, true);
  assert.equal(berthed.confidence, 'low');
  const spoofed = harbour.map((m) => ({ ...m, sog: 11 }));
  assert.equal(findStacks(spoofed, { landMask: island })[0].confidence, 'high');
  const moving = fleet(
    Array.from({ length: 5 }, (_, i) => ({
      lat: 44.6 + i * 0.0001,
      lon: 37.95,
    })),
  );
  assert.equal(findStacks(moving)[0].confidence, 'medium');
  // Ships at anchor half a kilometre apart.
  const anchorage = fleet(
    Array.from({ length: 30 }, (_, i) => ({
      lat: 1.2 + (i % 6) * 0.005,
      lon: 103.8 + Math.floor(i / 6) * 0.005,
    })),
    { sog: 0 },
  );
  assert.deepEqual(findStacks(anchorage), []);
});

test('vessels laid round a circle are a ring; a scattered fleet is not', () => {
  const ring = fleet(
    Array.from({ length: 12 }, (_, i) => {
      const angle = (i / 12) * 2 * Math.PI;
      return {
        lat: 31.2 + (3 / KM_PER_DEG_LAT) * Math.sin(angle),
        lon:
          121.8 +
          (3 / (KM_PER_DEG_LAT * Math.cos((31.2 * Math.PI) / 180))) *
            Math.cos(angle),
      };
    }),
  );
  const [found] = findRings(ring);
  assert.equal(found.kind, 'ring');
  assert.ok(Math.abs(found.radiusKm - 3) < 0.1);
  assert.equal(found.confidence, 'high');
  // Half a ring is an arc, not a ring.
  assert.deepEqual(
    findRings(
      ring
        .slice(0, 6)
        .concat(
          ring
            .slice(0, 6)
            .map((m, i) => ({ ...m, mmsi: `x${i}`, lat: m.lat + 0.0001 })),
        ),
    ),
    [],
  );
  const scattered = fleet(
    Array.from({ length: 12 }, (_, i) => ({
      lat: 31.2 + ((i * 7) % 5) * 0.01,
      lon: 121.8 + ((i * 3) % 7) * 0.01,
    })),
  );
  assert.deepEqual(findRings(scattered), []);
});
