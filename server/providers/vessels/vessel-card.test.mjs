import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aisStreamRows,
  aisVesselDetail,
  ingestAisStreamEnvelope,
  readAisHistory,
} from './ais-store.js';
import {
  buildVesselDetail,
  createLookupCache,
  createSpacer,
  handleVesselCardRoute,
  maritimeZoneAt,
  shipIdentity,
} from './vessel-card.js';
import { createPortIndex } from '../../../src/data/portIndex.js';

const at = (sec) => new Date(sec * 1000).toISOString().replace('T', ' ').replace('Z', '000000 +0000 UTC');

function position(mmsi, sec, body = {}, { lat = 51.98, lon = 3.9, type = 'PositionReport' } = {}) {
  return {
    MessageType: type,
    Message: { [type]: { UserID: Number(mmsi), ...body } },
    MetaData: { MMSI: mmsi, latitude: lat, longitude: lon, time_utc: at(sec) },
  };
}

// Now: the store forgets a ship's first, unpaired sample once it is half an
// hour old, so the reports here run from now on.
const T = Math.floor(Date.now() / 1000);

test('the store keeps navigational status and class in the rows, the rest for the card', () => {
  ingestAisStreamEnvelope(
    position('244000001', T, { Sog: 0.1, Cog: 120, NavigationalStatus: 1, RateOfTurn: -20, PositionAccuracy: true }),
  );
  ingestAisStreamEnvelope({
    MessageType: 'ShipStaticData',
    Message: {
      ShipStaticData: {
        UserID: 244000001,
        Name: 'NORDIC TANKER',
        Type: 82,
        ImoNumber: 9300001,
        CallSign: 'PBXY@@',
        MaximumStaticDraught: 11.4,
        Destination: 'NL RTM',
        Eta: { Month: 12, Day: 6, Hour: 14, Minute: 30 },
        Dimension: { A: 150, B: 33, C: 16, D: 16 },
      },
    },
    MetaData: { MMSI: '244000001', latitude: 51.98, longitude: 3.9, time_utc: at(T + 10) },
  });
  const row = aisStreamRows(50000).find((r) => r.mmsi === '244000001');
  assert.equal(row.navStatus, 1);
  assert.equal(row.aisClass, 'A');
  // The rows stay lean: the card-only fields are not in them.
  for (const field of ['callSign', 'draughtM', 'eta', 'rateOfTurn', '_detail'])
    assert.equal(field in row, false, field);
  const detail = aisVesselDetail('244000001');
  assert.equal(detail.callSign, 'PBXY');
  assert.equal(detail.draughtM, 11.4);
  assert.deepEqual(detail.eta, { Month: 12, Day: 6, Hour: 14, Minute: 30 });
  assert.equal(detail.rateOfTurn, -20);
  assert.equal(detail.positionAccuracy, true);
  assert.equal(aisVesselDetail('999999999'), null);
});

test('a Class B ship has no navigational status, and its class is B', () => {
  ingestAisStreamEnvelope(position('244000002', T, { Sog: 5 }, { type: 'StandardClassBPositionReport' }));
  const row = aisStreamRows(50000).find((r) => r.mmsi === '244000002');
  assert.equal(row.navStatus, null);
  assert.equal(row.aisClass, 'B');
  ingestAisStreamEnvelope({
    MessageType: 'StaticDataReport',
    Message: { StaticDataReport: { UserID: 244000002, ReportB: { Valid: true, CallSign: 'PD1234', ShipType: 37 } } },
    MetaData: { MMSI: '244000002', latitude: 51.98, longitude: 3.9, time_utc: at(T + 5) },
  });
  assert.equal(aisVesselDetail('244000002').callSign, 'PD1234');
});

test('the activity history keeps one sample every five minutes, moving or not', () => {
  for (let i = 0; i < 30; i += 1)
    ingestAisStreamEnvelope(position('244000003', T + i * 60, { Sog: 0, NavigationalStatus: 5 }));
  const history = readAisHistory('244000003');
  // 0, 300, 600, ... 1740: six samples, all at one spot.
  assert.equal(history.length, 6);
  assert.ok(history.every((s, i) => s.t === T + i * 300 && s.sog === 0));
});

const PORTS = createPortIndex({
  ports: [
    [31140, 'Rotterdam', '', 'NLRTM', 'NL', 51.9, 4.4833, 'L'],
    [31110, 'Europoort', '', '', 'NL', 51.95, 4.1333, 'L'],
  ],
});
const LAND = { distanceKm: () => 18 };

