// Reading the answers the vessel card's lookups get back: which maritime
// zone a position is in (Marine Regions), how rough the sea is there
// (Open-Meteo Marine), and what Wikidata knows of a ship. A portable, pure
// module: the dev server fetches, these read; the tests feed them fixtures.

import { msg } from '../i18n/marker.js';

/**
 * Marine Regions layers the card asks about, innermost first: a position in
 * several is described by the first. Internal waters are landward of the
 * baseline; the territorial sea runs 12 NM out, the contiguous zone 24 NM,
 * the exclusive economic zone 200 NM.
 */
export const MARITIME_ZONE_LAYERS = Object.freeze([
  { layer: 'eez_internal_waters', kind: 'internal' },
  { layer: 'eez_12nm', kind: 'territorial' },
  { layer: 'eez_24nm', kind: 'contiguous' },
  { layer: 'eez', kind: 'eez' },
]);

export const MARITIME_ZONE_NAMES = Object.freeze({
  internal: msg('Internal waters'),
  territorial: msg('Territorial sea'),
  contiguous: msg('Contiguous zone'),
  eez: msg('Exclusive economic zone'),
  'high-seas': msg('High seas'),
});

/**
 * The zone a position is in, from each layer's WFS answer (a GeoJSON
 * FeatureCollection, or null where the query failed), in
 * MARITIME_ZONE_LAYERS order. Null when nothing can be said: no layer
 * matched and some query failed. High seas only when every query answered
 * and none matched. `joint` marks a joint regime or an overlapping claim,
 * where `sovereigns` lists every party.
 * @param {Array<?{features?: Array<{properties?: object}>}>} answers
 */
export function pickMaritimeZone(answers) {
  let failed = false;
  for (let i = 0; i < MARITIME_ZONE_LAYERS.length; i += 1) {
    const answer = answers[i];
    if (!answer || !Array.isArray(answer.features)) {
      failed = true;
      continue;
    }
    const feature = answer.features.find((f) => f?.properties);
    if (!feature) continue;
    const p = feature.properties;
    const sovereigns = [p.sovereign1, p.sovereign2, p.sovereign3]
      .map((name) => String(name || '').trim())
      .filter(Boolean);
    const polType = String(p.pol_type || '');
    return {
      kind: MARITIME_ZONE_LAYERS[i].kind,
      name: String(p.geoname || '').trim(),
      territory: String(p.territory1 || '').trim(),
      sovereign: sovereigns[0] || '',
      sovereigns,
      joint: /joint|overlap/i.test(polType),
      mrgid: Number.isFinite(Number(p.mrgid)) ? Number(p.mrgid) : null,
    };
  }
  return failed
    ? null
    : {
        kind: 'high-seas',
        name: '',
        territory: '',
        sovereign: '',
        sovereigns: [],
        joint: false,
        mrgid: null,
      };
}

/** The Douglas sea scale, by significant wave height in metres. */
const DOUGLAS = [
  [0, msg('Calm (glassy)')],
  [0.1, msg('Calm (rippled)')],
  [0.5, msg('Smooth')],
  [1.25, msg('Slight')],
  [2.5, msg('Moderate')],
  [4, msg('Rough')],
  [6, msg('Very rough')],
  [9, msg('High')],
  [14, msg('Very high')],
  [Infinity, msg('Phenomenal')],
];

/** `{degree, name}` on the Douglas sea scale for a wave height, or null. */
export function douglasSeaState(waveM) {
  if (!Number.isFinite(waveM) || waveM < 0) return null;
  for (let degree = 0; degree < DOUGLAS.length; degree += 1) {
    const [upTo, name] = DOUGLAS[degree];
    if (waveM === 0 && degree === 0) return { degree, name };
    if (degree > 0 && waveM <= upTo) return { degree, name };
  }
  return null;
}

/** Beaufort force for a wind speed in knots (upper bounds of each force). */
const BEAUFORT_KT = [1, 3, 6, 10, 16, 21, 27, 33, 40, 47, 55, 63];

export function beaufortForce(knots) {
  if (!Number.isFinite(knots) || knots < 0) return null;
  const force = BEAUFORT_KT.findIndex((upper) => knots < upper);
  return force === -1 ? 12 : force;
}

const finiteOr = (value) => (Number.isFinite(value) ? value : null);

/**
 * The sea at a position from Open-Meteo's marine and forecast answers:
 * waves, swell, sea temperature and current from the first, wind from the
 * second (asked in knots). Null when neither has a reading (the marine model
 * has none over land and in many harbours).
 */
