import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInternetOutageSource,
  createInternetOutagesLayer,
  createOutageBoundaries,
  describeOutage,
  formatOutageDuration,
  iodaDashboardUrl,
  normalizeOutageEvents,
  outageSeverity,
  validOutage,
} from './index.js';
import { indexCountries, indexRegions, polygonsAnchor } from './boundaries.js';

const NOW = Date.parse('2026-12-04T07:00:00Z');
const UNTIL_S = NOW / 1000;
const HOUR_S = 3600;

const country = (code, name) => ({
  code,
  name,
  subnames: [],
  type: 'country',
  attrs: { fqid: `geo.netacuity.XX.${code}` },
});
const region = (code, name, countryCode, countryName) => ({
  code,
  name,
  subnames: [],
  type: 'region',
  attrs: {
    fqid: `geo.netacuity.XX.${countryCode}.${code}`,
    country_code: countryCode,
    country_name: countryName,
    ne_region_id: '1',
  },
});
const event = (entity, datasource, fromH, untilS, score) => ({
  entity,
  from: UNTIL_S - fromH * HOUR_S,
  until: untilS,
  score,
  datasource,
  method: 'median',
});

const COUNTRY_EVENTS = {
  type: 'outages.events',
  error: null,
  data: [
    // Zimbabwe: BGP and active probing both dropped, still going on.
    event(country('ZW', 'Zimbabwe'), 'bgp', 5, UNTIL_S + 20, 20_000),
    event(country('ZW', 'Zimbabwe'), 'ping-slash24', 3, UNTIL_S + 20, 900),
    // Finland: Google traffic only, ended two hours ago.
    event(country('FI', 'Finland'), 'gtr', 30, UNTIL_S - 2 * HOUR_S, 50),
    // Networks are not this layer's.
    {
      ...event(country('1', 'AS1'), 'bgp', 2, UNTIL_S, 9e9),
      entity: { code: '1', name: 'AS1', type: 'asn', attrs: {} },
    },
  ],
};
const REGION_EVENTS = {
  type: 'outages.events',
  error: null,
  data: [
    event(
      region('4156', 'Ankara', 'TR', 'Turkey'),
      'merit-nt',
      4,
      UNTIL_S,
      2e7,
    ),
    event(
      region('999', 'Unknown Region in Mali', 'ML', 'Mali'),
      'bgp',
      4,
      UNTIL_S,
      1e6,
    ),
  ],
};

test('IODA events fold into one outage per country or region, worst first', () => {
  const outages = normalizeOutageEvents([COUNTRY_EVENTS, REGION_EVENTS], {
    untilMs: NOW,
  });
  assert.deepEqual(
    outages.map(({ id }) => id),
    ['region:4156', 'country:ZW', 'country:FI'],
  );
  const [ankara, zimbabwe, finland] = outages;
  assert.equal(ankara.countryCode, 'TR');
  assert.equal(ankara.countryName, 'Turkey');
  assert.equal(ankara.severity, 'severe');
  assert.equal(zimbabwe.countryCode, 'ZW');
  assert.equal(zimbabwe.from, NOW - 5 * HOUR_S * 1000);
  assert.equal(zimbabwe.ongoing, true);
  assert.equal(zimbabwe.score, 20_000);
  assert.deepEqual(
    zimbabwe.signals.map(({ id }) => id),
    ['bgp', 'ping-slash24'],
  );
  // log10(20000) = 4.3 is moderate; two signals agree, so one step up.
  assert.equal(zimbabwe.severity, 'major');
  assert.equal(finland.ongoing, false);
  assert.equal(finland.severity, 'minor');
  assert.equal(normalizeOutageEvents([{ error: 'x' }], { untilMs: NOW }), null);
  assert.deepEqual(normalizeOutageEvents([{ data: [] }], { untilMs: NOW }), []);
});

test('severity reads the score on a log scale and corroboration lifts it', () => {
  assert.equal(outageSeverity(0).id, 'minor');
  assert.equal(outageSeverity(999).id, 'minor');
  assert.equal(outageSeverity(1000).id, 'moderate');
  assert.equal(outageSeverity(40_000).id, 'major');
  assert.equal(outageSeverity(1e6).id, 'severe');
  assert.equal(outageSeverity(999, ['bgp', 'merit-nt']).id, 'moderate');
  // Google traffic does not corroborate.
  assert.equal(outageSeverity(999, ['bgp', 'gtr']).id, 'minor');
  assert.equal(outageSeverity(1e9, ['bgp', 'ping-slash24']).id, 'severe');
});

