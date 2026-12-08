import test from 'node:test';
import assert from 'node:assert/strict';
import { eyewitnessSocialProxy, SOCIAL_TTL_MS } from './social.js';
import { blueskyItems, blueskySearchUrl } from './bluesky.js';
import {
  redditCredentials,
  redditItems,
  redditSearchUrl,
  redditTimeFilter,
} from './reddit.js';
import {
  mergeSocialItems,
  parseSocialQuery,
  plainText,
  retryAfterMs,
} from './socialCommon.js';
import {
  BSKY_DID,
  bskyAnswer,
  bskyImagePost,
  bskyLinkCardPost,
  bskyQuoteWithMediaPost,
  bskyTextPost,
  bskyVideoPost,
  redditGalleryPost,
  redditImagePost,
  redditListing,
  redditSelfPost,
  redditVideoPost,
} from './socialFixtures.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const KEYS = { REDDIT_CLIENT_ID: 'synthetic-id', REDDIT_CLIENT_SECRET: 'shh' };

const query = (search, now = NOW) => {
  const parsed = parseSocialQuery(new URLSearchParams(search), now);
  assert.ok(parsed.query, parsed.error);
  return parsed.query;
};

/** A fetch double that answers by host and records every call. */
function upstream({
  bluesky = () => Response.json(bskyAnswer([bskyImagePost()])),
  token = () => Response.json({ access_token: 'tok-1', expires_in: 86400 }),
  reddit = () => Response.json(redditListing([redditImagePost()])),
} = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.hostname === 'api.bsky.app') return bluesky(url, init);
    if (url.hostname === 'www.reddit.com') return token(url, init);
    if (url.hostname === 'oauth.reddit.com') return reddit(url, init);
    throw new Error(`unexpected host ${url.hostname}`);
  };
  return { fetchImpl, calls };
}

function install(options = {}, hook = 'configureServer') {
  let handler;
  const logs = [];
  const plugin = eyewitnessSocialProxy({
    now: () => NOW,
    env: () => ({}),
    log: (line) => logs.push(line),
    ...options,
  });
  assert.equal(plugin.name, 'eyewitness-social');
  assert.equal(typeof plugin.configurePreviewServer, 'function');
  plugin[hook]({
    middlewares: {
      use(mount, callback) {
        assert.equal(mount, '/api/eyewitness/social');
        handler = callback;
      },
    },
  });
  const request = async (
    url = '/?q=harbour%20fire',
    { method = 'GET', headers = { host: 'localhost:5173' }, peer } = {},
  ) => {
    const res = {
      headers: {},
      writeHead(status, head) {
        this.status = status;
        Object.assign(this.headers, head);
      },
      setHeader(key, value) {
        this.headers[key] = value;
      },
      end(value) {
        this.status ??= this.statusCode;
        this.body = JSON.parse(value);
      },
    };
    await handler(
      { url, method, headers, socket: { remoteAddress: peer ?? '127.0.0.1' } },
      res,
    );
    return res;
  };
  request.logs = logs;
  return request;
}

// ── parameters ────────────────────────────────────────────────────────────

test('a query needs q; since, limit and position are bounded', () => {
  const parse = (search) => parseSocialQuery(new URLSearchParams(search), NOW);
  assert.equal(parse('').error, 'missing_q');
  assert.equal(parse('q=%20%20').error, 'missing_q');
  assert.equal(parse(`q=${'x'.repeat(201)}`).error, 'invalid_q');
  assert.equal(parse('q=a&since=yesterday').error, 'invalid_since');
  assert.equal(parse('q=a&lat=91&lon=0').error, 'invalid_lat');
  assert.equal(parse('q=a&lat=10').error, 'invalid_lat_lon');
  assert.equal(parse('q=a&limit=0').error, 'invalid_limit');
  assert.equal(parse('q=a&limit=2.5').error, 'invalid_limit');
  assert.equal(parse('q=a&lang=english').error, 'invalid_lang');
  assert.equal(parse('q=a&sub=bad/name').error, 'invalid_sub');
  assert.equal(parse('q=a&sub=a1,b2,c3,d4,e5,f6').error, 'invalid_sub');

  const plain = parse('q=harbour%20fire').query;
  assert.equal(plain.limit, 40);
  assert.equal(plain.sinceMs, NOW - 24 * 3_600_000);
  assert.equal(plain.lat, null);
  assert.equal(parse('q=a&limit=500').query.limit, 100);
  // At most a week back; a future since means the default day.
  assert.equal(
    parse('q=a&since=2020-01-01T00:00:00Z').query.sinceMs,
    NOW - 7 * 24 * 3_600_000,
  );
  assert.equal(
    parse('q=a&since=2027-01-01T00:00:00Z').query.sinceMs,
    NOW - 24 * 3_600_000,
  );
  const full = parse(
    'q=a&since=2026-12-04T06:00:30Z&lat=10.5&lon=-20&radiusKm=25&lang=EN&sub=News+worldnews',
  ).query;
  assert.equal(full.sinceMs, Date.parse('2026-12-04T06:00:00Z'));
  const late = parse('q=a&since=2026-12-04T06:14:59Z').query;
  assert.equal(late.sinceMs, Date.parse('2026-12-04T06:14:00Z'));
  assert.equal(late.readSinceMs, Date.parse('2026-12-04T06:00:00Z'));
  assert.deepEqual(
    [full.lat, full.lon, full.radiusKm, full.lang, full.subreddits],
    [10.5, -20, 25, 'en', ['news', 'worldnews']],
  );
});

