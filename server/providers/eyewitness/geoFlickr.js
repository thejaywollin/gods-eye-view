// Flickr: geotagged photos and video near a point (`flickr.photos.search`,
// FLICKR_API_KEY). Only Creative Commons and public-domain licences are asked
// for, so every item may be shown with its licence and owner named.

import { coordinate, isoOrNull, plainText } from './geoText.js';

export const FLICKR_REST = 'https://api.flickr.com/services/rest/';
/** flickr.photos.search's own radius ceiling. */
export const FLICKR_MAX_RADIUS_KM = 32;
/**
 * Without a start time a geo search still needs a limiting date, else Flickr
 * answers only the last 12 hours: the default window is the last 30 days.
 */
export const FLICKR_DEFAULT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Flickr's largest page. */
const FLICKR_PER_PAGE_MAX = 250;

/**
 * Flickr's licence ids (flickr.photos.licenses.getInfo) that allow reuse with
 * attribution, or carry no known restriction. 0 (All Rights Reserved) is left
 * out, so it is never asked for.
 */
export const FLICKR_LICENSES = Object.freeze({
  1: 'CC BY-NC-SA 2.0',
  2: 'CC BY-NC 2.0',
  3: 'CC BY-NC-ND 2.0',
  4: 'CC BY 2.0',
  5: 'CC BY-SA 2.0',
  6: 'CC BY-ND 2.0',
  7: 'No known copyright restrictions',
  8: 'United States Government Work',
  9: 'CC0 1.0',
  10: 'Public Domain Mark 1.0',
  11: 'CC BY 4.0',
  12: 'CC BY-SA 4.0',
  13: 'CC BY-ND 4.0',
  14: 'CC BY-NC 4.0',
  15: 'CC BY-NC-SA 4.0',
  16: 'CC BY-NC-ND 4.0',
});

const CC_PATH = {
  1: 'by-nc-sa/2.0',
  2: 'by-nc/2.0',
  3: 'by-nc-nd/2.0',
  4: 'by/2.0',
  5: 'by-sa/2.0',
  6: 'by-nd/2.0',
  11: 'by/4.0',
  12: 'by-sa/4.0',
  13: 'by-nd/4.0',
  14: 'by-nc/4.0',
  15: 'by-nc-sa/4.0',
  16: 'by-nc-nd/4.0',
};

/** The licence's canonical page, where one exists. */
export function flickrLicenseUrl(id) {
  const key = Number(id);
  if (CC_PATH[key])
    return `https://creativecommons.org/licenses/${CC_PATH[key]}/`;
  if (key === 9) return 'https://creativecommons.org/publicdomain/zero/1.0/';
  if (key === 10) return 'https://creativecommons.org/publicdomain/mark/1.0/';
  if (key === 7) return 'https://www.flickr.com/commons/usage/';
  if (key === 8) return 'https://www.usa.gov/government-copyright';
  return null;
}

/** An error Flickr answered for the key itself (invalid, or the key's service). */
export class FlickrKeyError extends Error {
  constructor(code) {
    super(`Flickr refused the API key (${code})`);
    this.name = 'FlickrKeyError';
    this.code = code;
  }
}

/** Only an https Flickr static or page address is passed on. */
function flickrUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' &&
      /(^|\.)(flickr\.com|staticflickr\.com)$/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** Flickr's taken date (camera clock, no zone), unless Flickr marks it unknown or vague. */
