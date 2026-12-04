import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFaaTfrCard,
  createFaaTfrLayer,
  createFaaTfrSource,
  normalizeTfrList,
  parseTfrAltitude,
  parseTfrDetail,
  parseXml,
  tfrAltitudeLabel,
  tfrAltitudeMetres,
  tfrArcPoints,
  tfrCategoryId,
  tfrCircleRing,
  tfrExcerpt,
} from './index.js';
import { faaTfrDetailUrl, faaTfrPageUrl, parseTfrTime } from './records.js';
import { clickCard } from '../../data/pickRegistry.js';
import { fakeInputUnderLabel } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { BEFORE, DURING, LIST, NOTICE_XML, SECURITY_XML } from './fixtures.mjs';

const [ENTRY, NOTICE_ENTRY] = normalizeTfrList(LIST);
const ROW = parseTfrDetail(ENTRY, SECURITY_XML);

test('the list keeps each NOTAM id once and refuses anything else', () => {
  assert.deepEqual(
    normalizeTfrList(LIST).map(({ notam_id }) => notam_id),
    ['6/1125', '6/8818', '6/0513'],
  );
  assert.equal(normalizeTfrList({ rows: [] }), null);
  assert.equal(
    faaTfrDetailUrl('6/1125'),
    'https://tfr.faa.gov/download/detail_6_1125.xml',
  );
  assert.equal(
    faaTfrPageUrl('6/1125'),
    'https://tfr.faa.gov/tfr3/?page=detail_6_1125',
  );
  assert.throws(() => faaTfrDetailUrl('../x'), /Not a NOTAM id/);
});

test('an XNOTAM becomes one TFR with each area, its limits and its UTC times', () => {
  assert.equal(ROW.notamId, '6/1125');
  assert.equal(ROW.category, 'security');
  assert.equal(ROW.cfr, '99.7');
  assert.equal(ROW.title, 'Los Angeles, CA, Friday, December 4, 2026 Local');
  assert.equal(ROW.city, 'Los Angeles');
  assert.equal(ROW.state, 'CA');
  assert.equal(ROW.effective, Date.parse('2026-12-04T20:00:00Z'));
  assert.equal(ROW.expires, Date.parse('2026-12-05T04:00:00Z'));
  assert.equal(ROW.url, 'https://tfr.faa.gov/tfr3/?page=detail_6_1125');
  assert.equal(ROW.areas.length, 2);
  const [a, b] = ROW.areas;
  // Area A: its merged boundary, as the FAA resolved it.
  assert.equal(a.name, 'Area A');
  assert.deepEqual(a.ring, [
    [-118.43, 33.97],
    [-118.4, 33.97],
    [-118.4, 33.94],
    [-118.43, 33.97],
  ]);
  assert.deepEqual(a.lower, { ref: 'SFC', value: 0 });
  assert.deepEqual(a.upper, { ref: 'AGL', value: 2000 });
  // Area B: no merged boundary, so its base part with the arc tessellated;
  // the nested Frd coordinates are not vertices.
  assert.equal(b.name, 'Area B');
  assert.deepEqual(b.ring[0], [-110.19333333, 31.56805556]);
  assert.deepEqual(b.ring[1], [-110.50555556, 31.58694444]);
  assert.deepEqual(b.ring.at(-1), b.ring[0]);
  assert.ok(b.ring.length > 20, 'the arc is drawn as many points');
  assert.ok(b.ring.every(([lon]) => lon < -110 && lon > -110.6));
  assert.deepEqual(b.lower, { ref: 'MSL', value: 9000 });
  assert.deepEqual(b.upper, { ref: 'FL', value: 180 });
  // B has no schedule of its own: the NOTAM's times.
  assert.equal(b.expires, ROW.expires);
});

test('only the opening of the NOTAM text is kept, without the contact lines', () => {
  assert.match(ROW.excerpt, /^ZLA CA\.\.AIRSPACE LOS ANGELES/);
  assert.ok(ROW.excerpt.length <= 281);
  assert.ok(!/555-0100|JOHN DOE/.test(ROW.excerpt));
  assert.ok(ROW.excerpt.endsWith('INTERCEPTED.'));
  assert.equal(
    tfrExcerpt(`!FDC 6/0002 ${'LONG TEXT '.repeat(40)}`).length,
    280,
  );
  assert.equal(tfrExcerpt('!FDC 6/0001 SHORT.'), 'SHORT.');
  assert.equal(tfrExcerpt('   '), null);
});

