// Maritime Identification Digits (MID): the three digits that lead a ship's
// MMSI and name the administration that assigned it (ITU-R M.585, Appendix
// 43 of the Radio Regulations; table as published by the ITU MARS database).
// A portable, pure module: no i18n, no renderer.

/**
 * Every MID the ITU has allocated, as ranges and single values. A ship
 * station's MMSI is MIDxxxxxx, so its first digit is 2 to 7.
 */
const MID_ALLOCATIONS = [
  // Europe
  [201, 216],
  [218, 220],
  [224, 259],
  [261, 279],
  // North and Central America, Caribbean
  301,
  [303, 312],
  314,
  316,
  319,
  321,
  323,
  325,
  327,
  [329, 332],
  334,
  336,
  [338, 339],
  341,
  343,
  345,
  [347, 348],
  350,
  [351, 359],
  [361, 362],
  364,
  [366, 379],
  // Asia
  401,
  403,
  405,
  408,
  410,
  [412, 414],
  [416, 417],
  419,
  [422, 423],
  425,
  428,
  [431, 432],
  434,
  [436, 438],
  [440, 441],
  443,
  445,
  447,
  [450, 451],
  453,
  455,
  457,
  459,
  461,
  463,
  466,
  468,
  [470, 473],
  475,
  [477, 478],
  // Oceania and South-East Asia
  501,
  503,
  506,
  508,
  [510, 512],
  [514, 516],
  518,
  520,
  523,
  525,
  529,
  531,
  533,
  536,
  538,
  540,
  542,
  544,
  546,
  548,
  550,
  553,
  555,
  557,
  559,
  561,
  [563, 567],
  570,
  572,
  574,
  [576, 578],
  // Africa
  601,
  603,
  605,
  [607, 613],
  [615, 622],
  [624, 627],
  [629, 638],
  642,
  [644, 645],
  647,
  [649, 650],
  [654, 657],
  [659, 672],
  [674, 679],
  // South America
  701,
  710,
  720,
  725,
  730,
  735,
  740,
  745,
  750,
  755,
  760,
  765,
  770,
  775,
];

const VALID_MIDS = new Set(
  MID_ALLOCATIONS.flatMap((entry) => {
    if (typeof entry === 'number') return [entry];
    const [from, to] = entry;
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }),
);

/** Whether a three-digit MID has been allocated by the ITU. */
export function isAllocatedMid(mid) {
  return VALID_MIDS.has(Number(mid));
}

/**
 * Where an MMSI's MID sits, by its form (ITU-R M.585): a ship's MIDxxxxxx,
 * a craft associated with a parent ship's 98MIDxxxx, an aid's 99MIDxxxx, a
 * coast station's 00MIDxxxx, a group's 0MIDxxxxx, a SAR aircraft's
 * 111MIDxxx, a handheld's 8MIDxxxxx. Distress devices (970, 972, 974) carry
 * no MID.
 */
function midOf(mmsi) {
  if (/^97[024]/.test(mmsi)) return { form: 'distress', mid: null };
  if (/^111/.test(mmsi)) return { form: 'sar-aircraft', mid: mmsi.slice(3, 6) };
  if (/^00/.test(mmsi)) return { form: 'coast', mid: mmsi.slice(2, 5) };
  if (/^0/.test(mmsi)) return { form: 'group', mid: mmsi.slice(1, 4) };
  if (/^9[89]/.test(mmsi)) return { form: 'auxiliary', mid: mmsi.slice(2, 5) };
  if (/^8/.test(mmsi)) return { form: 'handheld', mid: mmsi.slice(1, 4) };
  if (/^[2-7]/.test(mmsi)) return { form: 'ship', mid: mmsi.slice(0, 3) };
  return { form: 'unknown', mid: null };
}

/** MMSIs transponders are known to leave in by default or by mistake. */
const PLACEHOLDER_MMSI = /^(\d)\1{8}$|^123456789$|^987654321$/;

/**
 * Whether an MMSI's identity is malformed: not nine digits, a placeholder
 * (all one digit, 123456789), or a MID the ITU never allocated.
 * @param {string} mmsi Nine-digit MMSI (after `normalizeMmsi`).
 * @returns {null|{reason: 'format'|'placeholder'|'unallocated-mid', mid: ?string}}
 *   null when the MMSI is well formed.
 */
export function mmsiIdentityProblem(mmsi) {
  const text = String(mmsi ?? '').trim();
  if (!/^\d{9}$/.test(text)) return { reason: 'format', mid: null };
  if (PLACEHOLDER_MMSI.test(text)) return { reason: 'placeholder', mid: null };
  const { form, mid } = midOf(text);
  if (form === 'distress') return null;
  if (form === 'unknown' || mid === null) return { reason: 'format', mid };
  return isAllocatedMid(mid) ? null : { reason: 'unallocated-mid', mid };
}
