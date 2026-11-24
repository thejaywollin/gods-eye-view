import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeColumnName,
  normalizeFossilCollections,
  normalizeMapUnit,
  normalizeStratUnits,
} from './records.js';
import { formatAgeRange, periodOfAge, periodOfSpan } from './timescale.js';
import { fossilQueryBoxes } from './fossils.js';
import { columnSummary, wrapLines } from './stratigraphy.js';

test('periods follow the ICS boundaries, the boundary age going to the younger period', () => {
  assert.equal(periodOfAge(0)?.id, 'quaternary');
  assert.equal(periodOfAge(66)?.id, 'paleogene');
  assert.equal(periodOfAge(66.1)?.id, 'cretaceous');
  assert.equal(periodOfAge(150)?.id, 'jurassic');
  assert.equal(periodOfAge(1200)?.id, 'precambrian');
  assert.equal(periodOfAge(-1), null);
  assert.equal(periodOfAge(Number.NaN), null);
  assert.equal(periodOfSpan(143.1, 154.8)?.id, 'jurassic');
  assert.equal(periodOfSpan(null, 100)?.id, 'cretaceous');
  assert.equal(periodOfSpan(null, null), null);
});

test('age ranges read youngest first with sensible precision', () => {
  assert.equal(formatAgeRange(0, 0.0117), '0–0.0117 Ma');
  assert.equal(formatAgeRange(66, 72.2), '66–72 Ma');
  assert.equal(formatAgeRange(1200, 1600), '1,200–1,600 Ma');
  assert.equal(formatAgeRange(5, 5), '5 Ma');
  assert.equal(formatAgeRange(null, null), '');
});

test('PBDB occurrences group into one record per collection', () => {
  const collections = normalizeFossilCollections({
    records: [
      {
        collection_no: '13341',
        accepted_name: 'Apatosaurus louisae',
        early_interval: 'Kimmeridgian',
        late_interval: 'Tithonian',
        max_ma: 154.8,
        min_ma: 143.1,
        lng: '-105.187332',
        lat: '39.653423',
        class: 'Saurischia',
        order: 'NO_ORDER_SPECIFIED',
        formation: 'Morrison',
        member: 'Brushy Basin',
        cc: 'US',
        state: 'Colorado',
        county: 'Jefferson',
      },
      {
        collection_no: '13341',
        accepted_name: 'Allosaurus fragilis',
        early_interval: 'Kimmeridgian',
        max_ma: 154.8,
        min_ma: 149.2,
        lng: '-105.187332',
        lat: '39.653423',
        class: 'Saurischia',
      },
      {
        collection_no: '13341',
        accepted_name: 'Apatosaurus louisae',
        lng: '-105.187332',
        lat: '39.653423',
      },
      { collection_no: '99', accepted_name: 'Nowhere', lng: 'x', lat: '1' },
    ],
  });
  assert.equal(collections.length, 1);
  const [site] = collections;
  assert.equal(site.id, '13341');
  assert.equal(site.occurrences, 3);
  assert.deepEqual(site.taxa, ['Apatosaurus louisae', 'Allosaurus fragilis']);
  assert.deepEqual(site.groups, ['Saurischia']);
  assert.equal(site.formation, 'Morrison');
  assert.equal(site.place, 'Jefferson, Colorado, US');
  assert.equal(site.maxMa, 154.8);
  assert.equal(site.minMa, 143.1);
  assert.equal(site.period, 'jurassic');
  assert.equal(normalizeFossilCollections({ error: 'x' }), null);
});

test('Macrostrat units sort youngest first and keep their main lithologies', () => {
  const units = normalizeStratUnits({
    success: {
      data: [
        {
          unit_id: 2,
          col_id: 498,
          unit_name: 'Pierre Shale',
          Fm: 'Pierre Shale',
          t_age: 75.05,
          b_age: 84.125,
          max_thick: 2135,
          min_thick: 960,
          lith: [
            { name: 'sandstone', prop: 0.2 },
            { name: 'shale', prop: 0.8 },
          ],
          environ: [{ name: 'delta front' }],
          pbdb_occurrences: 177,
        },
        {
          unit_id: 1,
          unit_name: 'Piney Creek Alluvium',
          t_age: 0,
          b_age: 0.0117,
        },
      ],
    },
  });
  assert.deepEqual(
    units.map((unit) => unit.name),
    ['Piney Creek Alluvium', 'Pierre Shale'],
  );
  assert.deepEqual(units[1].lithology, ['shale', 'sandstone']);
  assert.equal(units[1].period, 'cretaceous');
  assert.equal(units[1].fossilOccurrences, 177);
  assert.deepEqual(columnSummary(units), {
    thickness: 2135,
    fossils: 177,
    oldest: 84.125,
    count: 2,
  });
  assert.equal(normalizeStratUnits({}), null);
});

test('the most detailed geologic map unit wins', () => {
  const unit = normalizeMapUnit({
    success: {
      data: [
        { map_id: 1, name: 'Coarse', scale: 'tiny', t_age: 100, b_age: 145 },
        {
          map_id: 2,
          name: 'Dakota Group',
          scale: 'large',
          t_age: 100.5,
          b_age: 145,
          color: '#8CCD57',
        },
      ],
    },
  });
  assert.equal(unit.name, 'Dakota Group');
  assert.equal(unit.color, '#8CCD57');
  assert.equal(unit.period, 'cretaceous');
  assert.equal(normalizeMapUnit({ success: { data: [] } }), null);
  assert.equal(normalizeMapUnit('nope'), undefined);
  assert.equal(
    normalizeColumnName({
      success: { data: [{ col_name: 'Western Denver Basin' }] },
    }),
    'Western Denver Basin',
  );
});

test('fossil queries load only regional views and split at the antimeridian', () => {
  assert.equal(
    fossilQueryBoxes({ west: -120, south: 20, east: -60, north: 50 }),
    null,
  );
  assert.deepEqual(
    fossilQueryBoxes({ west: -106, south: 39, east: -104, north: 40 }),
    [{ west: -106, south: 39, east: -104, north: 40 }],
  );
  assert.deepEqual(
    fossilQueryBoxes({ west: 178, south: -40, east: -178, north: -36 }),
    [
      { west: 178, south: -40, east: 180, north: -36 },
      { west: -180, south: -40, east: -178, north: -36 },
    ],
  );
  assert.equal(fossilQueryBoxes(null), null);
});

test('card text wraps at words and marks a cut', () => {
  assert.deepEqual(wrapLines('short line', 3), ['short line']);
  const lines = wrapLines('one two three four five six seven eight', 2, 10);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.length <= 10));
  assert.ok(lines[1].endsWith('…'));
});
