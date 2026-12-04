import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGeoMedia,
  eyewitnessGeoProxy,
  GEO_ROUTE,
  mergeMedia,
  parseGeoQuery,
} from './geo.js';
import { flickrItem, flickrLicenseUrl, FLICKR_LICENSES } from './geoFlickr.js';
import { cameraDateIso, plainText } from './geoText.js';
import { wikimediaItem } from './geoWikimedia.js';
import {
  COMMONS_GEOSEARCH,
  COMMONS_IMAGEINFO,
  FLICKR_BAD_KEY,
  FLICKR_SEARCH,
} from './geoFixtures.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const KEY = 'flickr-test-key-0123';

/** A fetch that answers from the fixtures by host and records each request. */
function fakeUpstreams({ flickr = FLICKR_SEARCH, commons = true } = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const reply = (body, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url.hostname === 'commons.wikimedia.org') {
      if (!commons) return reply({}, 503);
      if (url.searchParams.get('list') === 'geosearch')
        return reply(COMMONS_GEOSEARCH);
      return reply(COMMONS_IMAGEINFO);
    }
    if (url.hostname === 'api.flickr.com') {
      if (flickr instanceof Error) throw flickr;
      return reply(flickr);
    }
    throw new Error(`unexpected host ${url.hostname}`);
  };
  return { calls, fetchImpl };
}

function media({
  env = { FLICKR_API_KEY: KEY },
  now = () => NOW,
  ...rest
} = {}) {
  const upstreams = fakeUpstreams(rest);
  const logs = [];
  const geo = createGeoMedia({
    env: () => env,
    fetchImpl: upstreams.fetchImpl,
    now,
    log: (line) => logs.push(line),
  });
  return { geo, logs, ...upstreams };
}

const params = (query) => new URLSearchParams(query);
const ids = (body) => body.items.map((item) => item.id);

test('the query is validated, clamped and rounded to the cache grain', () => {
  assert.match(parseGeoQuery(params('lon=1')).error, /lat and lon/);
  assert.match(parseGeoQuery(params('lat=91&lon=0')).error, /lat and lon/);
  assert.match(parseGeoQuery(params('lat=x&lon=0')).error, /lat and lon/);
  assert.match(
    parseGeoQuery(params('lat=1&lon=1&radiusKm=-2')).error,
    /radiusKm/,
  );
  assert.match(
    parseGeoQuery(params('lat=1&lon=1&since=yesterday')).error,
    /ISO/,
  );
  assert.match(
    parseGeoQuery(
      params(
        'lat=1&lon=1&since=2026-12-02T00:00:00Z&until=2026-12-01T00:00:00Z',
      ),
    ).error,
    /after/,
  );
  const { query } = parseGeoQuery(
    params(
      'lat=51.500049&lon=-0.12461&radiusKm=500&limit=9999&q=%20harbour%0Afire%20&since=2026-12-01T00:00:00Z',
    ),
  );
  assert.deepEqual(query, {
    lat: 51.5,
    lon: -0.1246,
    radiusKm: 32,
    sinceMs: Date.parse('2026-12-01T00:00:00Z'),
    untilMs: null,
    q: 'harbour fire',
    limit: 200,
  });
  const defaults = parseGeoQuery(params('lat=0&lon=0')).query;
  assert.equal(defaults.radiusKm, 5);
  assert.equal(defaults.limit, 60);
  assert.equal(defaults.q, '');
});

