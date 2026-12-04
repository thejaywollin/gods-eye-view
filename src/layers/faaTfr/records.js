/**
 * FAA Temporary Flight Restrictions: read the tfr.faa.gov list and each
 * TFR's XNOTAM document into plain rows, one per TFR, each with its areas'
 * boundaries and altitude limits. Portable (the server proxy and the browser
 * layer both import it): no DOM, no Cesium, no i18n catalogs.
 *
 * The XNOTAM (`tfr.faa.gov/download/detail_<n>_<nnnn>.xml`) is an AIXM 4.5
 * flavour. Each area (`aseTFRArea`) carries its own floor and ceiling and,
 * in `abdMergedArea`, its boundary already resolved by the FAA into a ring
 * of points (circles and arcs tessellated, parts unioned). When an area has
 * no merged boundary, its base part (`aseShapes`) is read here instead:
 * points (GRC), circles (CIR) and clockwise or counter-clockwise arcs
 * (CWA/CCA) between the points either side of them.
 */

import { msg } from '../../i18n/marker.js';

export const FAA_TFR_LIST_URL = 'https://tfr.faa.gov/tfrapi/getTfrList';
export const faaTfrDetailUrl = (notamId) =>
  `https://tfr.faa.gov/download/detail_${notamFileId(notamId)}.xml`;
/** The FAA's own page for a TFR, for people (the TFR site's detail view). */
export const faaTfrPageUrl = (notamId) =>
  `https://tfr.faa.gov/tfr3/?page=detail_${notamFileId(notamId)}`;

const NOTAM_ID = /^(\d)\/(\d{4})$/;
/** `6/1125` → `6_1125`; throws on anything else, so no URL is built from it. */
function notamFileId(notamId) {
  const match = NOTAM_ID.exec(String(notamId));
  if (!match) throw new TypeError(`Not a NOTAM id: ${notamId}`);
  return `${match[1]}_${match[2]}`;
}
export const isNotamId = (value) => NOTAM_ID.test(String(value));

/** Categories, in legend order, each with its colour. */
export const FAA_TFR_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'vip', label: msg('VIP movement'), color: '#c454ff' }),
  Object.freeze({ id: 'security', label: msg('Security'), color: '#ff3b30' }),
  Object.freeze({ id: 'hazards', label: msg('Hazards'), color: '#ffcc00' }),
  Object.freeze({
    id: 'disaster',
    label: msg('Disaster relief'),
    color: '#ff7a00',
  }),
  Object.freeze({
    id: 'space',
    label: msg('Space operations'),
    color: '#00c7ff',
  }),
  Object.freeze({
    id: 'events',
    label: msg('Sporting events & gatherings'),
    color: '#34c759',
  }),
  Object.freeze({ id: 'other', label: msg('Other'), color: '#b0b0b0' }),
]);
const CATEGORY_BY_ID = new Map(FAA_TFR_CATEGORIES.map((c) => [c.id, c]));
export const faaTfrCategory = (id) =>
  CATEGORY_BY_ID.get(id) ?? CATEGORY_BY_ID.get('other');

/**
 * A TFR's category from the list's type and the XNOTAM's regulation
 * (`TfrNot/codeType`: 14 CFR 91.137 hazards and disaster relief, 91.138
 * Hawaii disasters, 91.141 VIP movements, 91.143 space operations, 91.145
 * air shows and sporting events, 99.7 special security instructions; 44812
 * is the UAS public-gathering authority).
 */
export function tfrCategoryId(type, cfr) {
  const t = String(type ?? '').toUpperCase();
  const c = String(cfr ?? '').trim();
  if (t.includes('VIP') || c === '91.141') return 'vip';
  if (t.includes('SPACE') || c === '91.143') return 'space';
  if (
    t.includes('DISASTER') ||
    c === '91.138' ||
    c.startsWith('91.137(a)(2)') ||
    c.startsWith('91.137(a)(3)')
  )
    return 'disaster';
  if (t.includes('HAZARD') || c.startsWith('91.137')) return 'hazards';
  if (
    t.includes('SPORT') ||
    t.includes('AIR SHOW') ||
    t.includes('GATHERING') ||
    c === '91.145' ||
    c === '44812'
  )
    return 'events';
  if (t.includes('SECURITY') || t.includes('SPECIAL') || c === '99.7')
    return 'security';
  return 'other';
}

// ---------------------------------------------------------------- XML

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name] ?? whole;
  });
}

/**
 * A small, non-validating XML reader: elements, their text and children,
 * attributes ignored. Enough for the XNOTAM, whose embedded HTML is escaped.
 * Returns the root element, or null when the text is not one element tree.
 * @param {string} text
 * @returns {{tag: string, text: string, children: object[]}|null}
 */
