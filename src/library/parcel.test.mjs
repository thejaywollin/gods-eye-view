import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryEntry } from './catalog.js';
import {
  assessmentHistoryUrl,
  buildingFacts,
  clearAssessmentHistoryCache,
  loadAssessmentHistory,
  mailingAddressOf,
  mailsElsewhere,
  parcelFacts,
  ownershipFromRolls,
  parcelOf,
  readAssessmentHistory,
  readNycAssessment,
} from './parcel.js';

const statewide = libraryEntry('nys-tax-parcels');
const niagara = libraryEntry('niagara-county-parcels');

test('a statewide lot reads through its entry mapping', () => {
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: '30 Court St',
    MUNI_NAME: 'Buffalo',
    SWIS: '140200',
    PRINT_KEY: '111.53-3-3.1',
    PRIMARY_OWNER: '4628 Group Inc',
    PROP_CLASS: '438',
    LAND_AV: 358100,
    TOTAL_AV: 439100,
    FULL_MARKET_VAL: 439100,
    ACRES: 0.61,
    YR_BLT: 0,
    FRONT: 0,
    DEPTH: 120,
  });
  assert.equal(parcel.address, '30 Court St');
  assert.equal(parcel.totalValue, 439100);
  // Unrecorded, not zero.
  assert.equal(parcel.yearBuilt, null);
  assert.equal(parcel.frontage, null);
  assert.equal(parcel.history, 'nys-assessment-rolls');
});

test('a Niagara lot joins its house number and street, and blank fields read as unknown', () => {
  const parcel = parcelOf(niagara, {
    PrclNumb: '727',
    PrclStreet: 'Main St',
    SwisCode: '291100',
    PrintKey: '159.13-1-1',
    PropClsite: '464',
    PropertyClassDescription: 'Office Building',
    ZoneCode: ' ',
    SaleDate: ' ',
    SalePrice: 0,
    TotAssess: '310000',
  });
  assert.equal(parcel.address, '727 Main St');
  assert.equal(parcel.zoning, null);
  assert.equal(parcel.saleDate, null);
  assert.equal(parcel.salePrice, null);
  assert.equal(parcel.totalValue, 310000);
});

test('without SWIS and print key there is no history to join', () => {
  assert.equal(parcelOf(statewide, { PARCEL_ADDR: '1 Main St' }).history, null);
  assert.equal(parcelOf(libraryEntry('fema-usa-structures'), {}), null);
});

test('the rolls request quotes its values for SoQL', () => {
  const url = new URL(assessmentHistoryUrl('140200', "11'1.5/Z"));
  assert.equal(
    url.origin + url.pathname,
    'https://data.ny.gov/resource/7vem-aaz7.json',
  );
  assert.equal(
    url.searchParams.get('$where'),
    "swis_code='140200' AND print_key_code='11''1.5/Z'",
  );
  assert.equal(url.searchParams.get('$order'), 'roll_year');
});

test('history keeps one row per roll year, oldest first, and flags a 15% drop', () => {
  const history = readAssessmentHistory([
    {
      roll_year: '2024',
      assessment_total: '164500',
      full_market_value: '170000',
    },
    {
      roll_year: '2023',
      assessment_total: '310000',
      full_market_value: '320000',
    },
    { roll_year: '2024', assessment_total: '1' },
    { roll_year: '23', assessment_total: '5' },
    { roll_year: '2025', assessment_total: '160000' },
  ]);
  assert.deepEqual(
    history.map(({ year, totalValue, dropped }) => [year, totalValue, dropped]),
    [
      [2023, 310000, false],
      [2024, 164500, true],
      [2025, 160000, false],
    ],
  );
  assert.equal(history[0].change, null);
  assert.ok(Math.abs(history[1].change + 0.4694) < 0.001);
});

test('card facts skip what is not recorded and take the class description from the latest roll', () => {
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: '30 Court St',
    SWIS: '140200',
    PRINT_KEY: '111.53-3-3.1',
    PROP_CLASS: '438',
    TOTAL_AV: 439100,
    FRONT: 80,
    DEPTH: 120,
  });
  const facts = parcelFacts(parcel, [
    { year: 2025, propertyClass: '438', classDescription: 'Parking Lot' },
  ]);
  assert.deepEqual(
    facts.map(({ field, value }) => [field, value]),
    [
      ['parcelId', '140200 · 111.53-3-3.1'],
      ['propertyClass', '438 · Parking Lot'],
      ['totalValue', 439100],
      ['frontage', [80, 120]],
    ],
  );
});