test('plain text drops control characters, folds space and caps length', () => {
  assert.equal(plainText('a\u0000b\n\n c\t'), 'ab c');
  assert.equal(plainText('x'.repeat(600)).length, 500);
  assert.equal(plainText(42), '');
});

test('Retry-After is read as seconds or a date and kept within 5 s–1 h', () => {
  assert.equal(retryAfterMs('30', NOW), 30_000);
  assert.equal(retryAfterMs('1', NOW), 5000);
  assert.equal(retryAfterMs('999999', NOW), 3_600_000);
  assert.equal(
    retryAfterMs(new Date(NOW + 120_000).toUTCString(), NOW),
    120_000,
  );
  assert.equal(retryAfterMs(null, NOW), 60_000);
  assert.equal(retryAfterMs('soon', NOW), 60_000);
});

// ── Bluesky ───────────────────────────────────────────────────────────────

test('Bluesky search asks for the newest posts since the window, with lang', () => {
  const url = blueskySearchUrl(
    query('q=harbour fire&since=2026-12-04T06:00:00Z&lang=en'),
  );
  assert.equal(url.origin, 'https://api.bsky.app');
  assert.equal(url.pathname, '/xrpc/app.bsky.feed.searchPosts');
  assert.equal(url.searchParams.get('q'), 'harbour fire');
  assert.equal(url.searchParams.get('sort'), 'latest');
  assert.equal(url.searchParams.get('since'), '2026-12-04T06:00:00.000Z');
  assert.equal(url.searchParams.get('lang'), 'en');
});

test('Bluesky keeps posts with pictures or clips and maps them to MediaItems', () => {
  const items = blueskyItems(
    bskyAnswer([
      bskyImagePost(),
      bskyVideoPost(),
      bskyTextPost(),
      bskyLinkCardPost(),
      bskyQuoteWithMediaPost(),
      bskyImagePost({ rkey: '3kgore', labels: [{ val: 'graphic-media' }] }),
      { ...bskyImagePost({ rkey: '3kbad' }), uri: 'https://not-at-uri' },
    ]),
  );
  assert.deepEqual(
    items.map((item) => [item.id, item.kind, item.sensitive]),
    [
      [`bluesky:${BSKY_DID}/app.bsky.feed.post/3kexample0001`, 'image', false],
      [`bluesky:${BSKY_DID}/app.bsky.feed.post/3kexample0002`, 'video', false],
      [`bluesky:${BSKY_DID}/app.bsky.feed.post/3kexample0005`, 'image', false],
      [`bluesky:${BSKY_DID}/app.bsky.feed.post/3kgore`, 'image', true],
    ],
  );
  assert.deepEqual(items[0], {
    id: `bluesky:${BSKY_DID}/app.bsky.feed.post/3kexample0001`,
    source: 'bluesky',
    postUrl: 'https://bsky.app/profile/witness.example.test/post/3kexample0001',
    mediaUrl: `https://cdn.bsky.app/img/feed_fullsize/plain/${BSKY_DID}/bafkreiexample3kexample0001`,
    thumbUrl: `https://cdn.bsky.app/img/feed_thumbnail/plain/${BSKY_DID}/bafkreiexample3kexample0001`,
    kind: 'image',
    postedAt: '2026-12-04T11:00:00.000Z',
    takenAt: null,
    author: 'witness.example.test',
    text: 'Smoke over the harbour right now',
    lat: null,
    lon: null,
    locationPrecision: 'none',
    license: null,
    sensitive: false,
  });
  assert.match(items[1].mediaUrl, /playlist\.m3u8$/);
  assert.match(items[1].thumbUrl, /thumbnail\.jpg$/);
  assert.equal(blueskyItems({ nope: [] }), null);
});

