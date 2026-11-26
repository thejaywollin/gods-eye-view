/**
 * Tax parcels: what a Data Library entry's `display.parcel` mapping says
 * about one lot, and the lot's assessment history.
 *
 * The mapping names, for each role (address, owner, total value…), the
 * source property holding it, or up to three joined with spaces (a house
 * number and a street). History is joined on SWIS code + print key, the
 * identifiers every New York assessment roll uses.
 */

import { msg } from '../i18n/marker.js';
import { continuesName } from './owner.js';

/** The New York assessment rolls (ORPTS) on data.ny.gov, one row per roll year. */
const NYS_ROLLS_URL = 'https://data.ny.gov/resource/7vem-aaz7.json';
/** Roles whose 0 means "not recorded", not a value of zero. */
const ZERO_UNKNOWN = new Set([
  'yearBuilt',
  'frontage',
  'depth',
  'salePrice',
  'acres',
]);
const NUMERIC = new Set([
  'landValue',
  'totalValue',
  'marketValue',
  'acres',
  'yearBuilt',
  'frontage',
  'depth',
  'salePrice',
]);
/** A drop in assessed value this large, year on year, is flagged. */
export const ASSESSMENT_DROP_SHARE = 0.15;
const HISTORY_CACHE_LIMIT = 50;
const MAX_HISTORY_ROWS = 40;

function clean(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text ? text : null;
}

function numberOf(value) {
  if (value === null) return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * The lot a feature's properties describe, through the entry's mapping.
 * @param {object} entry Validated library entry with `display.parcel`.
 * @param {object} properties The feature's properties.
 * @returns {object|null} One value per mapped role (null when blank), and
 *   `history` (the history source, when SWIS and print key are known).
 */
export function parcelOf(entry, properties) {
  const mapping = entry?.display?.parcel;
  if (!mapping || !properties || typeof properties !== 'object') return null;
  const parcel = {};
  for (const [role, fields] of Object.entries(mapping)) {
    if (role === 'history' || role === 'context') continue;
    const parts = (Array.isArray(fields) ? fields : [fields])
      .map((field) => clean(properties[field]))
      .filter((part) => part !== null);
    let value = parts.length ? parts.join(' ') : null;
    if (NUMERIC.has(role)) {
      value = numberOf(parts.length === 1 ? parts[0] : value);
      if (value === 0 && ZERO_UNKNOWN.has(role)) value = null;
    }
    parcel[role] = value;
  }
  // A long company name runs on into the second owner's field ("Manufacturers
  // & Traders" / "Trust Co"): one owner, not two.
  if (continuesName(parcel.owner, parcel.secondOwner)) {
    parcel.owner = `${parcel.owner} ${parcel.secondOwner}`;
    parcel.secondOwner = null;
  }
  parcel.context = mapping.context || null;
  parcel.history =
    mapping.history && parcel.swis && parcel.printKey ? mapping.history : null;
  return parcel;
}

const soqlText = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * The request for a lot's rows on the state assessment rolls.
 * @param {string} swis
 * @param {string} printKey
 * @returns {string}
 */
export function assessmentHistoryUrl(swis, printKey) {
  const url = new URL(NYS_ROLLS_URL);
  url.searchParams.set(
    '$select',
    'roll_year,property_class,property_class_description,assessment_land,assessment_total,full_market_value',
  );
  url.searchParams.set(
    '$where',
    `swis_code=${soqlText(swis)} AND print_key_code=${soqlText(printKey)}`,
  );
  url.searchParams.set('$order', 'roll_year');
  url.searchParams.set('$limit', String(MAX_HISTORY_ROWS));
  return url.href;
}

/**
 * Roll rows as a year-by-year history, oldest first: one row per year, and
 * each year's change in total assessed value from the year before.
 * @param {unknown} rows The data.ny.gov answer.
 * @returns {Array<{year: number, propertyClass: string|null, classDescription: string|null, landValue: number|null, totalValue: number|null, marketValue: number|null, change: number|null, dropped: boolean}>}
 */
export function readAssessmentHistory(rows) {
  const byYear = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const year = numberOf(clean(row?.roll_year));
    // Short or garbled years (the set has a few) are not a roll year.
    if (year === null || year < 1900 || byYear.has(year)) continue;
    byYear.set(year, {
      year,
      propertyClass: clean(row.property_class),
      classDescription: clean(row.property_class_description),
      landValue: numberOf(clean(row.assessment_land)),
      totalValue: numberOf(clean(row.assessment_total)),
      marketValue: numberOf(clean(row.full_market_value)),
    });
  }
  const years = [...byYear.values()].sort((a, b) => a.year - b.year);
  return years.map((entry, index) => {
    const before = years[index - 1]?.totalValue;
    const change =
      Number.isFinite(before) && before > 0 && Number.isFinite(entry.totalValue)
        ? (entry.totalValue - before) / before
        : null;
    return {
      ...entry,
      change,
      dropped: change !== null && change <= -ASSESSMENT_DROP_SHARE,
    };
  });
}

const historyCache = new Map();

/**
 * A lot's assessment history, kept for the session (the rolls change once a
 * year). A failed request is not kept, so the next look tries again.
 * @param {{ history: string|null, swis: string|null, printKey: string|null }} parcel
 * @param {{ fetchImpl?: typeof fetch, signal?: AbortSignal }} [options]
 * @returns {Promise<ReturnType<typeof readAssessmentHistory>>}
 */