test('the card names the entity, start, duration and the signals that dropped', () => {
  const [, zimbabwe, finland] = normalizeOutageEvents(
    [COUNTRY_EVENTS, REGION_EVENTS],
    { untilMs: NOW },
  );
  const ongoing = describeOutage(zimbabwe, NOW);
  assert.equal(ongoing.title, 'Zimbabwe');
  assert.deepEqual(ongoing.details[0], 'Major Internet outage');
  assert.match(ongoing.details[1], /^Started /);
  assert.equal(ongoing.details[2], 'Ongoing for 5 h');
  assert.equal(ongoing.details[3], 'Signals dropped: BGP and Active probing');
  const ended = describeOutage(finland, NOW);
  assert.match(ended.details[2], /^Lasted 28 h, ended /);
  assert.equal(ended.details[3], 'Signals dropped: Google traffic');
  const ankara = describeOutage(
    normalizeOutageEvents([REGION_EVENTS], { untilMs: NOW })[0],
    NOW,
  );
  assert.equal(ankara.title, 'Ankara, Turkey');
  assert.equal(formatOutageDuration(30_000), '1 min');
  assert.equal(formatOutageDuration(90 * 60_000), '1 h 30 min');
  assert.equal(formatOutageDuration(50 * 3_600_000), '2 d 2 h');
});

test('the dashboard link opens the entity over the outage, padded an hour', () => {
  const url = new URL(
    iodaDashboardUrl({
      type: 'region',
      code: '4156',
      from: 1_000_000_000,
      until: 1_000_360_000,
    }),
  );
  assert.equal(url.origin, 'https://ioda.inetintel.cc.gatech.edu');
  assert.equal(url.pathname, '/region/4156');
  assert.equal(url.searchParams.get('from'), String(1_000_000 - 3600));
  assert.equal(url.searchParams.get('until'), String(1_000_360 + 3600));
});

test('proxy rows are checked and copied before the layer trusts them', () => {
  assert.equal(validOutage(null), null);
  assert.equal(validOutage({ id: 'x', type: 'asn' }), null);
  const row = validOutage({
    id: 'country:ZW',
    type: 'country',
    code: 'ZW',
    name: 'Zimbabwe',
    from: 1,
    until: 2,
    severity: 'nonsense',
    signals: [{ id: 'bgp' }, null],
  });
  assert.equal(row.severity, 'minor');
  assert.deepEqual(row.signals, [
    { id: 'bgp', from: 1, until: 2, score: 0, ongoing: false },
  ]);
});

// A square around (lon, lat), delta-encoded as the Natural Earth packs are
// (three decimals).
const square = (lon, lat) => {
  const x = Math.round(lon * 1000);
  const y = Math.round(lat * 1000);
  return [[[x, y, 1000, 0, 0, 1000, -1000, 0]]];
};
const COUNTRY_PACK = {
  meta: { decimals: 3 },
  features: [
    { name: 'Zimbabwe', iso2: 'ZW', polygons: square(30, -19) },
    { name: 'Finland', iso2: 'FI', polygons: square(26, 64) },
    { name: 'Nowhere', iso2: '-99', polygons: square(0, 0) },
  ],
};
const REGION_PACK = {
  meta: { decimals: 3 },
  features: [
    {
      name: 'Ankara',
      alt: ['Angora'],
      iso2: 'TR',
      label: [32.8, 39.9],
      polygons: square(32.5, 39.5),
    },
  ],
};

