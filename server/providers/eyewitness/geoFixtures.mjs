// Recorded-shape answers from Wikimedia Commons and Flickr for geo.test.mjs.
// Trimmed to the fields geo.js reads; values are invented.

export const COMMONS_GEOSEARCH = {
  batchcomplete: true,
  query: {
    geosearch: [
      {
        pageid: 101,
        ns: 6,
        title: 'File:Harbour fire 2026.jpg',
        lat: 51.5007,
        lon: -0.1246,
        dist: 12.3,
        primary: true,
      },
      {
        pageid: 102,
        ns: 6,
        title: 'File:Old bridge 1890.jpg',
        lat: 51.501,
        lon: -0.125,
        dist: 40.1,
        primary: true,
      },
      {
        pageid: 103,
        ns: 6,
        title: 'File:District map.svg',
        lat: 51.502,
        lon: -0.126,
        dist: 90.0,
        primary: true,
      },
      {
        pageid: 104,
        ns: 6,
        title: 'File:Crowd_at_the_square.webm',
        lat: 51.503,
        lon: -0.127,
        dist: 120.5,
        primary: true,
      },
    ],
  },
};

const meta = (fields) =>
  Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      { value, source: 'commons-desc-page' },
    ]),
  );

export const COMMONS_IMAGEINFO = {
  batchcomplete: true,
  query: {
    pages: [
      {
        pageid: 101,
        ns: 6,
        title: 'File:Harbour fire 2026.jpg',
        imagerepository: 'local',
        imageinfo: [
          {
            timestamp: '2026-11-30T18:00:00Z',
            user: 'UploaderOne',
            mime: 'image/jpeg',
            url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Harbour_fire_2026.jpg',
            thumburl:
              'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Harbour_fire_2026.jpg/320px-Harbour_fire_2026.jpg',
            descriptionurl:
              'https://commons.wikimedia.org/wiki/File:Harbour_fire_2026.jpg',
            extmetadata: meta({
              Artist:
                '<a href="//commons.wikimedia.org/wiki/User:Jane">Jane&nbsp;Doe</a>',
              DateTimeOriginal: '2026-11-30 17:42:10',
              ImageDescription:
                '<p>Smoke over the <b>harbour</b> &amp; quay</p>',
              LicenseShortName: 'CC BY-SA 4.0',
              LicenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
            }),
          },
        ],
      },
      {
        pageid: 102,
        ns: 6,
        title: 'File:Old bridge 1890.jpg',
        imageinfo: [
          {
            timestamp: '2019-03-01T10:00:00Z',
            user: 'Archivist',
            mime: 'image/jpeg',
            url: 'https://upload.wikimedia.org/wikipedia/commons/b/b2/Old_bridge_1890.jpg',
            thumburl:
              'https://upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Old_bridge_1890.jpg/320px-Old_bridge_1890.jpg',
            descriptionurl:
              'https://commons.wikimedia.org/wiki/File:Old_bridge_1890.jpg',
            extmetadata: meta({
              DateTimeOriginal: 'circa 1890',
              LicenseShortName: 'Public domain',
            }),
          },
        ],
      },
      {
        pageid: 103,
        ns: 6,
        title: 'File:District map.svg',
        imageinfo: [
          {
            timestamp: '2026-12-01T09:00:00Z',
            user: 'Mapper',
            mime: 'image/svg+xml',
            url: 'https://upload.wikimedia.org/wikipedia/commons/c/c3/District_map.svg',
            descriptionurl:
              'https://commons.wikimedia.org/wiki/File:District_map.svg',
            extmetadata: meta({ LicenseShortName: 'CC0' }),
          },
        ],
      },
      {
        pageid: 104,
        ns: 6,
        title: 'File:Crowd_at_the_square.webm',
        imageinfo: [
          {
            timestamp: '2026-12-02T08:00:00Z',
            user: 'Filmer',
            mime: 'video/webm',
            url: 'https://upload.wikimedia.org/wikipedia/commons/d/d4/Crowd_at_the_square.webm',
            thumburl:
              'https://upload.wikimedia.org/wikipedia/commons/thumb/d/d4/Crowd_at_the_square.webm/320px--Crowd_at_the_square.webm.jpg',
            descriptionurl:
              'https://commons.wikimedia.org/wiki/File:Crowd_at_the_square.webm',
            extmetadata: meta({
              Artist: 'Filmer',
              DateTimeOriginal: '2026:12:02 07:55:00',
              LicenseShortName: 'CC BY 4.0',
            }),
          },
        ],
      },
    ],
  },
};

export const FLICKR_SEARCH = {
  stat: 'ok',
  photos: {
    page: 1,
    pages: 1,
    perpage: 200,
    total: 5,
    photo: [
      {
        id: '5001',
        owner: '12345678@N00',
        title: 'Fire &amp; smoke at the harbour',
        license: '4',
        dateupload: '1796148000',
        datetaken: '2026-12-01 18:05:00',
        datetakengranularity: 0,
        datetakenunknown: '0',
        ownername: 'Harbour Watcher',
        latitude: '51.5008',
        longitude: '-0.1247',
        accuracy: '16',
        media: 'photo',
        url_m: 'https://live.staticflickr.com/65535/5001_abc_m.jpg',
        url_o: 'https://live.staticflickr.com/65535/5001_def_o.jpg',
      },
      {
        id: '5002',
        owner: 'someone',
        title: 'Rights reserved',
        license: '0',
        dateupload: '1796148000',
        datetaken: '2026-12-01 18:10:00',
        datetakengranularity: 0,
        latitude: '51.5',
        longitude: '-0.12',
        media: 'photo',
        url_m: 'https://live.staticflickr.com/65535/5002_m.jpg',
      },
      {
        id: '5003',
        owner: 'nogeo',
        title: 'No place',
        license: '9',
        dateupload: '1796148000',
        datetaken: '2026-12-01 18:00:00',
        datetakengranularity: 0,
        latitude: 0,
        longitude: 0,
        media: 'photo',
        url_m: 'https://live.staticflickr.com/65535/5003_m.jpg',
      },
      {
        id: '5004',
        owner: '999@N01',
        title: 'Clip of the crowd',
        license: '11',
        dateupload: '1796202000',
        datetaken: '2026-12-02 09:00:00',
        datetakengranularity: 0,
        datetakenunknown: '0',
        ownername: '',
        latitude: 51.502,
        longitude: -0.126,
        media: 'video',
        url_m: 'https://live.staticflickr.com/65535/5004_m.jpg',
      },
      {
        id: '5005',
        owner: 'vague',
        title: 'Some year',
        license: '10',
        dateupload: '1796061600',
        datetaken: '2026-01-01 00:00:00',
        datetakengranularity: 6,
        latitude: 51.5,
        longitude: -0.125,
        media: 'photo',
        url_m: 'https://live.staticflickr.com/65535/5005_m.jpg',
      },
    ],
  },
};

export const FLICKR_BAD_KEY = {
  stat: 'fail',
  code: 100,
  message: 'Invalid API Key (Key has invalid format)',
};
