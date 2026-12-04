// The Vessel Anomalies layer in the browser: its cards, its source, and the
// card's action that selects the vessel in Vessels.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anomalySelectableMmsi,
  createVesselAnomaliesLayer,
  createVesselAnomalySource,
  describeVesselAnomaly,
  normalizeAnomalyRow,
  wrapCardLine,
} from './index.js';

const T = 1_780_000_000;
const GAP = {
  id: 'dark-gap:244123456:1780000000',
  kind: 'dark-gap',
  confidence: 'low',
  mmsi: '244123456',
  name: 'NORTH STAR',
  shipType: '70',
  at: { lat: 30, lon: -40, t: T },
  from: { lat: 30, lon: -40, t: T },
  to: { lat: 31, lon: -39, t: T + 8 * 3600 },
  open: false,
  facts: { seconds: 8 * 3600, distanceKm: 141, heard: 0, shoreKm: null },
  members: [],
  detectedAt: T,
};
const INVALID = {
  id: 'invalid-mmsi:200000001',
  kind: 'invalid-mmsi',
  confidence: 'high',
  mmsi: '200000001',
  name: '',
  at: { lat: 52, lon: 3.5, t: T },
  facts: { reason: 'unallocated-mid', mid: '200' },
};
const STACK = {
  id: 'stack:44.580,38.010',
  kind: 'stack',
  confidence: 'medium',
  mmsi: null,
  at: { lat: 44.58, lon: 38.01, t: T },
  members: ['273000001', '273000002', '273000003', '273000004', '273000005'],
  facts: { count: 5 },
};

test('rows the browser cannot draw are refused; good ones keep their facts', () => {
  assert.equal(normalizeAnomalyRow({ ...GAP, kind: 'other' }), null);
  assert.equal(normalizeAnomalyRow({ ...GAP, confidence: 'certain' }), null);
  assert.equal(
    normalizeAnomalyRow({ ...GAP, at: { lat: 95, lon: 0, t: T } }),
    null,
  );
  const row = normalizeAnomalyRow(GAP);
  assert.equal(row.to.lat, 31);
  assert.equal(row.facts.distanceKm, 141);
  assert.equal(normalizeAnomalyRow(INVALID).from, null);
});

test('a card names the vessel, how sure, where and when, and that it is not proof', () => {
  const gap = describeVesselAnomaly(normalizeAnomalyRow(GAP));
  assert.equal(gap.title, 'AIS dark gap: NORTH STAR');
  assert.equal(gap.details[0], 'Low confidence');
  assert.equal(gap.details[1], 'MMSI 244123456');
  assert.ok(gap.details.some((line) => /^Last heard at 30°N 40°W/.test(line)));
  assert.ok(gap.details.some((line) => /^Heard again at 31°N 39°W/.test(line)));
  assert.ok(gap.details.includes('Silent for 8 h 0 min, 141 km apart'));
  assert.ok(gap.details.some((line) => /coverage hole/.test(line)));
  assert.ok(gap.details.includes('Beyond shore receiver range'));
  assert.equal(
    gap.details.at(-1),
    'An inference from public AIS reports, not proof.',
  );
  const invalid = describeVesselAnomaly(normalizeAnomalyRow(INVALID));
  assert.equal(invalid.title, 'Invalid MMSI: MMSI 200000001');
  assert.ok(invalid.details.some((line) => /MID 200/.test(line)));
  const stack = describeVesselAnomaly(normalizeAnomalyRow(STACK));
  assert.equal(stack.title, 'Vessels stacked on one spot: 5 vessels');
  assert.equal(anomalySelectableMmsi(normalizeAnomalyRow(STACK)), '273000001');
});

test('long card lines wrap between words, or anywhere without spaces', () => {
  assert.deepEqual(wrapCardLine('short'), ['short']);
  const rows = wrapCardLine('An inference from public AIS reports, not proof.');
  assert.deepEqual(rows, [
    'An inference from public AIS',
    'reports, not proof.',
  ]);
  assert.ok(rows.every((row) => row.length <= 34));
  assert.deepEqual(wrapCardLine('基于公开AIS报告的推断并非证据', 6), [
    '基于公开AI',
    'S报告的推断',
    '并非证据',
  ]);
});

