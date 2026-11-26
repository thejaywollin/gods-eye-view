import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearCondoCache,
  isCondoBillingLot,
  loadCondo,
  readTotals,
  readUnits,
  unitsQuery,
} from './nycCondo.js';

const building = { borough: 3, block: 959, lot: 7504 };

test('a condo building is its billing lot, 7501–7599', () => {
  assert.equal(isCondoBillingLot(building), true);
  assert.equal(isCondoBillingLot({ ...building, lot: 34 }), false);
  assert.equal(isCondoBillingLot({ ...building, lot: 1301 }), false);
  assert.equal(isCondoBillingLot(null), false);
});

test('units are asked for by block, condo number and year, and read one per lot', () => {
  assert.equal(
    new URL(unitsQuery(building, '302847', 2027)).searchParams.get('$where'),
    "boro='3' AND block=959 AND condo_number='302847' AND year='2027' AND lot<7500",
  );
  assert.deepEqual(
    readUnits([
      {
        lot: '1302',
        aptno: '2',
        owner: 'UNAVAILABLE OWNER',
        period: '1',
        finmkttot: '0',
        curmkttot: '548775',
        curacttot: '246949',
      },
      {
        lot: '1301',
        aptno: '1',
        owner: 'BILLER, DANIEL',
        period: '1',
        finmkttot: '0',
        curmkttot: '1',
        curacttot: '1',
      },
      {
        lot: '1301',
        aptno: '1',
        owner: 'BILLER, DANIEL',
        period: '3',
        finmkttot: '1010830',
        finacttot: '454874',
      },
    ]),
    [
      {
        lot: 1301,
        apartment: '1',
        owner: 'BILLER, DANIEL',
        marketValue: 1010830,
        assessedValue: 454874,
      },
      {
        lot: 1302,
        apartment: '2',
        owner: null,
        marketValue: 548775,
        assessedValue: 246949,
      },
    ],
  );
  assert.deepEqual(
    readTotals([
      {
        year: '2027',
        market: '2710000',
        assessed: '1219501',
        land: '135001',
        units: '4',
      },
    ]).map(({ year, marketValue, totalValue, units }) => [
      year,
      marketValue,
      totalValue,
      units,
    ]),
    [[2027, 2710000, 1219501, 4]],
  );
});

test('a building loads its condo number, then its latest units and yearly totals; no number is no condo', async () => {
  clearCondoCache();
  const fetchImpl = async (url) => {
    const select = new URL(url).searchParams.get('$select');
    const body =
      select === 'condo_number'
        ? [{ condo_number: '302847' }]
        : select.startsWith('max(')
          ? [{ year: '2027' }]
          : select.startsWith('year,')
            ? [
                {
                  year: '2027',
                  market: '2710000',
                  assessed: '1219501',
                  units: '4',
                },
              ]
            : [
                {
                  lot: '1301',
                  aptno: '1',
                  owner: 'BILLER, DANIEL',
                  period: '3',
                  finmkttot: '1010830',
                  finacttot: '454874',
                },
              ];
    return { ok: true, json: async () => body };
  };
  const condo = await loadCondo(building, { fetchImpl });
  assert.equal(condo.condoNumber, '302847');
  assert.equal(condo.year, 2027);
  assert.equal(condo.units[0].owner, 'BILLER, DANIEL');
  assert.equal(condo.totals[0].marketValue, 2710000);
  clearCondoCache();
  assert.equal(
    await loadCondo(building, {
      fetchImpl: async () => ({ ok: true, json: async () => [] }),
    }),
    null,
  );
  clearCondoCache();
});