test('a notice without shapes has no areas, and its 1970 start reads as none', () => {
  const notice = parseTfrDetail(NOTICE_ENTRY, NOTICE_XML);
  assert.deepEqual(notice.areas, []);
  assert.equal(notice.effective, null);
  assert.equal(parseTfrTime('1970-01-01T00:00:00'), null);
  assert.equal(parseTfrDetail(ENTRY, '<html></html>'), null);
  assert.equal(parseTfrDetail(ENTRY, '<XNOTAM-Update><Group>'), null);
  assert.equal(parseTfrDetail({ notam_id: 'x' }, SECURITY_XML), null);
});

test('altitude limits read as pilots write them and draw in metres', () => {
  assert.deepEqual(parseTfrAltitude('HEI', '0', 'FT'), {
    ref: 'SFC',
    value: 0,
  });
  assert.deepEqual(parseTfrAltitude('ALT', '0', 'FT'), {
    ref: 'SFC',
    value: 0,
  });
  assert.deepEqual(parseTfrAltitude('ALT', '17999', 'FT'), {
    ref: 'MSL',
    value: 17999,
  });
  assert.deepEqual(parseTfrAltitude('HEI', '999', 'FL'), {
    ref: 'UNL',
    value: null,
  });
  assert.equal(parseTfrAltitude('HEI', '', 'FT'), null);
  assert.equal(parseTfrAltitude('HEI', '10', 'M'), null);
  assert.equal(tfrAltitudeLabel({ ref: 'SFC', value: 0 }), 'SFC');
  assert.equal(tfrAltitudeLabel({ ref: 'AGL', value: 2000 }), '2,000 ft AGL');
  assert.equal(tfrAltitudeLabel({ ref: 'MSL', value: 17999 }), '17,999 ft MSL');
  assert.equal(tfrAltitudeLabel({ ref: 'FL', value: 45 }), 'FL045');
  assert.equal(tfrAltitudeLabel({ ref: 'UNL', value: null }), 'Unlimited');
  assert.equal(tfrAltitudeMetres({ ref: 'SFC', value: 0 }, 1600), 1600);
  assert.equal(tfrAltitudeMetres({ ref: 'AGL', value: 1000 }, 100), 404.8);
  assert.equal(tfrAltitudeMetres({ ref: 'MSL', value: 1000 }, 100), 304.8);
  assert.equal(tfrAltitudeMetres({ ref: 'FL', value: 180 }), 5486.4);
});

test('categories follow the list type and the regulation', () => {
  assert.equal(tfrCategoryId('VIP', '91.141'), 'vip');
  assert.equal(tfrCategoryId('SECURITY', '91.141'), 'vip');
  assert.equal(tfrCategoryId('SPACE OPERATIONS', '91.143'), 'space');
  assert.equal(tfrCategoryId('HAZARDS', '91.137(a)(1)'), 'hazards');
  assert.equal(tfrCategoryId('HAZARDS', '91.137(a)(2)'), 'disaster');
  assert.equal(tfrCategoryId('HAWAII DISASTER', '91.138'), 'disaster');
  assert.equal(tfrCategoryId('AIR SHOWS/SPORTS', '91.145'), 'events');
  assert.equal(tfrCategoryId('UAS PUBLIC GATHERING', '44812'), 'events');
  assert.equal(tfrCategoryId('SPECIAL', 'SPECIAL'), 'security');
  assert.equal(tfrCategoryId('EMERGENCY AIR TRAFFIC', '91.139'), 'other');
});

test('circles close on themselves and arcs turn the way they are written', () => {
  const ring = tfrCircleRing([-118, 34], 3704);
  assert.equal(ring.length, 73);
  assert.deepEqual(ring[0], ring.at(-1));
  const center = [0, 0];
  const north = [0, 0.1];
  const east = [0.1, 0];
  // Clockwise from north to east is a quarter turn through the north-east.
  const cw = tfrArcPoints(center, 11_000, north, east, true);
  assert.ok(cw.every(([lon, lat]) => lon > 0 && lat > 0));
  // Counter-clockwise the long way round, through the west and south.
  const ccw = tfrArcPoints(center, 11_000, north, east, false);
  assert.ok(ccw.length > cw.length * 2);
  assert.ok(ccw.some(([lon]) => lon < 0));
});

test('the XML reader decodes entities and refuses broken trees', () => {
  const root = parseXml('<a><b>x &amp; &lt;y&gt; &#65;</b><c/></a>');
  assert.equal(root.children[0].text, 'x & <y> A');
  assert.equal(root.children[1].tag, 'c');
  assert.equal(parseXml('<a><b></a>'), null);
  assert.equal(parseXml('<a></a><b></b>'), null);
  assert.equal(parseXml(42), null);
});