test('histories are fetched once per lot, and a failure is tried again', async () => {
  clearAssessmentHistoryCache();
  const parcel = {
    history: 'nys-assessment-rolls',
    swis: '140200',
    printKey: '1-1',
  };
  let calls = 0;
  let fail = true;
  const fetchImpl = async () => {
    calls += 1;
    if (fail) return { ok: false, status: 503 };
    return {
      ok: true,
      json: async () => [{ roll_year: '2025', assessment_total: '10' }],
    };
  };
  await assert.rejects(loadAssessmentHistory(parcel, { fetchImpl }), /503/);
  fail = false;
  const first = await loadAssessmentHistory(parcel, { fetchImpl });
  const second = await loadAssessmentHistory(parcel, { fetchImpl });
  assert.equal(calls, 2);
  assert.equal(first, second);
  assert.equal(first[0].totalValue, 10);
  assert.deepEqual(
    await loadAssessmentHistory({ history: null }, { fetchImpl }),
    [],
  );
  clearAssessmentHistoryCache();
});

test('the tax bill address reads street, PO box and city, and says when it is not the lot', () => {
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: '1180 Abbott Rd',
    PRIMARY_OWNER: '1180 Abbott LLC',
    ADD_OWNER: 'Walton, Gail',
    OWNER_TYPE: '8',
    MAIL_ADDR: '1540 Walden Ave',
    MAIL_CITY: 'Cheektowaga',
    MAIL_STATE: 'NY',
    MAIL_ZIP: '142252835',
  });
  assert.equal(parcel.ownerType, '8');
  assert.equal(
    mailingAddressOf(parcel),
    '1540 Walden Ave, Cheektowaga, NY 14225-2835',
  );
  assert.equal(mailsElsewhere(parcel), true);
  const facts = parcelFacts(parcel).map(({ field }) => field);
  assert.deepEqual(facts, ['owner', 'secondOwner', 'mailingAddress']);

  const box = parcelOf(statewide, {
    PARCEL_ADDR: '17 Turner Ave',
    PO_BOX: '38120',
    MAIL_CITY: 'Albany',
    MAIL_STATE: 'NY',
    MAIL_ZIP: '12207',
  });
  assert.equal(mailingAddressOf(box), 'PO Box 38120, Albany, NY 12207');
  assert.equal(mailsElsewhere(box), null);

  // Niagara writes the city line whole; the same street spelled out is home.
  const home = parcelOf(niagara, {
    PrclNumb: '990',
    PrclStreet: 'River Road',
    own_street_address: '990 River Rd ',
    own_city_state_zip: 'Youngstown, NY 14174',
  });
  assert.equal(mailingAddressOf(home), '990 River Rd, Youngstown, NY 14174');
  assert.equal(mailsElsewhere(home), false);
  assert.equal(
    mailsElsewhere(
      parcelOf(niagara, {
        PrclStreet: 'River Rd',
        own_street_address: '5 Elm St',
      }),
    ),
    null,
  );
});

test('a roll name split across both owner fields reads as one owner', () => {
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: '345 Main St',
    PRIMARY_OWNER: 'Manufacturers & Traders',
    ADD_OWNER: 'Trust Co',
    MAIL_ADDR: '345 Main',
  });
  assert.equal(parcel.owner, 'Manufacturers & Traders Trust Co');
  assert.equal(parcel.secondOwner, null);
  // The street type left off is the same street.
  assert.equal(mailsElsewhere(parcel), false);
});

test('a statewide home reads its building inventory, leaving out what is not recorded', () => {
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: '997 Ellicott St',
    YR_BLT: 1910,
    SQFT_LIVING: 1159,
    NBR_BEDROOMS: 3,
    NBR_FULL_BATHS: 1,
    NBR_KITCHENS: 1,
    BLDG_STYLE: '08',
    HEAT_TYPE_DESC: 'Hot air',
    FUEL_TYPE_DESC: 'Unknown',
    SEWER_DESC: 'Comm/public',
    WATER_DESC: 'Comm/public',
    UTILITIES_DESC: 'Gas & elec',
  });
  assert.deepEqual(
    buildingFacts(parcel).map(({ field, value }) => [field, value]),
    [
      ['yearBuilt', 1910],
      ['livingArea', 1159],
      ['rooms', [3, 1]],
      ['kitchens', 1],
      ['buildingStyle', 'Old style'],
      ['heating', 'Hot air'],
      ['sewer', 'Comm/public'],
      ['water', 'Comm/public'],
      ['utilities', 'Gas & elec'],
    ],
  );
  // Year built is the building's, not the lot's.
  assert.equal(
    parcelFacts(parcel).some(({ field }) => field === 'yearBuilt'),
    false,
  );
});