export function parseXml(text) {
  if (typeof text !== 'string') return null;
  const source = text.replace(/^﻿/, '');
  const root = { tag: '#document', text: '', children: [] };
  const stack = [root];
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)[^>]*?(\/?)>|([^<]+)/g;
  let match;
  while ((match = token.exec(source))) {
    const top = stack[stack.length - 1];
    if (match[1] !== undefined) top.text += match[1];
    else if (match[2] !== undefined) {
      if (stack.length < 2 || top.tag !== match[2]) return null;
      stack.pop();
    } else if (match[3] !== undefined) {
      const element = { tag: match[3], text: '', children: [] };
      top.children.push(element);
      if (match[4] !== '/') stack.push(element);
    } else if (match[5] !== undefined) top.text += decodeEntities(match[5]);
  }
  if (stack.length !== 1 || root.children.length !== 1) return null;
  return root.children[0];
}

const childOf = (element, tag) =>
  element?.children.find((child) => child.tag === tag) ?? null;
const childrenOf = (element, tag) =>
  element?.children.filter((child) => child.tag === tag) ?? [];
const textOf = (element, tag) => {
  const value = childOf(element, tag)?.text.trim();
  return value ? value : null;
};
function* descendants(element, tag) {
  for (const child of element?.children ?? []) {
    if (child.tag === tag) yield child;
    yield* descendants(child, tag);
  }
}
const firstDescendant = (element, tag) =>
  descendants(element, tag).next().value ?? null;

// ----------------------------------------------------------- values

/** `33.97200407N` / `118.43027778W` → signed degrees, else null. */
export function parseTfrCoordinate(value, max) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([NSEW])\s*$/i.exec(String(value ?? ''));
  if (!match) return null;
  const degrees = Number(match[1]);
  if (!Number.isFinite(degrees) || degrees > max) return null;
  return /[SW]/i.test(match[2]) ? -degrees : degrees;
}

/** Before this, an XNOTAM time is a placeholder (the FAA writes 1970 for "immediately"). */
const EARLIEST_TIME = Date.UTC(2000, 0, 1);

/** XNOTAM time (UTC, `2026-12-04T20:00:00`) → epoch ms, else null. */
export function parseTfrTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)$/.exec(
    String(value ?? '').trim(),
  );
  if (!match) return null;
  const ms = Date.parse(`${match[1]}Z`);
  return Number.isFinite(ms) && ms >= EARLIEST_TIME ? ms : null;
}

const FEET_TO_M = 0.3048;
/** What an unlimited ceiling is drawn up to: FL600. */
const UNLIMITED_FEET = 60_000;

/**
 * One altitude limit from its XNOTAM triple: `codeDistVer*` (`HEI` height
 * above ground, `ALT` above mean sea level, `STD` a flight level), the value
 * and its unit (`FT` or `FL`). Returns `{ref, value}` with `ref` one of
 * `SFC`, `AGL`, `MSL`, `FL`, `UNL`, and `value` in feet (a flight level's
 * number for `FL`), or null when the triple says nothing.
 */
export function parseTfrAltitude(code, value, uom) {
  const number = Number(value);
  if (value == null || value === '' || !Number.isFinite(number) || number < 0)
    return null;
  const reference = String(code ?? '').toUpperCase();
  const unit = String(uom ?? '').toUpperCase();
  if (unit === 'FL' || reference === 'STD') {
    if (number >= 999) return { ref: 'UNL', value: null };
    return { ref: 'FL', value: Math.round(number) };
  }
  if (unit && unit !== 'FT') return null;
  if ((reference === 'HEI' || reference === 'ALT') && number === 0)
    return { ref: 'SFC', value: 0 };
  if (reference === 'HEI') return { ref: 'AGL', value: Math.round(number) };
  if (reference === 'ALT') return { ref: 'MSL', value: Math.round(number) };
  return null;
}

/** Aviation notation for a limit: `SFC`, `400 ft AGL`, `2,000 ft MSL`, `FL180`, `Unlimited`. */
export function tfrAltitudeLabel(limit) {
  if (!limit) return null;
  if (limit.ref === 'UNL') return 'Unlimited';
  if (limit.ref === 'SFC') return 'SFC';
  if (limit.ref === 'FL') return `FL${String(limit.value).padStart(3, '0')}`;
  const feet = `${limit.value.toLocaleString('en-US')} ft`;
  return limit.ref === 'AGL' ? `${feet} AGL` : `${feet} MSL`;
}

