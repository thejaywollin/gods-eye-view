// Wikimedia Commons: geotagged files near a point (keyless MediaWiki API).
//
// One `list=geosearch` read in the File namespace, nearest first, then
// `prop=imageinfo` for those files in batches of 50 titles, one request at a
// time as Wikimedia's API etiquette asks. Every Commons file carries a free
// licence; each item names it and its author.

import { cameraDateIso, coordinate, isoOrNull, plainText } from './geoText.js';

export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
/** geosearch's own ceiling: 10 km. */
export const WIKIMEDIA_MAX_RADIUS_M = 10_000;
/** Files asked of geosearch: two imageinfo batches. */
export const WIKIMEDIA_GEOSEARCH_LIMIT = 100;
const TITLES_PER_BATCH = 50;
export const WIKIMEDIA_THUMB_WIDTH = 320;
const EXTMETADATA_FIELDS = [
  'Artist',
  'DateTimeOriginal',
  'ImageDescription',
  'LicenseShortName',
  'LicenseUrl',
  'ObjectName',
].join('|');

/** Photos and video only: no diagrams (SVG), documents or audio. */
function mediaKind(mime) {
  const type = String(mime || '').toLowerCase();
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/') && type !== 'image/svg+xml') return 'image';
  return null;
}

/** Only an https Wikimedia address is passed on. */
function wikimediaUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' &&
      /(^|\.)(wikimedia|wikipedia)\.org$/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** The file name without `File:` and its extension, for an item with no description. */
function fileLabel(title) {
  return String(title || '')
    .replace(/^File:/, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_/g, ' ');
}

/**
 * One MediaItem from a geosearch hit and its imageinfo page, or null when it
 * is no photo or video or lacks a usable address.
 * @param {{pageid: number, title: string, lat: number, lon: number}} hit
 * @param {any} page
 */
export function wikimediaItem(hit, page) {
  const info = page?.imageinfo?.[0];
  if (!info) return null;
  const kind = mediaKind(info.mime);
  const postUrl = wikimediaUrl(info.descriptionurl);
  if (!kind || !postUrl) return null;
  const meta = info.extmetadata || {};
  const value = (name) => meta[name]?.value;
  const at = coordinate(hit.lat, hit.lon);
  const mediaUrl = wikimediaUrl(info.url);
  const thumbUrl =
    wikimediaUrl(info.thumburl) || (kind === 'image' ? mediaUrl : null);
  const description =
    plainText(value('ImageDescription')) ||
    plainText(value('ObjectName')) ||
    plainText(fileLabel(hit.title));
  return {
    id: `wikimedia:${hit.pageid}`,
    source: 'wikimedia',
    postUrl,
    mediaUrl,
    thumbUrl,
    kind,
    postedAt: isoOrNull(info.timestamp),
    takenAt: cameraDateIso(value('DateTimeOriginal')),
    author: plainText(value('Artist'), 200) || plainText(info.user, 200),
    text: description,
    lat: at?.lat ?? null,
    lon: at?.lon ?? null,
    locationPrecision: at ? 'geotag' : 'none',
    license: plainText(value('LicenseShortName'), 100) || null,
    licenseUrl: (() => {
      try {
        const url = new URL(plainText(value('LicenseUrl'), 300));
        return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
      } catch {
        return null;
      }
    })(),
    sensitive: false,
  };
}

/**
 * Geotagged Commons photos and video within `radiusKm` of a point, nearest
 * first, at most WIKIMEDIA_GEOSEARCH_LIMIT. The radius is held to 10 km.
 * @param {{lat: number, lon: number, radiusKm: number}} query
 * @param {{getJson: (url: URL) => Promise<any>}} io
 */
export async function searchWikimedia({ lat, lon, radiusKm }, { getJson }) {
  const radius = Math.max(
    10,
    Math.min(WIKIMEDIA_MAX_RADIUS_M, Math.round(radiusKm * 1000)),
  );
  const search = new URL(COMMONS_API);
  search.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    list: 'geosearch',
    gscoord: `${lat}|${lon}`,
    gsradius: String(radius),
    gsnamespace: '6',
    gslimit: String(WIKIMEDIA_GEOSEARCH_LIMIT),
    gsprimary: 'primary',
  }).toString();
  const found = await getJson(search);
  if (found?.error) throw new Error(`Commons geosearch: ${found.error.code}`);
  const hits = (found?.query?.geosearch || []).filter(
    (hit) => Number.isInteger(hit?.pageid) && typeof hit.title === 'string',
  );
  const items = [];
  for (let start = 0; start < hits.length; start += TITLES_PER_BATCH) {
    const batch = hits.slice(start, start + TITLES_PER_BATCH);
    const info = new URL(COMMONS_API);
    info.search = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'imageinfo',
      pageids: batch.map((hit) => hit.pageid).join('|'),
      iiprop: 'url|extmetadata|timestamp|mime|user',
      iiurlwidth: String(WIKIMEDIA_THUMB_WIDTH),
      iiextmetadatafilter: EXTMETADATA_FIELDS,
      iiextmetadatalanguage: 'en',
    }).toString();
    const answer = await getJson(info);
    if (answer?.error)
      throw new Error(`Commons imageinfo: ${answer.error.code}`);
    const pages = new Map(
      (answer?.query?.pages || []).map((page) => [page.pageid, page]),
    );
    for (const hit of batch) {
      const item = wikimediaItem(hit, pages.get(hit.pageid));
      if (item) items.push(item);
    }
  }
  return items;
}