test('Niagara style and condition codes read as words; a vacant lot has no building facts', () => {
  const parcel = parcelOf(niagara, {
    PrclNumb: '976',
    PrclStreet: 'River Rd',
    SFLA: 5028,
    Bldgstyl: '06',
    Condition: '5',
    Grade: 'B',
    YrBuilt: 2005,
  });
  assert.deepEqual(
    buildingFacts(parcel).map(({ field, value }) => [field, value]),
    [
      ['yearBuilt', 2005],
      ['livingArea', 5028],
      ['buildingStyle', 'Contemporary'],
      ['condition', 'Excellent'],
      ['grade', 'B'],
    ],
  );
  assert.deepEqual(
    buildingFacts(
      parcelOf(niagara, {
        PrclStreet: 'River Rd',
        SFLA: 0,
        Bldgstyl: ' ',
        Grade: ' ',
      }),
    ),
    [],
  );
});

test('roll history reads each year’s owners and deed, and the owner chain marks transfers', () => {
  const history = readAssessmentHistory([
    {
      roll_year: '2021',
      assessment_total: '310000',
      primary_owner_last_name: 'Globe Metallurgical Inc',
    },
    {
      roll_year: '2022',
      assessment_total: '310000',
      primary_owner_last_name: 'Globe Niagara LLC',
      deed_book: '3200',
      page: '15',
    },
    {
      roll_year: '2023',
      assessment_total: '310000',
      primary_owner_last_name: 'GLOBE NIAGARA, LLC',
      deed_book: '3200',
      page: '15',
    },
    {
      roll_year: '2024',
      assessment_total: '164500',
      primary_owner_last_name: 'Smith',
      primary_owner_first_name: 'Ann',
      primary_owner_mi: 'B',
      additional_owner_1_last_name: 'Smith',
      additional_owner_1_first: 'Carl',
    },
  ]);
  assert.deepEqual(history[3].owners, ['Smith, Ann B', 'Smith, Carl']);
  assert.equal(history[1].deed, '3200/15');
  assert.deepEqual(
    ownershipFromRolls(history).map(({ owners, from, to, deed }) => [
      owners.join(' & '),
      from,
      to,
      deed,
    ]),
    [
      ['Smith, Ann B & Smith, Carl', 2024, 2024, null],
      ['Globe Niagara LLC', 2022, 2023, '3200/15'],
      ['Globe Metallurgical Inc', 2021, 2021, null],
    ],
  );
});

test('the city rolls read the final roll per fiscal year, and a withheld owner is no owner', () => {
  const history = readNycAssessment([
    {
      year: '2026',
      period: '1',
      owner: '"ROERAADE, PAUL   "',
      finmkttot: '0',
      curmkttot: '3800000',
      curacttot: '228000',
    },
    {
      year: '2026',
      period: '3',
      owner: 'ROERAADE, PAUL',
      finmkttot: '3800000',
      finacttot: '228000',
    },
    {
      year: '2027',
      period: '1',
      owner: 'UNAVAILABLE OWNER',
      finmkttot: '0',
      curmkttot: '4027000',
      curacttot: '241620',
    },
  ]);
  assert.deepEqual(
    history.map(({ year, marketValue, totalValue, owners }) => [
      year,
      marketValue,
      totalValue,
      owners,
    ]),
    [
      [2026, 3800000, 228000, ['ROERAADE, PAUL']],
      [2027, 4027000, 241620, []],
    ],
  );
  const parcel = parcelOf(statewide, {
    PARCEL_ADDR: 'A',
    SWIS: '610100',
    SBL: '3009597504',
    PRIMARY_OWNER: 'UNAVAILABLE OWNER',
  });
  assert.equal(parcel.owner, null);
  // A city lot has history through its BBL, though it has no print key.
  assert.equal(parcel.history, 'nys-assessment-rolls');
});