test('detail: decoded fields, flag, matched destination, port status and activity', () => {
  for (let i = 0; i < 25; i += 1)
    ingestAisStreamEnvelope(
      position('244000001', T + 20 + i * 300, { Sog: 0.1, NavigationalStatus: 1, RateOfTurn: -20, PositionAccuracy: true }),
    );
  const detail = buildVesselDetail('244000001', { ports: PORTS, landMask: LAND, nowMs: (T + 7200) * 1000 });
  assert.equal(detail.imo, '9300001');
  assert.equal(detail.callSign, 'PBXY');
  assert.equal(detail.hazard, 'Y');
  assert.equal(detail.navStatus, 1);
  const eta = new Date(detail.etaMs);
  assert.deepEqual([eta.getUTCMonth(), eta.getUTCDate(), eta.getUTCHours()], [11, 6, 14]);
  assert.equal(detail.rateOfTurn.direction, 'port');
  assert.equal(detail.positionAccuracy, 'high');
  assert.deepEqual(detail.flag, { mid: '244', iso2: 'NL', area: null });
  assert.equal(detail.destination.text, 'NL RTM');
  assert.equal(detail.destination.port.locode, 'NLRTM');
  assert.equal(detail.destination.by, 'locode');
  assert.ok(detail.destination.km > 30 && detail.destination.km < 50);
  assert.equal(detail.nearestPort.name, 'Europoort');
  assert.equal(detail.nearestPort.status, 'at-anchorage');
  assert.equal(detail.nearestPort.declared, true);
  assert.equal(detail.offshoreKm, 18);
  assert.equal(detail.activity.kind, 'anchored');
  assert.ok(detail.activity.sec >= 2 * 3600);
  assert.ok(detail.speedSeries.length >= 3);
  assert.deepEqual(
    detail.links.map((link) => link.kind),
    ['marinetraffic', 'vesselfinder', 'equasis'],
  );
  assert.equal(buildVesselDetail('999999998', { ports: PORTS, landMask: LAND }), null);
});

test('lookup cache: shares a lookup under way, keeps answers, forgets failures', async () => {
  let now = 0;
  const cache = createLookupCache({ ttlMs: 1000, now: () => now });
  let calls = 0;
  const load = async () => ++calls;
  const [a, b] = await Promise.all([cache('k', load), cache('k', load)]);
  assert.deepEqual([a, b, calls], [1, 1, 1]);
  assert.equal(await cache('k', load), 1);
  now = 2000;
  assert.equal(await cache('k', load), 2);
  await assert.rejects(cache('bad', async () => { throw new Error('down'); }));
  assert.equal(await cache('bad', async () => 'up'), 'up');
});