export function readSeaConditions(marine, forecast) {
  const m = marine?.current || {};
  const w = forecast?.current || {};
  const sea = {
    time: String(m.time || w.time || '') || null,
    waveM: finiteOr(m.wave_height),
    waveDirDeg: finiteOr(m.wave_direction),
    wavePeriodS: finiteOr(m.wave_period),
    swellM: finiteOr(m.swell_wave_height),
    swellDirDeg: finiteOr(m.swell_wave_direction),
    swellPeriodS: finiteOr(m.swell_wave_period),
    seaTempC: finiteOr(m.sea_surface_temperature),
    // Open-Meteo gives currents in km/h.
    currentKt: Number.isFinite(m.ocean_current_velocity)
      ? Math.round((m.ocean_current_velocity / 1.852) * 10) / 10
      : null,
    currentDirDeg: finiteOr(m.ocean_current_direction),
    windKt: finiteOr(w.wind_speed_10m),
    windDirDeg: finiteOr(w.wind_direction_10m),
    gustKt: finiteOr(w.wind_gusts_10m),
  };
  const any = Object.entries(sea).some(
    ([key, value]) => key !== 'time' && value !== null,
  );
  if (!any) return null;
  sea.seaState = douglasSeaState(sea.waveM);
  sea.beaufort = beaufortForce(sea.windKt);
  return sea;
}

// ---------------------------------------------------------------------------
// Wikidata
// ---------------------------------------------------------------------------

/** Wikidata properties the card reads off a ship's item. */
export const WIKIDATA_SHIP_PROPS = Object.freeze({
  mmsi: 'P587',
  imo: 'P458',
  pennant: 'P879',
  vesselClass: 'P289',
  builder: 'P176',
  operator: 'P137',
  instanceOf: 'P31',
  inception: 'P571',
  serviceEntry: 'P729',
  image: 'P18',
  registry: 'P8047',
});

/** A claim's value: a string, an item id, a year, or null. */
function claimValue(claim) {
  const value = claim?.mainsnak?.datavalue?.value;
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (value.id) return value.id;
  if (typeof value.time === 'string') {
    const year = /^[+-]?(\d{1,4})-/.exec(value.time)?.[1];
    return year ? Number(year) : null;
  }
  return null;
}

/**
 * A property's values, current ones first: deprecated claims are dropped, a
 * claim with an end time (P582) goes after those without, preferred rank
 * first within each.
 */
export function claimValues(entity, property) {
  const claims = (entity?.claims?.[property] || []).filter(
    (claim) => claim?.rank !== 'deprecated',
  );
  const ended = (claim) => Boolean(claim?.qualifiers?.P582?.length);
  const score = (claim) =>
    (ended(claim) ? 2 : 0) + (claim.rank === 'preferred' ? 0 : 1);
  return claims
    .map((claim, index) => ({ claim, index }))
    .sort((a, b) => score(a.claim) - score(b.claim) || a.index - b.index)
    .map(({ claim }) => claimValue(claim))
    .filter((value) => value !== null && value !== '');
}

/** Compare names as the AIS spells them: letters and digits only. */
const nameKey = (name) =>
  String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

/**
 * Which of the items a search found is the ship: the item must carry the IMO
 * or MMSI it was found by. An IMO match wins. An MMSI match whose item names
 * another IMO than the ship broadcasts is a different ship that once had the
 * number, and is dropped. Among several, the one whose label matches the AIS
 * name. Returns `{entity, by: 'imo'|'mmsi'}` or null.
 * @param {Array<object>} entities wbgetentities entities.
 * @param {{mmsi?: string, imo?: string, name?: string}} ship
 */
export function pickShipEntity(
  entities,
  { mmsi = '', imo = '', name = '' } = {},
) {
  const candidates = [];
  for (const entity of entities || []) {
    if (!entity || entity.missing !== undefined) continue;
    const imos = claimValues(entity, WIKIDATA_SHIP_PROPS.imo).map(String);
    const mmsis = claimValues(entity, WIKIDATA_SHIP_PROPS.mmsi).map(String);
    if (imo && imos.includes(imo))
      candidates.push({ entity, by: 'imo', rank: 0 });
    else if (mmsi && mmsis.includes(mmsi)) {
      if (imo && imos.length && !imos.includes(imo)) continue;
      candidates.push({ entity, by: 'mmsi', rank: 1 });
    }
  }
  if (!candidates.length) return null;
  const wanted = nameKey(name);
  const labelMatches = (entity) =>
    Boolean(wanted) &&
    Object.values(entity.labels || {}).some((label) => {
      const key = nameKey(label?.value);
      return key && (key.includes(wanted) || wanted.includes(key));
    });
  candidates.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(labelMatches(b.entity)) - Number(labelMatches(a.entity)),
  );
  const { entity, by } = candidates[0];
  return { entity, by };
}