test('a Bluesky author with an invalid handle is linked by DID', () => {
  const [item] = blueskyItems(
    bskyAnswer([bskyImagePost({ handle: 'handle.invalid' })]),
  );
  assert.equal(
    item.postUrl,
    `https://bsky.app/profile/${encodeURIComponent(BSKY_DID)}/post/3kexample0001`,
  );
});

// ── Reddit ────────────────────────────────────────────────────────────────

test('Reddit needs both credentials', () => {
  assert.equal(redditCredentials({}), null);
  assert.equal(redditCredentials({ REDDIT_CLIENT_ID: 'a' }), null);
  assert.equal(
    redditCredentials({ REDDIT_CLIENT_ID: 'a', REDDIT_CLIENT_SECRET: ' ' }),
    null,
  );
  assert.deepEqual(redditCredentials(KEYS), {
    id: 'synthetic-id',
    secret: 'shh',
  });
});

test('Reddit search reads link posts, newest first, in the subreddits hinted', () => {
  const site = redditSearchUrl(query('q=harbour fire'), NOW);
  assert.equal(site.origin, 'https://oauth.reddit.com');
  assert.equal(site.pathname, '/search');
  assert.equal(site.searchParams.get('q'), 'harbour fire self:no');
  assert.equal(site.searchParams.get('sort'), 'new');
  assert.equal(site.searchParams.get('t'), 'day');
  assert.equal(site.searchParams.get('raw_json'), '1');
  assert.equal(site.searchParams.get('restrict_sr'), null);
  const hinted = redditSearchUrl(query('q=fire&sub=news,PublicFreakout'), NOW);
  assert.equal(hinted.pathname, '/r/news+publicfreakout/search');
  assert.equal(hinted.searchParams.get('restrict_sr'), '1');
  assert.equal(redditTimeFilter(NOW - 30 * 60_000, NOW), 'hour');
  assert.equal(redditTimeFilter(NOW - 3 * 24 * 3_600_000, NOW), 'week');
});

test('Reddit keeps images, hosted video and galleries, and marks NSFW', () => {
  const items = redditItems(
    redditListing([
      redditImagePost(),
      redditVideoPost(),
      redditGalleryPost(),
      redditSelfPost(),
      redditImagePost({
        id: 'nsfw01',
        url: 'https://i.redd.it/n.jpg',
        over18: true,
      }),
      {
        ...redditImagePost({ id: 'gone01' }),
        removed_by_category: 'moderator',
      },
      { ...redditImagePost({ id: 'BAD ID' }) },
    ]),
  );
  assert.deepEqual(
    items.map((item) => [item.id, item.kind, item.mediaUrl, item.sensitive]),
    [
      [
        'reddit:abc123',
        'image',
        'https://i.redd.it/syntheticimage1.jpg',
        false,
      ],
      [
        'reddit:vid456',
        'video',
        'https://v.redd.it/synthvid/DASH_720.mp4?source=fallback',
        false,
      ],
      [
        'reddit:gal789',
        'image',
        'https://preview.redd.it/m2.jpg?width=2000',
        false,
      ],
      ['reddit:nsfw01', 'image', 'https://i.redd.it/n.jpg', true],
    ],
  );
  assert.equal(
    items[0].postUrl,
    'https://www.reddit.com/r/news/comments/abc123/fire_at_the_harbour/',
  );
  assert.equal(
    items[0].thumbUrl,
    'https://preview.redd.it/synthetic.jpg?width=320',
  );
  assert.equal(items[2].thumbUrl, 'https://preview.redd.it/m2.jpg?width=640');
  assert.equal(items[0].author, 'u/synthetic_witness');
  assert.equal(items[0].postedAt, '2026-12-04T11:15:00.000Z');
  assert.equal(items[0].locationPrecision, 'none');
  assert.equal(redditItems({ data: {} }), null);
});

// ── merge ─────────────────────────────────────────────────────────────────

test('merge drops repeated ids and media and old posts, newest first', () => {
  const item = (id, postedAt, mediaUrl = `https://m.example/${id}.jpg`) => ({
    id,
    postedAt,
    mediaUrl,
  });
  const merged = mergeSocialItems(
    [
      [
        item('b:1', '2026-12-04T10:00:00Z'),
        item('b:2', '2026-12-04T11:00:00Z'),
      ],
      [
        item('r:1', '2026-12-04T11:30:00Z', 'https://m.example/b:1.jpg'),
        item('b:2', '2026-12-04T11:00:00Z'),
        item('r:2', '2026-12-04T11:59:00Z', null),
        item('r:3', '2026-12-01T00:00:00Z'),
      ],
    ],
    Date.parse('2026-12-04T00:00:00Z'),
  );
  assert.deepEqual(
    merged.map((i) => i.id),
    ['r:2', 'b:2', 'b:1'],
  );
});