test('a Commons file becomes a licensed, attributed MediaItem', () => {
  const [hit] = COMMONS_GEOSEARCH.query.geosearch;
  const item = wikimediaItem(hit, COMMONS_IMAGEINFO.query.pages[0]);
  assert.deepEqual(item, {
    id: 'wikimedia:101',
    source: 'wikimedia',
    postUrl: 'https://commons.wikimedia.org/wiki/File:Harbour_fire_2026.jpg',
    mediaUrl:
      'https://upload.wikimedia.org/wikipedia/commons/a/a1/Harbour_fire_2026.jpg',
    thumbUrl:
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Harbour_fire_2026.jpg/320px-Harbour_fire_2026.jpg',
    kind: 'image',
    postedAt: '2026-11-30T18:00:00.000Z',
    takenAt: '2026-11-30T17:42:10.000Z',
    author: 'Jane Doe',
    text: 'Smoke over the harbour & quay',
    lat: 51.5007,
    lon: -0.1246,
    locationPrecision: 'geotag',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    sensitive: false,
  });
  // A diagram is no eyewitness photo.
  assert.equal(
    wikimediaItem(
      COMMONS_GEOSEARCH.query.geosearch[2],
      COMMONS_IMAGEINFO.query.pages[2],
    ),
    null,
  );
  // A vague date leaves takenAt empty; the uploader stands in for the artist.
  const old = wikimediaItem(
    COMMONS_GEOSEARCH.query.geosearch[1],
    COMMONS_IMAGEINFO.query.pages[1],
  );
  assert.equal(old.takenAt, null);
  assert.equal(old.author, 'Archivist');
  assert.equal(old.text, 'Old bridge 1890');
  const video = wikimediaItem(
    COMMONS_GEOSEARCH.query.geosearch[3],
    COMMONS_IMAGEINFO.query.pages[3],
  );
  assert.equal(video.kind, 'video');
  assert.equal(video.takenAt, '2026-12-02T07:55:00.000Z');
  assert.match(video.thumbUrl, /\.jpg$/);
  // A page with no imageinfo, or an address off Wikimedia, is dropped.
  assert.equal(wikimediaItem(hit, { pageid: 101 }), null);
  const page = structuredClone(COMMONS_IMAGEINFO.query.pages[0]);
  page.imageinfo[0].descriptionurl = 'https://evil.example/File:x';
  assert.equal(wikimediaItem(hit, page), null);
});

test('only reusably licensed, placed Flickr photos become items', () => {
  const [photo, reserved, unplaced, video, vague] = FLICKR_SEARCH.photos.photo;
  assert.deepEqual(flickrItem(photo), {
    id: 'flickr:5001',
    source: 'flickr',
    postUrl: 'https://www.flickr.com/photos/12345678%40N00/5001',
    mediaUrl: 'https://live.staticflickr.com/65535/5001_def_o.jpg',
    thumbUrl: 'https://live.staticflickr.com/65535/5001_abc_m.jpg',
    kind: 'image',
    postedAt: '2026-12-01T18:00:00.000Z',
    takenAt: '2026-12-01T18:05:00.000Z',
    author: 'Harbour Watcher',
    text: 'Fire & smoke at the harbour',
    lat: 51.5008,
    lon: -0.1247,
    locationPrecision: 'geotag',
    license: 'CC BY 2.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/2.0/',
    sensitive: false,
  });
  assert.equal(flickrItem(reserved), null, 'All Rights Reserved');
  assert.equal(flickrItem(unplaced), null, '0,0 is no place');
  const clip = flickrItem(video);
  assert.equal(clip.kind, 'video');
  assert.equal(clip.mediaUrl, null);
  assert.equal(clip.author, '999@N01');
  assert.equal(flickrItem(vague).takenAt, null, 'a year is no time');
  assert.equal(FLICKR_LICENSES[0], undefined);
  for (const id of Object.keys(FLICKR_LICENSES))
    assert.ok(flickrLicenseUrl(id), `licence ${id} has a page`);
});

test('both sources merge newest first with a generic agent and no personal data', async () => {
  const { geo, calls } = media();
  const { status, body } = await geo.answer(
    params('lat=51.5&lon=-0.125&radiusKm=2'),
  );
  assert.equal(status, 200);
  assert.deepEqual(ids(body), [
    'flickr:5004',
    'wikimedia:104',
    'flickr:5001',
    'flickr:5005',
    'wikimedia:101',
    'wikimedia:102',
  ]);
  assert.equal(body.source, 'geo');
  assert.equal(body.fetchedAt, '2026-12-04T12:00:00.000Z');
  assert.equal(body.keyRequired, undefined);
  assert.deepEqual(body.sources, {
    wikimedia: { status: 'ok', count: 3 },
    flickr: { status: 'ok', count: 3 },
  });
  for (const { init } of calls) {
    assert.match(
      init.headers['User-Agent'],
      /^gods-eye-view-eyewitness-proxy\//,
    );
    assert.doesNotMatch(init.headers['User-Agent'], /@/);
    assert.equal(init.redirect, 'error');
  }
  const flickrCall = calls.find((c) => c.url.hostname === 'api.flickr.com').url;
  assert.equal(flickrCall.searchParams.get('api_key'), KEY);
  assert.equal(flickrCall.searchParams.get('radius'), '2');
  assert.equal(flickrCall.searchParams.get('has_geo'), '1');
  assert.ok(!flickrCall.searchParams.get('license').split(',').includes('0'));
  // No start time: Flickr is limited to the last 30 days of uploads.
  assert.equal(
    flickrCall.searchParams.get('min_upload_date'),
    String((NOW - 30 * 86_400_000) / 1000),
  );
  const search = calls.find(
    (c) => c.url.searchParams.get('list') === 'geosearch',
  );
  assert.equal(search.url.searchParams.get('gsnamespace'), '6');
  assert.equal(search.url.searchParams.get('gsradius'), '2000');
  const info = calls.find(
    (c) => c.url.searchParams.get('prop') === 'imageinfo',
  );
  assert.equal(info.url.searchParams.get('pageids'), '101|102|103|104');
  assert.match(info.url.searchParams.get('iiprop'), /extmetadata/);
  assert.equal(info.url.searchParams.get('iiurlwidth'), '320');
});

