// Eyewitness search for a News-layer report: a short keyword query, a time
// window and a place, made from the report's own fields (title, place, time)
// by plain rules, with no model. The /api/eyewitness/* routes take what this
// returns as their query string (eyewitnessQueryParams).
//
// Social search engines (Bluesky, Reddit) AND their terms, so a whole
// headline finds nothing (three terms already find nothing for most stories
// on Bluesky): the query keeps two terms, the kind of event and the place,
// else a proper noun or the headline's next word. `broadQ` is the kind of
// event alone (null without one), for a caller to retry with when `q` finds
// nothing.

/** At most this many terms in a query. */
export const EYEWITNESS_MAX_TERMS = 2;
/** Posts from this long before the story's first report are searched. */
export const EYEWITNESS_LEAD_MS = 6 * 3_600_000;
/** …but never further back than this before now. */
export const EYEWITNESS_MAX_LOOKBACK_MS = 7 * 24 * 3_600_000;

// The radius a place's precision stands for, in km.
const RADIUS_KM = Object.freeze({
  exact: 10,
  point: 10,
  street: 10,
  city: 25,
  district: 50,
  region: 150,
  admin1: 150,
  state: 150,
  country: 500,
});
const DEFAULT_RADIUS_KM = 50;

// What happened: the words an eyewitness's post is most likely to share with
// the headline. The first found leads the query.
const EVENT_TERMS = new Set(
  `earthquake quake tremor tsunami eruption volcano wildfire fire blaze
  flood floods flooding landslide mudslide avalanche storm hurricane typhoon
  cyclone tornado blizzard hail heatwave drought explosion explosions blast
  blasts strike strikes airstrike airstrikes drone drones missile missiles
  rocket rockets shelling bombing bomb attack attacks shooting gunfire raid
  clashes protest protests protesters riot riots demonstration march rally
  crash collision derailment derailed sinking capsized shipwreck collapse
  collapsed outage blackout evacuation evacuated siege fighting battle
  offensive ambush hostage kidnapping stabbing arson smoke`
    .split(/\s+/)
    .filter(Boolean),
);

// Words that carry no search weight in a headline.
const STOP_WORDS = new Set(
  `a an the and or but nor of in on at to for from by with without into onto
  over under after before during amid amidst as about against between near
  is are was were be been being has have had do does did will would can
  could may might must shall should this that these those it its their his
  her our your they them he she we you who whom whose which what when where
  why how than then there here not no yes up down out off all any some more
  most many much few several other new latest live update updates breaking
  report reports reported says said say tells told claims claimed according
  video videos photo photos watch see shows show showing footage pictures
  images image news story stories analysis opinion explainer just now today
  yesterday tonight week amp via per huge massive major large big small
  deadly hits hit leaves left sparks causes caused`
    .split(/\s+/)
    .filter(Boolean),
);

// " - Reuters", " | BBC News", " — Al Jazeera": a publisher after the title.
const PUBLISHER_SUFFIX = /\s+[-|–—:]\s+[^-|–—:]{2,40}$/u;

function cleanTitle(title) {
  let text = String(title ?? '').trim();
  // Twice: "Story - Section | Outlet".
  for (let i = 0; i < 2 && PUBLISHER_SUFFIX.test(text); i++)
    text = text.replace(PUBLISHER_SUFFIX, '');
  return text;
}

/** The headline's words: letters and digits, apostrophes and quotes gone. */
function words(text) {
  return (
    text
      .replace(/['’](s)?\b/gu, '')
      .match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu)
      ?.map((word) => word.replace(/-+$/, '')) ?? []
  );
}

const lower = (word) => word.toLocaleLowerCase('en');
const isUpper = (word) => /^\p{Lu}/u.test(word);

/** The report's place name, first part only ("Kharkiv, Ukraine" → "Kharkiv"). */
function placeName(report) {
  const place =
    report?.geo?.place ||
    (Array.isArray(report?.pins) && report.pins.find((p) => p?.place)?.place) ||
    '';
  return String(place).split(/[,·]/)[0].trim().slice(0, 60) || null;
}

function position(report) {
  const candidates = [
    report?.geo,
    ...(Array.isArray(report?.pins) ? report.pins : []),
  ];
  for (const place of candidates) {
    const lat = Number(place?.lat);
    const lon = Number(place?.lon);
    if (
      place &&
      place.lat !== null &&
      place.lon !== null &&
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lon) <= 180
    )
      return {
        lat,
        lon,
        radiusKm:
          RADIUS_KM[String(place.precision || '').toLowerCase()] ??
          DEFAULT_RADIUS_KM,
      };
  }
  return { lat: null, lon: null, radiusKm: null };
}