/**
 * A limit in metres above the ellipsoid, for drawing: heights above ground
 * stand on `groundM` (0 when the ground is not known); mean sea level is
 * taken as the ellipsoid and flight levels as pressure altitude, both close
 * enough to draw by.
 */
export function tfrAltitudeMetres(limit, groundM = 0) {
  if (!limit) return null;
  const ground = Number.isFinite(groundM) ? groundM : 0;
  const cm = (metres) => Math.round(metres * 100) / 100;
  switch (limit.ref) {
    case 'SFC':
      return cm(ground);
    case 'AGL':
      return cm(ground + limit.value * FEET_TO_M);
    case 'MSL':
      return cm(limit.value * FEET_TO_M);
    case 'FL':
      return cm(limit.value * 100 * FEET_TO_M);
    case 'UNL':
      return cm(UNLIMITED_FEET * FEET_TO_M);
    default:
      return null;
  }
}

/** Whether drawing the limit needs the ground's height. */
export const tfrAltitudeOnGround = (limit) =>
  limit?.ref === 'SFC' || limit?.ref === 'AGL';

// ----------------------------------------------------------- shapes

const EARTH_RADIUS_M = 6_371_008.8;
const NM_TO_M = 1852;
const RAD = Math.PI / 180;

function distanceM(uom, value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  switch (String(uom ?? 'NM').toUpperCase()) {
    case 'NM':
      return number * NM_TO_M;
    case 'KM':
      return number * 1000;
    case 'M':
      return number;
    case 'MI':
    case 'SM':
      return number * 1609.344;
    case 'FT':
      return number * FEET_TO_M;
    default:
      return null;
  }
}

/** Point `distance` metres from `[lon, lat]` along `bearing` (radians from north). */
function destination([lon, lat], bearing, distance) {
  const d = distance / EARTH_RADIUS_M;
  const φ1 = lat * RAD;
  const λ1 = lon * RAD;
  const φ2 = Math.asin(
    Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(bearing),
  );
  const λ2 =
    λ1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(d) * Math.cos(φ1),
      Math.cos(d) - Math.sin(φ1) * Math.sin(φ2),
    );
  const outLon = ((((λ2 / RAD + 540) % 360) + 360) % 360) - 180;
  return [round(outLon), round(φ2 / RAD)];
}

function bearingTo([lon1, lat1], [lon2, lat2]) {
  const φ1 = lat1 * RAD;
  const φ2 = lat2 * RAD;
  const Δλ = (lon2 - lon1) * RAD;
  return Math.atan2(
    Math.sin(Δλ) * Math.cos(φ2),
    Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ),
  );
}

const round = (value) => Math.round(value * 1e7) / 1e7;
const CIRCLE_STEPS = 72;

/** A closed ring of `CIRCLE_STEPS` points around `center`. */
export function tfrCircleRing(center, radiusM) {
  const ring = [];
  for (let i = 0; i < CIRCLE_STEPS; i++)
    ring.push(destination(center, (2 * Math.PI * i) / CIRCLE_STEPS, radiusM));
  ring.push(ring[0]);
  return ring;
}

/**
 * Points along an arc around `center`, from the bearing of `from` to the
 * bearing of `to`, clockwise or not, at `radiusM`; both ends left out (the
 * caller has them).
 */
export function tfrArcPoints(center, radiusM, from, to, clockwise) {
  const start = bearingTo(center, from);
  const end = bearingTo(center, to);
  const tau = 2 * Math.PI;
  let sweep = clockwise ? end - start : start - end;
  sweep = ((sweep % tau) + tau) % tau;
  if (sweep === 0) sweep = tau;
  const steps = Math.max(2, Math.ceil((sweep / tau) * CIRCLE_STEPS));
  const points = [];
  for (let i = 1; i < steps; i++) {
    const t = (sweep * i) / steps;
    points.push(
      destination(center, clockwise ? start + t : start - t, radiusM),
    );
  }
  return points;
}

function vertexPoint(avx) {
  const lat = parseTfrCoordinate(textOf(avx, 'geoLat'), 90);
  const lon = parseTfrCoordinate(textOf(avx, 'geoLong'), 180);
  return lat === null || lon === null ? null : [lon, lat];
}

function arcCenter(avx) {
  const lat = parseTfrCoordinate(textOf(avx, 'geoLatArc'), 90);
  const lon = parseTfrCoordinate(textOf(avx, 'geoLongArc'), 180);
  return lat === null || lon === null ? null : [lon, lat];
}

