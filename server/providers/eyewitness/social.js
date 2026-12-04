// Social eyewitness posts (/api/eyewitness/social): public posts with a
// picture or a clip that match a news event's search, from Bluesky (keyless)
// and Reddit (app-only OAuth, REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET; "key
// required" without them), merged into one list of MediaItems, newest first.
//
// GET /api/eyewitness/social?q=<query>&since=<ISO>&lat=&lon=&radiusKm=
//     &limit=&lang=&sub=
// → 200 { items, source: 'social', fetchedAt, sources: { bluesky, reddit },
//         keyRequired?, stale? }, each source `{ status, count,
//   keyRequired? }` (status 'ok' | 'no_key' | 'key_rejected' |
//   'rate_limited' | 'error'); top-level keyRequired while Reddit's keys are
//   unset, as /api/eyewitness/geo does for Flickr; 502 when
//   every source that was read failed and nothing usable is cached.
//
// Neither source places a post: a request's lat/lon is copied onto every
// item (`locationPrecision: 'query'`), else items carry no position. The
// layer shows these posts as text cards that link out; no social picture is
// drawn inline until a face/plate-blur step exists, but the picture URLs are
// kept for it. Answers are held in memory for a few minutes and nothing is
// logged but a source's failure kind.

import { coalesceProxyRequest } from '../common/http.js';
import { clientKey, makeRateLimiter } from '../common/rate-limit.js';
import { sameSiteGated } from '../common/same-site.js';
import { searchBluesky } from './bluesky.js';
import { redditTokens, searchReddit } from './reddit.js';
import {
  mergeSocialItems,
  parseSocialQuery,
  placeSocialItems,
  retryAfterMs,
  socialCacheKey,
  SOCIAL_MAX_LIMIT,
} from './socialCommon.js';

export const SOCIAL_ROUTE = '/api/eyewitness/social';
const TIMEOUT_MS = 12_000;
/** A query's answer is served from memory this long. */
export const SOCIAL_TTL_MS = 3 * 60_000;
/** …and, when every source then fails, served as stale this long. */
const STALE_MAX_MS = 30 * 60_000;
const CACHE_ENTRIES = 64;
// A generic client name: Reddit asks for a descriptive User-Agent, and no
// personal account name belongs in it.
export const SOCIAL_USER_AGENT =
  'server:gods-eye-view-eyewitness:1.0 (+https://github.com/bilawalsidhu/gods-eye-view)';

const SOURCES = ['bluesky', 'reddit'];

/** Text for the log: the error's kind only, never a query or a post. */
const logKind = (error) =>
  error?.name === 'TimeoutError' ? 'timeout' : String(error?.name || 'Error');

/**
 * The social eyewitness route as a Vite plugin.
 * @param {{env?: () => object, fetchImpl?: typeof fetch, now?: () => number, log?: (message: string) => void, timeoutMs?: number, cache?: Map<string, {value: object, savedAt: number}>}} [options]
 */