function timeMs(value) {
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The search terms of a headline and place: the kind of event, the place, a
 * proper noun, then the headline's other words in order, at most
 * EYEWITNESS_MAX_TERMS, each once; none when the headline gives no term
 * beside the place.
 */
export function eyewitnessTerms(title, place = null) {
  const all = words(cleanTitle(title));
  const picked = [];
  const seen = new Set();
  const add = (word) => {
    const key = lower(word);
    if (
      picked.length >= EYEWITNESS_MAX_TERMS ||
      seen.has(key) ||
      STOP_WORDS.has(key) ||
      (key.length < 3 && !/\d/.test(key))
    )
      return;
    seen.add(key);
    picked.push(word);
  };
  const placeWords = place ? words(place) : [];
  const event = all.find((word) => EVENT_TERMS.has(lower(word)));
  if (event) add(lower(event));
  // A place already in the headline counts as its place term.
  const placeKeys = new Set(placeWords.map(lower));
  // The headline's first word is capitalized as a sentence start, so it is
  // no sign of a name.
  const named = all.filter(
    (word, index) =>
      index > 0 &&
      isUpper(word) &&
      !placeKeys.has(lower(word)) &&
      !EVENT_TERMS.has(lower(word)) &&
      !STOP_WORDS.has(lower(word)),
  );
  if (placeWords.length) {
    add(placeWords.join(' '));
    // Its words are not added again on their own.
    for (const key of placeKeys) seen.add(key);
  }
  if (named.length) add(named[0]);
  for (const word of all) add(word);
  // The place alone would find everything posted there.
  const placeTerm = placeWords.length ? lower(placeWords.join(' ')) : null;
  return picked.some((term) => lower(term) !== placeTerm) ? picked : [];
}

/**
 * The eyewitness search for one News-layer report (as records.js normalizes
 * it: `title`, `titleEn`, `publishedAt`, `geo`, `pins`, `event.firstAt`):
 * `{ q, broadQ, since, until, lat, lon, radiusKm, place }`, or null when the report
 * has no headline to search by. `since` is the story's first report less
 * EYEWITNESS_LEAD_MS, never more than a week back; `until` is when the story
 * was last reported (for a caller that wants to drop later posts).
 * @param {object} report
 * @param {number} [nowMs]
 */
export function buildEyewitnessQuery(report, nowMs = Date.now()) {
  const title = report?.titleEn || report?.title;
  if (typeof title !== 'string' || !title.trim()) return null;
  const place = placeName(report);
  const terms = eyewitnessTerms(title, place);
  if (!terms.length) return null;
  const quoted = terms.map((t) => (/\s/.test(t) ? `"${t}"` : t));
  const q = quoted.join(' ');

  const first =
    timeMs(report?.event?.firstAt) ?? timeMs(report?.publishedAt) ?? nowMs;
  const last =
    timeMs(report?.event?.lastAt) ?? timeMs(report?.publishedAt) ?? null;
  const since = Math.max(
    Math.min(first, nowMs) - EYEWITNESS_LEAD_MS,
    nowMs - EYEWITNESS_MAX_LOOKBACK_MS,
  );
  return {
    q,
    broadQ: EVENT_TERMS.has(terms[0]) && terms.length > 1 ? terms[0] : null,
    since: new Date(since).toISOString(),
    until: last === null ? null : new Date(last).toISOString(),
    ...position(report),
    place,
  };
}

/**
 * The query string for /api/eyewitness/social or /geo: `q`, `since` and,
 * when the report has a place, `lat`, `lon` and `radiusKm`.
 */
export function eyewitnessQueryParams(query, { limit } = {}) {
  const params = new URLSearchParams({ q: query.q, since: query.since });
  if (query.lat !== null && query.lon !== null) {
    params.set('lat', String(query.lat));
    params.set('lon', String(query.lon));
    if (query.radiusKm !== null) params.set('radiusKm', String(query.radiusKm));
  }
  if (Number.isInteger(limit)) params.set('limit', String(limit));
  return params;
}

// ── HOOK: optional model rewrite (not wired yet) ─────────────────────────
// A later wave may let Gemini or OpenAI rewrite the rule-made query (better
// synonyms, the local-language name of the place, hashtags people use). It
// runs only when a caller passes `rewrite`, an async function that receives
// `{ query, report }` and returns a replacement `q` string. Whatever it
// returns is checked as the server would check it (plain text, at most 200
// characters); anything else, a throw or a timeout keeps the rule-made query.
// Nothing here calls a model, holds a key or reaches the network.
export const EYEWITNESS_REWRITE_TIMEOUT_MS = 4000;

/**
 * The rule-made query, rewritten by `rewrite` when one is given and it
 * answers in time with a usable query.
 * @param {object} report
 * @param {{rewrite?: (input: {query: object, report: object}) => Promise<string>, nowMs?: number, timeoutMs?: number}} [options]
 */
export async function rewriteEyewitnessQuery(
  report,
  {
    rewrite = null,
    nowMs = Date.now(),
    timeoutMs = EYEWITNESS_REWRITE_TIMEOUT_MS,
  } = {},
) {
  const query = buildEyewitnessQuery(report, nowMs);
  if (!query || typeof rewrite !== 'function') return query;
  let timer;
  try {
    const answer = await Promise.race([
      Promise.resolve().then(() => rewrite({ query: { ...query }, report })),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs, null);
      }),
    ]);
    const q =
      typeof answer === 'string' ? answer.replace(/\s+/g, ' ').trim() : '';
    return q && q.length <= 200 ? { ...query, q, rewritten: true } : query;
  } catch {
    return query;
  } finally {
    clearTimeout(timer);
  }
}
