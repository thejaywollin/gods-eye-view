// The anomaly tracker over synthetic AIS reports, and its route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselAnomalyTracker, vesselAnomalyRoute } from './anomalies.js';
import { ingestAisStreamEnvelope, setAisFixObserver } from './ais-store.js';
import {
  createLandMask,
  rasterizeLand,
} from '../../../src/layers/vesselAnomalies/landMask.js';

const T0 = 1_780_000_000;
const island = () =>
  createLandMask(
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

/** One report a minute steaming north at about 12 knots. */
function reports({
  mmsi = '366000001',
  lat = 0,
  lon = 18.5,
  from = T0,
  count = 10,
}) {
  return Array.from({ length: count }, (_, i) => ({
    mmsi,
    lat: lat + i * 0.0033,
    lon,
    t: from + i * 60,
    sog: 12,
    navStatus: 0,
    type: '70',
    name: 'TEST SHIP',
    kind: null,
  }));
}

test('a ship that jumps, then falls silent and reappears, is reported', () => {
  const mask = island();
  const tracker = createVesselAnomalyTracker({ landMask: () => mask });
  const before = reports({});
  for (const fix of before) tracker.observe(fix);
  // Others keep being heard nearby while it is silent.
  for (let i = 0; i < 8 * 60; i += 1)
    tracker.observe({
      ...reports({
        mmsi: String(366100000 + (i % 30)),
        lat: 0.3,
        from: T0 + 900 + i * 60,
        count: 1,
      })[0],
      lon: 18.4 + (i % 30) * 0.01,
    });
  const last = before.at(-1);
  tracker.observe({ ...last, t: last.t + 8 * 3600, lat: 1.5 });
  tracker.observe({ ...last, t: last.t + 8 * 3600 + 60, lat: 1.5, lon: 25 });
  const rows = tracker.snapshot();
  const gap = rows.find((row) => row.kind === 'dark-gap');
  assert.equal(gap.mmsi, '366000001');
  assert.equal(gap.name, 'TEST SHIP');
  assert.equal(gap.open, false);
  assert.deepEqual(gap.from, { lat: last.lat, lon: last.lon, t: last.t });
  assert.equal(gap.to.t, last.t + 8 * 3600);
  assert.equal(gap.confidence, 'high');
  const jump = rows.find((row) => row.kind === 'teleport');
  assert.equal(jump.confidence, 'high');
  assert.equal(jump.to.lon, 25);
});

test('a ship silent now is an open gap only with evidence; a far-offshore one is not listed', () => {
  const tracker = createVesselAnomalyTracker({ landMask: island });
  for (const fix of reports({ mmsi: '366000002' })) tracker.observe(fix);
  for (const fix of reports({ mmsi: '366000003', lat: 30, lon: -40 }))
    tracker.observe(fix);
  tracker.sweep(T0 + 10 * 3600);
  const open = tracker.snapshot().filter((row) => row.kind === 'dark-gap');
  // Near the island, within a shore receiver's reach: medium. Mid-ocean with
  // nothing heard is a coverage hole, left out while it lasts.
  assert.deepEqual(
    open.map((row) => [row.mmsi, row.open, row.confidence]),
    [['366000002', true, 'medium']],
  );
  // Two days later both are forgotten, open gap and all.
  tracker.sweep(T0 + 50 * 3600);
  assert.equal(tracker.stats().vessels, 0);
  assert.deepEqual(tracker.snapshot(), []);
});

test('an unallocated MID is listed once and follows the ship', () => {
  const tracker = createVesselAnomalyTracker();
  for (const fix of reports({ mmsi: '200000001' })) tracker.observe(fix);
  const [row] = tracker.snapshot();
  assert.equal(row.kind, 'invalid-mmsi');
  assert.equal(row.facts.reason, 'unallocated-mid');
  assert.equal(row.at.t, T0 + 9 * 60);
  // Stations, aids and aircraft are not ships: not tracked.
  tracker.observe({ ...reports({ mmsi: '200000002' })[0], kind: 'aid' });
  assert.equal(tracker.stats().vessels, 1);
});

test('the sweep finds ships stacked on one point', () => {
  const tracker = createVesselAnomalyTracker();
  for (let i = 0; i < 6; i += 1)
    tracker.observe({
      mmsi: String(273000000 + i),
      lat: 44.58,
      lon: 38.01,
      t: T0,
      sog: 9,
      navStatus: 0,
      type: '70',
      name: '',
      kind: null,
    });
  tracker.sweep(T0 + 60);
  const [stack] = tracker.snapshot({ minConfidence: 'high' });
  assert.equal(stack.kind, 'stack');
  assert.equal(stack.mmsi, null);
  assert.equal(stack.members.length, 6);
});

test('the AIS store hands its ship position reports to the observer', () => {
  const seen = [];
  setAisFixObserver((fix) => seen.push(fix));
  try {
    ingestAisStreamEnvelope({
      MessageType: 'PositionReport',
      MetaData: {
        MMSI: 244123456,
        latitude: 52,
        longitude: 3.5,
        time_utc: '2026-12-04 10:00:00.000000000 +0000 UTC',
      },
      Message: {
        PositionReport: {
          UserID: 244123456,
          Latitude: 52,
          Longitude: 3.5,
          Sog: 11.5,
          NavigationalStatus: 0,
        },
      },
    });
  } finally {
    setAisFixObserver(null);
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].mmsi, '244123456');
  assert.equal(seen[0].sog, 11.5);
  assert.equal(seen[0].navStatus, 0);
  assert.equal(seen[0].kind, null);
  assert.equal(seen[0].t, Date.parse('2026-12-04T10:00:00Z') / 1000);
});

function call(handler, url = '/') {
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader: (name, value) => (headers[name] = value),
    end(body) {
      this.body = JSON.parse(body);
    },
  };
  handler({ method: 'GET', url }, res);
  return { status: res.statusCode, body: res.body, headers };
}

test('the route lists anomalies, filters by confidence and says when the key is missing', () => {
  const tracker = createVesselAnomalyTracker();
  for (const fix of reports({ mmsi: '200000001' })) tracker.observe(fix);
  let hasKey = true;
  let ensured = 0;
  const { handler } = vesselAnomalyRoute({
    tracker,
    ensureFeed: () => (ensured += 1),
    feedStatus: () => ({ status: 'live', error: null, lastMessageAt: 5 }),
    hasKey: () => hasKey,
    now: () => (T0 + 600) * 1000,
  });
  const ok = call(handler);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.rows.length, 1);
  assert.equal(ok.body.status, 'live');
  assert.equal(ok.body.trackedVessels, 1);
  assert.equal(ensured, 1);
  assert.equal(ok.headers['Cache-Control'], 'no-store');
  hasKey = false;
  assert.equal(call(handler).status, 503);
});
