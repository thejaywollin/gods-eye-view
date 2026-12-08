// Ports from the NGA World Port Index (public domain), bundled as
// src/data/local_data/world_port_index/ports.json by
// scripts/build-world-port-index.mjs: the nearest port to a ship, whether the
// ship is in it or at anchor off it, and which port an AIS destination's
// free text names. A portable, pure module: the caller hands it the pack.

import { greatCircleKm as distanceKm } from '../geoDistance.js';

/** Harbour sizes, largest first, as the pack spells them. */
const SIZE_RANK = { L: 4, M: 3, S: 2, V: 1, '': 0 };

/**
 * Destinations that name no port: orders, fishing grounds, the sea, a
 * placeholder. Compared after normalizeDestination.
 */
const NOT_A_PORT = new Set([
  'FOR ORDERS',
  'ORDERS',
  'FOR ORDER',
  'TBA',
  'TBN',
  'TBC',
  'NONE',
  'NA',
  'N A',
  'UNKNOWN',
  'SEA',
  'AT SEA',
  'HIGH SEAS',
  'FISHING',
  'FISHING GROUND',
  'FISHING GROUNDS',
  'PATROL',
  'ON PATROL',
  'TRAINING',
  'SURVEY',
  'WORKING',
  'ANCHORAGE',
  'ANCHOR',
  'OFFSHORE',
  'STANDBY',
  'DRIFTING',
  'TEST',
  'SEA TRIAL',
  'SEA TRIALS',
  'LOCAL',
  'HOME',
]);

/** Words a destination wraps a port name in, dropped before matching. */
const FILLER =
  /\b(PORT OF|PORT|MINA|PILOT STATION|PILOT|PILOTS|ANCH|ANCHORAGE|ROADS|OUTER|INNER|BERTH|TERMINAL|OFF)\b/g;

/**
 * UN/LOCODEs crews use that the index files under another code: the
 * index gives Singapore as Keppel (SGKEP) and Shanghai as CNSGH.
 */
const LOCODE_ALIASES = Object.freeze({ SGSIN: 'SGKEP', CNSHA: 'CNSGH' });
/** Names the index does not carry for a port it has. */
const NAME_ALIASES = Object.freeze({ SINGAPORE: 'SGKEP' });

const withoutFiller = (key) =>
  key.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();

