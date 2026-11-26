/**
 * New York City sale history from ACRIS, the city register's recorded
 * documents on NYC Open Data: the deeds recorded against a lot, newest
 * first, with price, buyers and sellers.
 *
 * Three keyless queries, joined on document id: Legals (which documents
 * name the borough-block-lot), Master (each document's type, date and
 * amount, kept to deeds) and Parties (sellers and buyers). A deed that
 * conveys several lots records one price for all of them, so a sale says
 * how many lots it covers.
 */
import { msg } from '../i18n/marker.js';

const LEGALS = 'https://data.cityofnewyork.us/resource/8h5j-fqxa.json';
const MASTER = 'https://data.cityofnewyork.us/resource/bnx9-e6tj.json';
const PARTIES = 'https://data.cityofnewyork.us/resource/636b-3b5g.json';

/**
 * Deed types that convey ownership (ACRIS document control codes, class
 * "DEEDS AND OTHER CONVEYANCES"); leases, contracts, easements and condo
 * declarations are left out.
 */
export const ACRIS_DEED_TYPES = Object.freeze({
  DEED: msg('Deed'),
  DEEDO: msg('Deed, other'),
  DEEDP: msg('Deed, before transfer tax'),
  'DEED, RC': msg('Deed with restrictive covenant'),
  'DEED, LE': msg('Life estate deed'),
  'DEED, TS': msg('Timeshare deed'),
  CONDEED: msg('Confirmatory deed'),
  CORRD: msg('Correction deed'),
  IDED: msg('In rem deed (city tax foreclosure)'),
  REIT: msg('Real estate investment trust deed'),
});
/** Documents asked for in one `in (…)` list. */
const ID_BATCH = 80;
const MAX_LEGALS = 1000;
const CACHE_LIMIT = 50;

/** NYC's assessment roll SWIS codes: 60 Bronx, 61 Kings, 62 New York, 63 Queens, 64 Richmond. */
const NYC_SWIS = /^6[0-4]/;

/**
 * A lot's borough, block and lot, from the 10-digit BBL the statewide layer
 * carries for New York City (in SBL), or null outside the city.
 * @param {{ swis?: string|null, bbl?: string|null }} parcel
 * @returns {{ borough: number, block: number, lot: number }|null}
 */
export function bblOf(parcel) {
  const bbl = String(parcel?.bbl ?? '').trim();
  if (!NYC_SWIS.test(String(parcel?.swis ?? ''))) return null;
  if (!/^[1-5]\d{9}$/.test(bbl)) return null;
  const lot = Number(bbl.slice(6));
  const block = Number(bbl.slice(1, 6));
  if (!(block > 0 && lot > 0)) return null;
  return { borough: Number(bbl[0]), block, lot };
}

const quoted = (values) =>
  values.map((value) => `'${String(value).replaceAll("'", "''")}'`).join(',');

function soql(base, params) {
  const url = new URL(base);
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  return url.href;
}

/** The request for the documents naming a lot. */
export function legalsQuery({ borough, block, lot }, lots = [lot]) {
  const which =
    lots.length === 1 ? `lot=${lots[0]}` : `lot in(${lots.join(',')})`;
  return soql(LEGALS, {
    $select: 'document_id,lot',
    $where: `borough=${borough} AND block=${block} AND ${which}`,
    $limit: String(MAX_LEGALS),
  });
}

/** The request for which of these documents are deeds, with date and amount. */
export function deedsQuery(ids) {
  return soql(MASTER, {
    $select:
      'document_id,doc_type,document_date,recorded_datetime,document_amt,percent_trans',
    $where: `document_id in(${quoted(ids)}) AND doc_type in(${quoted(Object.keys(ACRIS_DEED_TYPES))})`,
    $limit: String(ID_BATCH * 4),
  });
}

/** The request for these deeds' sellers (party 1) and buyers (party 2). */
export function partiesQuery(ids) {
  return soql(PARTIES, {
    $select: 'document_id,party_type,name',
    $where: `document_id in(${quoted(ids)}) AND party_type in('1','2')`,
    $limit: String(ID_BATCH * 20),
  });
}

