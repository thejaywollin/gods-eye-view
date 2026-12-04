// Shared pieces of the social eyewitness harvester (/api/eyewitness/social):
// the request's parameters, the MediaItem fields every source fills the same
// way, and the merge of several sources' items into one answer. Pure: no
// network, no clock but the one passed in.
//
// MediaItem = { id, source, postUrl, mediaUrl, thumbUrl, kind, postedAt,
//   takenAt, author, text, lat, lon, locationPrecision, license, sensitive }
// (the contract shared with /api/eyewitness/geo and the Eyewitness layer).

export const SOCIAL_DEFAULT_LIMIT = 40;
export const SOCIAL_MAX_LIMIT = 100;
export const SOCIAL_TEXT_MAX = 500;
export const SOCIAL_QUERY_MAX = 200;
/** The oldest `since` a request may ask for: a week back. */
export const SOCIAL_MAX_LOOKBACK_MS = 7 * 24 * 3_600_000;
/** Without `since`, posts of the last day. */
export const SOCIAL_DEFAULT_LOOKBACK_MS = 24 * 3_600_000;
const MAX_RADIUS_KM = 2000;
const READ_GRAIN_MS = 15 * 60_000;
const SUBREDDIT = /^[A-Za-z0-9_]{2,21}$/;
const LANG = /^[a-z]{2,3}$/;

/** One line of plain text, at most `max` characters, or ''. */
export function plainText(value, max = SOCIAL_TEXT_MAX) {
  if (typeof value !== 'string') return '';
  // Control characters (but \n and \t, folded below) are no text.
  const flat = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  const text = flat.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** An https URL without credentials, as a string, or null. */
export function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** An ISO timestamp from a date string or epoch milliseconds, or null. */
export function isoTime(value) {
  const ms =
    typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function finiteParam(params, name, min, max) {
  const raw = params.get(name);
  if (raw === null || raw.trim() === '') return { value: null };
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max)
    return { error: `invalid_${name}` };
  return { value };
}

/**
 * The request's parameters, validated: `{query}` or `{error}`.
 * `q` (required, ≤200 characters), `since` (ISO, at most a week back; a
 * future or missing value means a day back), `lat`/`lon` (both or neither),
 * `radiusKm`, `limit` (default 40, at most 100), `lang` (ISO 639 code) and
 * `sub` (Reddit subreddit hints, `a+b` or `a,b`, up to five).
 * @param {URLSearchParams} params
 * @param {number} nowMs
 */
export function parseSocialQuery(params, nowMs) {
  const q = plainText(params.get('q') ?? '', 10_000);
  if (!q) return { error: 'missing_q' };
  if (q.length > SOCIAL_QUERY_MAX) return { error: 'invalid_q' };

  let sinceMs = nowMs - SOCIAL_DEFAULT_LOOKBACK_MS;
  const rawSince = params.get('since');
  if (rawSince !== null && rawSince.trim() !== '') {
    const parsed = Date.parse(rawSince);
    if (!Number.isFinite(parsed)) return { error: 'invalid_since' };
    if (parsed <= nowMs)
      sinceMs = Math.max(parsed, nowMs - SOCIAL_MAX_LOOKBACK_MS);
  }
  // Upstreams are read from a quarter-hour back from `since`, so requests
  // minutes apart (a default `since` moves with the clock) share one read;
  // the answer is then cut at `since` itself.
  sinceMs = Math.floor(sinceMs / 60_000) * 60_000;
  const readSinceMs = Math.floor(sinceMs / READ_GRAIN_MS) * READ_GRAIN_MS;

  const lat = finiteParam(params, 'lat', -90, 90);
  const lon = finiteParam(params, 'lon', -180, 180);
  const radius = finiteParam(params, 'radiusKm', 0, MAX_RADIUS_KM);
  for (const part of [lat, lon, radius])
    if (part.error) return { error: part.error };
  if ((lat.value === null) !== (lon.value === null))
    return { error: 'invalid_lat_lon' };

  let limit = SOCIAL_DEFAULT_LIMIT;
  const rawLimit = params.get('limit');
  if (rawLimit !== null && rawLimit.trim() !== '') {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1)
      return { error: 'invalid_limit' };
    limit = Math.min(parsed, SOCIAL_MAX_LIMIT);
  }

  const rawLang = (params.get('lang') ?? '').trim().toLowerCase();
  if (rawLang && !LANG.test(rawLang)) return { error: 'invalid_lang' };

  const rawSub = (params.get('sub') ?? '').trim();
  const subreddits = rawSub
    ? [...new Set(rawSub.split(/[+,\s]+/).map((s) => s.trim().toLowerCase()))]
    : [];
  if (subreddits.length > 5 || subreddits.some((s) => !SUBREDDIT.test(s)))
    return { error: 'invalid_sub' };

  return {
    query: {
      q,
      sinceMs,
      readSinceMs,
      lat: lat.value,
      lon: lon.value,
      radiusKm: radius.value,
      limit,
      lang: rawLang || null,
      subreddits,
    },
  };
}

