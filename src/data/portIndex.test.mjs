import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createPortIndex,
  normalizeDestination,
  portStatus,
} from './portIndex.js';

const PACK = {
  ports: [
    [31140, 'Rotterdam', '', 'NLRTM', 'NL', 51.9, 4.4833, 'L'],
    [31110, 'Europoort', '', '', 'NL', 51.95, 4.1333, 'L'],
    [9240, 'Houston', '', 'USHOU', 'US', 29.75, -95.2833, 'L'],
    [35840, 'Port Of Le Havre', '', 'FRLEH', 'FR', 49.4833, 0.1167, 'L'],
    [16080, 'Los Angeles', 'San Pedro; Terminal Island', 'USLAX', 'US', 33.75, -118.25, 'L'],
    [50000, 'Keppel - (East Singapore)', 'Keppel Harbor', 'SGKEP', 'SG', 1.2833, 103.85, 'L'],
    [48276, 'Mina Jabal Ali', 'Mina Jebel Ali', 'AEJEA', 'AE', 25.0167, 55.05, 'L'],
    [7640, 'New York City', '', 'USNYC', 'US', 40.7, -74.0167, 'L'],
    // Two Portlands: the name alone is ambiguous.
    [18880, 'Portland', '', 'USPDX', 'US', 45.6, -122.6667, 'M'],
    [2580, 'Portland', '', 'USPWM', 'US', 43.65, -70.25, 'M'],
    [34500, 'Portland', '', 'GBPTL', 'GB', 50.5667, -2.4333, 'S'],
    [36900, 'Port-Vendres', '', 'FRPOV', 'FR', 42.5167, 3.1167, 'S'],
  ],
};
const index = createPortIndex(PACK);
const match = (text, options) => {
  const found = index.matchDestination(text, options);
  return found ? `${found.by}:${found.port.locode}` : null;
};

test('destination: UN/LOCODE written whole, spaced or hyphenated', () => {
  assert.equal(match('NLRTM'), 'locode:NLRTM');
  assert.equal(match('NL RTM'), 'locode:NLRTM');
  assert.equal(match('nl-rtm'), 'locode:NLRTM');
  // The index files Singapore under Keppel: the usual code still finds it.
  assert.equal(match('SGSIN'), 'locode:SGKEP');
  assert.equal(match('SG SIN EAST OPL'), 'locode:SGKEP');
});

test('destination: a passage names its last leg', () => {
  assert.equal(match('CNSHA>USLAX'), 'locode:USLAX');
  assert.equal(match('NLRTM > US HOU'), 'locode:USHOU');
});

test('destination: names, with country, filler and alternate names', () => {
  assert.equal(match('ROTTERDAM'), 'name:NLRTM');
  assert.equal(match('Rotterdam NL'), 'name:NLRTM');
  assert.equal(match('PILOT ROTTERDAM'), 'name:NLRTM');
  assert.equal(match('LE HAVRE'), 'name:FRLEH');
  assert.equal(match('NEW YORK'), 'name:USNYC');
  assert.equal(match('SAN PEDRO'), 'name:USLAX');
  assert.equal(match('JEBEL ALI'), 'name:AEJEA');
  assert.equal(match('SINGAPORE'), 'name:SGKEP');
  assert.equal(match('PORT VENDRES'), 'name:FRPOV');
});

test('destination: an ambiguous name takes the country given, else the nearest port', () => {
  assert.equal(match('PORTLAND GB'), 'name:GBPTL');
  assert.equal(match('PORTLAND', { near: { lat: 43.5, lon: -69.9 } }), 'name:USPWM');
  assert.equal(match('PORTLAND', { near: { lat: 46, lon: -124 } }), 'name:USPDX');
  // A country no Portland is in matches nothing rather than the wrong one.
  assert.equal(match('PORTLAND AU'), null);
});

test('destination: orders, fishing grounds and placeholders name no port', () => {
  for (const text of ['FOR ORDERS', 'TBA', 'fishing', 'AT SEA', '', '   ', 'PORT', '>'])
    assert.equal(match(text), null, text);
});

test('normalizeDestination folds case, accents and punctuation', () => {
  assert.equal(normalizeDestination('  Brême / Bremerhaven  '), 'BREME BREMERHAVEN');
  assert.equal(normalizeDestination('CN SHA>US LAX'), 'CN SHA>US LAX');
});

test('nearest port, by great-circle distance', () => {
  const [nearest] = index.nearest(51.96, 4.05);
  assert.equal(nearest.port.name, 'Europoort');
  assert.ok(nearest.km < 10);
  assert.deepEqual(index.nearest(0, -150), []);
  // Across the antimeridian the longitude window still finds it.
  const wrapped = createPortIndex({ ports: [[1, 'Suva', '', 'FJSUV', 'FJ', -18.13, 178.42, 'M']] });
  assert.equal(wrapped.nearest(-18.1, -179.9, { maxKm: 300 })[0]?.port.name, 'Suva');
});

test('port status: declared by the ship, or inferred from being still', () => {
  assert.deepEqual(portStatus({ km: 3, navStatus: 5, speedKn: 0 }), { status: 'in-port', declared: true });
  assert.deepEqual(portStatus({ km: 20, navStatus: 1, speedKn: 0.1 }), { status: 'at-anchorage', declared: true });
  assert.deepEqual(portStatus({ km: 2, navStatus: null, speedKn: 0.1 }), { status: 'in-port', declared: false });
  assert.deepEqual(portStatus({ km: 18, navStatus: 0, speedKn: 0.2, stillSec: 3600 }), {
    status: 'at-anchorage',
    declared: false,
  });
  // Still only a few minutes, far from the port: just the nearest one.
  assert.equal(portStatus({ km: 18, navStatus: 0, speedKn: 0.2, stillSec: 300 }).status, 'near');
  assert.equal(portStatus({ km: 2, navStatus: 0, speedKn: 12 }).status, 'near');
  assert.equal(portStatus({ km: 60, navStatus: 1, speedKn: 0 }).status, 'near');
});

test('the bundled World Port Index loads and answers', () => {
  const pack = JSON.parse(
    readFileSync(new URL('./local_data/world_port_index/ports.json', import.meta.url), 'utf8'),
  );
  assert.ok(pack.ports.length > 3500);
  assert.match(pack.meta.licence, /public domain/i);
  const bundled = createPortIndex(pack);
  assert.equal(bundled.matchDestination('NLRTM')?.port.name, 'Rotterdam');
  assert.equal(bundled.matchDestination('HOUSTON')?.port.locode, 'USHOU');
  for (const port of bundled.ports) {
    assert.ok(Math.abs(port.lat) <= 90 && Math.abs(port.lon) <= 180, port.name);
    assert.match(port.country, /^[A-Z]{2}$/, port.name);
  }
});