test('the card names the TFR, its times, limits, regulation and use', () => {
  const card = buildFaaTfrCard(ROW, DURING);
  assert.equal(card.title, 'SECURITY · NOTAM 6/1125');
  assert.equal(card.accent, '#ff3b30');
  assert.equal(card.details[0], ROW.title);
  assert.match(card.details[1], /^In effect until Dec 5, 04:00 UTC$/);
  assert.equal(card.details[2], 'Area A: SFC to 2,000 ft AGL');
  assert.equal(card.details[3], 'Area B: 9,000 ft MSL to FL180');
  assert.equal(card.details[4], 'Special security instructions (14 CFR 99.7)');
  assert.ok(card.details[5].length <= 120);
  assert.ok(card.details[5].endsWith('…'));
  assert.ok(ROW.excerpt.startsWith(card.details[5].slice(0, -1)));
  assert.match(card.details.at(-1), /not for flight planning/);
  const upcoming = buildFaaTfrCard(ROW, BEFORE);
  assert.match(upcoming.details[1], /^Starts Dec 4, 20:00 UTC · ends/);
  const many = buildFaaTfrCard(
    { ...ROW, areas: [...ROW.areas, ...ROW.areas, ...ROW.areas] },
    DURING,
  );
  assert.ok(many.details.includes('+3 more areas'));
});

test('the source reads the same-origin proxy and reports its failures', async () => {
  const ok = createFaaTfrSource({
    fetchImpl: async (url) => {
      assert.equal(url, '/api/faa-tfr');
      return Response.json({
        fetchedAt: 5,
        rows: [],
        unmapped: 2,
        stale: true,
      });
    },
  });
  assert.deepEqual(await ok.getSnapshotDetail(), {
    rows: [],
    unmapped: 2,
    fetchedAt: 5,
    stale: true,
  });
  assert.deepEqual(await ok.getSnapshot(), []);
  const down = createFaaTfrSource({
    fetchImpl: async () => Response.json({}, { status: 502 }),
  });
  await assert.rejects(down.getSnapshot(), /FAA TFR HTTP 502/);
  const odd = createFaaTfrSource({
    fetchImpl: async () => Response.json({ rows: 'x' }),
  });
  await assert.rejects(odd.getSnapshot(), /Malformed FAA TFR snapshot/);
});

const liveSet = (draw, suffix) =>
  [...draw.sets.values()].find(
    (record) => !record.disposed && record.spec.id.endsWith(suffix),
  );