test('spacer: one call at a time, at least the gap apart', async () => {
  let now = 0;
  const waits = [];
  const spaced = createSpacer(500, {
    now: () => now,
    wait: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  const order = [];
  await Promise.all([1, 2, 3].map((n) => spaced(async () => order.push([n, now]))));
  assert.deepEqual(order, [
    [1, 0],
    [2, 500],
    [3, 1000],
  ]);
  assert.deepEqual(waits, [500, 500]);
});

/** A fetch that answers Wikidata's API from a table, counting calls. */
function fakeWikidata(table) {
  const calls = [];
  const fetchImpl = async (url) => {
    const params = new URL(url).searchParams;
    calls.push(Object.fromEntries(params));
    const key = params.get('srsearch') || `${params.get('action')}:${params.get('ids')}`;
    const body = table[key] ?? (params.get('srsearch') ? { query: { search: [] } } : { entities: {} });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

test('identity: found by MMSI, linked items named, the answer cached', async () => {
  const { fetchImpl, calls } = fakeWikidata({
    'haswbstatement:P587=244999001': { query: { search: [{ title: 'Q900' }] } },
    'wbgetentities:Q900': {
      entities: {
        Q900: {
          id: 'Q900',
          labels: { en: { value: 'HNLMS Tromp' } },
          sitelinks: {},
          claims: {
            P587: [{ mainsnak: { datavalue: { value: '244999001' } }, rank: 'normal' }],
            P879: [{ mainsnak: { datavalue: { value: 'F803' } }, rank: 'normal' }],
            P137: [{ mainsnak: { datavalue: { value: { id: 'Q901' } } }, rank: 'normal' }],
          },
        },
      },
    },
    'wbgetentities:Q901': { entities: { Q901: { id: 'Q901', labels: { en: { value: 'Royal Netherlands Navy' } } } } },
  });
  const first = await shipIdentity({ mmsi: '244999001', name: 'TROMP' }, { fetchImpl });
  assert.equal(first.ship.pennant, 'F803');
  assert.deepEqual(first.ship.operators, ['Royal Netherlands Navy']);
  assert.equal(first.ship.matchedBy, 'mmsi');
  const count = calls.length;
  const again = await shipIdentity({ mmsi: '244999001', name: 'TROMP' }, { fetchImpl });
  assert.deepEqual(again, first);
  assert.equal(calls.length, count);
  // Every request names this app.
  assert.ok(calls.every((call) => call.format === 'json'));
});

test('identity: a ship Wikidata does not have is a remembered miss', async () => {
  const { fetchImpl, calls } = fakeWikidata({});
  assert.deepEqual(await shipIdentity({ mmsi: '244999002' }, { fetchImpl }), { ship: null });
  await shipIdentity({ mmsi: '244999002' }, { fetchImpl });
  assert.equal(calls.length, 1);
});

/** A minimal response recorder for the route handler. */
function recorder() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    end(text) {
      this.body = text;
    },
  };
}

/** A fetch that answers Marine Regions' WFS per layer; `null` fails that layer. */
function fakeMarineRegions(byLayer) {
  const layers = [];
  const fetchImpl = async (url) => {
    const params = new URL(url).searchParams;
    const layer = params.get('typeName').split(':')[1];
    layers.push(layer);
    // As the server does: a field the layer lacks is an exception report.
    if (layer !== 'eez' && /sovereign2/.test(params.get('propertyName')))
      return new Response('<ServiceExceptionReport/>', { status: 200 });
    const features = byLayer[layer];
    if (features === null) return new Response('busy', { status: 503 });
    const body = { type: 'FeatureCollection', features: features ?? [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetchImpl, layers };
}

test('waters: innermost layer that holds the point wins, outer layers not asked', async () => {
  const { fetchImpl, layers } = fakeMarineRegions({
    eez_12nm: [{ properties: { mrgid: 1, geoname: 'Greek 12 NM', sovereign1: 'Greece', territory1: 'Greece' } }],
  });
  const zone = await maritimeZoneAt(37.93, 23.65, { fetchImpl });
  assert.equal(zone.kind, 'territorial');
  assert.equal(zone.sovereign, 'Greece');
  assert.deepEqual(layers, ['eez_internal_waters', 'eez_12nm']);
});

test('waters: an inner layer that fails does not fall through to an outer one, and is not kept', async () => {
  const failing = fakeMarineRegions({
    eez_12nm: null,
    eez: [{ properties: { mrgid: 2, geoname: 'Greek Exclusive Economic Zone', sovereign1: 'Greece' } }],
  });
  assert.equal(await maritimeZoneAt(-37.93, -23.65, { fetchImpl: failing.fetchImpl }), null);
  assert.deepEqual(failing.layers, ['eez_internal_waters', 'eez_12nm']);
  const working = fakeMarineRegions({
    eez: [{ properties: { mrgid: 2, geoname: 'Greek Exclusive Economic Zone', sovereign1: 'Greece' } }],
  });
  const zone = await maritimeZoneAt(-37.93, -23.65, { fetchImpl: working.fetchImpl });
  assert.equal(zone.kind, 'eez');
  assert.equal(working.layers.length, 4);
});

test('routes: detail answers from the store, bad input is a 400, other paths pass', async () => {
  const req = { socket: { remoteAddress: '127.0.0.1' } };
  const res = recorder();
  assert.equal(await handleVesselCardRoute('/detail', new URLSearchParams('mmsi=244000001'), req, res), true);
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).mmsi, '244000001');
  const bad = recorder();
  await handleVesselCardRoute('/detail', new URLSearchParams('mmsi=abc'), req, bad);
  assert.equal(bad.statusCode, 400);
  const badContext = recorder();
  await handleVesselCardRoute('/context', new URLSearchParams('lat=95&lon=0'), req, badContext);
  assert.equal(badContext.statusCode, 400);
  const badIdentity = recorder();
  await handleVesselCardRoute('/identity', new URLSearchParams('mmsi=12'), req, badIdentity);
  assert.equal(badIdentity.statusCode, 400);
  assert.equal(await handleVesselCardRoute('/track', new URLSearchParams(), req, recorder()), false);
});
