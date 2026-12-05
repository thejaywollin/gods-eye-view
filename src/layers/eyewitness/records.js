// The MediaItem contract the eyewitness routes share
// (`/api/eyewitness/social`, `/api/eyewitness/geo`), read defensively: a
// route answers `{ items, source, fetchedAt, keyRequired? }`. No i18n here:
// the source imports this module too.

export const MEDIA_SOURCES = Object.freeze([
  'bluesky',
  'reddit',
  'wikimedia',
  'flickr',
]);
/** Posts by people on social networks: faces and number plates unblurred. */
export const SOCIAL_SOURCES = Object.freeze(['bluesky', 'reddit']);
/** Openly licensed photo archives: thumbnails may show with their credit. */
export const LICENSED_SOURCES = Object.freeze(['wikimedia', 'flickr']);
export const LOCATION_PRECISIONS = Object.freeze([
  'exif',
  'geotag',
  'query',
  'none',
]);
/** Precisions placed at the item's own coordinates on the globe. */
export const GEOTAGGED_PRECISIONS = Object.freeze(['exif', 'geotag']);

/**
 * THE privacy gate for pictures from social posts. Bluesky and Reddit
 * pictures show people and vehicles as they were posted; until the local
 * face/plate-blur worker (wave 6b) exists, their items are text cards with a
 * link out and no image, thumbnail or video anywhere in the view. Turning
 * this on is the one change that lets blurred social media through
 * `mediaPreview`, and only once that worker serves the blurred copies.
 */
export const SOCIAL_MEDIA_BLUR_READY = false;

const TEXT_MAX = 500;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;

const text = (value, max) =>
  typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
const finite = (value, min, max) => {
  const n = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
/** An ISO time, normalized to UTC, or null. */
function iso(value) {
  if (typeof value !== 'string' || !ISO.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
/** An http(s) URL, or null: no javascript:, data: or relative links. */
export function httpUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** One MediaItem as the contract describes it, or null when unusable. */
export function normalizeMediaItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = MEDIA_SOURCES.includes(raw.source) ? raw.source : null;
  const id = text(raw.id, 256);
  const postUrl = httpUrl(raw.postUrl);
  const postedAt = iso(raw.postedAt);
  if (!source || !id || !postUrl || !postedAt) return null;
  let lat = finite(raw.lat, -90, 90);
  let lon = finite(raw.lon, -180, 180);
  if (lat === null || lon === null) lat = lon = null;
  let locationPrecision = LOCATION_PRECISIONS.includes(raw.locationPrecision)
    ? raw.locationPrecision
    : 'none';
  // A precision that claims a place without coordinates has none.
  if (lat === null && locationPrecision !== 'none') locationPrecision = 'none';
  return {
    id,
    source,
    postUrl,
    mediaUrl: httpUrl(raw.mediaUrl),
    thumbUrl: httpUrl(raw.thumbUrl),
    kind: raw.kind === 'video' ? 'video' : 'image',
    postedAt,
    takenAt: iso(raw.takenAt),
    author: text(raw.author, 120),
    text: text(raw.text, TEXT_MAX),
    lat,
    lon,
    locationPrecision,
    license: text(raw.license, 120) || null,
    // Anything but an explicit false is treated as sensitive.
    sensitive: raw.sensitive !== false,
  };
}

/**
 * A route's payload: `{items, source, fetchedAt, keyRequired}`, or null when
 * it is not one.
 */
export function normalizeRoutePayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.items))
    return null;
  const items = [];
  for (const raw of payload.items.slice(0, 500)) {
    const item = normalizeMediaItem(raw);
    if (item) items.push(item);
  }
  return {
    items,
    source: text(payload.source, 64) || null,
    fetchedAt: iso(payload.fetchedAt),
    keyRequired: payload.keyRequired === true,
  };
}

/** When the picture was taken if known, else when it was posted (ms). */
export const itemTime = (item) => Date.parse(item.takenAt || item.postedAt);

const precisionRank = (item) =>
  LOCATION_PRECISIONS.length -
  LOCATION_PRECISIONS.indexOf(item.locationPrecision);