// ── route ─────────────────────────────────────────────────────────────────

test('without Reddit keys the route answers Bluesky items and Reddit key required', async () => {
  const { fetchImpl, calls } = upstream({
    bluesky: () =>
      Response.json(
        bskyAnswer([bskyImagePost(), bskyVideoPost(), bskyTextPost()]),
      ),
  });
  const request = install({ fetchImpl });
  const res = await request('/?q=harbour%20fire&since=2026-12-04T06:00:00Z');
  assert.equal(res.status, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(res.body.source, 'social');
  assert.equal(res.body.fetchedAt, new Date(NOW).toISOString());
  assert.deepEqual(res.body.sources, {
    bluesky: { status: 'ok', count: 2 },
    reddit: { status: 'no_key', count: 0, keyRequired: true },
  });
  assert.equal(res.body.keyRequired, true);
  assert.deepEqual(
    res.body.items.map((i) => i.kind),
    ['video', 'image'],
  );
  // No Reddit request at all without keys.
  assert.deepEqual(
    calls.map((call) => call.url.hostname),
    ['api.bsky.app'],
  );
  const ua = calls[0].init.headers['User-Agent'];
  assert.match(ua, /gods-eye-view-eyewitness/);
  assert.doesNotMatch(ua, /\/u\/|@/);
});

test('with Reddit keys both sources merge, newest first, and a position is copied', async () => {
  const { fetchImpl, calls } = upstream({
    reddit: () =>
      Response.json(
        redditListing([
          redditImagePost(),
          redditVideoPost(),
          redditGalleryPost(),
        ]),
      ),
  });
  const request = install({ fetchImpl, env: () => KEYS });
  const res = await request(
    '/?q=harbour%20fire&lat=51.5&lon=-0.12&radiusKm=25&limit=3',
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.sources, {
    bluesky: { status: 'ok', count: 1 },
    reddit: { status: 'ok', count: 3 },
  });
  assert.equal(res.body.keyRequired, undefined);
  assert.deepEqual(
    res.body.items.map((i) => i.id),
    [
      'reddit:vid456',
      'reddit:abc123',
      `bluesky:${BSKY_DID}/app.bsky.feed.post/3kexample0001`,
    ],
  );
  for (const item of res.body.items) {
    assert.equal(item.lat, 51.5);
    assert.equal(item.lon, -0.12);
    assert.equal(item.locationPrecision, 'query');
  }
  const token = calls.find((c) => c.url.hostname === 'www.reddit.com');
  assert.equal(token.init.method, 'POST');
  assert.equal(token.init.body, 'grant_type=client_credentials');
  assert.equal(
    token.init.headers.Authorization,
    `Basic ${Buffer.from('synthetic-id:shh').toString('base64')}`,
  );
  const search = calls.find((c) => c.url.hostname === 'oauth.reddit.com');
  assert.equal(search.init.headers.Authorization, 'Bearer tok-1');
});

test('answers are cached per query; position and limit apply to the cached list', async () => {
  let clock = NOW;
  const { fetchImpl, calls } = upstream({
    bluesky: () =>
      Response.json(bskyAnswer([bskyImagePost(), bskyVideoPost()])),
  });
  const request = install({ fetchImpl, now: () => clock, env: () => KEYS });
  await request('/?q=Harbour%20Fire');
  const again = await request('/?q=harbour%20fire&limit=1&lat=1&lon=2');
  assert.equal(again.body.items.length, 1);
  assert.equal(again.body.items[0].locationPrecision, 'query');
  // One token, one search per source.
  assert.equal(calls.length, 3);
  clock += SOCIAL_TTL_MS + 1;
  await request('/?q=harbour%20fire');
  // The token is reused; each source is read again.
  assert.equal(calls.length, 5);
});

test('requests minutes apart share one read, each cut at its own since', async () => {
  const { fetchImpl, calls } = upstream({
    bluesky: () =>
      Response.json(
        bskyAnswer([
          bskyImagePost({ createdAt: '2026-12-04T06:05:00.000Z' }),
          bskyVideoPost({ createdAt: '2026-12-04T06:20:00.000Z' }),
        ]),
      ),
  });
  const request = install({ fetchImpl });
  const early = await request('/?q=fire&since=2026-12-04T06:01:00Z');
  const later = await request('/?q=fire&since=2026-12-04T06:10:00Z');
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url.searchParams.get('since'),
    '2026-12-04T06:00:00.000Z',
  );
  assert.equal(early.body.items.length, 2);
  assert.deepEqual(
    later.body.items.map((i) => i.kind),
    ['video'],
  );
});