/** Uppercase A–Z, digits and single spaces: how names are compared. */
export function normalizeDestination(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * An index over the pack: `{ports, nearest, byLocode, matchDestination}`.
 * Each port is `{wpi, name, alternate, locode, country, lat, lon, size}`.
 * @param {{ports: Array<Array>}} pack
 */
export function createPortIndex(pack) {
  const ports = (pack?.ports || []).map(
    ([wpi, name, alternate, locode, country, lat, lon, size]) => ({
      wpi,
      name,
      alternate: alternate || '',
      locode: locode || '',
      country: country || '',
      lat,
      lon,
      size: size || '',
    }),
  );
  const byLocode = new Map();
  const byName = new Map();
  const addName = (key, port) => {
    // A key of filler alone ("PORT" from "Port-Vendres") names no one port.
    if (!key || !withoutFiller(key)) return;
    let list = byName.get(key);
    if (!list) byName.set(key, (list = []));
    if (!list.includes(port)) list.push(port);
  };
  for (const port of ports) {
    if (port.locode && !byLocode.has(port.locode))
      byLocode.set(port.locode, port);
    // The alternate field lists several names: "San Pedro; Terminal Island".
    for (const name of [port.name, ...port.alternate.split(/[;,]/)]) {
      const key = normalizeDestination(name);
      addName(key, port);
      // "Port Of Le Havre" also answers to "LE HAVRE", "New York City" to
      // "NEW YORK", "Keppel - (East Singapore)" to "KEPPEL".
      addName(withoutFiller(key), port);
      addName(key.replace(/ CITY$/, ''), port);
      addName(normalizeDestination(name.split(/[-(/]/)[0]), port);
    }
  }
  for (const [code, target] of Object.entries(LOCODE_ALIASES))
    if (!byLocode.has(code) && byLocode.has(target))
      byLocode.set(code, byLocode.get(target));
  for (const [name, target] of Object.entries(NAME_ALIASES))
    if (byLocode.has(target)) addName(name, byLocode.get(target));

  /**
   * The ports nearest a position, nearest first: `{port, km}` within `maxKm`.
   * A bounding-box test in degrees keeps the haversine to a few candidates.
   */
  function nearest(lat, lon, { maxKm = 250, limit = 1 } = {}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const dLat = maxKm / 111;
    const cos = Math.max(0.02, Math.cos((lat * Math.PI) / 180));
    const dLon = Math.min(180, maxKm / (111 * cos));
    const found = [];
    for (const port of ports) {
      if (Math.abs(port.lat - lat) > dLat) continue;
      const lonGap = Math.abs(((((port.lon - lon) % 360) + 540) % 360) - 180);
      if (lonGap > dLon) continue;
      const km = distanceKm({ lat, lon }, port);
      if (km <= maxKm) found.push({ port, km });
    }
    found.sort((a, b) => a.km - b.km);
    return found.slice(0, limit);
  }

  /** Of several ports one name fits, the one nearest `near`, else the largest. */
  function pick(candidates, { country = '', near = null } = {}) {
    let list = candidates;
    if (country) {
      const inCountry = list.filter((port) => port.country === country);
      if (inCountry.length) list = inCountry;
      else return null;
    }
    if (list.length === 1) return list[0];
    if (near && Number.isFinite(near.lat) && Number.isFinite(near.lon))
      return list.reduce((best, port) =>
        distanceKm(near, port) < distanceKm(near, best) ? port : best,
      );
    return list.reduce((best, port) =>
      SIZE_RANK[port.size] > SIZE_RANK[best.size] ? port : best,
    );
  }

  /**
   * The port an AIS destination names, or null: `{port, by: 'locode'|'name'}`.
   * Crews write a UN/LOCODE ("NLRTM", "NL RTM"), a name ("ROTTERDAM"), a name
   * with its country ("ROTTERDAM NL") or a passage ("CNSHA>USLAX", whose
   * last leg is the destination). Where a name fits ports in several
   * countries, `near` (the ship's position) picks the nearest.
   * @param {string} text
   * @param {{near?: {lat: number, lon: number}}} [options]
   */
  function matchDestination(text, { near = null } = {}) {
    const whole = normalizeDestination(text);
    if (!whole) return null;
    const legs = whole
      .split('>')
      .map((leg) => leg.trim())
      .filter(Boolean);
    const leg = legs[legs.length - 1] || '';
    if (!leg || NOT_A_PORT.has(leg)) return null;
    // A UN/LOCODE: two letters of country and three of place, maybe spaced.
    const compact = leg.replace(/[\s-]/g, '');
    const code = /^([A-Z]{2})([A-Z2-9]{3})$/.exec(compact);
    if (code && byLocode.has(compact))
      return { port: byLocode.get(compact), by: 'locode' };
    const spaced = /^([A-Z]{2}) ([A-Z2-9]{3})\b/.exec(leg);
    if (spaced && byLocode.has(spaced[1] + spaced[2]))
      return { port: byLocode.get(spaced[1] + spaced[2]), by: 'locode' };
    // A name, maybe after a country code ("NL ROTTERDAM") or before one.
    const tries = [];
    const words = leg.split(' ');
    tries.push({ key: leg, country: '' });
    if (/^[A-Z]{2}$/.test(words[0]) && words.length > 1)
      tries.push({ key: words.slice(1).join(' '), country: words[0] });
    if (/^[A-Z]{2}$/.test(words[words.length - 1]) && words.length > 1)
      tries.push({
        key: words.slice(0, -1).join(' '),
        country: words[words.length - 1],
      });
    const stripped = withoutFiller(leg);
    if (stripped && stripped !== leg)
      tries.push({ key: stripped, country: '' });
    for (const { key, country } of tries) {
      if (key.length < 3) continue;
      const candidates = byName.get(key);
      if (!candidates) continue;
      const port = pick(candidates, { country, near });
      if (port) return { port, by: 'name' };
    }
    return null;
  }

  return { ports, nearest, byLocode, matchDestination };
}

/** Within this of a port, a moored or still ship is in it. */
export const IN_PORT_KM = 10;
/** Within this of a port, a ship at anchor is at its anchorage. */
export const ANCHORAGE_KM = 30;
/** Below this, a ship is still. */
const STILL_KN = 0.5;

/**
 * Where a ship is with respect to its nearest port:
 * - `in-port`: moored (or aground) or still, within IN_PORT_KM;
 * - `at-anchorage`: at anchor (by its status, or still for 30 min without
 *   one) within ANCHORAGE_KM;
 * - `near`: anything else, the port being the nearest one.
 * `declared` is true when the ship's own navigational status says so.
 * @param {{km: number, navStatus?: ?number, speedKn?: ?number, stillSec?: ?number}} input
 * @returns {{status: 'in-port'|'at-anchorage'|'near', declared: boolean}}
 */
export function portStatus({
  km,
  navStatus = null,
  speedKn = null,
  stillSec = null,
}) {
  const still = Number.isFinite(speedKn) && speedKn < STILL_KN;
  if (Number.isFinite(km)) {
    if ((navStatus === 5 || navStatus === 6) && km <= IN_PORT_KM)
      return { status: 'in-port', declared: true };
    if (navStatus === 1 && km <= ANCHORAGE_KM)
      return { status: 'at-anchorage', declared: true };
    if (navStatus === null || navStatus === 0 || navStatus === 15) {
      if (still && km <= IN_PORT_KM / 2)
        return { status: 'in-port', declared: false };
      if (still && km <= ANCHORAGE_KM && (stillSec ?? 0) >= 1800)
        return { status: 'at-anchorage', declared: false };
    }
  }
  return { status: 'near', declared: false };
}
