// Contract fixtures for the eyewitness routes: the tests read them, and a
// development build serves them when the page is opened with
// `?eyewitnessFixtures=1` (src/app/layers/eyewitness.js), so the layer can be
// seen before the server routes exist. Every name, post and picture here is
// made up; the URLs point at example.org and example.com.

/** A news event as the News card hands it over, near Kathmandu. */
export function fixtureEvent(now = Date.now()) {
  return {
    id: 'fixture-event',
    title: 'Landslide blocks highway after heavy rain in Kathmandu valley', // i18n-ignore: made-up fixture data
    place: 'Kathmandu, Nepal',
    lat: 27.7172,
    lon: 85.324,
    precision: 'city',
    at: new Date(now - 2 * 3_600_000).toISOString(),
    firstAt: new Date(now - 5 * 3_600_000).toISOString(),
  };
}

const ago = (now, minutes) => new Date(now - minutes * 60_000).toISOString();

/** `/api/eyewitness/social` as the contract describes it. */
export function fixtureSocialPayload(now = Date.now()) {
  return {
    source: 'social',
    fetchedAt: new Date(now).toISOString(),
    items: [
      {
        id: 'bsky-1',
        source: 'bluesky',
        postUrl: 'https://example.org/bsky/post/1',
        mediaUrl: 'https://example.org/bsky/media/1.jpg',
        thumbUrl: 'https://example.org/bsky/thumb/1.jpg',
        kind: 'image',
        postedAt: ago(now, 40),
        takenAt: null,
        author: 'valley-watcher.example',
        text: 'Mud across the ring road near Balkhu, traffic stopped both ways.',
        lat: 27.6863,
        lon: 85.2966,
        locationPrecision: 'geotag',
        license: null,
        sensitive: false,
      },
      {
        id: 'bsky-2',
        source: 'bluesky',
        postUrl: 'https://example.org/bsky/post/2',
        mediaUrl: 'https://example.org/bsky/media/2.mp4',
        thumbUrl: 'https://example.org/bsky/thumb/2.jpg',
        kind: 'video',
        postedAt: ago(now, 200),
        takenAt: null,
        author: 'commuter.example',
        text: 'Rain has not stopped since the morning, water on the road.',
        lat: null,
        lon: null,
        locationPrecision: 'query',
        license: null,
        sensitive: false,
      },
      {
        id: 'reddit-1',
        source: 'reddit',
        postUrl: 'https://example.com/r/nepal/comments/abc/landslide/',
        mediaUrl: 'https://example.com/media/reddit-1.jpg',
        thumbUrl: 'https://example.com/media/reddit-1-thumb.jpg',
        kind: 'image',
        postedAt: ago(now, 90),
        takenAt: null,
        author: 'u/fixture_user',
        text: 'Photos from the highway this afternoon. Rescue teams on site.',
        lat: null,
        lon: null,
        locationPrecision: 'none',
        license: null,
        sensitive: false,
      },
      {
        id: 'reddit-2',
        source: 'reddit',
        postUrl: 'https://example.com/r/nepal/comments/def/aftermath/',
        mediaUrl: 'https://example.com/media/reddit-2.jpg',
        thumbUrl: null,
        kind: 'image',
        postedAt: ago(now, 30 * 60),
        takenAt: null,
        author: 'u/another_fixture',
        text: 'Graphic: injured people at the site.',
        lat: null,
        lon: null,
        locationPrecision: 'query',
        license: null,
        sensitive: true,
      },
    ],
  };
}

/** `/api/eyewitness/geo` as the contract describes it. */
export function fixtureGeoPayload(now = Date.now()) {
  return {
    source: 'geo',
    fetchedAt: new Date(now).toISOString(),
    keyRequired: true,
    items: [
      {
        id: 'File:Fixture_landslide_1.jpg',
        source: 'wikimedia',
        postUrl: 'https://example.org/wiki/File:Fixture_landslide_1.jpg',
        mediaUrl: 'https://example.org/commons/fixture_landslide_1.jpg',
        thumbUrl: 'https://example.org/commons/thumb/fixture_landslide_1.jpg',
        kind: 'image',
        postedAt: ago(now, 150),
        takenAt: ago(now, 170),
        author: 'Fixture Photographer',
        text: 'Debris on the Prithvi Highway, looking west.',
        lat: 27.7001,
        lon: 85.2801,
        locationPrecision: 'exif',
        license: 'CC BY-SA 4.0',
        sensitive: false,
      },
      {
        id: 'File:Fixture_landslide_2.jpg',
        source: 'wikimedia',
        postUrl: 'https://example.org/wiki/File:Fixture_landslide_2.jpg',
        mediaUrl: 'https://example.org/commons/fixture_landslide_2.jpg',
        thumbUrl: 'https://example.org/commons/thumb/fixture_landslide_2.jpg',
        kind: 'image',
        postedAt: ago(now, 600),
        takenAt: ago(now, 620),
        author: 'Fixture Photographer',
        text: 'The same slope the morning before.',
        lat: 27.70012,
        lon: 85.28013,
        locationPrecision: 'exif',
        license: 'CC BY-SA 4.0',
        sensitive: false,
      },
      {
        id: 'flickr-1',
        source: 'flickr',
        postUrl: 'https://example.com/photos/fixture/1',
        mediaUrl: 'https://example.com/photos/fixture/1_b.jpg',
        thumbUrl: 'https://example.com/photos/fixture/1_q.jpg',
        kind: 'image',
        postedAt: ago(now, 26 * 60),
        takenAt: ago(now, 27 * 60),
        author: 'fixture_flickr',
        text: 'Monsoon clouds over the valley.',
        lat: 27.7412,
        lon: 85.3361,
        locationPrecision: 'geotag',
        license: 'CC BY 2.0',
        sensitive: false,
      },
      // The same Bluesky post the social route sent, reached again here.
      {
        id: 'bsky-1-dup',
        source: 'bluesky',
        postUrl: 'https://example.org/bsky/post/1/',
        mediaUrl: null,
        thumbUrl: null,
        kind: 'image',
        postedAt: ago(now, 40),
        takenAt: null,
        author: 'valley-watcher.example',
        text: 'Mud across the ring road.',
        lat: null,
        lon: null,
        locationPrecision: 'none',
        license: null,
        sensitive: false,
      },
    ],
  };
}

/** A `fetch` that answers the two routes with the fixtures above. */
export function createFixtureFetch({ now = () => Date.now() } = {}) {
  return async (url) => {
    const path = new URL(url, 'http://fixture.invalid').pathname;
    const body =
      path === '/api/eyewitness/social'
        ? fixtureSocialPayload(now())
        : path === '/api/eyewitness/geo'
          ? fixtureGeoPayload(now())
          : null;
    return new Response(JSON.stringify(body ?? { error: 'not_found' }), {
      status: body ? 200 : 404,
      headers: { 'content-type': 'application/json' },
    });
  };
}