/** The post's address with no fragment, tracking query or trailing slash. */
function postKey(url) {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()])
      if (/^utm_|^ref$|^context$|^share_id$/i.test(key))
        u.searchParams.delete(key);
    u.hash = '';
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${path}${u.search}`;
  } catch {
    return url;
  }
}

/**
 * Both routes' items as one list, each picture once, oldest first. The same
 * post or the same picture reached twice (a cross-post, a repeated page,
 * both routes) keeps the copy best placed, then the one with more text; an
 * item the copies disagree on is sensitive if either says so.
 */
export function mergeMediaItems(...lists) {
  const kept = [];
  const byKey = new Map();
  const better = (a, b) =>
    precisionRank(a) - precisionRank(b) || a.text.length - b.text.length;
  for (const list of lists)
    for (const item of list || []) {
      if (!item) continue;
      const keys = [
        `id:${item.source}:${item.id}`,
        `post:${postKey(item.postUrl)}`,
        item.mediaUrl ? `media:${item.mediaUrl}` : null,
      ].filter(Boolean);
      const index = keys.map((k) => byKey.get(k)).find((i) => i !== undefined);
      if (index === undefined) {
        for (const k of keys) byKey.set(k, kept.length);
        kept.push(item);
        continue;
      }
      const current = kept[index];
      const winner = better(item, current) > 0 ? item : current;
      kept[index] = {
        ...winner,
        sensitive: current.sensitive || item.sensitive,
      };
      for (const k of keys) byKey.set(k, index);
    }
  return kept.sort(
    (a, b) => itemTime(a) - itemTime(b) || a.id.localeCompare(b.id),
  );
}

/**
 * The picture a view may show for an item, or null for a link-only card.
 * Sensitive items are always link-only; social items are link-only while
 * `SOCIAL_MEDIA_BLUR_READY` is off; licensed archive items show an HTTPS
 * thumbnail only when they carry a licence, which is shown beside it with
 * the author.
 */
export function mediaPreview(
  item,
  { blurReady = SOCIAL_MEDIA_BLUR_READY } = {},
) {
  if (!item || item.sensitive) return null;
  const social = SOCIAL_SOURCES.includes(item.source);
  if (social && !blurReady) return null;
  if (!social && !LICENSED_SOURCES.includes(item.source)) return null;
  if (!social && !item.license) return null;
  const thumb = [item.thumbUrl, item.kind === 'image' ? item.mediaUrl : null]
    .filter(Boolean)
    .find((url) => url.startsWith('https://'));
  if (!thumb) return null;
  return {
    thumbUrl: thumb,
    license: item.license,
    author: item.author,
  };
}

/** Time windows the panel offers, newest back from now. */
export const TIME_WINDOWS = Object.freeze({
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  all: Number.POSITIVE_INFINITY,
});
export const normalizeTimeWindow = (value) =>
  Object.hasOwn(TIME_WINDOWS, value) ? value : 'all';

/** Items taken or posted within the window back from `now`, oldest first. */
export function filterByTimeWindow(items, windowId, now) {
  const span = TIME_WINDOWS[normalizeTimeWindow(windowId)];
  if (!Number.isFinite(span)) return [...items];
  return items.filter((item) => {
    const at = itemTime(item);
    return at >= now - span && at <= now + 5 * 60_000;
  });
}

/**
 * The media cloud over an event: geotagged items (EXIF or a geotag) grouped
 * by place (~10 m) as markers at their own coordinates; everything else —
 * placed only by the query, or not at all — one floating cluster over the
 * event point with its count.
 * @returns {{markers: {key, lat, lon, items}[], cluster: ?{lat, lon, items}}}
 */
export function mediaCloud(items, event) {
  const markers = new Map();
  const loose = [];
  for (const item of items) {
    if (
      GEOTAGGED_PRECISIONS.includes(item.locationPrecision) &&
      item.lat !== null
    ) {
      const key = `${item.lat.toFixed(4)},${item.lon.toFixed(4)}`;
      const marker = markers.get(key);
      if (marker) marker.items.push(item);
      else
        markers.set(key, { key, lat: item.lat, lon: item.lon, items: [item] });
    } else loose.push(item);
  }
  const placed =
    event && Number.isFinite(event.lat) && Number.isFinite(event.lon);
  return {
    markers: [...markers.values()],
    cluster:
      loose.length && placed
        ? { lat: event.lat, lon: event.lon, items: loose }
        : null,
  };
}