test('outlines are found by country code, and regions by country and name', async () => {
  const countries = indexCountries(COUNTRY_PACK);
  const zimbabwe = countries.find('zw');
  assert.equal(zimbabwe.polygons.length, 1);
  assert.deepEqual(zimbabwe.polygons[0][0][0], [30, -19]);
  assert.deepEqual(zimbabwe.anchor, { lon: 30.5, lat: -18.5 });
  assert.equal(countries.find('-99'), null);
  const regions = indexRegions(REGION_PACK);
  assert.deepEqual(regions.find('TR', 'ANKARA').anchor, {
    lon: 32.8,
    lat: 39.9,
  });
  assert.ok(regions.find('TR', 'Angora'));
  assert.equal(regions.find('IT', 'Ankara'), null);
  assert.equal(polygonsAnchor([]), null);
  let loads = 0;
  const boundaries = createOutageBoundaries({
    loadPack: async (url) => {
      loads += 1;
      return String(url).includes('countries') ? COUNTRY_PACK : REGION_PACK;
    },
  });
  await boundaries.locate({ type: 'country', code: 'ZW' });
  await boundaries.locate({ type: 'country', code: 'FI' });
  assert.equal(loads, 1);
  assert.ok(
    await boundaries.locate({
      type: 'region',
      code: '4156',
      countryCode: 'TR',
      name: 'Ankara',
    }),
  );
  assert.equal(loads, 2);
});

test('the source reads the same-origin proxy and reports its failures', async () => {
  const ok = createInternetOutageSource({
    fetchImpl: async (url) => {
      assert.equal(url, '/api/internet-outages/events');
      return Response.json({ fetchedAt: 5, outages: [], stale: true });
    },
  });
  assert.deepEqual(await ok.getSnapshot(), {
    outages: [],
    fetchedAt: 5,
    stale: true,
  });
  const down = createInternetOutageSource({
    fetchImpl: async () => Response.json({}, { status: 502 }),
  });
  await assert.rejects(
    down.getSnapshot(),
    (error) => error.message === 'IODA HTTP 502' && error.retryable,
  );
  const odd = createInternetOutageSource({
    fetchImpl: async () => Response.json({ outages: 'x' }),
  });
  await assert.rejects(odd.getSnapshot(), /Malformed IODA response/);
});

function fakeScene() {
  const sets = [];
  const drawOf = () => ({
    shapes(spec) {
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
      sets.push(set);
      return set;
    },
  });
  return { sets, drawOf, frameOf: () => ({ requestRender() {} }) };
}

const testBoundaries = () =>
  createOutageBoundaries({
    loadPack: async (url) =>
      String(url).includes('countries') ? COUNTRY_PACK : REGION_PACK,
  });

test('the layer shades each placed outage by severity and counts the rest', async () => {
  const scene = fakeScene();
  const outages = normalizeOutageEvents([COUNTRY_EVENTS, REGION_EVENTS], {
    untilMs: NOW,
  });
  // A region the packs do not hold is listed but not drawn.
  outages.push({
    ...outages[0],
    id: 'region:1',
    code: '1',
    name: 'Atlantis',
  });
  const layer = createInternetOutagesLayer({
    source: {
      getSnapshot: async () => ({ outages, fetchedAt: NOW, stale: false }),
    },
    boundaries: testBoundaries(),
    now: () => NOW,
    drawOf: scene.drawOf,
    frameOf: scene.frameOf,
  });
  layer.init({});
  layer.enable();
  assert.equal(await layer.update(), true);
  const [set] = scene.sets;
  assert.equal(set.spec.clampTo, 'overlay');
  assert.equal(set.spec.pickable, true);
  assert.equal(set.show, true);
  // Countries first, mildest first, then regions on top.
  assert.deepEqual(
    set.items.map(({ id }) => id),
    [
      'internet-outage:country:FI#0',
      'internet-outage:country:ZW#0',
      'internet-outage:region:4156#0',
    ],
  );
  const [finland, zimbabwe] = set.items;
  assert.equal(zimbabwe.geometry.kind, 'polygon');
  assert.equal(zimbabwe.geometry.rings[0].length, 4);
  assert.deepEqual(zimbabwe.geometry.rings[0][0], { lon: 30, lat: -19 });
  // Ongoing outages are shaded more strongly than ended ones.
  assert.ok(zimbabwe.fill[3] > finland.fill[3]);
  const stats = layer.getStats();
  assert.equal(stats.count, 4);
  assert.equal(stats.unplaced, 1);
  assert.equal(stats.ongoing, 3);
  assert.deepEqual(stats.severities, {
    minor: 1,
    moderate: 0,
    major: 1,
    severe: 2,
  });
  const row = layer.getRowControls();
  assert.deepEqual(
    row.legend.map(({ label, count }) => [label, count]),
    [
      ['Severe', 2],
      ['Major', 1],
      ['Moderate', 0],
      ['Minor', 1],
    ],
  );
  assert.match(row.info, /3 ongoing of 4 in the last 24 h/);
  assert.match(row.info, /1 not on the map/);
  const records = layer.getAnalystRecords();
  const zw = records.find(({ id }) => id === 'country:ZW');
  assert.equal(zw.key, 'internet-outage:country:ZW#0');
  assert.equal(zw.name, 'Internet outage: Zimbabwe');
  assert.deepEqual(zw.signalsDropped, ['BGP', 'Active probing']);
  assert.match(zw.url, /\/country\/ZW\?/);
  assert.equal(layer.getAnalystRecords(1).length, 1);
  layer.disable();
  assert.equal(set.show, false);
  assert.deepEqual(layer.getAnalystRecords(), []);
  layer.destroy();
  assert.equal(set.disposed, true);
});

