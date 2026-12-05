import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEyewitnessLayer,
  filterByTimeWindow,
  itemView,
  mediaCloud,
  mediaPreview,
  mergeMediaItems,
  normalizeEvent,
  normalizeMediaItem,
  normalizeRoutePayload,
  panelView,
  SOCIAL_MEDIA_BLUR_READY,
} from './index.js';
import { createEyewitnessSource, eyewitnessQuery } from './source.js';
import { eventSearch, keywords } from './query.js';
import {
  createFixtureFetch,
  fixtureEvent,
  fixtureGeoPayload,
  fixtureSocialPayload,
} from './fixtures.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const social = () => normalizeRoutePayload(fixtureSocialPayload(NOW)).items;
const geo = () => normalizeRoutePayload(fixtureGeoPayload(NOW)).items;
const item = (patch = {}) =>
  normalizeMediaItem({
    id: 'x',
    source: 'wikimedia',
    postUrl: 'https://example.org/p/x',
    mediaUrl: 'https://example.org/m/x.jpg',
    thumbUrl: 'https://example.org/t/x.jpg',
    kind: 'image',
    postedAt: new Date(NOW - 60_000).toISOString(),
    takenAt: null,
    author: 'A',
    text: 'text',
    lat: 1,
    lon: 2,
    locationPrecision: 'geotag',
    license: 'CC BY 4.0',
    sensitive: false,
    ...patch,
  });

// ---- contract ---------------------------------------------------------------

test('route payloads keep contract items and drop unusable ones', () => {
  const payload = normalizeRoutePayload({
    source: 'geo',
    fetchedAt: '2026-12-04T12:00:00Z',
    keyRequired: true,
    items: [
      fixtureGeoPayload(NOW).items[0],
      { ...fixtureGeoPayload(NOW).items[0], postUrl: 'javascript:alert(1)' },
      { ...fixtureGeoPayload(NOW).items[0], source: 'tiktok' },
      { ...fixtureGeoPayload(NOW).items[0], postedAt: 'yesterday' },
      null,
    ],
  });
  assert.equal(payload.items.length, 1);
  assert.equal(payload.keyRequired, true);
  assert.equal(payload.fetchedAt, '2026-12-04T12:00:00.000Z');
  assert.equal(normalizeRoutePayload({ items: 'no' }), null);
  // Text is cut to 500 characters; a precision without coordinates is none;
  // a missing sensitive flag counts as sensitive.
  const long = normalizeMediaItem({
    ...fixtureSocialPayload(NOW).items[0],
    text: 'x'.repeat(900),
    lat: null,
    sensitive: undefined,
  });
  assert.equal(long.text.length, 500);
  assert.equal(long.locationPrecision, 'none');
  assert.equal(long.lon, null);
  assert.equal(long.sensitive, true);
});

// ---- merge / dedupe ---------------------------------------------------------