/**
 * The cache key of a request: what the upstream reads depend on. Position,
 * radius and limit are applied to the cached items afterwards.
 */
export function socialCacheKey(query) {
  return JSON.stringify([
    query.q.toLowerCase(),
    query.readSinceMs,
    query.lang,
    query.subreddits.join('+'),
  ]);
}

/**
 * One MediaItem from a source's fields, with the shared defaults; null
 * without a permalink or post time.
 */
export function mediaItem(fields) {
  const postUrl = httpsUrl(fields.postUrl);
  const postedAt = isoTime(fields.postedAt);
  if (!postUrl || !postedAt || !fields.id) return null;
  return {
    id: fields.id,
    source: fields.source,
    postUrl,
    mediaUrl: httpsUrl(fields.mediaUrl),
    thumbUrl: httpsUrl(fields.thumbUrl),
    kind: fields.kind === 'video' ? 'video' : 'image',
    postedAt,
    takenAt: null,
    author: plainText(fields.author, 100),
    text: plainText(fields.text),
    lat: null,
    lon: null,
    locationPrecision: 'none',
    license: null,
    sensitive: fields.sensitive === true,
  };
}

/**
 * Several sources' items as one list: one item per id and per media URL
 * (the first source listed keeps it), posts before `sinceMs` dropped, newest
 * first.
 */
export function mergeSocialItems(lists, sinceMs = -Infinity) {
  const ids = new Set();
  const media = new Set();
  const merged = [];
  for (const items of lists)
    for (const item of items) {
      if (!item || ids.has(item.id)) continue;
      if (item.mediaUrl && media.has(item.mediaUrl)) continue;
      if (Date.parse(item.postedAt) < sinceMs) continue;
      ids.add(item.id);
      if (item.mediaUrl) media.add(item.mediaUrl);
      merged.push(item);
    }
  return merged.sort(
    (a, b) =>
      Date.parse(b.postedAt) - Date.parse(a.postedAt) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * The items a request is answered with: none older than its `since`, at
 * most `limit`, placed at the request's position when it gave one
 * (`locationPrecision: 'query'` — the posts carry no position of their own).
 */
export function placeSocialItems(items, query) {
  const placed = query.lat !== null && query.lon !== null;
  return items
    .filter((item) => Date.parse(item.postedAt) >= query.sinceMs)
    .slice(0, query.limit)
    .map((item) =>
      placed
        ? {
            ...item,
            lat: query.lat,
            lon: query.lon,
            locationPrecision: 'query',
          }
        : item,
    );
}

/** Upstream Retry-After (seconds or a date) as a delay of 5 s–1 h. */
export function retryAfterMs(raw, nowMs, fallbackMs = 60_000) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return fallbackMs;
  const seconds = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - nowMs;
  if (!Number.isFinite(delay) || delay < 0) return fallbackMs;
  return Math.min(3_600_000, Math.max(5000, delay));
}