/**
 * The lots each of these deeds conveys, one row per document and lot (a
 * corrected record repeats a row, so they are counted distinct).
 */
export function lotCountsQuery(ids) {
  return soql(LEGALS, {
    $select: 'document_id,borough,block,lot',
    $where: `document_id in(${quoted(ids)})`,
    $group: 'document_id,borough,block,lot',
    $limit: String(ID_BATCH * 20),
  });
}

const text = (value) =>
  value === null || value === undefined ? '' : String(value).trim();
const day = (value) => {
  const date = text(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
};

/**
 * Join the three answers into sales, newest first. A document recorded more
 * than once in Master (a corrected record) is one sale.
 * @returns {Array<{ id: string, type: string, typeName: string, date: string|null, recorded: string|null, amount: number|null, percent: number|null, lots: number, sellers: string[], buyers: string[] }>}
 */
export function readSales(deeds, parties = [], lotCounts = [], named = []) {
  // Which of the asked-for lots each document names (a condo's units).
  const namedLots = new Map();
  for (const row of Array.isArray(named) ? named : []) {
    const id = text(row.document_id);
    const lot = Number(row.lot);
    if (!id || !Number.isFinite(lot)) continue;
    const list = namedLots.get(id) || [];
    if (!list.includes(lot)) list.push(lot);
    namedLots.set(id, list);
  }
  const lotSets = new Map();
  for (const row of Array.isArray(lotCounts) ? lotCounts : []) {
    const id = text(row.document_id);
    if (!id) continue;
    const set = lotSets.get(id) || new Set();
    set.add(`${row.borough}-${row.block}-${row.lot}`);
    lotSets.set(id, set);
  }
  const lots = new Map(
    [...lotSets].map(([id, set]) => [id, Math.max(1, set.size)]),
  );
  const names = new Map();
  for (const row of Array.isArray(parties) ? parties : []) {
    const id = text(row.document_id);
    const name = text(row.name).replace(/\s+/g, ' ');
    if (!id || !name) continue;
    const entry = names.get(id) || { sellers: [], buyers: [] };
    const list = row.party_type === '1' ? entry.sellers : entry.buyers;
    if (row.party_type !== '1' && row.party_type !== '2') continue;
    // A corrected record repeats a party, sometimes punctuated differently.
    const same = (known) =>
      known.toUpperCase().replace(/[^A-Z0-9]/g, '') ===
      name.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!list.some(same)) list.push(name);
    names.set(id, entry);
  }
  const sales = new Map();
  for (const row of Array.isArray(deeds) ? deeds : []) {
    const id = text(row.document_id);
    if (!id || sales.has(id) || !Object.hasOwn(ACRIS_DEED_TYPES, row.doc_type))
      continue;
    const amount = Number(row.document_amt);
    const percent = Number(row.percent_trans);
    sales.set(id, {
      id,
      type: row.doc_type,
      typeName: ACRIS_DEED_TYPES[row.doc_type],
      date: day(row.document_date) || day(row.recorded_datetime),
      recorded: day(row.recorded_datetime),
      // A deed for no consideration (to an heir, or to the owner's own
      // company) records 0, and so do many older deeds indexed before 2003
      // without one: no price, not a sale at $0.
      amount: Number.isFinite(amount) && amount > 0 ? amount : null,
      percent: Number.isFinite(percent) && percent > 0 ? percent : null,
      lots: lots.get(id) || 1,
      namedLots: (namedLots.get(id) || []).sort((a, b) => a - b),
      sellers: names.get(id)?.sellers || [],
      buyers: names.get(id)?.buyers || [],
    });
  }
  return [...sales.values()].sort((a, b) =>
    String(b.date ?? '').localeCompare(String(a.date ?? '')),
  );
}

function batches(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += ID_BATCH)
    out.push(ids.slice(i, i + ID_BATCH));
  return out;
}

