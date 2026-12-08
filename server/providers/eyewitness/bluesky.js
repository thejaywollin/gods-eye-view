// Bluesky for the social eyewitness harvester: keyless post search on the
// Bluesky AppView (app.bsky.feed.searchPosts), kept to posts with a picture
// or a clip. `public.api.bsky.app` refuses searchPosts without a session
// (403); `api.bsky.app` answers it keyless.

import { readResponseJsonCapped } from '../common/http.js';
import { httpsUrl, mediaItem } from './socialCommon.js';

export const BLUESKY_SEARCH_URL =
  'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts';
const MAX_BYTES = 4 * 1024 * 1024;
const PAGE_LIMIT = 100;
// Self-labels and moderation labels that mean the picture is not for
// everyone; the layer shows no social picture inline yet either way.
const SENSITIVE_LABELS = new Set([
  'porn',
  'sexual',
  'nudity',
  'graphic-media',
  'gore',
  'nsfl',
]);
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
const HANDLE = /^[A-Za-z0-9.-]{1,253}$/;

/** The search URL for a validated social query. */
export function blueskySearchUrl(query) {
  const url = new URL(BLUESKY_SEARCH_URL);
  url.searchParams.set('q', query.q);
  url.searchParams.set('sort', 'latest');
  url.searchParams.set('since', new Date(query.readSinceMs).toISOString());
  url.searchParams.set('limit', String(PAGE_LIMIT));
  if (query.lang) url.searchParams.set('lang', query.lang);
  return url;
}

/** The picture or clip of an embed view (also inside a quote), or null. */
function embedMedia(embed) {
  if (!embed || typeof embed !== 'object') return null;
  const type = String(embed.$type || '');
  if (type === 'app.bsky.embed.recordWithMedia#view')
    return embedMedia(embed.media);
  if (type === 'app.bsky.embed.images#view') {
    const image = Array.isArray(embed.images)
      ? embed.images.find((i) => httpsUrl(i?.fullsize) || httpsUrl(i?.thumb))
      : null;
    if (!image) return null;
    return {
      kind: 'image',
      mediaUrl: image.fullsize || image.thumb,
      thumbUrl: image.thumb || image.fullsize,
    };
  }
  if (type === 'app.bsky.embed.video#view') {
    if (!httpsUrl(embed.playlist) && !httpsUrl(embed.thumbnail)) return null;
    return {
      kind: 'video',
      mediaUrl: embed.playlist || null,
      thumbUrl: embed.thumbnail || null,
    };
  }
  return null;
}

function labelled(post) {
  const labels = [
    ...(Array.isArray(post?.labels) ? post.labels : []),
    ...(Array.isArray(post?.record?.labels?.values)
      ? post.record.labels.values
      : []),
  ];
  return labels.some((label) => SENSITIVE_LABELS.has(String(label?.val)));
}

/** One Bluesky post view as a MediaItem, or null without a picture or clip. */
export function blueskyPostItem(post) {
  const media = embedMedia(post?.embed);
  if (!media) return null;
  const uri = String(post.uri || '');
  const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri);
  if (!match || !RKEY.test(match[2])) return null;
  const handle = String(post.author?.handle || '');
  // The handle reads better in a link; the DID holds when it is invalid.
  const actor =
    HANDLE.test(handle) && handle !== 'handle.invalid' ? handle : match[1];
  return mediaItem({
    id: `bluesky:${uri.slice('at://'.length)}`,
    source: 'bluesky',
    postUrl: `https://bsky.app/profile/${encodeURIComponent(actor)}/post/${match[2]}`,
    ...media,
    postedAt: post.record?.createdAt || post.indexedAt,
    author: handle || match[1],
    text: post.record?.text,
    sensitive: labelled(post),
  });
}

/** A searchPosts answer's posts as MediaItems; null when it is no answer. */
export function blueskyItems(payload) {
  if (!Array.isArray(payload?.posts)) return null;
  return payload.posts.map(blueskyPostItem).filter(Boolean);
}

/**
 * Read one page of matching posts.
 * @returns {Promise<{status: 'ok', items: object[]} | {status: 'rate_limited', retryAfter: string|null} | {status: 'error'}>}
 */
export async function searchBluesky(
  query,
  { fetchImpl, userAgent, timeoutMs },
) {
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(blueskySearchUrl(query), {
    signal,
    redirect: 'error',
    headers: { Accept: 'application/json', 'User-Agent': userAgent },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429)
      return {
        status: 'rate_limited',
        retryAfter: response.headers.get('retry-after'),
      };
    return { status: 'error' };
  }
  const items = blueskyItems(
    await readResponseJsonCapped(response, MAX_BYTES, signal),
  );
  return items ? { status: 'ok', items } : { status: 'error' };
}