export function eyewitnessSocialProxy({
  env = () => process.env,
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  log = (message) => console.warn(message),
  timeoutMs = TIMEOUT_MS,
  cache = new Map(),
} = {}) {
  const inFlight = new Map();
  const isoNow = () => new Date(now()).toISOString();
  const cooldownUntil = { bluesky: 0, reddit: 0 };
  const allow = makeRateLimiter({
    windowMs: 60_000,
    max: 30,
    globalMax: 300,
    now,
  });
  const context = { fetchImpl, userAgent: SOCIAL_USER_AGENT, timeoutMs, now };
  const tokens = redditTokens(context);
  const readers = {
    bluesky: (query) => searchBluesky(query, context),
    reddit: (query) => searchReddit(query, { ...context, env: env(), tokens }),
  };

  async function readSource(name, query) {
    if (now() < cooldownUntil[name]) return { status: 'rate_limited' };
    try {
      const answer = await readers[name](query);
      if (answer.status === 'rate_limited')
        cooldownUntil[name] = now() + retryAfterMs(answer.retryAfter, now());
      if (answer.status === 'error' || answer.status === 'key_rejected')
        log(`[eyewitness-social] ${name} search failed: ${answer.status}`);
      return answer;
    } catch (error) {
      log(`[eyewitness-social] ${name} search failed: ${logKind(error)}`);
      return { status: 'error' };
    }
  }

  async function load(query) {
    const answers = await Promise.all(
      SOURCES.map((name) => readSource(name, query)),
    );
    const sources = {};
    SOURCES.forEach((name, index) => {
      const { status, items } = answers[index];
      sources[name] = {
        status,
        count: items?.length ?? 0,
        ...(status === 'no_key' ? { keyRequired: true } : {}),
      };
    });
    const read = answers.filter((answer) => answer.status !== 'no_key');
    const failed =
      read.length > 0 && read.every((answer) => answer.status !== 'ok');
    const items = mergeSocialItems(
      answers.map((answer) => answer.items ?? []),
      query.readSinceMs,
    ).slice(0, SOCIAL_MAX_LIMIT * 2);
    return {
      failed,
      value: {
        items,
        source: 'social',
        fetchedAt: isoNow(),
        // As /api/eyewitness/geo: true while a source's key is unset, though
        // the keyless source still answers.
        ...(sources.reddit.keyRequired ? { keyRequired: true } : {}),
        sources,
      },
    };
  }

  function remember(key, value) {
    cache.delete(key);
    cache.set(key, { value, savedAt: now() });
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
  }

  function age(entry) {
    if (!entry) return Infinity;
    const elapsed = now() - entry.savedAt;
    return elapsed < 0 ? Infinity : elapsed;
  }

  /** The answer for a query: fresh from memory, read, or stale; null if none. */
  async function acquire(query) {
    const key = socialCacheKey(query);
    const held = cache.get(key);
    if (age(held) < SOCIAL_TTL_MS) return { value: held.value, stale: false };
    if (held && age(held) > STALE_MAX_MS) cache.delete(key);
    const { promise } = coalesceProxyRequest(inFlight, key, async () => {
      const result = await load(query);
      if (!result.failed) remember(key, result.value);
      return result;
    });
    const result = await promise;
    if (!result.failed) return { value: result.value, stale: false };
    const usable = cache.get(key);
    if (age(usable) <= STALE_MAX_MS)
      return {
        value: { ...usable.value, sources: result.value.sources },
        stale: true,
      };
    return { value: result.value, failed: true };
  }

  async function handler(req, res) {
    const json = (status, value, headers = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...headers,
      });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    let url;
    try {
      url = new URL(req.url || '/', 'http://local');
    } catch {
      return json(400, { error: 'invalid_eyewitness_request' });
    }
    if (url.pathname !== '/' && url.pathname !== '')
      return json(404, { error: 'unknown_route' });
    const parsed = parseSocialQuery(url.searchParams, now());
    if (parsed.error) return json(400, { error: parsed.error });
    if (!allow(clientKey(req)))
      return json(429, { error: 'rate_limited' }, { 'Retry-After': '60' });
    try {
      const { value, stale, failed } = await acquire(parsed.query);
      if (failed)
        return json(502, {
          error: 'eyewitness_social_unavailable',
          sources: value.sources,
        });
      return json(
        200,
        {
          ...value,
          items: placeSocialItems(value.items, parsed.query),
          ...(stale ? { stale: true } : {}),
        },
        stale ? { 'X-Data-Stale': 'true' } : {},
      );
    } catch (error) {
      log(`[eyewitness-social] answer failed: ${logKind(error)}`);
      return json(502, { error: 'eyewitness_social_unavailable' });
    }
  }

  // The route spends the operator's Reddit app quota and upstream reads: no
  // other site's page, and no proxied request, may drive it (SECURITY.md).
  const gated = sameSiteGated(handler);
  return {
    name: 'eyewitness-social',
    configureServer({ middlewares }) {
      middlewares.use(SOCIAL_ROUTE, gated);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use(SOCIAL_ROUTE, gated);
    },
  };
}