/** NYC Open Data answers a share of requests 503 when busy: try again. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const RETRY_DELAYS_MS = [1500, 4000];

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener?.(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function getJson(fetchImpl, url, signal, delays = RETRY_DELAYS_MS) {
  let response;
  for (let attempt = 0; ; attempt++) {
    response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!RETRY_STATUSES.has(response.status) || attempt >= delays.length) break;
    await pause(delays[attempt], signal);
  }
  if (!response.ok) throw new Error(`ACRIS answered ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body)) throw new Error('ACRIS refused the query');
  return body;
}

const cache = new Map();

/**
 * A lot's sale history, kept for the session. A failed lookup is not kept.
 * @param {{ borough: number, block: number, lot: number }} bbl
 * @param {{ fetchImpl?: typeof fetch, signal?: AbortSignal }} [options]
 * @returns {Promise<ReturnType<typeof readSales>>}
 */
export function loadSaleHistory(
  bbl,
  {
    fetchImpl = globalThis.fetch,
    signal,
    retryDelaysMs = RETRY_DELAYS_MS,
    // A condo building's units, asked for together in place of its lot.
    lots = [bbl.lot],
  } = {},
) {
  const key = `${bbl.borough}-${bbl.block}-${lots.join('.')}`;
  const known = cache.get(key);
  if (known) return known;
  const pending = (async () => {
    const legals = await getJson(
      fetchImpl,
      legalsQuery(bbl, lots),
      signal,
      retryDelaysMs,
    );
    const ids = [...new Set(legals.map((row) => text(row.document_id)))].filter(
      Boolean,
    );
    if (!ids.length) return [];
    const deeds = (
      await Promise.all(
        batches(ids).map((part) =>
          getJson(fetchImpl, deedsQuery(part), signal, retryDelaysMs),
        ),
      )
    ).flat();
    const deedIds = [
      ...new Set(
        deeds
          .filter((row) => Object.hasOwn(ACRIS_DEED_TYPES, row.doc_type))
          .map((row) => text(row.document_id)),
      ),
    ];
    if (!deedIds.length) return [];
    const [parties, lotCounts] = await Promise.all([
      Promise.all(
        batches(deedIds).map((part) =>
          getJson(fetchImpl, partiesQuery(part), signal, retryDelaysMs),
        ),
      ).then((parts) => parts.flat()),
      Promise.all(
        batches(deedIds).map((part) =>
          getJson(fetchImpl, lotCountsQuery(part), signal, retryDelaysMs),
        ),
      ).then((parts) => parts.flat()),
    ]);
    return readSales(deeds, parties, lotCounts, legals);
  })();
  cache.set(key, pending);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/** Forget cached histories (tests). */
export function clearSaleHistoryCache() {
  cache.clear();
}

const ownerKey = (name) =>
  String(name ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
const sameNames = (a, b) =>
  a.length === b.length &&
  a.every((name) => b.some((other) => ownerKey(other) === ownerKey(name)));

/**
 * Who owned the lot, newest first, from its deeds: each deed's buyers own
 * it from that date until the next deed. A correction or confirmatory deed
 * to the same buyers stays one ownership; a deed with no buyers named is
 * skipped.
 * @param {ReturnType<typeof readSales>} sales Newest first.
 * @returns {Array<{ owners: string[], since: string|null, until: string|null, price: number|null, from: string[] }>}
 */
export function ownersFromSales(sales) {
  const chain = [];
  const oldestFirst = [...(sales || [])].reverse();
  for (const sale of oldestFirst) {
    if (!sale.buyers?.length) continue;
    const last = chain.at(-1);
    if (last && sameNames(last.owners, sale.buyers)) {
      last.price ??= sale.amount;
      continue;
    }
    if (last) last.until = sale.date;
    chain.push({
      owners: sale.buyers,
      since: sale.date,
      until: null,
      price: sale.amount,
      from: sale.sellers,
    });
  }
  return chain.reverse();
}