/** The label in `lang`, else English, else any. */
export function entityLabel(entity, lang = 'en') {
  const labels = entity?.labels || {};
  return (
    labels[lang]?.value ||
    labels.en?.value ||
    Object.values(labels)[0]?.value ||
    ''
  );
}

/**
 * What the card shows of a ship's Wikidata item, with linked items still as
 * ids (`labelIds` lists them for one labels request; see withLabels).
 */
export function readShipEntity(entity, { lang = 'en' } = {}) {
  const first = (property) => claimValues(entity, property)[0] ?? null;
  const some = (property, count = 2) =>
    [...new Set(claimValues(entity, property))].slice(0, count);
  const image = first(WIKIDATA_SHIP_PROPS.image);
  const site = entity?.sitelinks?.[`${lang}wiki`] || entity?.sitelinks?.enwiki;
  const wikiLang = entity?.sitelinks?.[`${lang}wiki`] ? lang : 'en';
  const ship = {
    qid: entity.id,
    label: entityLabel(entity, lang),
    pennant: first(WIKIDATA_SHIP_PROPS.pennant),
    vesselClass: first(WIKIDATA_SHIP_PROPS.vesselClass),
    kind: first(WIKIDATA_SHIP_PROPS.instanceOf),
    builders: some(WIKIDATA_SHIP_PROPS.builder),
    operators: some(WIKIDATA_SHIP_PROPS.operator),
    registry: first(WIKIDATA_SHIP_PROPS.registry),
    year:
      first(WIKIDATA_SHIP_PROPS.inception) ??
      first(WIKIDATA_SHIP_PROPS.serviceEntry),
    imo: first(WIKIDATA_SHIP_PROPS.imo),
    image: image
      ? {
          file: image,
          src: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(image)}?width=480`,
          link: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(image.replace(/ /g, '_'))}`,
        }
      : null,
    wikipedia: site?.title
      ? `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(site.title.replace(/ /g, '_'))}`
      : null,
  };
  ship.labelIds = [
    ship.vesselClass,
    ship.kind,
    ship.registry,
    ...ship.builders,
    ...ship.operators,
  ].filter((id) => typeof id === 'string' && /^Q\d+$/.test(id));
  return ship;
}

/** Replace a read ship's linked item ids with their labels. */
export function withLabels(ship, labels) {
  const name = (id) => (id && labels[id]) || null;
  const { labelIds, ...rest } = ship;
  return {
    ...rest,
    vesselClass: name(ship.vesselClass),
    kind: name(ship.kind),
    registry: name(ship.registry),
    builders: ship.builders.map(name).filter(Boolean),
    operators: ship.operators.map(name).filter(Boolean),
  };
}

/**
 * Links out to the public vessel databases, by IMO where there is one and
 * by MMSI otherwise. Links only: nothing is fetched from these sites.
 * Equasis looks ships up by IMO only, and asks for a free login.
 */
export function vesselLinks({ mmsi = '', imo = '' } = {}) {
  const cleanImo = /^\d{7}$/.test(String(imo)) ? String(imo) : '';
  const cleanMmsi = /^\d{9}$/.test(String(mmsi)) ? String(mmsi) : '';
  const links = [];
  if (cleanImo || cleanMmsi)
    links.push({
      kind: 'marinetraffic',
      label: msg('MarineTraffic'),
      href: cleanImo
        ? `https://www.marinetraffic.com/en/ais/details/ships/imo:${cleanImo}`
        : `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${cleanMmsi}`,
    });
  if (cleanImo || cleanMmsi)
    links.push({
      kind: 'vesselfinder',
      label: msg('VesselFinder'),
      href: `https://www.vesselfinder.com/vessels/details/${cleanImo || cleanMmsi}`,
    });
  if (cleanImo)
    links.push({
      kind: 'equasis',
      label: msg('Equasis'),
      href: `https://www.equasis.org/EquasisWeb/restricted/ShipInfo?fs=Search&P_IMO=${cleanImo}`,
    });
  return links;
}
