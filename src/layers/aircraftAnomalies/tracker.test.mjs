import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnomalyTracker } from './tracker.js';

const T0 = Date.parse('2026-12-04T12:00:00Z');
const RAD = Math.PI / 180;
const R = 6_371_008.8;

/** A record as Live Flights' getAnalystRecords gives it. */
function record(overrides = {}) {
  return {
    icao24: 'abc123',
    callsign: 'TEST1',
    lat: 45,
    lon: -30,
    altitudeM: 3000,
    onGround: false,
    military: false,
    squawk: '2000',
    emergency: false,
    emergencyKind: null,
    lastContactAtMs: T0,
    ...overrides,
  };
}

/** A clockwise 8 km orbit at 120 m/s, reported at time `s` seconds. */
function onOrbit(s, overrides = {}) {
  const a = (120 / 8000) * s;
  const x = 8000 * Math.sin(a);
  const y = 8000 * Math.cos(a);
  return record({
    lat: 45 + y / (R * RAD),
    lon: -30 + x / (R * RAD * Math.cos(45 * RAD)),
    lastContactAtMs: T0 + s * 1000,
    ...overrides,
  });
}

test('an emergency is reported once as started and clears when the code does', () => {
  const tracker = createAnomalyTracker();
  let out = tracker.ingest(
    [
      {
        layerId: 'flights',
        records: [
          record({ squawk: '7700', emergency: true, emergencyKind: 'general' }),
        ],
      },
    ],
    T0,
  );
  assert.equal(out.anomalies.length, 1);
  assert.equal(out.anomalies[0].kind, 'squawk-7700');
  assert.equal(out.anomalies[0].sinceMs, T0);
  assert.equal(out.anomalies[0].layerId, 'flights');
  assert.equal(out.started.length, 1);
  out = tracker.ingest(
    [
      {
        layerId: 'flights',
        records: [record({ squawk: '7700', lastContactAtMs: T0 + 30_000 })],
      },
    ],
    T0 + 30_000,
  );
  assert.equal(out.anomalies[0].sinceMs, T0, 'keeps the first sighting');
  assert.equal(out.started.length, 0, 'announced once');
  // A different code is a new emergency.
  out = tracker.ingest(
    [
      {
        layerId: 'flights',
        records: [record({ squawk: '7500', lastContactAtMs: T0 + 60_000 })],
      },
    ],
    T0 + 60_000,
  );
  assert.equal(out.anomalies[0].kind, 'squawk-7500');
  assert.equal(out.started.length, 1);
  out = tracker.ingest(
    [
      {
        layerId: 'flights',
        records: [record({ squawk: '4521', lastContactAtMs: T0 + 90_000 })],
      },
    ],
    T0 + 90_000,
  );
  assert.equal(out.anomalies.length, 0);
});

test('an aircraft that leaves the records drops its emergency and is forgotten later', () => {
  const tracker = createAnomalyTracker();
  tracker.ingest(
    [{ layerId: 'flights', records: [record({ squawk: '7600' })] }],
    T0,
  );
  const out = tracker.ingest(
    [{ layerId: 'flights', records: [] }],
    T0 + 30_000,
  );
  assert.equal(out.anomalies.length, 0);
  assert.equal(tracker.size, 1);
  tracker.ingest([{ layerId: 'flights', records: [] }], T0 + 6 * 60_000);
  assert.equal(tracker.size, 0);
});

test('an orbit builds up from successive refreshes and keeps when it began', () => {
  const tracker = createAnomalyTracker();
  let out;
  for (let s = 0; s <= 25 * 60; s += 30) {
    out = tracker.ingest(
      [{ layerId: 'military', records: [onOrbit(s, { military: true })] }],
      T0 + s * 1000,
    );
    // Repeated reports without a newer contact add nothing.
    tracker.ingest(
      [{ layerId: 'military', records: [onOrbit(s, { military: true })] }],
      T0 + s * 1000 + 1,
    );
  }
  const loiter = out.anomalies.find(({ type }) => type === 'loiter');
  assert.ok(loiter, 'orbit found');
  assert.equal(loiter.kind, 'orbit');
  assert.equal(loiter.layerId, 'military');
  assert.equal(loiter.military, true);
  assert.equal(loiter.sinceMs, T0);
  assert.ok(loiter.loiter.path.length >= 40);
  assert.equal(out.started.length, 0, 'loiters raise no alerts');
});

test('the first layer to carry an aircraft owns it', () => {
  const tracker = createAnomalyTracker();
  const out = tracker.ingest(
    [
      { layerId: 'flights', records: [record({ squawk: '7700' })] },
      {
        layerId: 'military',
        records: [record({ callsign: 'OTHER', military: true, squawk: null })],
      },
    ],
    T0,
  );
  assert.equal(out.anomalies.length, 1);
  assert.equal(out.anomalies[0].layerId, 'flights');
  assert.equal(out.anomalies[0].callsign, 'TEST1');
  assert.equal(out.anomalies[0].military, true);
});

test('ground reports add no track, and anomalies sort most urgent first', () => {
  const tracker = createAnomalyTracker();
  for (let s = 0; s <= 25 * 60; s += 30)
    tracker.ingest(
      [
        {
          layerId: 'flights',
          records: [onOrbit(s, { onGround: true, icao24: 'def456' })],
        },
      ],
      T0 + s * 1000,
    );
  let out = tracker.ingest(
    [{ layerId: 'flights', records: [] }],
    T0 + 25 * 60_000 + 1,
  );
  assert.equal(out.anomalies.length, 0);
  const t = T0 + 26 * 60_000;
  out = tracker.ingest(
    [
      {
        layerId: 'flights',
        records: [
          record({ icao24: 'a00001', squawk: '7600' }),
          record({ icao24: 'a00002', squawk: '7500' }),
          record({ icao24: 'a00003', squawk: '7700' }),
        ],
      },
    ],
    t,
  );
  assert.deepEqual(
    out.anomalies.map(({ kind }) => kind),
    ['squawk-7500', 'squawk-7700', 'squawk-7600'],
  );
});

test('a code that flickers off and back keeps its start and is announced once', () => {
  const tracker = createAnomalyTracker();
  const at = (minutes, squawk) =>
    tracker.ingest(
      [
        {
          layerId: 'flights',
          records: [record({ squawk, lastContactAtMs: T0 + minutes * 60_000 })],
        },
      ],
      T0 + minutes * 60_000,
    );
  assert.equal(at(0, '7500').started.length, 1);
  assert.equal(at(1, '3021').anomalies.length, 0);
  const back = at(2, '7500');
  assert.equal(back.started.length, 0, 'not announced again');
  assert.equal(back.anomalies[0].sinceMs, T0, 'keeps when it began');
  // Gone longer than the memory, it is a new emergency.
  at(3, '3021');
  const later = at(20, '7500');
  assert.equal(later.started.length, 1);
  assert.equal(later.anomalies[0].sinceMs, T0 + 20 * 60_000);
});
