import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aisClassOf,
  callSignText,
  decodeEta,
  decodeRateOfTurn,
  draughtMetres,
  hazardCategory,
  navStatusCode,
  navStatusName,
} from './aisFields.js';

test('navigational status: named codes, reserved codes kept unnamed, 15 is none', () => {
  assert.equal(navStatusName(0), 'Under way using engine');
  assert.equal(navStatusName(1), 'At anchor');
  assert.equal(navStatusName(5), 'Moored');
  assert.equal(navStatusName(7), 'Engaged in fishing');
  assert.equal(navStatusCode(9), 9);
  assert.equal(navStatusName(9), '');
  assert.equal(navStatusCode(15), null);
  assert.equal(navStatusCode(null), null);
  assert.equal(navStatusCode('3'), 3);
  assert.equal(navStatusCode(2.5), null);
});

test('rate of turn: the ROT indicator squared over 4.733, signed', () => {
  assert.deepEqual(decodeRateOfTurn(0), {
    degPerMin: 0,
    direction: 'none',
    fast: false,
  });
  // 4.733 * sqrt(10) ≈ 14.97: ROT 15 is about 10°/min to starboard.
  const starboard = decodeRateOfTurn(15);
  assert.equal(starboard.direction, 'starboard');
  assert.ok(Math.abs(starboard.degPerMin - 10) < 0.2);
  assert.equal(decodeRateOfTurn(-15).direction, 'port');
  // ±127: turning faster than 5° in 30 s, no rate given.
  assert.deepEqual(decodeRateOfTurn(127), {
    degPerMin: null,
    direction: 'starboard',
    fast: true,
  });
  // -128 is "not available".
  assert.equal(decodeRateOfTurn(-128), null);
  assert.equal(decodeRateOfTurn(null), null);
});

test('ETA: the year that puts it nearest now, not too far in the past', () => {
  const now = Date.UTC(2026, 11, 4, 12, 0); // 4 Dec 2026
  assert.equal(
    decodeEta({ Month: 12, Day: 6, Hour: 14, Minute: 30 }, now),
    Date.UTC(2026, 11, 6, 14, 30),
  );
  // Early January from December is next year's.
  assert.equal(
    decodeEta({ Month: 1, Day: 3, Hour: 8, Minute: 0 }, now),
    Date.UTC(2027, 0, 3, 8, 0),
  );
  // An ETA a month back stays this year: a passed ETA left standing.
  assert.equal(
    decodeEta({ Month: 11, Day: 2, Hour: 0, Minute: 0 }, now),
    Date.UTC(2026, 10, 2, 0, 0),
  );
  // Hour 24 and minute 60 are "not available": the day still counts.
  assert.equal(
    decodeEta({ Month: 12, Day: 10, Hour: 24, Minute: 60 }, now),
    Date.UTC(2026, 11, 10, 0, 0),
  );
  assert.equal(decodeEta({ Month: 0, Day: 0, Hour: 24, Minute: 60 }, now), null);
  assert.equal(decodeEta({ Month: 2, Day: 31, Hour: 1, Minute: 0 }, now), null);
  assert.equal(decodeEta(undefined, now), null);
});

test('hazardous cargo category from the ship type second digit', () => {
  assert.equal(hazardCategory(81), 'X');
  assert.equal(hazardCategory(82), 'Y');
  assert.equal(hazardCategory(83), 'Z');
  assert.equal(hazardCategory(84), 'OS');
  assert.equal(hazardCategory(71), 'X');
  assert.equal(hazardCategory(80), null);
  assert.equal(hazardCategory(89), null);
  // 3x and 5x are special craft: their second digit is no cargo category.
  assert.equal(hazardCategory(31), null);
  assert.equal(hazardCategory(52), null);
  assert.equal(hazardCategory('84'), 'OS');
  assert.equal(hazardCategory(''), null);
});

test('class, draught and call sign', () => {
  assert.equal(aisClassOf('PositionReport'), 'A');
  assert.equal(aisClassOf('ShipStaticData'), 'A');
  assert.equal(aisClassOf('StandardClassBPositionReport'), 'B');
  assert.equal(aisClassOf('StaticDataReport'), 'B');
  assert.equal(aisClassOf('AidsToNavigationReport'), null);
  assert.equal(draughtMetres(9.1), 9.1);
  assert.equal(draughtMetres(0), null);
  assert.equal(draughtMetres(30), null);
  assert.equal(callSignText(' pbxy@@'), 'PBXY');
  assert.equal(callSignText('@@@@@@@'), '');
  assert.equal(callSignText('0'), '');
});
