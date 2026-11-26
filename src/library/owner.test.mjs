import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OWNER_MATCHES,
  classifyOwner,
  clearOwnerRecordCache,
  continuesName,
  nameScore,
  nameTokens,
  ownerSearchUrls,
  processCompany,
  rankEntities,
  readEntities,
  searchOwnerRecords,
} from './owner.js';

test('owners sort into government, business, trust and person', () => {
  const cases = [
    ['City of Albany', '4', 'government'],
    ['Altamont Village of', '6', 'government'],
    // Private (8) leaves it to the name.
    ['State of New York', null, 'government'],
    ['Albany City School District', '8', 'government'],
    ['1180 Abbott LLC', '8', 'business'],
    ['4628 Group Inc', '8', 'business'],
    ['A.C.G. Equity Associates', '8', 'business'],
    ['Smith Holdings L.L.C.', '8', 'business'],
    ['Smith Family Trust', '8', 'trust'],
    ['Estate of Mary Jones', '8', 'trust'],
    ['Vivian, William Joseph', '8', 'person'],
    ['Adams, Life Use, Nancy C', null, 'person'],
    // "Estate of" is not "State of".
    ['Estate Of Mary Jones', '8', 'trust'],
  ];
  for (const [name, type, kind] of cases)
    assert.equal(classifyOwner(name, type), kind, name);
  assert.equal(classifyOwner('  ', '8'), null);
  assert.equal(classifyOwner(null), null);
});

test('names compare without punctuation, legal form or spaced initials', () => {
  assert.deepEqual(nameTokens('A.C.G. Equity Associates, L.P.'), [
    'ACG',
    'EQUITY',
    'ASSOCIATES',
  ]);
  assert.deepEqual(nameTokens('The 4628 Group, Incorporated'), [
    '4628',
    'GROUP',
  ]);
  assert.equal(nameScore('4628 Group Inc', '4628 GROUP, INC.'), 1);
  assert.equal(
    nameScore(
      'A.C.G. Equity Associates',
      'ACG EQUITY ASSOCIATES, LIMITED PARTNERSHIP',
    ),
    1,
  );
  // A roll name cut short mid-word still matches.
  assert.equal(
    nameScore('Niagara Falls Redevel', 'NIAGARA FALLS REDEVELOPMENT, LLC'),
    1,
  );
  // A longer name is a weaker match than the same name.
  const longer = nameScore(
    'Ellicott Development Co',
    'ELLICOTT STATION DEVELOPMENT LLC',
  );
  assert.ok(longer < 1 && longer > 0.5, String(longer));
  assert.equal(nameScore('Main Street LLC', 'BROADWAY LLC'), 0);
});

test('a search asks by prefix without the legal form, and in full text, quoted for SoQL', () => {
  const [prefix, text] = ownerSearchUrls("O'Brien Properties, L.L.C.").map(
    (url) => new URL(url),
  );
  assert.equal(
    prefix.origin + prefix.pathname,
    'https://data.ny.gov/resource/n9v6-gdp6.json',
  );
  assert.equal(
    prefix.searchParams.get('$where'),
    "starts_with(current_entity_name, 'O BRIEN PROPERTIES')",
  );
  assert.equal(text.searchParams.get('$q'), 'O BRIEN PROPERTIES');
  assert.deepEqual(ownerSearchUrls('  ,. '), []);
});

const ROW = {
  dos_id: '2372273',
  current_entity_name: '4628 GROUP, INC.',
  initial_dos_filing_date: '1999-03-12T00:00:00.000',
  jurisdiction: 'New York',
  entity_type: 'DOMESTIC BUSINESS CORPORATION',
  chairman_name: 'WILLIAM A PALADINO',
  chairman_address_1: '295 MAIN STREET',
  chairman_city: 'BUFFALO',
  chairman_state: 'NY',
  chairman_zip: '142032511',
  dos_process_name: '4628 GROUP, INC.',
  dos_process_address_1: '295 MAIN STREET',
  dos_process_city: 'BUFFALO',
  dos_process_state: 'NY',
  dos_process_zip: '14203',
};