test('merging both routes keeps each post once, best placed, oldest first', () => {
  const merged = mergeMediaItems(social(), geo());
  // 4 social + 4 geo, of which one geo item repeats a Bluesky post.
  assert.equal(merged.length, 7);
  const bsky = merged.filter((i) => i.postUrl.includes('/bsky/post/1'));
  assert.equal(bsky.length, 1);
  // The geotagged social copy wins over the unplaced repeat.
  assert.equal(bsky[0].id, 'bsky-1');
  assert.equal(bsky[0].locationPrecision, 'geotag');
  const times = merged.map((i) => Date.parse(i.takenAt || i.postedAt));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('dedupe matches the same picture and keeps a sensitive flag', () => {
  const a = item({ id: 'a', postUrl: 'https://example.org/p/a', locationPrecision: 'query', lat: null });
  const b = item({
    id: 'b',
    postUrl: 'https://www.example.org/p/b?utm_source=x',
    sensitive: true,
  });
  const merged = mergeMediaItems([a], [b]);
  assert.equal(merged.length, 1, 'same mediaUrl is one item');
  assert.equal(merged[0].id, 'b', 'the geotagged copy wins');
  assert.equal(merged[0].sensitive, true);
  // Tracking parameters and a trailing slash do not make another post.
  const c = item({ id: 'c', mediaUrl: null, postUrl: 'https://example.org/q/1/' });
  const d = item({ id: 'd', mediaUrl: null, postUrl: 'https://www.example.org/q/1?utm_medium=y#top' });
  assert.equal(mergeMediaItems([c, d]).length, 1);
  // The same id on another network is another post.
  const e = item({ id: 'same', source: 'flickr', mediaUrl: null, postUrl: 'https://example.com/1' });
  const f = item({ id: 'same', source: 'wikimedia', mediaUrl: null, postUrl: 'https://example.org/2' });
  assert.equal(mergeMediaItems([e], [f]).length, 2);
});

// ---- clustering ---------------------------------------------------------------

test('geotagged items stand at their place, the rest cluster over the event', () => {
  const merged = mergeMediaItems(social(), geo());
  const event = fixtureEvent(NOW);
  const cloud = mediaCloud(merged, event);
  // The two Commons photos ~1.5 m apart share one marker.
  assert.equal(cloud.markers.length, 3);
  const shared = cloud.markers.find((m) => m.items.length === 2);
  assert.ok(shared.items.every((i) => i.source === 'wikimedia'));
  assert.ok(
    cloud.markers
      .flatMap((m) => m.items)
      .every((i) => ['exif', 'geotag'].includes(i.locationPrecision)),
  );
  assert.equal(cloud.cluster.items.length, 3);
  assert.equal(cloud.cluster.lat, event.lat);
  assert.equal(cloud.cluster.lon, event.lon);
  assert.ok(
    cloud.cluster.items.every((i) =>
      ['query', 'none'].includes(i.locationPrecision),
    ),
  );
  // No event place: no floating cluster; no loose items: none either.
  assert.equal(mediaCloud(merged, { lat: null, lon: null }).cluster, null);
  assert.equal(mediaCloud([item()], event).cluster, null);
});

// ---- privacy gate -------------------------------------------------------------

test('the social blur gate is off', () => {
  assert.equal(SOCIAL_MEDIA_BLUR_READY, false);
});

test('social items never yield an image URL to the view', () => {
  const merged = mergeMediaItems(social(), geo());
  const socialItems = merged.filter((i) =>
    ['bluesky', 'reddit'].includes(i.source),
  );
  assert.ok(socialItems.length >= 3);
  const mediaUrls = new Set(
    socialItems.flatMap((i) => [i.mediaUrl, i.thumbUrl]).filter(Boolean),
  );
  assert.ok(mediaUrls.size > 0, 'the fixtures do carry social media URLs');
  for (const socialItem of socialItems) {
    assert.equal(mediaPreview(socialItem), null);
    const view = itemView(socialItem, NOW);
    assert.equal(view.preview, null);
    const serialized = JSON.stringify(view);
    for (const url of mediaUrls) assert.ok(!serialized.includes(url), url);
  }
  // The whole panel too.
  const panel = JSON.stringify(
    panelView({ event: fixtureEvent(NOW), items: merged, now: NOW }),
  );
  for (const url of mediaUrls) assert.ok(!panel.includes(url), url);
  assert.match(panel, /Media not shown until faces and plates can be blurred/);
});

test('archive photos show a licensed HTTPS thumbnail; sensitive ones never', () => {
  const photo = item();
  assert.deepEqual(mediaPreview(photo), {
    thumbUrl: 'https://example.org/t/x.jpg',
    license: 'CC BY 4.0',
    author: 'A',
  });
  assert.equal(itemView(photo, NOW).preview.credit, 'A · CC BY 4.0');
  assert.equal(mediaPreview(item({ sensitive: true })), null);
  assert.equal(mediaPreview(item({ license: null })), null);
  assert.match(itemView(item({ license: null }), NOW).note, /No licence/);
  assert.equal(
    mediaPreview(item({ thumbUrl: 'http://example.org/t.jpg', mediaUrl: null })),
    null,
  );
  // Only the gate lets social pictures through, and still not sensitive ones.
  const post = item({ source: 'bluesky', license: null });
  assert.equal(mediaPreview(post), null);
  assert.equal(mediaPreview(post, { blurReady: true }).thumbUrl, post.thumbUrl);
  assert.equal(
    mediaPreview({ ...post, sensitive: true }, { blurReady: true }),
    null,
  );
});

// ---- time filter --------------------------------------------------------------

test('the time filter keeps items taken or posted within the window', () => {
  const merged = mergeMediaItems(social(), geo());
  const count = (w) => filterByTimeWindow(merged, w, NOW).length;
  assert.equal(count('1h'), 1); // bsky-1, 40 min ago
  assert.equal(count('6h'), 4);
  assert.equal(count('24h'), 5); // + the Commons photo taken 10 h ago
  assert.equal(count('all'), 7);
  assert.equal(count('bogus'), 7);
  // takenAt wins over postedAt: the Flickr photo was taken 27 h ago.
  const flickr = merged.find((i) => i.source === 'flickr');
  assert.equal(filterByTimeWindow([flickr], '24h', NOW).length, 0);
});

// ---- query / source -----------------------------------------------------------

test('the local query reads the headline, the place and the time', () => {
  assert.deepEqual(
    keywords('Breaking: the landslide blocks the highway after heavy rain'),
    ['Breaking', 'landslide', 'blocks', 'highway', 'heavy', 'rain'].filter(
      (w) => w !== 'Breaking',
    ),
  );
  const search = eventSearch(fixtureEvent(NOW), NOW);
  // Two terms (the social engines AND them): the place, then a keyword.
  assert.equal(search.q, 'Kathmandu Landslide');
  assert.equal(
    eventSearch({ title: 'Flooding hits town', place: 'Lalitpur, Nepal' }).q,
    'Lalitpur Flooding',
  );
  assert.equal(eventSearch({ title: 'Big quake strikes' }).q, 'Big quake');
  assert.equal(search.lat, 27.7172);
  assert.equal(search.radiusKm, 15);
  assert.equal(search.since, new Date(NOW - 11 * 3_600_000).toISOString());
  assert.equal(search.until, new Date(NOW).toISOString());
  assert.equal(eventSearch({ title: 'x y z', precision: 'country' }).radiusKm, 250);
  assert.equal(
    eyewitnessQuery('social', { ...search, until: 'ignored' }),
    `q=${encodeURIComponent(search.q).replace(/%20/g, '+')}&since=${encodeURIComponent(search.since)}&lat=27.7172&lon=85.324&radiusKm=15&limit=100`,
  );
  assert.match(eyewitnessQuery('geo', search), /until=/);
});

test('the source reads both routes and merges them', async () => {
  const urls = [];
  const fixtureFetch = createFixtureFetch({ now: () => NOW });
  const source = createEyewitnessSource({
    fetchImpl: (url, init) => {
      urls.push(url);
      return fixtureFetch(url, init);
    },
  });
  const result = await source.getMedia(eventSearch(fixtureEvent(NOW), NOW));
  assert.equal(result.items.length, 7);
  assert.deepEqual(result.routes, {
    social: { status: 'ok', keyRequired: false, count: 4 },
    geo: { status: 'ok', keyRequired: true, count: 4 },
  });
  assert.ok(urls.some((u) => u.startsWith('/api/eyewitness/social?')));
  assert.ok(urls.some((u) => u.startsWith('/api/eyewitness/geo?')));
});

test('a missing or failing route leaves the other one', async () => {
  const fixtureFetch = createFixtureFetch({ now: () => NOW });
  const source = createEyewitnessSource({
    fetchImpl: async (url) =>
      url.startsWith('/api/eyewitness/social')
        ? new Response('not here', { status: 404 })
        : url.startsWith('/api/eyewitness/geo')
          ? fixtureFetch(url)
          : null,
  });
  const result = await source.getMedia(eventSearch(fixtureEvent(NOW), NOW));
  assert.equal(result.routes.social.status, 'unavailable');
  assert.equal(result.items.length, 4);
  const broken = createEyewitnessSource({
    fetchImpl: async () => new Response('{"oops":1}', { status: 500 }),
  });
  const none = await broken.getMedia({ q: 'x', lat: 1, lon: 2 });
  assert.deepEqual(none.routes, {
    social: { status: 'error', keyRequired: false, count: 0 },
    geo: { status: 'error', keyRequired: false, count: 0 },
  });
  // A key-required answer without a 200 still counts, with what it sent.
  const keyed = createEyewitnessSource({
    fetchImpl: async () =>
      new Response(JSON.stringify({ items: [], keyRequired: true }), {
        status: 503,
      }),
  });
  const k = await keyed.getMedia({ q: 'x', lat: null, lon: null });
  assert.equal(k.routes.social.keyRequired, true);
  assert.equal(k.routes.geo.status, 'skipped');
});

// ---- panel view ---------------------------------------------------------------

test('the panel view lists the window oldest first with notices', () => {
  const items = mergeMediaItems(social(), geo());
  const view = panelView({
    event: fixtureEvent(NOW),
    items,
    window: '6h',
    routes: {
      social: { status: 'unavailable', keyRequired: false, count: 0 },
      geo: { status: 'ok', keyRequired: true, count: 4 },
    },
    now: NOW,
  });
  assert.equal(view.window, '6h');
  assert.deepEqual(
    view.windows.map((w) => [w.id, w.active]),
    [
      ['1h', false],
      ['6h', true],
      ['24h', false],
      ['all', false],
    ],
  );
  assert.equal(view.items.length, 4);
  assert.deepEqual(view.items.map((i) => i.key), [
    'bluesky:bsky-2',
    'wikimedia:File:Fixture_landslide_1.jpg',
    'reddit:reddit-1',
    'bluesky:bsky-1',
  ]);
  const isos = view.items.map((i) => i.iso);
  assert.deepEqual(isos, [...isos].sort());
  assert.equal(view.notices.length, 2);
  assert.match(view.notices.join('\n'), /not on this server/);
  assert.match(view.notices.join('\n'), /need a key/);
  assert.match(view.summary, /^4 items · 2 on the map · 2 near the event$/);
  assert.equal(view.event.title, fixtureEvent(NOW).title);
  // Every card links out to its post.
  assert.ok(view.items.every((i) => i.postUrl.startsWith('https://')));
  // States.
  assert.equal(panelView({ now: NOW }).status, 'idle');
  assert.equal(
    panelView({ event: fixtureEvent(NOW), loading: true, now: NOW }).status,
    'loading',
  );
  assert.equal(
    panelView({ event: fixtureEvent(NOW), items, window: '1h', now: NOW + 48 * 3_600_000 })
      .status,
    'empty',
  );
});

// ---- the layer ----------------------------------------------------------------

function layerFixture(t, options = {}) {
  const published = [];
  const overlays = [];
  const store = {
    panel: null,
    controls: null,
    publish(next) {
      this.panel = next;
      published.push(next);
    },
    connect(next) {
      this.controls = next;
    },
  };
  const overlayHost = {
    setEntries: (id, entries) => overlays.push({ id, entries }),
    setVisible: () => {},
    clearSource: (id) => overlays.push({ id, entries: [] }),
  };
  const opened = [];
  const fixtureFetch = createFixtureFetch({ now: () => NOW });
  const layer = createEyewitnessLayer({
    source: createEyewitnessSource({ fetchImpl: fixtureFetch }),
    overlayHost,
    panelStore: store,
    openExternal: (url) => opened.push(url),
    now: () => NOW,
    ...options,
  });
  t.after(() => layer.destroy());
  return { layer, store, published, overlays, opened };
}

test('a News event opens the panel and the media cloud', async (t) => {
  const { layer, store, overlays, opened } = layerFixture(t);
  layer.init({});
  // The event can arrive before the layer turns on.
  assert.equal(layer.setParams({ event: fixtureEvent(NOW) }), true);
  assert.equal(store.panel, null);
  layer.enable();
  assert.equal(store.panel.status, 'loading');
  assert.ok(store.controls);
  assert.equal(await layer.update({}), true);
  assert.equal(store.panel.items.length, 7);
  const entries = overlays.at(-1).entries;
  const cluster = entries.find((e) => e.id === 'eyewitness-cluster');
  assert.equal(cluster.variant, 'card');
  assert.match(cluster.title, /^3 posts near here$/);
  assert.equal(entries.filter((e) => e.variant === 'label').length, 3);
  // No overlay entry carries a picture.
  assert.ok(entries.every((e) => !('image' in e)));
  // A marker selects its card; the time filter narrows both.
  entries.find((e) => e.variant === 'label').activate();
  assert.ok(store.panel.selectedKey);
  store.controls.setWindow('1h');
  assert.equal(store.panel.items.length, 1);
  assert.equal(overlays.at(-1).entries.length, 1);
  // Only listed posts open.
  store.controls.open('https://evil.example/');
  store.controls.open(store.panel.items[0].postUrl);
  assert.deepEqual(opened, [store.panel.items[0].postUrl]);
  // Closing the event empties the panel and the globe; turning off hides it.
  store.controls.close();
  assert.equal(store.panel.status, 'idle');
  assert.equal(overlays.at(-1).entries.length, 0);
  layer.disable();
  assert.equal(store.panel, null);
  assert.equal(store.controls, null);
});

test('a bad event is refused and the layer is quiet without one', async (t) => {
  const { layer, store } = layerFixture(t);
  layer.init({});
  layer.enable();
  assert.equal(layer.setParams({ event: { title: '' } }), false);
  assert.equal(await layer.update({}), true);
  assert.equal(store.panel.status, 'idle');
  assert.equal(layer.getStats().count, 0);
  assert.equal(normalizeEvent({ title: 'x', lat: 95, lon: 10 }).lat, null);
});