function flickrTakenAt(photo) {
  if (String(photo.datetakenunknown ?? '0') !== '0') return null;
  if (String(photo.datetakengranularity ?? '0') !== '0') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(
    String(photo.datetaken || ''),
  );
  if (!match) return null;
  return isoOrNull(
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`,
  );
}

/**
 * One MediaItem from a flickr.photos.search photo, or null when it has no
 * reusable licence, no position or no picture.
 * @param {any} photo
 */
export function flickrItem(photo) {
  const license = FLICKR_LICENSES[Number(photo?.license)];
  if (!license) return null;
  if (!/^\d+$/.test(String(photo.id ?? ''))) return null;
  const owner = String(photo.owner ?? '');
  if (!/^[\w@-]+$/.test(owner)) return null;
  const at = coordinate(photo.latitude, photo.longitude);
  // Flickr writes 0,0 with accuracy 0 for a photo it has no place for.
  if (!at || (at.lat === 0 && at.lon === 0)) return null;
  const kind = photo.media === 'video' ? 'video' : 'image';
  const thumbUrl = flickrUrl(photo.url_m);
  if (!thumbUrl) return null;
  return {
    id: `flickr:${photo.id}`,
    source: 'flickr',
    postUrl: `https://www.flickr.com/photos/${encodeURIComponent(owner)}/${photo.id}`,
    // A video's stream needs another call (getSizes): the page plays it.
    mediaUrl: kind === 'image' ? flickrUrl(photo.url_o) || thumbUrl : null,
    thumbUrl,
    kind,
    postedAt: isoOrNull(photo.dateupload, { unixSeconds: true }),
    takenAt: flickrTakenAt(photo),
    author: plainText(photo.ownername, 200) || owner,
    text: plainText(photo.title),
    lat: at.lat,
    lon: at.lon,
    locationPrecision: 'geotag',
    license,
    licenseUrl: flickrLicenseUrl(photo.license),
    sensitive: false,
  };
}

/** `YYYY-MM-DD HH:MM:SS` in UTC, the MySQL datetime Flickr's date filters take. */
function mysqlDate(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Reusably licensed, geotagged Flickr photos and video near a point, newest
 * taken first. Without `sinceMs` the last 30 days (FLICKR_DEFAULT_WINDOW_MS).
 * @param {{lat: number, lon: number, radiusKm: number, sinceMs: number|null, untilMs: number|null, q: string, limit: number}} query
 * @param {{apiKey: string, getJson: (url: URL) => Promise<any>, now: () => number}} io
 */
export async function searchFlickr(
  { lat, lon, radiusKm, sinceMs, untilMs, q, limit },
  { apiKey, getJson, now },
) {
  const params = new URLSearchParams({
    method: 'flickr.photos.search',
    api_key: apiKey,
    lat: String(lat),
    lon: String(lon),
    radius: String(Math.min(FLICKR_MAX_RADIUS_KM, Math.max(0.01, radiusKm))),
    radius_units: 'km',
    has_geo: '1',
    license: Object.keys(FLICKR_LICENSES).join(','),
    safe_search: '1',
    content_types: '0',
    media: 'all',
    sort: 'date-taken-desc',
    extras: 'geo,date_taken,date_upload,license,owner_name,url_m,url_o,media',
    per_page: String(Math.min(FLICKR_PER_PAGE_MAX, Math.max(1, limit))),
    page: '1',
    format: 'json',
    nojsoncallback: '1',
  });
  if (sinceMs !== null) {
    params.set('min_taken_date', mysqlDate(sinceMs));
  } else {
    params.set(
      'min_upload_date',
      String(Math.floor((now() - FLICKR_DEFAULT_WINDOW_MS) / 1000)),
    );
  }
  if (untilMs !== null) params.set('max_taken_date', mysqlDate(untilMs));
  if (q) params.set('text', q);
  const url = new URL(FLICKR_REST);
  url.search = params.toString();
  const answer = await getJson(url);
  if (answer?.stat !== 'ok') {
    const code = Number(answer?.code);
    // 100 invalid key, 105 service unavailable for the key, 116 bad URL.
    if (code === 100) throw new FlickrKeyError(code);
    throw new Error(
      `Flickr search failed (${Number.isFinite(code) ? code : 'no code'})`,
    );
  }
  const photos = Array.isArray(answer.photos?.photo) ? answer.photos.photo : [];
  return photos.map(flickrItem).filter(Boolean);
}