test('records read once per company, with each party as a name and an address', () => {
  const [entity, ...rest] = readEntities([
    ROW,
    ROW,
    { dos_id: '', current_entity_name: 'X' },
  ]);
  assert.equal(rest.length, 0);
  assert.equal(entity.filed, '1999-03-12');
  assert.deepEqual(entity.chief, {
    name: 'WILLIAM A PALADINO',
    address: '295 MAIN STREET, BUFFALO, NY 14203-2511',
  });
  assert.equal(entity.agent, null);
  // Its own name for process is not another company to look up.
  assert.equal(processCompany(entity), null);
});

test('a process name points on to a parent company, but not to an agent service', () => {
  const [parent, agent] = readEntities([
    {
      dos_id: '1',
      current_entity_name: '1177 ABBOTT ROAD, LLC',
      dos_process_name: 'C/O ELLICOTT DEVELOPMENT CO.',
    },
    {
      dos_id: '2',
      current_entity_name: 'NIAGARA FALLS REDEVELOPMENT, LLC',
      dos_process_name: 'C/O CORPORATION SERVICE COMPANY',
      registered_agent_name: 'CORPORATION SERVICE COMPANY',
    },
  ]);
  assert.equal(processCompany(parent), 'ELLICOTT DEVELOPMENT CO.');
  assert.equal(processCompany(agent), null);
});

test('ranking keeps the best few above the bar, the exact name first', () => {
  const entities = readEntities([
    { dos_id: '1', current_entity_name: 'ELLICOTT STATION DEVELOPMENT LLC' },
    { dos_id: '2', current_entity_name: 'ELLICOTT DEVELOPMENT COMPANY' },
    { dos_id: '3', current_entity_name: 'BUFFALO WEST DEVELOPMENT LLC' },
    {
      dos_id: '4',
      current_entity_name: 'ELLICOTT DEVELOPMENT OF BUFFALO, LLC',
    },
    { dos_id: '5', current_entity_name: '980 ELLICOTT STREET DEVELOPMENT CO' },
  ]);
  const ranked = rankEntities('Ellicott Development Co', entities);
  assert.equal(ranked.length, MAX_OWNER_MATCHES);
  assert.equal(ranked[0].name, 'ELLICOTT DEVELOPMENT COMPANY');
  assert.equal(ranked[0].score, 1);
  assert.ok(!ranked.some((entity) => entity.id === '3'));
});

test('searches are asked once per name, and a failure is tried again', async () => {
  clearOwnerRecordCache();
  let calls = 0;
  let fail = true;
  const fetchImpl = async () => {
    calls += 1;
    if (fail) return { ok: false, status: 500 };
    return { ok: true, json: async () => [ROW] };
  };
  await assert.rejects(
    searchOwnerRecords('4628 Group Inc', { fetchImpl }),
    /500/,
  );
  fail = false;
  calls = 0;
  const first = await searchOwnerRecords('4628 Group Inc', { fetchImpl });
  const again = await searchOwnerRecords('4628 GROUP INC', { fetchImpl });
  assert.equal(calls, 2);
  assert.equal(first, again);
  assert.equal(first.length, 1);
  assert.equal(first[0].name, '4628 GROUP, INC.');
  clearOwnerRecordCache();
});

test('a company name that runs on into the second owner field is one name', () => {
  assert.equal(continuesName('Manufacturers & Traders', 'Trust Co'), true);
  assert.equal(continuesName('Buffalo Riverfront', 'Holdings LLC'), true);
  // Two people, or a person and their own trust, stay two owners.
  assert.equal(continuesName('Walton Michael R', 'Walton, Gail'), false);
  assert.equal(continuesName('Smith John', 'Smith Family Trust'), false);
  assert.equal(continuesName('City of Buffalo', 'Trust Co'), false);
  assert.equal(continuesName('Acme', null), false);
});
