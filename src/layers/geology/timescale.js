import { msg } from '../../i18n/marker.js';

/**
 * Geologic periods, youngest first: each one's base in millions of years
 * (International Chronostratigraphic Chart, 2024/12) and its colour from the
 * Commission for the Geological Map of the World. The Precambrian is one
 * band, as on the Macrostrat geologic map's legend.
 */
export const GEOLOGIC_PERIODS = Object.freeze([
  Object.freeze({
    id: 'quaternary',
    label: msg('Quaternary'),
    baseMa: 2.58,
    color: '#f9f97f',
  }),
  Object.freeze({
    id: 'neogene',
    label: msg('Neogene'),
    baseMa: 23.04,
    color: '#ffe619',
  }),
  Object.freeze({
    id: 'paleogene',
    label: msg('Paleogene'),
    baseMa: 66,
    color: '#fd9a52',
  }),
  Object.freeze({
    id: 'cretaceous',
    label: msg('Cretaceous'),
    baseMa: 143.1,
    color: '#7fc64e',
  }),
  Object.freeze({
    id: 'jurassic',
    label: msg('Jurassic'),
    baseMa: 201.4,
    color: '#34b2c9',
  }),
  Object.freeze({
    id: 'triassic',
    label: msg('Triassic'),
    baseMa: 251.902,
    color: '#812b92',
  }),
  Object.freeze({
    id: 'permian',
    label: msg('Permian'),
    baseMa: 298.9,
    color: '#f04028',
  }),
  Object.freeze({
    id: 'carboniferous',
    label: msg('Carboniferous'),
    baseMa: 358.86,
    color: '#67a599',
  }),
  Object.freeze({
    id: 'devonian',
    label: msg('Devonian'),
    baseMa: 419.62,
    color: '#cb8c37',
  }),
  Object.freeze({
    id: 'silurian',
    label: msg('Silurian'),
    baseMa: 443.1,
    color: '#b3e1b6',
  }),
  Object.freeze({
    id: 'ordovician',
    label: msg('Ordovician'),
    baseMa: 486.85,
    color: '#009270',
  }),
  Object.freeze({
    id: 'cambrian',
    label: msg('Cambrian'),
    baseMa: 538.8,
    color: '#7fa056',
  }),
  Object.freeze({
    id: 'precambrian',
    label: msg('Precambrian'),
    baseMa: Infinity,
    color: '#f74370',
  }),
]);

const BY_ID = new Map(GEOLOGIC_PERIODS.map((period) => [period.id, period]));

/** The period an age in Ma falls in (an age on a boundary goes to the younger one); null when not a number. */
export function periodOfAge(ma) {
  if (!Number.isFinite(ma) || ma < 0) return null;
  return GEOLOGIC_PERIODS.find((period) => ma <= period.baseMa) ?? null;
}

/** The period of a span's midpoint, or of whichever end is known. */
export function periodOfSpan(topMa, baseMa) {
  const top = Number.isFinite(topMa) ? topMa : null;
  const base = Number.isFinite(baseMa) ? baseMa : null;
  if (top === null && base === null) return null;
  if (top === null) return periodOfAge(base);
  if (base === null) return periodOfAge(top);
  return periodOfAge((top + base) / 2);
}

export function periodById(id) {
  return BY_ID.get(id) ?? null;
}

/** "66 Ma", "0.0117 Ma", "1,200 Ma": up to three significant figures below 10. */
export function formatMa(ma) {
  if (!Number.isFinite(ma)) return '?';
  if (ma === 0) return '0';
  if (ma < 10) return String(Number(ma.toPrecision(3)));
  return Math.round(ma).toLocaleString('en-US');
}

/** "66–72.2 Ma", or one age when both ends agree. */
export function formatAgeRange(topMa, baseMa) {
  if (!Number.isFinite(topMa) && !Number.isFinite(baseMa)) return '';
  if (topMa === baseMa || !Number.isFinite(baseMa))
    return `${formatMa(topMa)} Ma`;
  if (!Number.isFinite(topMa)) return `${formatMa(baseMa)} Ma`;
  return `${formatMa(topMa)}–${formatMa(baseMa)} Ma`;
}
