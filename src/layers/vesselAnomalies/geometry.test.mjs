// The land raster and the receiver-coverage grid the anomaly rules read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createLandMask,
  decodePackedRing,
  packPolygons,
  rasterizeLand,
} from './landMask.js';
import { createCoverageGrid } from './coverage.js';

const square = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];

test('a polygon with a hole is land around the hole and sea inside it', () => {
  const mask = createLandMask(
    rasterizeLand([[square(10, 10, 14, 14), square(11, 11, 13, 13)]]),
  );
  assert.equal(mask.isLand(10.5, 12), true);
  assert.equal(mask.isLand(12, 12), false, 'the hole');
  assert.equal(mask.isLand(9, 12), false);
  // Distances are cell centre to cell centre: within a cell (about 5.5 km).
  const toLand = mask.distanceKm(12, 9, { land: true, maxKm: 200 });
  assert.ok(Math.abs(toLand - 109) < 6, `${toLand}`);
  assert.equal(mask.distanceKm(12, 0, { land: true, maxKm: 100 }), Infinity);
  assert.equal(mask.distanceKm(10.5, 12, { land: true }), 0);
});

test('land crosses the antimeridian when its polygons are split there', () => {
  const mask = createLandMask(
    rasterizeLand([[square(178, -1, 180, 1)], [square(-180, -1, -178, 1)]]),
  );
  assert.equal(mask.isLand(0, 179.9), true);
  assert.equal(mask.isLand(0, -179.9), true);
  // The sea nearest a point just west of the line is found across it.
  assert.ok(mask.distanceKm(0, -177.9, { land: true, maxKm: 50 }) < 12);
});

test('packed rings decode as the admin packs encode them', () => {
  assert.deepEqual(decodePackedRing([1000, 2000, 5, -5], 3), [
    [1, 2],
    [1.005, 1.995],
  ]);
});

test('the bundled countries pack knows sea from land', () => {
  const pack = JSON.parse(
    readFileSync(
      new URL(
        '../../data/local_data/natural_earth/countries.json',
        import.meta.url,
      ),
    ),
  );
  const mask = createLandMask(rasterizeLand(packPolygons(pack)));
  assert.equal(mask.isLand(48.85, 2.35), true, 'Paris');
  assert.equal(mask.isLand(30, -40), false, 'mid-Atlantic');
  assert.equal(mask.isLand(52, 3.5), false, 'off Rotterdam');
  assert.ok(mask.distanceKm(52, 3.5, { land: true }) < 60);
});

test('coverage counts reports in whole hours between two times, around a cell', () => {
  const grid = createCoverageGrid();
  const hour = 3600;
  const t0 = 1_780_000_000 - (1_780_000_000 % hour);
  for (let i = 0; i < 10; i += 1) grid.record(10.2, 20.2, t0 + 2 * hour + i);
  grid.record(11.5, 20.2, t0 + 3 * hour); // the neighbouring cell
  grid.record(14, 20.2, t0 + 3 * hour); // too far
  assert.equal(grid.heardBetween(10.5, 20.5, t0 + 600, t0 + 5 * hour), 11);
  // The hour the vessel was last heard in is not counted.
  assert.equal(
    grid.heardBetween(10.5, 20.5, t0 + 2 * hour + 5, t0 + 5 * hour),
    1,
  );
  assert.equal(grid.heardBetween(10.5, 20.5, t0, t0 + hour), 0);
  // History older than the kept hours goes.
  grid.record(50, 50, t0 + 100 * hour);
  grid.prune();
  assert.equal(grid.size(), 1);
});
