import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arcgisLotQuery,
  decSitesQuery,
  inLot,
  lotShape,
  runSiteCheck,
  siteContextChecks,
} from './siteContext.js';

// A GeoJSON lot: its outer ring anticlockwise, with an anticlockwise hole.
const lot = [
  [
    [-79.042, 43.1235],
    [-79.0414, 43.1235],
    [-79.0414, 43.124],
    [-79.042, 43.124],
    [-79.042, 43.1235],
  ],
  [
    [-79.0418, 43.1237],
    [-79.0417, 43.1237],
    [-79.0417, 43.1238],
    [-79.0418, 43.1238],
    [-79.0418, 43.1237],
  ],
];
const signedArea = (ring) =>
  ring
    .slice(0, -1)
    .reduce(
      (sum, [x, y], i) => sum + x * ring[i + 1][1] - ring[i + 1][0] * y,
      0,
    );
const check = (id) => siteContextChecks('nys-reuse').find((c) => c.id === id);

test('a lot goes to ArcGIS with its outer ring clockwise and its holes anticlockwise', () => {
  const shape = lotShape(lot);
  assert.ok(signedArea(shape.rings[0]) < 0);
  assert.ok(signedArea(shape.rings[1]) > 0);
  assert.deepEqual(shape.bbox, [-79.042, 43.1235, -79.0414, 43.124]);
  assert.ok(Math.abs(shape.centre.lat - 43.12375) < 1e-9);
  assert.ok(shape.radiusM > 30 && shape.radiusM < 40, String(shape.radiusM));
  assert.equal(lotShape([]), null);
  assert.equal(lotShape([[[0, 0]]]), null);
});

test('a lot outline too detailed to send becomes its bounding box', () => {
  const ring = Array.from({ length: 400 }, (_, i) => {
    const a = (2 * Math.PI * i) / 399;
    return [-79 + 0.001 * Math.cos(a), 43 + 0.001 * Math.sin(a)];
  });
  ring[399] = ring[0];
  const shape = lotShape([ring]);
  assert.equal(shape.rings.length, 1);
  assert.equal(shape.rings[0].length, 5);
  assert.ok(signedArea(shape.rings[0]) < 0);
});

test('inLot is inside the outer ring and outside every hole', () => {
  const shape = lotShape(lot);
  assert.equal(inLot(shape, -79.0415, 43.1236), true);
  assert.equal(inLot(shape, -79.04175, 43.12375), false);
  assert.equal(inLot(shape, -79.05, 43.1236), false);
  assert.equal(inLot(shape, undefined, 43.1236), false);
});

test('an ArcGIS lot query posts the outline, or its box, as a form', () => {
  const shape = lotShape(lot);
  const polygon = arcgisLotQuery('https://example.org/FeatureServer/0', shape, {
    where: "A = 'B'",
    distanceM: 250,
    points: true,
  });
  assert.equal(polygon.url, 'https://example.org/FeatureServer/0/query');
  assert.equal(polygon.body.get('geometryType'), 'esriGeometryPolygon');
  assert.deepEqual(JSON.parse(polygon.body.get('geometry')).rings, shape.rings);
  assert.equal(polygon.body.get('where'), "A = 'B'");
  assert.equal(polygon.body.get('distance'), '250');
  assert.equal(polygon.body.get('returnGeometry'), 'true');
  // A record count makes huge layers sort before answering.
  assert.equal(polygon.body.get('resultRecordCount'), null);
  const box = arcgisLotQuery('https://example.org/FeatureServer/0', shape, {
    envelope: true,
    centroids: true,
  });
  assert.equal(box.body.get('geometryType'), 'esriGeometryEnvelope');
  assert.equal(box.body.get('geometry'), '-79.042,43.1235,-79.0414,43.124');
  assert.equal(box.body.get('returnCentroid'), 'true');
});

test('DEC sites are asked for within a circle around the lot', () => {
  const url = new URL(decSitesQuery(lotShape(lot), 280.4));
  assert.equal(url.host, 'data.ny.gov');
  assert.match(
    url.searchParams.get('$where'),
    /^within_circle\(georeference, 43\.123750, -79\.041700, 280\)$/,
  );
});

test('the nys-reuse set reads each service the card names', () => {
  assert.deepEqual(
    siteContextChecks('nys-reuse').map(({ id }) => id),
    [
      'flood',
      'structures',
      'historicBuilding',
      'historicDistrict',
      'creditTract',
      'opportunityZone',
      'qct',
      'decSites',
      'brownfields',
      'superfund',
    ],
  );
  assert.deepEqual(siteContextChecks('elsewhere'), []);
});