function harness({ rows = [ROW], now = DURING, heights = null } = {}) {
  const overlay = { entries: new Map() };
  const opened = [];
  let pickResult = null;
  const viewer = { scene: { pick: () => pickResult } };
  const sampled = [];
  const query = heights
    ? {
        async sampleHeight(points, options) {
          sampled.push({ points, options });
          return points.map(() => ({ height: heights, confidence: 1 }));
        },
      }
    : undefined;
  const { draw } = bindFakeDraw(viewer, query ? { query } : {});
  const input = fakeInputUnderLabel(viewer);
  let snapshot = { rows, unmapped: 1, fetchedAt: now, stale: false };
  const layer = createFaaTfrLayer({
    source: {
      getSnapshot: async () => {
        throw new Error('the layer reads getSnapshotDetail');
      },
      getSnapshotDetail: async () => {
        if (snapshot instanceof Error) throw snapshot;
        return snapshot;
      },
    },
    now: () => now,
    openExternal: (url) => opened.push(url),
    overlayHost: {
      setEntries: (sourceId, entries) => overlay.entries.set(sourceId, entries),
      setVisible() {},
      clearSource: (sourceId) => overlay.entries.delete(sourceId),
      hitTest: () => null,
    },
    inputFor: () => input.input,
    picking: {
      resolvePickId: (picked) => picked?.id?.id ?? picked?.id ?? null,
      isOwnedByOtherLayer: () => false,
      clickCard: (click) => clickCard(click),
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  return {
    layer,
    input,
    overlay,
    opened,
    sampled,
    volumes: () => liveSet(draw, ':volumes'),
    lines: () => liveSet(draw, ':lines'),
    setSnapshot: (next) => (snapshot = next),
    setPick: (next) => (pickResult = next),
    click: (position = { x: 10, y: 10 }) => input.click(position),
  };
}

test('each area is a volume from its floor to its ceiling over its draped boundary', async () => {
  const h = harness();
  assert.equal(await h.layer.update(), true);
  const ids = ['faa-tfr:6/1125:1577', 'faa-tfr:6/1125:1600'];
  assert.deepEqual([...h.volumes().items.keys()], ids);
  assert.deepEqual([...h.lines().items.keys()], ids);
  assert.equal(h.volumes().show, true);
  const [a, b] = ids.map((id) => h.volumes().items.get(id));
  assert.equal(a.height, 'absolute');
  assert.equal(a.geometry.kind, 'polygon');
  // No ground read: SFC on the ellipsoid, 2,000 ft above it.
  assert.equal(a.geometry.rings[0][0].height, 0);
  assert.equal(a.extrudeHeight, 609.6);
  assert.equal(a.fill[3], 0.28);
  assert.equal(b.geometry.rings[0][0].height, 2743.2);
  assert.equal(b.extrudeHeight, 5486.4);
  const line = h.lines().items.get(ids[0]);
  assert.equal(line.mode, 'draped');
  assert.equal(line.positions.length, ROW.areas[0].ring.length);
  assert.equal(h.layer.getStats().count, 1);
  const controls = h.layer.getRowControls();
  assert.equal(
    controls.legend.find(({ label }) => label === 'Security').count,
    1,
  );
  assert.match(controls.info, /^1 TFR without a mapped shape/);
  const [record] = h.layer.getAnalystRecords();
  assert.equal(record.name, 'TFR 6/1125');
  assert.equal(record.status, 'active');
  assert.equal(record.lowerAltitude, 'SFC');
  assert.equal(record.upperAltitude, '2,000 ft AGL');
  h.layer.disable();
  assert.equal(h.volumes().show, false);
  h.layer.destroy();
});

test('a TFR not yet started is drawn fainter', async () => {
  const h = harness({ now: BEFORE });
  await h.layer.update();
  const volume = h.volumes().items.get('faa-tfr:6/1125:1577');
  assert.equal(volume.fill[3], 0.1);
  assert.equal(h.layer.getAnalystRecords()[0].status, 'upcoming');
});

test('limits above ground stand on the terrain read under the area', async () => {
  const h = harness({ heights: 1600 });
  await h.layer.update();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Only area A is measured from the ground.
  assert.equal(h.sampled.length, 1);
  assert.equal(h.sampled[0].points.length, 1);
  assert.equal(h.sampled[0].options.against, 'terrain');
  const a = h.volumes().items.get('faa-tfr:6/1125:1577');
  assert.equal(a.geometry.rings[0][0].height, 1600);
  assert.equal(a.extrudeHeight, 1600 + 609.6);
  const b = h.volumes().items.get('faa-tfr:6/1125:1600');
  assert.equal(b.geometry.rings[0][0].height, 2743.2);
  // The same TFR again reads nothing more.
  await h.layer.update();
  assert.equal(h.sampled.length, 1);
});

test('clicking an area opens its card, and the card opens the FAA page', async () => {
  const h = harness();
  await h.layer.update();
  h.setPick({ id: { set: h.volumes().spec.id, id: 'faa-tfr:6/1125:1577' } });
  h.click();
  const [card] = h.overlay.entries.get('faa-tfr') ?? [];
  assert.ok(card, 'the card is published');
  assert.equal(card.title, 'SECURITY · NOTAM 6/1125');
  assert.equal(card.interactive, true);
  card.activate();
  assert.deepEqual(h.opened, ['https://tfr.faa.gov/tfr3/?page=detail_6_1125']);
  // Empty space clears it.
  h.setPick(null);
  h.click();
  assert.deepEqual(h.overlay.entries.get('faa-tfr'), []);
});

test('a failed refresh keeps the drawn TFRs and reports the error', async () => {
  const h = harness();
  await h.layer.update();
  const warn = console.warn;
  console.warn = () => {};
  try {
    h.setSnapshot(new Error('FAA TFR HTTP 502'));
    assert.equal(await h.layer.update(), false);
  } finally {
    console.warn = warn;
  }
  assert.equal(h.volumes().items.size, 2);
  assert.equal(h.layer.getStats().error, 'FAA TFR HTTP 502');
  h.setSnapshot({ rows: [], unmapped: 0, fetchedAt: DURING, stale: false });
  assert.equal(await h.layer.update(), true);
  assert.equal(h.volumes().items.size, 0);
  assert.equal(h.layer.getRowControls().info, null);
});
