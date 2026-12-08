// The AIS fields a vessel card shows beyond position and motion, decoded from
// what AISStream relays (ITU-R M.1371): navigational status, rate of turn,
// ETA, the hazardous-cargo digit of the ship type, and the transponder class.
// A portable, pure module: the server store and the UI both import it, so it
// marks English with msg() and never loads the catalogs.

import { msg } from '../i18n/marker.js';

/** ITU-R M.1371 navigational status, 0 to 15, in words. */
export const NAV_STATUS_NAMES = Object.freeze({
  0: msg('Under way using engine'),
  1: msg('At anchor'),
  2: msg('Not under command'),
  3: msg('Restricted manoeuvrability'),
  4: msg('Constrained by draught'),
  5: msg('Moored'),
  6: msg('Aground'),
  7: msg('Engaged in fishing'),
  8: msg('Under way sailing'),
  11: msg('Towing astern'),
  12: msg('Pushing ahead or towing alongside'),
  14: msg('Emergency beacon active'),
});

/**
 * A navigational status code as a number, or null when the report carries
 * none or AIS's "not defined" (15). 9, 10 and 13 are reserved: kept, but
 * they have no name.
 */
export function navStatusCode(value) {
  if (value === null || value === undefined || value === '') return null;
  const code = Number(value);
  return Number.isInteger(code) && code >= 0 && code < 15 ? code : null;
}

/** A navigational status in English words, or '' when it has none. */
export function navStatusName(code) {
  return NAV_STATUS_NAMES[navStatusCode(code)] || '';
}

/**
 * Rate of turn from AIS's raw ROT indicator (-128 to 127). The rate is
 * (ROT/4.733)² degrees a minute, signed: positive turns to starboard. ±127
 * means turning faster than 5° in 30 s with no turn indicator to say how
 * fast, ±128 (and anything outside the range) that none is available.
 * @returns {null|{degPerMin: number|null, direction: 'starboard'|'port'|'none', fast: boolean}}
 */
export function decodeRateOfTurn(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const rot = Number(raw);
  if (!Number.isInteger(rot) || rot <= -128 || rot >= 128) return null;
  if (rot === 0) return { degPerMin: 0, direction: 'none', fast: false };
  const direction = rot > 0 ? 'starboard' : 'port';
  if (Math.abs(rot) === 127) return { degPerMin: null, direction, fast: true };
  const degPerMin = Math.round((Math.abs(rot) / 4.733) ** 2 * 10) / 10;
  return { degPerMin, direction, fast: false };
}

/**
 * A static report's ETA as epoch ms, or null. AIS sends month, day, hour and
 * minute in UTC with no year, and zero month or day (hour 24, minute 60) for
 * "not available". The year is the one that puts the ETA nearest `nowMs`,
 * at most about four months back: crews leave a passed ETA standing for a
 * while, but rarely one set for next year.
 * @param {{Month?: number, Day?: number, Hour?: number, Minute?: number}|undefined} eta
 * @param {number} nowMs
 */
export function decodeEta(eta, nowMs = Date.now()) {
  if (!eta || typeof eta !== 'object') return null;
  const month = Number(eta.Month);
  const day = Number(eta.Day);
  const hour = Number(eta.Hour ?? 24);
  const minute = Number(eta.Minute ?? 60);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  const h = Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : 0;
  const m = Number.isInteger(minute) && minute >= 0 && minute < 60 ? minute : 0;
  const year = new Date(nowMs).getUTCFullYear();
  const candidates = [year - 1, year, year + 1]
    .map((y) => {
      const at = Date.UTC(y, month - 1, day, h, m);
      // 31 February is no date: Date.UTC would roll it into March.
      return new Date(at).getUTCDate() === day ? at : null;
    })
    .filter((at) => at !== null);
  const lookBackMs = 120 * 86_400_000;
  const ahead = candidates.filter((at) => at >= nowMs - lookBackMs);
  if (!ahead.length) return null;
  return ahead.reduce((best, at) =>
    Math.abs(at - nowMs) < Math.abs(best - nowMs) ? at : best,
  );
}

/**
 * The hazardous-cargo category a ship type's second digit gives, for the
 * types that carry one (2x wing-in-ground, 4x high-speed craft, 6x
 * passenger, 7x cargo, 8x tanker, 9x other): 1 is category X, 2 Y, 3 Z and 4
 * OS (IMO's MARPOL and IBC pollution categories). Null otherwise.
 */
export function hazardCategory(shipType) {
  const type = Number(shipType);
  if (!Number.isInteger(type) || type < 20 || type > 99) return null;
  const first = Math.floor(type / 10);
  if (![2, 4, 6, 7, 8, 9].includes(first)) return null;
  return { 1: 'X', 2: 'Y', 3: 'Z', 4: 'OS' }[type % 10] || null;
}

/** Messages only a Class A transponder sends, and only a Class B one. */
const CLASS_A_MESSAGES = new Set(['PositionReport', 'ShipStaticData']);
const CLASS_B_MESSAGES = new Set([
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'StaticDataReport',
]);

/** 'A' or 'B' for the transponder class an AISStream message type shows. */
export function aisClassOf(messageType) {
  if (CLASS_A_MESSAGES.has(messageType)) return 'A';
  if (CLASS_B_MESSAGES.has(messageType)) return 'B';
  return null;
}

/**
 * A static report's draught in metres: AIS sends tenths, AISStream relays
 * metres, and 0 means "not available". 25.5 is "25.5 m or more".
 */
export function draughtMetres(value) {
  if (value === null || value === undefined || value === '') return null;
  const draught = Number(value);
  return Number.isFinite(draught) && draught > 0 && draught <= 25.5
    ? draught
    : null;
}

/** A call sign as broadcast, or '' for AIS's empty and placeholder ones. */
export function callSignText(value) {
  const text = String(value ?? '')
    .replace(/@+$/g, '')
    .trim()
    .toUpperCase();
  if (!text || /^0+$/.test(text) || /^@+$/.test(text)) return '';
  return text;
}
