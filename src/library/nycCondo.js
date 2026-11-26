/**
 * New York City condominiums. The tax lot drawn on the map for a condo
 * building is its billing lot (lots 7501–7599), which carries no value and
 * no owner: each unit is a lot of its own (1001 and up) on the same block,
 * tied to the building by the city's condo number. This reads the units
 * from the city's rolls (NYC Property Valuation and Assessment Data), so a
 * card can show the building's units, their owners, the building's value
 * summed over them, and every unit's deeds.
 */

const NYC_ROLLS_URL = 'https://data.cityofnewyork.us/resource/8y4t-faws.json';
/** The city's placeholder for an owner it does not publish. */
const WITHHELD = /^UNAVAILABLE OWNER$/i;
const MAX_UNITS = 1000;
const cache = new Map();
const CACHE_LIMIT = 30;

/** A billing lot: a condo building's own lot on the map. */
export function isCondoBillingLot(bbl) {
  return Boolean(bbl) && bbl.lot >= 7501 && bbl.lot <= 7599;
}

const parid = ({ borough, block, lot }) =>
  `${borough}${String(block).padStart(5, '0')}${String(lot).padStart(4, '0')}`;

function soql(params) {
  const url = new URL(NYC_ROLLS_URL);
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  return url.href;
}

/** The billing lot's condo number. */
export function condoNumberQuery(bbl) {
  return soql({
    $select: 'condo_number',
    $where: `parid='${parid(bbl)}' AND condo_number IS NOT NULL`,
    $limit: '1',
  });
}

/** The building's units on its latest roll, and the building's yearly totals. */
export function unitsQuery(bbl, condoNumber, year) {
  return soql({
    $select: 'lot,aptno,owner,finmkttot,finacttot,curmkttot,curacttot,period',
    $where: `boro='${bbl.borough}' AND block=${bbl.block} AND condo_number='${condoNumber}' AND year='${year}' AND lot<7500`,
    $order: 'lot,period',
    $limit: String(MAX_UNITS * 3),
  });
}

export function totalsQuery(bbl, condoNumber) {
  return soql({
    $select:
      'year,sum(finmkttot) AS market,sum(finacttot) AS assessed,sum(finactland) AS land,count(*) AS units',
    $where: `boro='${bbl.borough}' AND block=${bbl.block} AND condo_number='${condoNumber}' AND period='3' AND lot<7500`,
    $group: 'year',
    $order: 'year',
  });
}

/** The latest roll year the building's units appear on. */
export function latestYearQuery(bbl, condoNumber) {
  return soql({
    $select: 'max(year) AS year',
    $where: `boro='${bbl.borough}' AND block=${bbl.block} AND condo_number='${condoNumber}' AND lot<7500`,
  });
}

const text = (value) =>
  String(value ?? '')
    .replace(/^"|"$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const amount = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};

/**
 * Unit rows as units, one per lot: the latest period's values (the final
 * roll's when it has them), and the owner unless the city withholds it.
 */
export function readUnits(rows) {
  const byLot = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const lot = Number(row.lot);
    if (!Number.isFinite(lot)) continue;
    const final = row.period === '3' && amount(row.finmkttot);
    const owner = text(row.owner);
    byLot.set(lot, {
      lot,
      apartment: text(row.aptno) || null,
      owner: owner && !WITHHELD.test(owner) ? owner : null,
      marketValue: amount(final ? row.finmkttot : row.curmkttot),
      assessedValue: amount(final ? row.finacttot : row.curacttot),
    });
  }
  return [...byLot.values()].sort((a, b) => a.lot - b.lot);
}

/** Yearly building totals as assessment history rows (oldest first). */
export function readTotals(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      year: Number(row.year),
      propertyClass: null,
      classDescription: null,
      landValue: amount(row.land),
      totalValue: amount(row.assessed),
      marketValue: amount(row.market),
      units: Number(row.units) || 0,
      owners: [],
      deed: null,
    }))
    .filter((row) => Number.isFinite(row.year) && row.year >= 1900)
    .sort((a, b) => a.year - b.year);
}

async function getJson(fetchImpl, url, signal) {
  // NYC Open Data answers some requests 503 when busy: one more try.
  for (let attempt = 0; ; attempt++) {
    const response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (response.ok) {
      const body = await response.json();
      if (!Array.isArray(body))
        throw new Error('the city rolls refused the query');
      return body;
    }
    if (attempt >= 1 || ![429, 502, 503, 504].includes(response.status))
      throw new Error(`the city rolls answered ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/**
 * A condo building's units and yearly totals, kept for the session.
 * @param {{ borough: number, block: number, lot: number }} bbl Its billing lot.
 * @returns {Promise<{ condoNumber: string, year: number|null, units: ReturnType<typeof readUnits>, totals: ReturnType<typeof readTotals> }|null>}
 *   Null when the lot names no condo.
 */
export function loadCondo(bbl, { fetchImpl = globalThis.fetch, signal } = {}) {
  const key = parid(bbl);
  const known = cache.get(key);
  if (known) return known;
  const pending = (async () => {
    const [first] = await getJson(fetchImpl, condoNumberQuery(bbl), signal);
    const condoNumber = text(first?.condo_number);
    if (!condoNumber) return null;
    const [[latest], totals] = await Promise.all([
      getJson(fetchImpl, latestYearQuery(bbl, condoNumber), signal),
      getJson(fetchImpl, totalsQuery(bbl, condoNumber), signal),
    ]);
    const year = Number(latest?.year) || null;
    const units = year
      ? readUnits(
          await getJson(fetchImpl, unitsQuery(bbl, condoNumber, year), signal),
        )
      : [];
    return { condoNumber, year, units, totals: readTotals(totals) };
  })();
  cache.set(key, pending);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/** Forget cached buildings (tests). */
export function clearCondoCache() {
  cache.clear();
}