test('the window, the text and the limit are applied', async () => {
  const { geo, calls } = media();
  const { body } = await geo.answer(
    params(
      'lat=51.5&lon=-0.125&radiusKm=50&since=2026-12-01T00:00:00Z&until=2026-12-03T00:00:00Z&q=harbour&limit=2',
    ),
  );
  assert.deepEqual(ids(body), ['flickr:5004', 'wikimedia:104']);
  const flickrCall = calls.find((c) => c.url.hostname === 'api.flickr.com').url;
  assert.equal(
    flickrCall.searchParams.get('min_taken_date'),
    '2026-12-01 00:00:00',
  );
  assert.equal(
    flickrCall.searchParams.get('max_taken_date'),
    '2026-12-03 00:00:00',
  );
  assert.equal(flickrCall.searchParams.get('min_upload_date'), null);
  assert.equal(flickrCall.searchParams.get('text'), 'harbour');
  assert.equal(flickrCall.searchParams.get('radius'), '32');
  const search = calls.find(
    (c) => c.url.searchParams.get('list') === 'geosearch',
  );
  assert.equal(
    search.url.searchParams.get('gsradius'),
    '10000',
    'geosearch caps at 10 km',
  );
});

test('without FLICKR_API_KEY Commons answers alone and the key is named as required', async () => {
  const { geo, calls } = media({ env: {} });
  const { status, body } = await geo.answer(params('lat=51.5&lon=-0.125'));
  assert.equal(status, 200);
  assert.equal(body.keyRequired, true);
  assert.deepEqual(body.sources.flickr, { status: 'no_key', count: 0 });
  assert.deepEqual(ids(body), [
    'wikimedia:104',
    'wikimedia:101',
    'wikimedia:102',
  ]);
  assert.ok(calls.every((c) => c.url.hostname !== 'api.flickr.com'));
});

test('a refused Flickr key is reported, and Commons still answers', async () => {
  const { geo } = media({ flickr: FLICKR_BAD_KEY });
  const { status, body } = await geo.answer(params('lat=51.5&lon=-0.125'));
  assert.equal(status, 200);
  assert.deepEqual(body.sources.flickr, { status: 'key_rejected', count: 0 });
  assert.equal(body.sources.wikimedia.status, 'ok');
});

test('a failed read is logged without the key and is not cached', async () => {
  const leak = new TypeError(
    `fetch failed for https://api.flickr.com/services/rest/?api_key=${KEY}&x=1`,
  );
  const { geo, logs, calls } = media({ flickr: leak, commons: false });
  const first = await geo.answer(params('lat=51.5&lon=-0.125'));
  assert.equal(first.status, 502);
  assert.equal(first.body.error, 'eyewitness_geo_unavailable');
  assert.deepEqual(first.body.items, []);
  assert.equal(logs.length, 2);
  for (const line of logs) assert.ok(!line.includes(KEY), line);
  const before = calls.length;
  await geo.answer(params('lat=51.5&lon=-0.125'));
  assert.ok(calls.length > before, 'a failure is read again');
});