test('concurrent requests for one query share one upstream read', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { fetchImpl, calls } = upstream({
    bluesky: async () => {
      await gate;
      return Response.json(bskyAnswer([bskyImagePost()]));
    },
  });
  const request = install({ fetchImpl });
  const both = Promise.all([request(), request()]);
  release();
  const [a, b] = await both;
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, b.body);
  assert.equal(calls.length, 1);
});

test('one failing source still answers the other; the failure is logged without the query', async () => {
  const { fetchImpl } = upstream({
    bluesky: () => new Response('nope', { status: 500 }),
  });
  const request = install({ fetchImpl, env: () => KEYS });
  const res = await request('/?q=secretword%20private');
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.bluesky.status, 'error');
  assert.equal(res.body.sources.reddit.status, 'ok');
  assert.equal(res.body.items.length, 1);
  assert.ok(request.logs.length > 0);
  for (const line of request.logs)
    assert.doesNotMatch(line, /secretword|private/);
});

test('rejected Reddit keys are reported as such and Bluesky still answers', async () => {
  const { fetchImpl } = upstream({
    token: () => new Response('{}', { status: 401 }),
  });
  const request = install({ fetchImpl, env: () => KEYS });
  const res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.reddit.status, 'key_rejected');
  assert.equal(res.body.items.length, 1);
});

test('a 429 cools a source down for its Retry-After', async () => {
  let clock = NOW;
  const { fetchImpl, calls } = upstream({
    bluesky: () =>
      new Response('', { status: 429, headers: { 'Retry-After': '120' } }),
  });
  const request = install({ fetchImpl, now: () => clock, env: () => KEYS });
  const first = await request('/?q=one');
  assert.equal(first.body.sources.bluesky.status, 'rate_limited');
  const blueskyReads = () =>
    calls.filter((c) => c.url.hostname === 'api.bsky.app').length;
  assert.equal(blueskyReads(), 1);
  await request('/?q=two');
  assert.equal(blueskyReads(), 1);
  clock += 121_000;
  await request('/?q=three');
  assert.equal(blueskyReads(), 2);
});

test('when every source fails, a cached answer is served stale, else 502', async () => {
  let clock = NOW;
  let failing = false;
  const { fetchImpl } = upstream({
    bluesky: () =>
      failing
        ? new Response('', { status: 503 })
        : Response.json(bskyAnswer([bskyImagePost()])),
  });
  const request = install({ fetchImpl, now: () => clock });
  assert.equal((await request()).status, 200);
  failing = true;
  clock += SOCIAL_TTL_MS + 1;
  const stale = await request();
  assert.equal(stale.status, 200);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.headers['X-Data-Stale'], 'true');
  assert.equal(stale.body.items.length, 1);
  assert.equal(stale.body.sources.bluesky.status, 'error');
  const none = await request('/?q=never%20seen');
  assert.equal(none.status, 502);
  assert.equal(none.body.error, 'eyewitness_social_unavailable');
});

test('a timeout or network error is a source error, not a crash', async () => {
  const { fetchImpl } = upstream({
    bluesky: () => {
      throw Object.assign(new Error('x'), { name: 'TimeoutError' });
    },
  });
  const request = install({ fetchImpl, env: () => KEYS });
  const res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.bluesky.status, 'error');
  assert.ok(request.logs.some((line) => line.endsWith('timeout')));
});

test('bad requests are refused before any upstream read', async () => {
  const { fetchImpl, calls } = upstream();
  const request = install({ fetchImpl }, 'configurePreviewServer');
  assert.equal((await request('/', {})).status, 400);
  assert.equal((await request('/?q=a&lat=200&lon=0')).status, 400);
  assert.equal((await request('/elsewhere?q=a')).status, 404);
  const post = await request('/?q=a', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.Allow, 'GET');
  assert.equal(calls.length, 0);
});

test('cross-site browser requests are refused', async () => {
  const { fetchImpl, calls } = upstream();
  const request = install({ fetchImpl });
  const res = await request('/?q=a', {
    headers: {
      host: 'localhost:5173',
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
    },
  });
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test('one client is limited to 30 requests a minute', async () => {
  const { fetchImpl } = upstream();
  const request = install({ fetchImpl });
  for (let i = 0; i < 30; i++)
    assert.equal((await request(`/?q=q${i}`)).status, 200);
  const limited = await request('/?q=over');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['Retry-After'], '60');
});