test('the source reads the local route and says when the key is missing', async () => {
  const ok = createVesselAnomalySource({
    fetchImpl: async (url) => {
      assert.equal(url, '/api/vessel-anomalies');
      return Response.json({
        rows: [GAP],
        status: 'live',
        trackedVessels: 12,
        generatedAt: 5,
      });
    },
  });
  const snapshot = await ok.getSnapshot();
  assert.equal(snapshot.rows.length, 1);
  assert.equal(snapshot.trackedVessels, 12);
  assert.equal(snapshot.fetchedAt, 5);
  const keyless = createVesselAnomalySource({
    fetchImpl: async () => Response.json({ rows: [] }, { status: 503 }),
  });
  await assert.rejects(
    keyless.getSnapshot(),
    (error) =>
      error.message === 'AISSTREAM_API_KEY not set' && !error.retryable,
  );
});

function fakeScene() {
  const sets = {};
  const set = (kind) => (spec) => {
    const drawn = {
      spec,
      items: [],
      show: spec.show,
      set(items) {
        this.items = items;
      },
      upsert(items) {
        for (const item of items) {
          const i = this.items.findIndex(({ id }) => id === item.id);
          if (i >= 0) this.items[i] = item;
        }
      },
      dispose() {
        this.disposed = true;
      },
    };
    sets[kind] = drawn;
    return drawn;
  };
  return {
    sets,
    drawOf: () => ({ icons: set('icons'), lines: set('lines') }),
    frameOf: () => ({ requestRender() {} }),
  };
}

test('the layer draws the shown anomalies and its card selects the vessel', async () => {
  const scene = fakeScene();
  const entries = [];
  let click = null;
  const selected = [];
  const layer = createVesselAnomaliesLayer({
    source: {
      getSnapshot: async () => ({
        rows: [GAP, INVALID, STACK],
        status: 'live',
        trackedVessels: 3,
        fetchedAt: T * 1000,
      }),
    },
    overlayHost: {
      setEntries: (source, list) => entries.push(list),
      setVisible() {},
    },
    picking: {
      registerPickOwner() {},
      unregisterPickOwner() {},
      resolvePickId: (hit) => hit,
      isOwnedByOtherLayer: () => false,
      clickCard: (event) => event.card ?? null,
    },
    input: () => ({
      onClick(handler) {
        click = handler;
        return () => (click = null);
      },
    }),
    selectVessel: (detail) => selected.push(detail),
    drawOf: scene.drawOf,
    frameOf: scene.frameOf,
  });
  layer.init({});
  layer.enable();
  assert.equal(await layer.update(), true);
  // Medium and up by default: the low-confidence gap is left out.
  assert.deepEqual(
    scene.sets.icons.items.map(({ id }) => id),
    [
      'vessel-anomaly:stack:44.580,38.010',
      'vessel-anomaly:invalid-mmsi:200000001',
    ],
  );
  assert.equal(scene.sets.lines.items.length, 0);
  const controls = layer.getRowControls();
  assert.deepEqual(
    controls.segmented.options.map(({ active }) => active),
    [false, true, false],
  );
  assert.equal(controls.info, 'Watching 3 vessels');
  // All: the gap draws with its reappearance ring and its dashed line.
  controls.segmented.options[0].onClick();
  assert.equal(scene.sets.icons.items.length, 4);
  const [line] = scene.sets.lines.items;
  assert.equal(line.style.kind, 'dash');
  assert.equal(layer.getStats().count, 3);
  // A click on the gap opens its card; a click on the card selects the ship.
  click({ topHit: 'vessel-anomaly:dark-gap:244123456:1780000000' });
  const [card] = entries.at(-1);
  assert.equal(card.title, 'AIS dark gap: NORTH STAR');
  assert.equal(card.interactive, true);
  assert.equal(card.details.at(-1), 'Select the vessel ›');
  assert.ok(card.details.every((row) => [...row].length <= 34));
  click({ card: { sourceId: 'vessel-anomalies', entryId: card.id } });
  assert.deepEqual(selected, [
    { mmsi: '244123456', name: 'NORTH STAR', lat: 31, lon: -39 },
  ]);
  // The keyboard path does the same.
  card.activate();
  assert.equal(selected.length, 2);
  const records = layer.getAnalystRecords();
  assert.equal(records.length, 3);
  assert.match(records[0].inference, /not proof/);
  layer.disable();
  assert.equal(scene.sets.icons.show, false);
  layer.destroy();
  assert.equal(scene.sets.lines.disposed, true);
});