export function loadAssessmentHistory(
  parcel,
  { fetchImpl = globalThis.fetch, signal } = {},
) {
  if (parcel?.history !== 'nys-assessment-rolls') return Promise.resolve([]);
  const url = assessmentHistoryUrl(parcel.swis, parcel.printKey);
  const known = historyCache.get(url);
  if (known) return known;
  const pending = (async () => {
    const response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok)
      throw new Error(`assessment rolls answered ${response.status}`);
    return readAssessmentHistory(await response.json());
  })();
  historyCache.set(url, pending);
  while (historyCache.size > HISTORY_CACHE_LIMIT)
    historyCache.delete(historyCache.keys().next().value);
  pending.catch(() => {
    if (historyCache.get(url) === pending) historyCache.delete(url);
  });
  return pending;
}

/** Forget cached histories (tests). */
export function clearAssessmentHistoryCache() {
  historyCache.clear();
}

/** A ZIP+4 written as nine digits, and a state without the comma before it. */
function cityLine(text) {
  if (!text) return null;
  let line = text.replace(/\b(\d{5})-?(\d{4})\b/, '$1-$2');
  if (!line.includes(','))
    line = line.replace(/\s+([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/, ', $1 $2');
  return line;
}

/**
 * Where the tax bill goes: street or PO box, then city, state and ZIP.
 * @param {ReturnType<typeof parcelOf>} parcel
 * @returns {string|null}
 */
export function mailingAddressOf(parcel) {
  if (!parcel) return null;
  const box = parcel.mailingPoBox
    ? /^\d[\w-]*$/.test(String(parcel.mailingPoBox))
      ? `PO Box ${parcel.mailingPoBox}`
      : String(parcel.mailingPoBox)
    : null;
  const parts = [
    parcel.mailingStreet,
    box,
    cityLine(parcel.mailingCity),
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

const STREET_WORDS = new Map(
  Object.entries({
    STREET: 'ST',
    AVENUE: 'AVE',
    AV: 'AVE',
    ROAD: 'RD',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    LANE: 'LN',
    PLACE: 'PL',
    COURT: 'CT',
    TERRACE: 'TER',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
  }),
);
function streetKey(text) {
  return String(text)
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => STREET_WORDS.get(word) || word)
    .join(' ');
}

/**
 * Whether the tax bill goes somewhere other than the lot itself: a landlord,
 * a company office or an owner who lives away. Null when either address is
 * missing or the bill goes to a PO box (which says nothing either way).
 * @param {ReturnType<typeof parcelOf>} parcel
 * @returns {boolean|null}
 */
export function mailsElsewhere(parcel) {
  if (!parcel?.address || !parcel.mailingStreet) return null;
  if (/^P\.?\s*O\.?\s*BOX\b/i.test(parcel.mailingStreet)) return null;
  const lot = streetKey(parcel.address).split(' ');
  const mail = streetKey(parcel.mailingStreet).split(' ');
  // A lot address without a house number cannot be compared.
  if (!/^\d/.test(lot[0])) return null;
  // Either may leave off the street type or add a unit: "345 Main" is
  // "345 Main St", and "1 Elm St Apt 2" is "1 Elm St".
  const shared = Math.min(lot.length, mail.length);
  if (shared < 2) return true;
  return lot.slice(0, shared).join(' ') !== mail.slice(0, shared).join(' ');
}

/**
 * The lot's facts in card order, leaving out what is not recorded. Values
 * stay raw; `format` says how to show them: `money`, `number`, `acres`,
 * `feet` (frontage × depth) or `text`.
 * @param {ReturnType<typeof parcelOf>} parcel
 * @param {ReturnType<typeof readAssessmentHistory>} [history] The latest
 *   roll supplies a class description the source lacks.
 * @returns {Array<{ field: string, label: string, value: unknown, format: string }>}
 */
export function parcelFacts(parcel, history = []) {
  if (!parcel) return [];
  const latest = history.at(-1) || null;
  const description =
    parcel.classDescription ||
    (latest && latest.propertyClass === parcel.propertyClass
      ? latest.classDescription
      : null);
  const facts = [
    [
      'parcelId',
      msg('Parcel'),
      parcel.swis && parcel.printKey
        ? `${parcel.swis} · ${parcel.printKey}`
        : parcel.printKey,
      'text',
    ],
    ['municipality', msg('Municipality'), parcel.municipality, 'text'],
    ['owner', msg('Owner'), parcel.owner, 'text'],
    ['secondOwner', msg('Also owned by'), parcel.secondOwner, 'text'],
    [
      'mailingAddress',
      msg('Tax bill mailed to'),
      mailingAddressOf(parcel),
      'text',
    ],
    [
      'propertyClass',
      msg('Property class'),
      [parcel.propertyClass, description].filter(Boolean).join(' · ') || null,
      'text',
    ],
    ['totalValue', msg('Assessed value'), parcel.totalValue, 'money'],
    ['landValue', msg('Land value'), parcel.landValue, 'money'],
    ['marketValue', msg('Full market value'), parcel.marketValue, 'money'],
    ['acres', msg('Lot size'), parcel.acres, 'acres'],
    [
      'frontage',
      msg('Frontage × depth'),
      parcel.frontage && parcel.depth ? [parcel.frontage, parcel.depth] : null,
      'feet',
    ],
    ['yearBuilt', msg('Year built'), parcel.yearBuilt, 'year'],
    ['zoning', msg('Zoning'), parcel.zoning, 'text'],
    ['saleDate', msg('Last sale'), parcel.saleDate, 'text'],
    ['salePrice', msg('Sale price'), parcel.salePrice, 'money'],
  ];
  return facts
    .filter(
      ([, , value]) => value !== null && value !== undefined && value !== '',
    )
    .map(([field, label, value, format]) => ({ field, label, value, format }));
}
