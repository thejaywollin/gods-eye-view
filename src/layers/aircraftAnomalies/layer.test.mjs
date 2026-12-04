import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anomalyMarkerImage,
  createAircraftAnomaliesLayer,
  describeAnomaly,
} from './index.js';

const T0 = Date.parse('2026-12-04T12:00:00Z');
const RAD = Math.PI / 180;
const R = 6_371_008.8;

function fakeScene() {
  const sets = {};
  const make = (kind) => (spec) => {
    const set = {
      spec,
      items: [],
      show: spec.show,
      set(items) {
        this.items = items;
      },
      dispose() {
        this.disposed = true;
      },
    };
    sets[kind] = set;
    return set;
  };
  return {
    sets,
    drawOf: () => ({ icons: make('icons'), lines: make('lines') }),
    frameOf: () => ({ requestRender() {} }),
  };
}

/** A fake aircraft layer whose records the test sets. */
function aircraftLayer() {
  return {
    records: [],
    followed: [],
    getAnalystRecords() {
      return this.records;
    },
    trackById(id, options) {
      this.followed.push([id, options.origin]);
      return true;
    },
  };
}

function orbitRecord(s) {
  const a = (120 / 8000) * s;
  return {
    icao24: 'ae1234',
    callsign: 'ORBIT1',
    lat: 45 + (8000 * Math.cos(a)) / (R * RAD),
    lon: -30 + (8000 * Math.sin(a)) / (R * RAD * Math.cos(45 * RAD)),
    altitudeM: 7000,
    onGround: false,
    military: true,
    squawk: '4401',
    emergency: false,
    lastContactAtMs: T0 + s * 1000,
  };
}

test('markers, paths, a card that follows, and one toast per emergency', () => {
  const scene = fakeScene();
  const flights = aircraftLayer();
  const military = aircraftLayer();
  const overlay = [];
  const notices = [];
  let clock = T0;
  const layer = createAircraftAnomaliesLayer({
    flights,
    military,
    overlayHost: {
      setEntries: (source, entries) => overlay.push(entries),
      setVisible() {},
    },
    picking: { registerPickOwner() {}, unregisterPickOwner() {} },
    input: () => null,
    notify: (message) => notices.push(message),
    now: () => clock,
    drawOf: scene.drawOf,
    frameOf: scene.frameOf,
  });
  layer.init({});
  layer.enable();
  assert.equal(scene.sets.icons.show, true);

  for (let s = 0; s <= 20 * 60; s += 15) {
    clock = T0 + s * 1000;
    military.records = [orbitRecord(s)];
    flights.records = [
      {
        icao24: '4ca123',
        callsign: 'EIN12',
        lat: 51,
        lon: -8,
        altitudeM: 10000,
        squawk: '7700',
        emergency: true,
        emergencyKind: 'general',
        lastContactAtMs: clock,
      },
    ];
    assert.equal(layer.update(), true);
  }
  assert.equal(notices.length, 1, 'one toast for the emergency');
  assert.match(notices[0], /^EIN12 · /);

  const ids = scene.sets.icons.items.map(({ id }) => id);
  assert.deepEqual(ids, [
    'aircraft-anomaly:4ca123:emergency',
    'aircraft-anomaly:ae1234:loiter',
  ]);
  assert.equal(scene.sets.lines.items.length, 1);
  assert.equal(
    scene.sets.lines.items[0].id,
    'aircraft-anomaly:ae1234:loiter#path',
  );
  assert.ok(scene.sets.lines.items[0].positions.length > 40);

  const stats = layer.getStats();
  assert.equal(stats.count, 2);
  assert.equal(stats.kinds['squawk-7700'], 1);
  assert.equal(stats.kinds.orbit, 1);
  const legend = layer.getRowControls().legend;
  assert.equal(legend.find(({ label }) => /7700/.test(label)).count, 1);
  assert.equal(legend.find(({ label }) => /7500/.test(label)).count, 0);

  // Selecting opens a card; activating it follows the aircraft in its layer.
  assert.equal(layer.selectAnomaly('ae1234:loiter'), true);
  const [card] = overlay.at(-1);
  assert.equal(card.title, 'ORBIT1 · AE1234');
  assert.ok(card.details.some((line) => /Since/.test(line)));
  assert.equal(card.interactive, true);
  card.activate();
  assert.deepEqual(military.followed, [['ae1234', 'user']]);
  assert.deepEqual(flights.followed, []);

  // Hiding holds and turning alerts off are row chips.
  layer.setParams({ alerts: false });
  assert.equal(layer.getParams().alerts, false);

  const records = layer.getAnalystRecords();
  assert.equal(records.length, 2);
  assert.equal(records[1].anomaly, 'orbit');

  layer.disable();
  assert.equal(scene.sets.icons.show, false);
  assert.deepEqual(overlay.at(-1), []);
  layer.destroy();
  assert.equal(scene.sets.icons.disposed, true);
  assert.equal(scene.sets.lines.disposed, true);
});

test('without an aircraft layer on, it turns Live Flights on and back off', async () => {
  const calls = [];
  const manager = {
    isEnabled: () => false,
    setEnabled: (id, on) => {
      calls.push([id, on]);
      return Promise.resolve(true);
    },
    subscribe: () => () => {},
  };
  const scene = fakeScene();
  const layer = createAircraftAnomaliesLayer({
    flights: aircraftLayer(),
    drawOf: scene.drawOf,
    frameOf: scene.frameOf,
  });
  layer.attachDataManager(manager);
  layer.init({});
  layer.enable();
  layer.disable();
  assert.deepEqual(calls, [
    ['flights', true],
    ['flights', false],
  ]);
});

test('each kind has its own marker, and the card says what the anomaly is', () => {
  const images = [
    'squawk-7500',
    'squawk-7600',
    'squawk-7700',
    'orbit',
    'racetrack',
    'holding',
  ].map(anomalyMarkerImage);
  assert.equal(new Set(images).size, 6);
  assert.ok(decodeURIComponent(images[0]).includes('>7500<'));
  const { title, details } = describeAnomaly(
    {
      icao24: '400abc',
      callsign: null,
      kind: 'holding',
      type: 'loiter',
      sinceMs: T0,
      altM: 2400,
      military: false,
      airport: { code: 'EGLL', distanceM: 30_400 },
      loiter: { laps: 3.2, lengthM: 12_000, widthM: 4_500, lapMs: 4 * 60_000 },
    },
    T0 + 75 * 60_000,
  );
  assert.equal(title, '400ABC');
  assert.ok(details.some((line) => /EGLL/.test(line)));
  assert.ok(details.some((line) => /1 h 15 min/.test(line)));
  assert.ok(details.some((line) => /7,900 ft|7900 ft/.test(line)));
});