test('answers are cached per source for the TTL, and identical reads are shared', async () => {
  let now = NOW;
  const { geo, calls } = media({ now: () => now });
  await Promise.all([
    geo.answer(params('lat=51.5&lon=-0.125')),
    geo.answer(params('lat=51.50001&lon=-0.125&limit=5')),
  ]);
  const first = calls.length;
  assert.equal(first, 3, 'geosearch, one imageinfo batch, one Flickr search');
  // Another text only reads Flickr again: Commons ignores q.
  await geo.answer(params('lat=51.5&lon=-0.125&q=fire'));
  assert.equal(calls.length, first + 1);
  now += 5 * 60 * 1000 + 1;
  await geo.answer(params('lat=51.5&lon=-0.125'));
  assert.equal(calls.length, first + 1 + 3, 'expired entries are read again');
});

test('merging drops repeats by id or picture and keeps a stable order', () => {
  const a = {
    id: 'flickr:1',
    mediaUrl: 'https://x/1.jpg',
    thumbUrl: null,
    takenAt: '2026-01-01T00:00:00Z',
    postedAt: null,
  };
  const b = { ...a, id: 'wikimedia:1' };
  const c = { ...a, id: 'flickr:0', mediaUrl: 'https://x/0.jpg' };
  const d = {
    ...a,
    id: 'flickr:2',
    mediaUrl: null,
    takenAt: null,
    postedAt: null,
  };
  const merged = mergeMedia(
    [
      [a, b, c],
      [a, d],
    ],
    {
      sinceMs: null,
      untilMs: null,
      limit: 10,
    },
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ['flickr:0', 'flickr:1', 'flickr:2'],
  );
  // A window drops an item with no time at all.
  assert.deepEqual(
    mergeMedia([[a, d]], { sinceMs: 0, untilMs: null, limit: 10 }).map(
      (i) => i.id,
    ),
    ['flickr:1'],
  );
});

test('camera dates and HTML are read conservatively', () => {
  assert.equal(cameraDateIso('2026-02-31 10:00:00'), null);
  assert.equal(cameraDateIso('2026:05:01'), '2026-05-01T00:00:00.000Z');
  assert.equal(
    cameraDateIso('<time>2026-05-01T08:09</time>'),
    '2026-05-01T08:09:00.000Z',
  );
  assert.equal(cameraDateIso('1890'), null);
  assert.equal(
    cameraDateIso(
      '16 December 2013, 18:26:38 (according to <span><a href="https://en.wikipedia.org/wiki/Exif">Exif</a></span> data)',
    ),
    '2013-12-16T18:26:38.000Z',
  );
  assert.equal(cameraDateIso('3 May 2020'), '2020-05-03T00:00:00.000Z');
  assert.equal(cameraDateIso('3 Smarch 2020'), null);
  assert.equal(cameraDateIso('1992-05'), null);
  assert.equal(cameraDateIso(undefined), null);
  assert.equal(
    plainText('<script>x()</script>a&#39;b &#x263A; &bogus;'),
    "a'b ☺ &bogus;",
  );
  assert.equal(plainText('x'.repeat(600)).length, 500);
});

/** Mount the plugin on a fake middleware stack and call it like Connect does. */
function mount(options) {
  let handler = null;
  eyewitnessGeoProxy(options).configureServer({
    middlewares: {
      use(prefix, fn) {
        assert.equal(prefix, GEO_ROUTE);
        handler = fn;
      },
    },
  });
  return async (url, { method = 'GET', headers = {} } = {}) => {
    const res = {
      destroyed: false,
      status: 0,
      headers: {},
      body: '',
      writeHead(status, head) {
        this.status = status;
        Object.assign(this.headers, head);
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(body) {
        if (this.statusCode) this.status = this.statusCode;
        this.body = body;
      },
    };
    await handler(
      {
        url,
        method,
        headers: { host: 'localhost:5173', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
      },
      res,
    );
    return { ...res, json: res.body ? JSON.parse(res.body) : null };
  };
}

test('the route answers GET only, on its own path, same-site, within its rate', async () => {
  const { geo } = media();
  const call = mount({ geo, maxPerMin: 2 });
  const ok = await call('/?lat=51.5&lon=-0.125');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['Cache-Control'], 'no-store');
  assert.equal(ok.json.items.length, 6);
  assert.equal((await call('/?lat=1', { method: 'POST' })).status, 405);
  assert.equal((await call('/other?lat=1&lon=1')).status, 404);
  const bad = await call('/?lat=1');
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'invalid_query');
  const crossSite = await call('/?lat=1&lon=1', {
    headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
  });
  assert.equal(crossSite.status, 403);
  const limited = await call('/?lat=51.5&lon=-0.125');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['Retry-After'], '10');
});
