// Reddit for the social eyewitness harvester: app-only OAuth
// (client_credentials, REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET) and link
// search, kept to posts with a picture, a gallery or a clip. Without both
// variables the source answers "key required" and reads nothing.

import { readResponseJsonCapped } from '../common/http.js';
import { httpsUrl, mediaItem } from './socialCommon.js';

export const REDDIT_TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
export const REDDIT_API_ORIGIN = 'https://oauth.reddit.com';
const MAX_BYTES = 4 * 1024 * 1024;
const TOKEN_MAX_BYTES = 16 * 1024;
const PAGE_LIMIT = 100;
const POST_ID = /^[a-z0-9]{1,16}$/;

/** The configured app credentials, or null unless both are set. */
export function redditCredentials(env) {
  const id = String(env?.REDDIT_CLIENT_ID ?? '').trim();
  const secret = String(env?.REDDIT_CLIENT_SECRET ?? '').trim();
  return id && secret ? { id, secret } : null;
}

/** Reddit's coarse time filter that still covers `sinceMs`. */
export function redditTimeFilter(sinceMs, nowMs) {
  const age = nowMs - sinceMs;
  if (age <= 3_600_000) return 'hour';
  if (age <= 24 * 3_600_000) return 'day';
  if (age <= 7 * 24 * 3_600_000) return 'week';
  return 'month';
}

/** The search URL for a validated social query. */
export function redditSearchUrl(query, nowMs) {
  const path = query.subreddits.length
    ? `/r/${query.subreddits.join('+')}/search`
    : '/search';
  const url = new URL(path, REDDIT_API_ORIGIN);
  // Link posts only: a text post has no picture of its own.
  url.searchParams.set('q', `${query.q} self:no`);
  url.searchParams.set('sort', 'new');
  url.searchParams.set('t', redditTimeFilter(query.readSinceMs, nowMs));
  url.searchParams.set('type', 'link');
  url.searchParams.set('limit', String(PAGE_LIMIT));
  // URLs arrive unescaped (no &amp;).
  url.searchParams.set('raw_json', '1');
  if (query.subreddits.length) url.searchParams.set('restrict_sr', '1');
  return url;
}

function previewImage(post) {
  const image = post?.preview?.images?.[0];
  return httpsUrl(image?.source?.url) || null;
}

function previewThumb(post) {
  const image = post?.preview?.images?.[0];
  const sizes = Array.isArray(image?.resolutions) ? image.resolutions : [];
  // The smallest copy at least 320 px wide, else the largest there is.
  const fit =
    sizes.find((size) => size?.width >= 320 && httpsUrl(size?.url)) ||
    [...sizes].reverse().find((size) => httpsUrl(size?.url));
  return httpsUrl(fit?.url) || previewImage(post) || httpsUrl(post?.thumbnail);
}

/** A post's picture or clip, or null when it has neither. */
function postMedia(post) {
  if (post.is_gallery && post.media_metadata && post.gallery_data) {
    for (const entry of post.gallery_data.items ?? []) {
      const meta = post.media_metadata[entry?.media_id];
      if (meta?.status !== 'valid') continue;
      const animated = httpsUrl(meta.s?.mp4);
      const still = httpsUrl(meta.s?.u) || httpsUrl(meta.s?.gif);
      const thumbs = Array.isArray(meta.p) ? meta.p : [];
      const thumb =
        httpsUrl(thumbs.find((p) => p?.x >= 320)?.u) ||
        httpsUrl(thumbs.at(-1)?.u) ||
        still;
      if (animated)
        return { kind: 'video', mediaUrl: animated, thumbUrl: thumb };
      if (still) return { kind: 'image', mediaUrl: still, thumbUrl: thumb };
    }
    return null;
  }
  const hosted = post.secure_media?.reddit_video || post.media?.reddit_video;
  if (post.is_video && httpsUrl(hosted?.fallback_url))
    return {
      kind: 'video',
      mediaUrl: hosted.fallback_url,
      thumbUrl: previewThumb(post),
    };
  const looped = post.preview?.reddit_video_preview;
  if (httpsUrl(looped?.fallback_url))
    return {
      kind: 'video',
      mediaUrl: looped.fallback_url,
      thumbUrl: previewThumb(post),
    };
  const link = httpsUrl(post.url_overridden_by_dest) || httpsUrl(post.url);
  if (post.post_hint === 'image' && link)
    return { kind: 'image', mediaUrl: link, thumbUrl: previewThumb(post) };
  if (post.post_hint === 'rich:video' && link)
    return { kind: 'video', mediaUrl: link, thumbUrl: previewThumb(post) };
  return null;
}