test('clicking a shaded area opens its card; activating it opens IODA', async () => {
  const scene = fakeScene();
  const outages = normalizeOutageEvents([COUNTRY_EVENTS], { untilMs: NOW });
  const entries = [];
  const opened = [];
  let onClick = null;
  const layer = createInternetOutagesLayer({
    source: {
      getSnapshot: async () => ({ outages, fetchedAt: NOW, stale: false }),
    },
    boundaries: testBoundaries(),
    now: () => NOW,
    drawOf: scene.drawOf,
    frameOf: scene.frameOf,
    overlayHost: {
      setEntries: (source, list) => entries.push({ source, list }),
      setVisible() {},
    },
    picking: {
      registerPickOwner() {},
      unregisterPickOwner() {},
      clickCard: () => null,
      resolvePickId: (hit) => hit.id,
      isOwnedByOtherLayer: () => false,
    },
    input: () => ({
      onClick(handler) {
        onClick = handler;
        return () => {
          onClick = null;
        };
      },
    }),
    openExternal: (url) => opened.push(url),
  });
  layer.init({});
  layer.enable();
  await layer.update();
  onClick({ topHit: { id: 'internet-outage:country:ZW#0' } });
  const card = entries.at(-1).list[0];
  assert.equal(entries.at(-1).source, 'internet-outages');
  assert.equal(card.title, 'Zimbabwe');
  assert.ok(card.details.includes('Signals dropped: BGP and Active probing'));
  card.activate();
  assert.match(
    opened[0],
    /^https:\/\/ioda\.inetintel\.cc\.gatech\.edu\/country\/ZW\?from=/,
  );
  // A click on empty ground closes it.
  onClick({ topHit: null });
  assert.deepEqual(entries.at(-1).list, []);
  layer.disable();
  assert.equal(onClick, null);
});

test('a failed refresh keeps the drawn outages; a refusal with none fails the enable', async () => {
  const scene = fakeScene();
  const outages = normalizeOutageEvents([COUNTRY_EVENTS], { untilMs: NOW });
  let failure = null;
  const warn = console.warn;
  console.warn = () => {};
  try {
    const layer = createInternetOutagesLayer({
      source: {
        getSnapshot: async () => {
          if (failure) throw failure;
          return { outages, fetchedAt: NOW, stale: false };
        },
      },
      boundaries: testBoundaries(),
      now: () => NOW,
      drawOf: scene.drawOf,
      frameOf: scene.frameOf,
    });
    layer.init({});
    layer.enable();
    failure = Object.assign(new Error('IODA HTTP 404'), { retryable: false });
    assert.equal(await layer.update(), false);
    failure = null;
    assert.equal(await layer.update(), true);
    failure = Object.assign(new Error('IODA HTTP 502'), { retryable: true });
    assert.equal(await layer.update(), true);
    assert.equal(scene.sets[0].items.length, 2);
    assert.equal(layer.getStats().error, 'IODA HTTP 502');
    assert.match(layer.getRowControls().info, /HTTP 502/);
  } finally {
    console.warn = warn;
  }
});
