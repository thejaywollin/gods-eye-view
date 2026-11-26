import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bblOf,
  clearSaleHistoryCache,
  deedsQuery,
  legalsQuery,
  loadSaleHistory,
  lotCountsQuery,
  ownersFromSales,
  partiesQuery,
  readSales,
} from './acris.js';
import { libraryEntry } from './catalog.js';
import { parcelFacts, parcelOf } from './parcel.js';

test('a BBL reads only for a New York City lot', () => {
  assert.deepEqual(bblOf({ swis: '610100', bbl: '3025170035' }), {
    borough: 3,
    block: 2517,
    lot: 35,
  });
  // Upstate SBLs are not BBLs, whatever their digits.
  assert.equal(bblOf({ swis: '140200', bbl: '3025170035' }), null);
  assert.equal(bblOf({ swis: '610100', bbl: '0590100001012000' }), null);
  assert.equal(bblOf({ swis: '610100', bbl: '3000000000' }), null);
  assert.equal(bblOf({ swis: '610100', bbl: null }), null);
});

test('the statewide entry maps NYC lots to their BBL and shows it as the parcel id', () => {
  const parcel = parcelOf(libraryEntry('nys-tax-parcels'), {
    PARCEL_ADDR: '710 PRESIDENT STREET',
    SWIS: '610100',
    PRINT_KEY: null,
    SBL: '3011570035',
  });
  assert.equal(parcel.sales, 'nyc-acris');
  assert.deepEqual(bblOf(parcel), { borough: 3, block: 1157, lot: 35 });
  assert.equal(
    parcelFacts(parcel).find(({ field }) => field === 'parcelId').value,
    '3-01157-0035',
  );
});

