// Text and time helpers shared by the geotagged media sources (geo.js).

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** A code point from a numeric entity, or the entity unchanged when invalid. */
function codePoint(raw, number) {
  if (!Number.isInteger(number) || number <= 0 || number > 0x10ffff) return raw;
  try {
    return String.fromCodePoint(number);
  } catch {
    return raw;
  }
}

/**
 * Plain text from an HTML fragment: tags dropped, common entities decoded,
 * whitespace collapsed, cut to `max` characters. Never markup: the result is
 * shown as text, and a `<` left in it is only a character.
 * @param {unknown} value
 * @param {number} [max]
 */
export function plainText(value, max = 500) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (raw, hex) =>
      codePoint(raw, Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (raw, dec) => codePoint(raw, Number(dec)))
    .replace(/&([a-z]+);/gi, (raw, name) => ENTITIES[name.toLowerCase()] ?? raw)
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** `2024-05-01 12:34:56`, `2024:05:01 12:34`, `2024-05-01T12:34` or a bare date. */
function numericDate(text) {
  const match =
    /^(\d{4})[-:](\d{2})[-:](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
      text,
    );
  return match ? match.slice(1) : null;
}

/** Commons's written form: `16 December 2013, 18:26:38 (according to Exif data)`. */
function writtenDate(text) {
  const match =
    /^(\d{1,2}) ([A-Za-z]+) (\d{4})(?:,? (\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(
      text,
    );
  if (!match) return null;
  const month = MONTHS.indexOf(match[2].toLowerCase());
  if (month < 0) return null;
  return [
    match[3],
    String(month + 1).padStart(2, '0'),
    match[1].padStart(2, '0'),
    ...match.slice(4),
  ];
}

/**
 * An ISO instant from a camera date such as `2024-05-01 12:34:56`, EXIF's
 * `2024:05:01 12:34:56` or Commons's `16 December 2013, 18:26:38`, else null.
 * The camera clock carries no zone, so the
 * time is written as UTC: a reading of the clock, not a known instant. A date
 * without a time is midnight. Anything vaguer (a year, "circa") is null.
 * @param {unknown} value
 */
export function cameraDateIso(value) {
  const text = plainText(value, 200);
  const parts = numericDate(text) || writtenDate(text);
  if (!parts) return null;
  const [y, mo, d, h = '00', mi = '00', s = '00'] = parts;
  const ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  const date = new Date(ms);
  // Date.UTC rolls 2024-02-31 into March: such a date is no date.
  if (
    !Number.isFinite(ms) ||
    date.getUTCMonth() !== +mo - 1 ||
    date.getUTCDate() !== +d ||
    +h > 23 ||
    +mi > 59 ||
    +s > 59 ||
    +y < 1826
  )
    return null;
  return date.toISOString();
}

/** An ISO instant from a parseable date or Unix seconds, else null. */
export function isoOrNull(value, { unixSeconds = false } = {}) {
  if (value === null || value === undefined || value === '') return null;
  const ms = unixSeconds ? Number(value) * 1000 : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A WGS-84 coordinate pair, or null when either value is missing or out of range. */
export function coordinate(lat, lon) {
  const la = Number(lat);
  const lo = Number(lon);
  if (
    lat === null ||
    lon === null ||
    lat === '' ||
    lon === '' ||
    !Number.isFinite(la) ||
    !Number.isFinite(lo) ||
    Math.abs(la) > 90 ||
    Math.abs(lo) > 180
  )
    return null;
  return { lat: la, lon: lo };
}

/** Whether an item's time (taken, else posted) falls inside the window. */
export function inWindow(item, sinceMs, untilMs) {
  if (sinceMs === null && untilMs === null) return true;
  const ms = Date.parse(item.takenAt ?? item.postedAt ?? '');
  if (!Number.isFinite(ms)) return false;
  if (sinceMs !== null && ms < sinceMs) return false;
  if (untilMs !== null && ms > untilMs) return false;
  return true;
}
