// Synthetic upstream answers for the social eyewitness tests: shaped like
// Bluesky's searchPosts and Reddit's search listing, with made-up accounts.

export const BSKY_DID = 'did:plc:synthetictestaccount0001';

/** A Bluesky post view with an images embed. */
export function bskyImagePost({
  rkey = '3kexample0001',
  createdAt = '2026-12-04T11:00:00.000Z',
  handle = 'witness.example.test',
  text = 'Smoke over the harbour right now',
  labels = [],
  fullsize = `https://cdn.bsky.app/img/feed_fullsize/plain/${BSKY_DID}/bafkreiexample${rkey}`,
} = {}) {
  return {
    uri: `at://${BSKY_DID}/app.bsky.feed.post/${rkey}`,
    cid: `bafyrei${rkey}`,
    author: { did: BSKY_DID, handle, displayName: 'Synthetic Witness' },
    record: {
      $type: 'app.bsky.feed.post',
      createdAt,
      text,
      langs: ['en'],
    },
    embed: {
      $type: 'app.bsky.embed.images#view',
      images: [
        {
          thumb: fullsize.replace('feed_fullsize', 'feed_thumbnail'),
          fullsize,
          alt: '',
          aspectRatio: { width: 960, height: 1050 },
        },
      ],
    },
    labels,
    indexedAt: createdAt,
  };
}

export function bskyVideoPost({
  rkey = '3kexample0002',
  createdAt = '2026-12-04T11:30:00.000Z',
} = {}) {
  return {
    ...bskyImagePost({ rkey, createdAt }),
    embed: {
      $type: 'app.bsky.embed.video#view',
      cid: 'bafkreivideo',
      playlist: `https://video.bsky.app/watch/${BSKY_DID}/bafkreivideo/playlist.m3u8`,
      thumbnail: `https://video.bsky.app/watch/${BSKY_DID}/bafkreivideo/thumbnail.jpg`,
    },
  };
}

export function bskyTextPost({ rkey = '3kexample0003' } = {}) {
  const post = bskyImagePost({ rkey });
  delete post.embed;
  return post;
}

export function bskyLinkCardPost({ rkey = '3kexample0004' } = {}) {
  return {
    ...bskyImagePost({ rkey }),
    embed: {
      $type: 'app.bsky.embed.external#view',
      external: {
        uri: 'https://news.example.test/story',
        title: 'A story',
        thumb: 'https://cdn.bsky.app/img/x.jpg',
      },
    },
  };
}

export function bskyQuoteWithMediaPost({ rkey = '3kexample0005' } = {}) {
  const inner = bskyImagePost({ rkey }).embed;
  return {
    ...bskyImagePost({ rkey, createdAt: '2026-12-04T10:00:00.000Z' }),
    embed: {
      $type: 'app.bsky.embed.recordWithMedia#view',
      media: inner,
      record: { record: { uri: 'at://did:plc:other/app.bsky.feed.post/x' } },
    },
  };
}

export const bskyAnswer = (posts) => ({ posts, hitsTotal: posts.length });

/** A Reddit listing child wrapping a link post's `data`. */
export const redditChild = (data) => ({ kind: 't3', data });

export function redditImagePost({
  id = 'abc123',
  createdUtc = Date.parse('2026-12-04T11:15:00Z') / 1000,
  url = 'https://i.redd.it/syntheticimage1.jpg',
  over18 = false,
} = {}) {
  return {
    id,
    name: `t3_${id}`,
    title: 'Fire at the harbour, taken from my balcony',
    selftext: '',
    author: 'synthetic_witness',
    subreddit: 'news',
    permalink: `/r/news/comments/${id}/fire_at_the_harbour/`,
    url,
    url_overridden_by_dest: url,
    post_hint: 'image',
    is_video: false,
    over_18: over18,
    spoiler: false,
    created_utc: createdUtc,
    thumbnail: 'https://b.thumbs.redditmedia.com/synthetic.jpg',
    preview: {
      images: [
        {
          source: { url, width: 3000, height: 2000 },
          resolutions: [
            {
              url: 'https://preview.redd.it/synthetic.jpg?width=108',
              width: 108,
              height: 72,
            },
            {
              url: 'https://preview.redd.it/synthetic.jpg?width=320',
              width: 320,
              height: 213,
            },
          ],
        },
      ],
    },
  };
}

export function redditVideoPost({
  id = 'vid456',
  createdUtc = Date.parse('2026-12-04T11:45:00Z') / 1000,
} = {}) {
  return {
    ...redditImagePost({ id, createdUtc }),
    url: 'https://v.redd.it/synthvid',
    url_overridden_by_dest: 'https://v.redd.it/synthvid',
    post_hint: 'hosted:video',
    is_video: true,
    secure_media: {
      reddit_video: {
        fallback_url: 'https://v.redd.it/synthvid/DASH_720.mp4?source=fallback',
      },
    },
  };
}

export function redditGalleryPost({
  id = 'gal789',
  createdUtc = Date.parse('2026-12-04T10:30:00Z') / 1000,
} = {}) {
  return {
    ...redditImagePost({ id, createdUtc }),
    url: `https://www.reddit.com/gallery/${id}`,
    url_overridden_by_dest: `https://www.reddit.com/gallery/${id}`,
    post_hint: undefined,
    preview: undefined,
    is_gallery: true,
    gallery_data: { items: [{ media_id: 'm1' }, { media_id: 'm2' }] },
    media_metadata: {
      m1: { status: 'failed' },
      m2: {
        status: 'valid',
        e: 'Image',
        s: { u: 'https://preview.redd.it/m2.jpg?width=2000', x: 2000, y: 1500 },
        p: [
          { u: 'https://preview.redd.it/m2.jpg?width=108', x: 108, y: 81 },
          { u: 'https://preview.redd.it/m2.jpg?width=640', x: 640, y: 480 },
        ],
      },
    },
  };
}

export function redditSelfPost({ id = 'self01' } = {}) {
  return {
    ...redditImagePost({ id }),
    post_hint: 'self',
    url: `https://www.reddit.com/r/news/comments/${id}/`,
    url_overridden_by_dest: undefined,
    preview: undefined,
  };
}

export const redditListing = (posts) => ({
  kind: 'Listing',
  data: { after: null, children: posts.map(redditChild) },
});