/** A closed, valid ring, or null. */
function closeRing(points) {
  const ring = points.filter(Boolean);
  if (ring.length < 3) return null;
  const [first] = ring;
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  return ring.length >= 4 ? ring : null;
}

/**
 * A boundary (`Abd` or `abdMergedArea`) as a closed ring: its points, a
 * circle when it is one, and its arcs tessellated between the points either
 * side. Null when it does not make a ring.
 */
export function tfrBoundaryRing(boundary) {
  const vertices = childrenOf(boundary, 'Avx');
  if (vertices.length === 1 && textOf(vertices[0], 'codeType') === 'CIR') {
    const center = vertexPoint(vertices[0]) ?? arcCenter(vertices[0]);
    const radius = distanceM(
      textOf(vertices[0], 'uomRadiusArc'),
      textOf(vertices[0], 'valRadiusArc'),
    );
    return center && radius ? tfrCircleRing(center, radius) : null;
  }
  const points = [];
  for (let i = 0; i < vertices.length; i++) {
    const avx = vertices[i];
    const type = textOf(avx, 'codeType');
    if (type === 'CWA' || type === 'CCA') {
      const center = arcCenter(avx);
      const radius = distanceM(
        textOf(avx, 'uomRadiusArc'),
        textOf(avx, 'valRadiusArc'),
      );
      const own = vertexPoint(avx);
      const from = own ?? points[points.length - 1];
      const to =
        vertices
          .slice(i + 1)
          .map(vertexPoint)
          .find(Boolean) ?? points[0];
      if (!center || !radius || !from || !to) return null;
      if (own) points.push(own);
      points.push(...tfrArcPoints(center, radius, from, to, type === 'CWA'));
      continue;
    }
    const point = vertexPoint(avx);
    if (!point) return null;
    points.push(point);
  }
  return closeRing(points);
}

// --------------------------------------------------------- the TFR

/**
 * The opening of the NOTAM text, without its `!FDC n/nnnn` prefix. Only the
 * opening: further down a NOTAM names its points of contact and their phone
 * numbers, which the layer has no use for and does not keep.
 */
const MAX_EXCERPT = 280;
const CONTACT_SENTENCE =
  /(^|[.;:])\s*[^.;:]*?(?:\b(?:TEL|PHONE|POC|CTC|CONTACT|IN CHARGE)\b|\d{3}[-.\s]\d{3}[-.\s]?\d{4}|\d{3}-\d{4})/;
export function tfrExcerpt(value) {
  if (typeof value !== 'string') return null;
  let text = value
    .replace(/\s+/g, ' ')
    .replace(/^!\S+\s+\d\/\d{4}\s*/, '')
    .trim();
  // Stop before the first sentence that names a contact or a phone number.
  const contact = CONTACT_SENTENCE.exec(text);
  if (contact) text = text.slice(0, contact.index + contact[1].length).trim();
  if (!text) return null;
  if (text.length <= MAX_EXCERPT) return text;
  const cut = text.slice(0, MAX_EXCERPT);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_EXCERPT / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

/** What a TFR's regulation is for, by the XNOTAM's `TfrNot/codeType`. */
const REGULATIONS = Object.freeze({
  99.7: msg('Special security instructions (14 CFR 99.7)'),
  '91.137(a)(1)': msg('Hazard on the surface (14 CFR 91.137(a)(1))'),
  '91.137(a)(2)': msg('Disaster relief aircraft (14 CFR 91.137(a)(2))'),
  '91.137(a)(3)': msg('Sightseeing over a disaster (14 CFR 91.137(a)(3))'),
  91.138: msg('Hawaii disaster area (14 CFR 91.138)'),
  91.139: msg('Emergency air traffic rules (14 CFR 91.139)'),
  91.141: msg('VIP movement (14 CFR 91.141)'),
  91.143: msg('Space flight operations (14 CFR 91.143)'),
  91.144: msg('High barometric pressure (14 CFR 91.144)'),
  91.145: msg('Air show or sporting event (14 CFR 91.145)'),
});
/** The regulation a TFR is issued under, in words, or null when not known. */
export const tfrRegulation = (cfr) =>
  Object.hasOwn(REGULATIONS, cfr) ? REGULATIONS[cfr] : null;

const titleCase = (value) =>
  typeof value === 'string' && value.trim()
    ? value
        .trim()
        .toLowerCase()
        .replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())
    : null;

