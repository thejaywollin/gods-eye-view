// A small local keyword builder for the eyewitness routes. A sibling branch
// adds a shared `buildEyewitnessQuery`; this one stays private to the layer
// (only `eventSearch` is used) so the two swap in one import.

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by for from has have he her his in into ' +
    'is it its of on or over said says she than that the their them they ' +
    'this to under up was were what when where which who will with after ' +
    'before amid about against new more most out off near says say report ' +
    'reports reported update live breaking video watch photos news'
  ).split(' '),
);
const MAX_TERMS = 6;
// The social search engines AND their terms: more than two find almost
// nothing, so the query is the place and the headline's first keyword.
const QUERY_TERMS = 2;
// How far a pin's place may be from the picture, by how the news placed it.
const RADIUS_KM = Object.freeze({ country: 250, region: 75, city: 15 });
const POINT_RADIUS_KM = 5;
// The time window searched: from before the event's first report to after
// its last.
const LEAD_MS = 6 * 3_600_000;
const TRAIL_MS = 48 * 3_600_000;

/** Up to six distinctive words of a headline, in order. */
export function keywords(title) {
  const words = String(title || '')
    .normalize('NFKC')
    .replace(/[‘’']/g, '')
    .split(/[^\p{L}\p{N}-]+/u)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length > 2 && !/^\d+$/.test(w))
    .filter((w) => !STOPWORDS.has(w.toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const word of words) {
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** The first, most local part of a place name ("Lalitpur, Nepal" → "Lalitpur"). */
const localPlace = (place) =>
  String(place || '')
    .split(',')[0]
    .trim()
    .slice(0, 60);

/**
 * What the routes are asked for an event: `{q, since, until, lat, lon,
 * radiusKm}`. The event is `{title, place, lat, lon, precision, at, firstAt}`
 * as the News card hands it over (times ISO).
 */
export function eventSearch(event, now = Date.now()) {
  const place = localPlace(event?.place);
  const words = keywords(event?.title).filter(
    (w) => w.toLowerCase() !== place.toLowerCase(),
  );
  const terms = place
    ? [place.includes(' ') ? `"${place}"` : place, ...words]
    : words;
  const first = Date.parse(event?.firstAt || event?.at);
  const last = Date.parse(event?.at || event?.firstAt);
  const start = Number.isFinite(first) ? first - LEAD_MS : now - 24 * 3_600_000;
  const end = Math.min(now, (Number.isFinite(last) ? last : now) + TRAIL_MS);
  return {
    q: terms.slice(0, QUERY_TERMS).join(' '),
    since: new Date(start).toISOString(),
    until: new Date(Math.max(start, end)).toISOString(),
    lat: Number.isFinite(event?.lat) ? Math.round(event.lat * 1e4) / 1e4 : null,
    lon: Number.isFinite(event?.lon) ? Math.round(event.lon * 1e4) / 1e4 : null,
    radiusKm: RADIUS_KM[event?.precision] ?? POINT_RADIUS_KM,
  };
}