/** One Reddit link post (a listing child's `data`) as a MediaItem, or null. */
export function redditPostItem(post) {
  if (!post || typeof post !== 'object') return null;
  const id = String(post.id || '');
  if (!POST_ID.test(id)) return null;
  // Removed posts keep a listing entry but no media worth linking to.
  if (post.removed_by_category) return null;
  const media = postMedia(post);
  if (!media) return null;
  const permalink = String(post.permalink || '');
  if (!permalink.startsWith('/r/')) return null;
  const title = String(post.title || '');
  const body = String(post.selftext || '');
  return mediaItem({
    id: `reddit:${id}`,
    source: 'reddit',
    postUrl: `https://www.reddit.com${permalink}`,
    ...media,
    postedAt: Number(post.created_utc) * 1000,
    author: post.author ? `u/${post.author}` : '',
    text: body ? `${title} — ${body}` : title,
    sensitive: post.over_18 === true || post.spoiler === true,
  });
}

/** A search listing's posts as MediaItems; null when it is no listing. */
export function redditItems(payload) {
  const children = payload?.data?.children;
  if (!Array.isArray(children)) return null;
  return children
    .filter((child) => child?.kind === 't3')
    .map((child) => redditPostItem(child.data))
    .filter(Boolean);
}

/**
 * App-only bearer tokens, read when needed and held in memory until shortly
 * before they expire. A rejected token is dropped so the next search asks
 * again.
 */
export function redditTokens({ fetchImpl, userAgent, timeoutMs, now }) {
  let held = null;
  let pending = null;
  async function request(credentials) {
    const signal = AbortSignal.timeout(timeoutMs);
    const basic = Buffer.from(
      `${credentials.id}:${credentials.secret}`,
    ).toString('base64');
    const response = await fetchImpl(REDDIT_TOKEN_URL, {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': userAgent,
      },
      body: 'grant_type=client_credentials',
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(new Error('reddit_token_failed'), {
        rejected: response.status === 401 || response.status === 403,
      });
    }
    const body = await readResponseJsonCapped(
      response,
      TOKEN_MAX_BYTES,
      signal,
    );
    if (typeof body?.access_token !== 'string' || !body.access_token)
      throw Object.assign(new Error('reddit_token_failed'), {
        rejected: true,
      });
    const lifeS = Number(body.expires_in);
    const lifeMs =
      Number.isFinite(lifeS) && lifeS > 120 ? lifeS * 1000 : 3_600_000;
    return {
      token: body.access_token,
      expiresAt: now() + lifeMs - 60_000,
      key: credentials.id,
    };
  }
  return {
    async get(credentials) {
      if (held && held.key === credentials.id && now() < held.expiresAt)
        return held.token;
      pending ??= request(credentials).finally(() => {
        pending = null;
      });
      held = await pending;
      return held.token;
    },
    drop() {
      held = null;
    },
  };
}

/**
 * Read one page of matching link posts.
 * @returns {Promise<{status: 'ok', items: object[]} | {status: 'no_key'|'key_rejected'|'error'} | {status: 'rate_limited', retryAfter: string|null}>}
 */
export async function searchReddit(
  query,
  { env, tokens, fetchImpl, userAgent, timeoutMs, now },
) {
  const credentials = redditCredentials(env);
  if (!credentials) return { status: 'no_key' };
  let token;
  try {
    token = await tokens.get(credentials);
  } catch (error) {
    return { status: error?.rejected ? 'key_rejected' : 'error' };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(redditSearchUrl(query, now()), {
    signal,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'User-Agent': userAgent,
    },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401) {
      tokens.drop();
      return { status: 'error' };
    }
    if (response.status === 429)
      return {
        status: 'rate_limited',
        retryAfter: response.headers.get('retry-after'),
      };
    return { status: 'error' };
  }
  const items = redditItems(
    await readResponseJsonCapped(response, MAX_BYTES, signal),
  );
  return items ? { status: 'ok', items } : { status: 'error' };
}