test('flood zones list once each, the hazard first', () => {
  const items = check('flood').read({
    features: [
      { attributes: { FLD_ZONE: 'X', SFHA_TF: 'F' } },
      { attributes: { FLD_ZONE: 'AE', SFHA_TF: 'T' } },
      { attributes: { FLD_ZONE: 'X', SFHA_TF: 'F' } },
    ],
  });
  assert.deepEqual(
    items.map(({ text, hazard }) => [text, hazard]),
    [
      ['AE', true],
      ['X', false],
    ],
  );
});

test('buildings count only footprints centred in the lot', () => {
  const shape = lotShape(lot);
  const [item] = check('structures').read(
    {
      features: [
        {
          attributes: { SQFEET: 1000, HEIGHT: 9, PRIM_OCC: 'Warehouse' },
          centroid: { x: -79.0415, y: 43.1236 },
        },
        {
          attributes: { SQFEET: 500, HEIGHT: 0, OCC_CLS: 'Commercial' },
          centroid: { x: -79.0419, y: 43.1239 },
        },
        // Next door: its box overlaps the lot's.
        { attributes: { SQFEET: 9999 }, centroid: { x: -79.041, y: 43.1236 } },
      ],
    },
    shape,
  );
  assert.equal(item.count, 2);
  assert.equal(item.areaSqFt, 1500);
  assert.equal(item.heightM, 9);
  assert.equal(item.detail, 'Warehouse, Commercial');
  assert.deepEqual(check('structures').read({ features: [] }, shape), []);
});

test('nearby EPA sites sort by distance and several on one point read as approximate', () => {
  const shape = lotShape(lot);
  const items = check('brownfields').read(
    {
      features: [
        {
          attributes: { primary_name: 'FAR', location_address: '1 Far St' },
          geometry: { x: -79.04, y: 43.1237 },
        },
        {
          attributes: { primary_name: 'OFFICE A' },
          geometry: { x: -79.0416, y: 43.1237 },
        },
        {
          attributes: { primary_name: 'OFFICE B' },
          geometry: { x: -79.0416, y: 43.1237 },
        },
      ],
    },
    shape,
  );
  assert.deepEqual(
    items.map(({ text, approximate }) => [text, approximate]),
    [
      ['OFFICE A', true],
      ['OFFICE B', true],
      ['FAR', false],
    ],
  );
  assert.equal(items[2].detail, '1 Far St');
  assert.ok(items[2].distanceM > 100);
});

test('DEC sites group their operable units and name program and class', () => {
  const items = check('decSites').read(
    [
      {
        program_number: 'C1',
        program_facility_name: 'Site',
        program_type: 'BCP',
        siteclass: 'C',
        latitude: '43.1237',
        longitude: '-79.0417',
      },
      {
        program_number: 'C1',
        program_facility_name: 'Site',
        program_type: 'BCP',
        siteclass: 'C',
        latitude: '43.1237',
        longitude: '-79.0417',
      },
      {
        program_number: 'H2',
        program_facility_name: 'Dump',
        program_type: 'HW',
        siteclass: '02',
      },
    ],
    lotShape(lot),
  );
  assert.equal(items.length, 2);
  assert.deepEqual(
    [items[0].words, items[0].detail],
    ['Brownfield Cleanup', 'Completed'],
  );
  assert.equal(items[1].detail, 'Class 2: significant threat');
  assert.throws(() => check('decSites').read({ error: 'x' }, lotShape(lot)));
});

test('a check posts ArcGIS queries, caps its items and fails on a refusal', async () => {
  const shape = lotShape(lot);
  const seen = [];
  const answer = (body) => async (url, options) => {
    seen.push([url, options]);
    return { ok: true, json: async () => body };
  };
  const many = {
    features: Array.from({ length: 7 }, (_, i) => ({
      attributes: { USNName: `B${i}`, EligibilityDesc: 'Listed' },
    })),
  };
  const result = await runSiteCheck(check('historicBuilding'), shape, {
    fetchImpl: answer(many),
  });
  assert.equal(result.items.length, 5);
  assert.equal(result.more, 2);
  assert.equal(
    result.items[0].words,
    'Listed on the State or National Register',
  );
  assert.equal(seen[0][1].method, 'POST');
  assert.ok(seen[0][1].signal instanceof AbortSignal);
  await runSiteCheck(check('decSites'), shape, { fetchImpl: answer([]) });
  assert.equal(seen[1][1].method, undefined);
  await assert.rejects(
    runSiteCheck(check('qct'), shape, {
      fetchImpl: answer({ error: { code: 400, message: '' } }),
    }),
  );
  await assert.rejects(
    runSiteCheck(check('qct'), shape, {
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }),
    /503/,
  );
});