test('the queries name the lot, the deed types and the documents', () => {
  const bbl = { borough: 3, block: 2517, lot: 35 };
  assert.equal(
    new URL(legalsQuery(bbl)).searchParams.get('$where'),
    'borough=3 AND block=2517 AND lot=35',
  );
  const deeds = new URL(deedsQuery(['A1', "B'2"])).searchParams.get('$where');
  assert.match(deeds, /^document_id in\('A1','B''2'\) AND doc_type in\(/);
  assert.match(deeds, /'DEED, RC'/);
  assert.doesNotMatch(deeds, /'MLEA'|'MTGE'|'LEAS'/);
  assert.match(
    new URL(partiesQuery(['A1'])).searchParams.get('$where'),
    /party_type in\('1','2'\)$/,
  );
  assert.equal(
    new URL(lotCountsQuery(['A1'])).searchParams.get('$group'),
    'document_id,borough,block,lot',
  );
});

test('sales join deeds, parties and lots: newest first, one per document, no $0 prices', () => {
  const sales = readSales(
    [
      {
        document_id: 'D1',
        doc_type: 'DEEDO',
        document_date: '2002-12-30T00:00:00.000',
        recorded_datetime: '2003-01-16T00:00:00.000',
        document_amt: '2220000.00',
        percent_trans: '0',
      },
      {
        document_id: 'D1',
        doc_type: 'DEEDO',
        document_date: '2002-12-30T00:00:00.000',
        document_amt: '2220000',
      },
      {
        document_id: 'D2',
        doc_type: 'DEED',
        document_date: '2012-04-05T00:00:00.000',
        document_amt: '0.00',
        percent_trans: '50',
      },
      {
        document_id: 'M1',
        doc_type: 'MTGE',
        document_date: '2013-01-01T00:00:00.000',
        document_amt: '900000',
      },
    ],
    [
      { document_id: 'D1', party_type: '1', name: '500 KINGSLAND ASSOC, LLC' },
      { document_id: 'D1', party_type: '1', name: '500 KINGSLAND ASSOC., LLC' },
      { document_id: 'D1', party_type: '2', name: 'ALLOCCO REALTY' },
      { document_id: 'D2', party_type: '3', name: 'A WITNESS' },
    ],
    [
      { document_id: 'D1', borough: '3', block: '2517', lot: '35' },
      { document_id: 'D1', borough: '3', block: '2517', lot: '27' },
      { document_id: 'D1', borough: '3', block: '2517', lot: '27' },
    ],
  );
  assert.deepEqual(
    sales.map(({ id, amount, lots, percent }) => [id, amount, lots, percent]),
    [
      ['D2', null, 1, 50],
      ['D1', 2220000, 2, null],
    ],
  );
  assert.deepEqual(sales[1].sellers, ['500 KINGSLAND ASSOC, LLC']);
  assert.deepEqual(sales[1].buyers, ['ALLOCCO REALTY']);
  assert.deepEqual(sales[0].buyers, []);
  assert.equal(sales[1].date, '2002-12-30');
  assert.equal(sales[1].typeName, 'Deed, other');
});

test('a lot is looked up once, through legals, deeds, then parties and lots; a failure tries again', async () => {
  clearSaleHistoryCache();
  const asked = [];
  let fail = true;
  let busyOnce = false;
  const fetchImpl = async (url) => {
    const { pathname, searchParams } = new URL(url);
    asked.push(pathname);
    if (fail) return { ok: false, status: 503 };
    if (busyOnce) {
      busyOnce = false;
      return { ok: false, status: 503 };
    }
    const where = searchParams.get('$where');
    let body = [];
    if (pathname.endsWith('8h5j-fqxa.json') && where.startsWith('borough'))
      body = [{ document_id: 'D1' }, { document_id: 'L1' }];
    else if (pathname.endsWith('bnx9-e6tj.json'))
      body = [
        {
          document_id: 'D1',
          doc_type: 'DEED',
          document_date: '2020-01-02T00:00:00.000',
          document_amt: '500000',
        },
      ];
    else if (pathname.endsWith('636b-3b5g.json'))
      body = [{ document_id: 'D1', party_type: '2', name: 'BUYER LLC' }];
    else body = [{ document_id: 'D1', borough: '1', block: '1', lot: '1' }];
    return { ok: true, json: async () => body };
  };
  const bbl = { borough: 1, block: 1, lot: 1 };
  // Busy answers are tried twice more before the lookup fails.
  await assert.rejects(
    loadSaleHistory(bbl, { fetchImpl, retryDelaysMs: [0, 0] }),
    /503/,
  );
  assert.equal(asked.length, 3);
  fail = false;
  busyOnce = true;
  asked.length = 0;
  const sales = await loadSaleHistory(bbl, {
    fetchImpl,
    retryDelaysMs: [0, 0],
  });
  assert.equal(sales.length, 1);
  assert.equal(sales[0].amount, 500000);
  assert.deepEqual(sales[0].buyers, ['BUYER LLC']);
  // One busy answer, retried, then legals, deeds, parties and lots.
  assert.equal(asked.length, 5);
  await loadSaleHistory(bbl, { fetchImpl });
  assert.equal(asked.length, 5);
  clearSaleHistoryCache();
});

test('a condo building asks for all its units at once, and each deed names its unit', () => {
  assert.equal(
    new URL(
      legalsQuery({ borough: 3, block: 959, lot: 7504 }, [1301, 1302]),
    ).searchParams.get('$where'),
    'borough=3 AND block=959 AND lot in(1301,1302)',
  );
  const [sale] = readSales(
    [
      {
        document_id: 'D1',
        doc_type: 'DEED',
        document_date: '2021-09-15T00:00:00.000',
        document_amt: '1505000',
      },
    ],
    [],
    [],
    [
      { document_id: 'D1', lot: '1303' },
      { document_id: 'D1', lot: '1303' },
    ],
  );
  assert.deepEqual(sale.namedLots, [1303]);
});

test('owners follow the deeds: buyers own until the next deed, a correction deed is one ownership', () => {
  const chain = ownersFromSales([
    {
      date: '2012-04-05',
      amount: 1730000,
      buyers: ['ROERAADE, PAUL'],
      sellers: ['BROOKS, KENNETH C'],
    },
    {
      date: '2001-06-01',
      amount: null,
      buyers: ['BROOKS, KENNETH C'],
      sellers: ['B'],
    },
    {
      date: '2001-05-01',
      amount: 400000,
      buyers: ['BROOKS, KENNETH C.'],
      sellers: ['MORRIS, GEORGE'],
    },
    { date: '1999-01-01', amount: null, buyers: [], sellers: ['X'] },
  ]);
  assert.deepEqual(
    chain.map(({ owners, since, until, price }) => [
      owners.join(),
      since,
      until,
      price,
    ]),
    [
      ['ROERAADE, PAUL', '2012-04-05', null, 1730000],
      ['BROOKS, KENNETH C.', '2001-05-01', '2012-04-05', 400000],
    ],
  );
});
