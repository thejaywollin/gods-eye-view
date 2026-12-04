/** Card model for one selected TFR. Pure — no Cesium types. */

import { formatDate, t, tn } from '../../i18n/index.js';
import { droneAirspaceAnchorDegrees } from '../droneAirspace/cards.js';
import {
  faaTfrCategory,
  tfrAltitudeLabel,
  tfrRegulation,
  tfrStatus,
} from './records.js';

export const FAA_TFR_OVERLAY_SOURCE_ID = 'faa-tfr';

/** Fill/line CSS colour for a TFR by its category. */
export const faaTfrAccent = (category) => faaTfrCategory(category).color;

/**
 * Anchor point for the TFR card: the centroid of its largest area's ring,
 * as the airspace layer anchors its zones. Degrees.
 */
export const faaTfrAnchorDegrees = (row) =>
  droneAirspaceAnchorDegrees(row.areas.map((area) => [area.ring]));

const TIME_FORMAT = Object.freeze({
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});
const when = (ms) => `${formatDate(ms, TIME_FORMAT)} UTC`;

/** The TFR's times, said against `now`. */
export function faaTfrTimeLine(row, now) {
  const hasEnd = Number.isFinite(row.expires);
  if (tfrStatus(row, now) === 'upcoming')
    return hasEnd
      ? t('Starts {start} · ends {end}', {
          start: when(row.effective),
          end: when(row.expires),
        })
      : t('Starts {start} · until further notice', {
          start: when(row.effective),
        });
  return hasEnd
    ? t('In effect until {end}', { end: when(row.expires) })
    : t('In effect until further notice');
}

function altitudeLine(area) {
  const lower = tfrAltitudeLabel(area.lower);
  const upper = tfrAltitudeLabel(area.upper);
  const span = t('{lower} to {upper}', {
    lower: lower === 'Unlimited' ? t('Unlimited') : lower,
    upper: upper === 'Unlimited' ? t('Unlimited') : upper,
  });
  return area.name ? `${area.name}: ${span}` : span;
}

const MAX_AREA_LINES = 3;
/** Cards draw each detail on one line: the NOTAM's opening is cut to fit. */
const MAX_EXCERPT_LINE = 120;

/** `text` cut at a word to at most `max` characters, with an ellipsis. */
export function faaTfrCardLine(text, max = MAX_EXCERPT_LINE) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, '')}…`;
}

/**
 * Build the overlay-host entry for one selected TFR. The caller supplies
 * `position` (Cartesian) and the link's activation; this model stays
 * JSON-safe for tests.
 * @param {Object} row - Normalized TFR row (see records.js).
 * @param {number} now - Epoch ms the times are said against.
 */
export function buildFaaTfrCard(row, now) {
  const category = faaTfrCategory(row.category);
  const details = [];
  const place = row.title ?? [row.city, row.state].filter(Boolean).join(', ');
  if (place) details.push(place);
  details.push(faaTfrTimeLine(row, now));
  const areas = row.areas.slice(0, MAX_AREA_LINES).map(altitudeLine);
  if (row.areas.length > MAX_AREA_LINES) {
    const more = row.areas.length - MAX_AREA_LINES;
    areas.push(tn(more, '+{count} more area', '+{count} more areas'));
  }
  details.push(...areas);
  const regulation = tfrRegulation(row.cfr);
  if (regulation) details.push(t(regulation));
  if (row.excerpt) details.push(faaTfrCardLine(row.excerpt));
  details.push(t('Informational only · not for flight planning'));
  return {
    id: `faa-tfr-card:${row.stableId}`,
    selected: true,
    title: `${t(category.label).toUpperCase()} · ${t('NOTAM {id}', { id: row.notamId })}`,
    details,
    accent: category.color,
    priority: Number.MAX_SAFE_INTEGER,
    gapPx: 15,
    verticalOnly: true,
    placement: 'above',
  };
}