/** The `aseShapes` base boundary an area is built from, by `Aac` links. */
function baseBoundaryFor(group, areaId) {
  for (const link of childrenOf(group, 'Aac')) {
    const uid = childOf(link, 'AacUid');
    if (textOf(childOf(uid, 'AseUidChi'), 'codeId') !== areaId) continue;
    if ((textOf(link, 'codeOpr') ?? 'BASE') !== 'BASE') continue;
    const partId = textOf(childOf(uid, 'AseUidPar'), 'codeId');
    for (const shapes of childrenOf(group, 'aseShapes'))
      if (textOf(childOf(shapes, 'AseUid'), 'codeId') === partId)
        return childOf(shapes, 'Abd');
  }
  return null;
}

/**
 * One TFR from its list entry and XNOTAM text, or null when the document is
 * not a TFR NOTAM. A TFR the FAA gives no shape for (a nationwide notice, the
 * blanket stadium restriction) has no areas: the caller decides what to do
 * with it.
 * @param {{notam_id: string, type?: string, description?: string, facility?: string, state?: string}} entry
 * @param {string} xml
 */
export function parseTfrDetail(entry, xml) {
  const notamId = String(entry?.notam_id ?? '').trim();
  if (!isNotamId(notamId)) return null;
  const root = parseXml(xml);
  if (!root || root.tag !== 'XNOTAM-Update') return null;
  const not = firstDescendant(root, 'Not');
  const tfr = childOf(not, 'TfrNot');
  if (!not || !tfr) return null;
  const cfr = textOf(tfr, 'codeType');
  const type = typeof entry.type === 'string' ? entry.type.trim() : null;
  const effective = parseTfrTime(textOf(not, 'dateEffective'));
  const expires = parseTfrTime(textOf(not, 'dateExpire'));
  const areas = [];
  for (const group of childrenOf(tfr, 'TFRAreaGroup')) {
    const merged = childrenOf(group, 'abdMergedArea');
    for (const area of childrenOf(group, 'aseTFRArea')) {
      const areaId = textOf(childOf(area, 'AseUid'), 'codeId');
      const boundary =
        merged.find(
          (m) =>
            textOf(childOf(childOf(m, 'AbdUid'), 'AseUid'), 'codeId') ===
            areaId,
        ) ?? baseBoundaryFor(group, areaId);
      const ring = boundary ? tfrBoundaryRing(boundary) : null;
      if (!ring) continue;
      const lower = parseTfrAltitude(
        textOf(area, 'codeDistVerLower'),
        textOf(area, 'valDistVerLower'),
        textOf(area, 'uomDistVerLower'),
      );
      const upper = parseTfrAltitude(
        textOf(area, 'codeDistVerUpper'),
        textOf(area, 'valDistVerUpper'),
        textOf(area, 'uomDistVerUpper'),
      );
      if (!upper) continue;
      const schedule = childOf(area, 'ScheduleGroup');
      areas.push({
        id: areaId ?? String(areas.length),
        name: textOf(area, 'txtName'),
        lower: lower ?? { ref: 'SFC', value: 0 },
        upper,
        effective: parseTfrTime(textOf(schedule, 'dateEffective')) ?? effective,
        expires: parseTfrTime(textOf(schedule, 'dateExpire')) ?? expires,
        ring,
      });
    }
  }
  const place = childOf(not, 'AffLocGroup');
  return {
    stableId: notamId,
    notamId,
    category: tfrCategoryId(type, cfr),
    type,
    cfr,
    title:
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : null,
    facility:
      typeof entry.facility === 'string' ? entry.facility.trim() || null : null,
    city: textOf(place, 'txtNameCity'),
    state:
      (typeof entry.state === 'string' && entry.state.trim()) ||
      titleCase(textOf(place, 'txtNameUSState')),
    effective,
    expires,
    excerpt: tfrExcerpt(
      textOf(not, 'txtDescrTraditional') ?? textOf(not, 'txtDescrUSNS'),
    ),
    url: faaTfrPageUrl(notamId),
    areas,
  };
}

/**
 * The list's entries worth a detail read: valid NOTAM ids, once each.
 * Null when the payload is not the list.
 */
export function normalizeTfrList(payload) {
  if (!Array.isArray(payload)) return null;
  const seen = new Set();
  const entries = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.notam_id ?? '').trim();
    if (!isNotamId(id) || seen.has(id)) continue;
    seen.add(id);
    entries.push({ ...entry, notam_id: id });
  }
  return entries;
}

/** Whether a TFR (or area) is over at `now`. */
export const tfrExpired = (row, now) =>
  Number.isFinite(row?.expires) && row.expires <= now;

/** `active` from its start, `upcoming` before it; by its own times. */
export const tfrStatus = (row, now) =>
  Number.isFinite(row?.effective) && row.effective > now
    ? 'upcoming'
    : 'active';
