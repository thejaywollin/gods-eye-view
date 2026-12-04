import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEyewitnessQuery,
  eyewitnessQueryParams,
  eyewitnessTerms,
  rewriteEyewitnessQuery,
  EYEWITNESS_MAX_TERMS,
} from './eyewitnessQuery.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');

// News reports as src/layers/news/records.js normalizes them (the fields
// the query reads).
const report = (overrides = {}) => ({
  id: 'gdelt:1',
  title:
    'Russian missile strike hits apartment block in Kharkiv, officials say - Reuters',
  titleEn: null,
  url: 'https://news.example.test/a',
  publishedAt: '2026-12-04T09:00:00.000Z',
  geo: {
    lat: 49.99,
    lon: 36.23,
    place: 'Kharkiv, Ukraine',
    precision: 'city',
    mappable: true,
  },
  pins: [],
  event: null,
  ...overrides,
});

test('a headline becomes the kind of event and the place', () => {
  const query = buildEyewitnessQuery(report(), NOW);
  assert.equal(query.q, 'missile Kharkiv');
  assert.equal(query.broadQ, 'missile');
  assert.equal(query.place, 'Kharkiv');
  assert.deepEqual([query.lat, query.lon, query.radiusKm], [49.99, 36.23, 25]);
  assert.ok(query.q.split(' ').length <= EYEWITNESS_MAX_TERMS);
});

test('the publisher suffix and filler words never reach the query', () => {
  const terms = eyewitnessTerms(
    'Watch: Protesters clash with police in Nairobi over tax bill | BBC News',
  );
  assert.deepEqual(terms, ['protesters', 'Nairobi']);
  assert.ok(!terms.includes('BBC'));
});

test('a place of several words is one quoted term, its words not repeated', () => {
  const query = buildEyewitnessQuery(
    report({
      title: 'Huge fire at Los Angeles warehouse',
      geo: {
        lat: 34,
        lon: -118,
        place: 'Los Angeles, California',
        precision: 'city',
      },
    }),
    NOW,
  );
  assert.equal(query.q, 'fire "Los Angeles"');
});

test('without a kind of event a name or the next word joins the place, with no broad query', () => {
  const query = buildEyewitnessQuery(
    report({
      title: 'Government announces budget plan',
      geo: { lat: 51.5, lon: -0.1, place: 'London', precision: 'city' },
    }),
    NOW,
  );
  assert.equal(query.q, 'London Government');
  assert.equal(query.broadQ, null);
});

test('the English title is preferred over the original', () => {
  const query = buildEyewitnessQuery(
    report({ title: 'Взрыв в Харькове', titleEn: 'Explosion in Kharkiv' }),
    NOW,
  );
  assert.match(query.q, /^explosion /);
});

test('since is six hours before the first report, never more than a week back', () => {
  assert.equal(
    buildEyewitnessQuery(report(), NOW).since,
    '2026-12-04T03:00:00.000Z',
  );
  const event = buildEyewitnessQuery(
    report({
      event: {
        firstAt: '2026-12-03T20:00:00.000Z',
        lastAt: '2026-12-04T11:00:00.000Z',
      },
    }),
    NOW,
  );
  assert.equal(event.since, '2026-12-03T14:00:00.000Z');
  assert.equal(event.until, '2026-12-04T11:00:00.000Z');
  const old = buildEyewitnessQuery(
    report({ publishedAt: '2026-10-01T00:00:00.000Z' }),
    NOW,
  );
  assert.equal(old.since, '2026-11-27T12:00:00.000Z');
  const future = buildEyewitnessQuery(
    report({ publishedAt: '2026-12-05T00:00:00.000Z' }),
    NOW,
  );
  assert.equal(future.since, '2026-12-04T06:00:00.000Z');
});

test('without a usable place the query has no position; pins are a fallback', () => {
  const none = buildEyewitnessQuery(report({ geo: null }), NOW);
  assert.deepEqual(
    [none.lat, none.lon, none.radiusKm, none.place],
    [null, null, null, null],
  );
  const pinned = buildEyewitnessQuery(
    report({
      geo: null,
      pins: [{ lat: 10, lon: 20, place: 'Somewhere', precision: 'country' }],
    }),
    NOW,
  );
  assert.deepEqual([pinned.lat, pinned.lon, pinned.radiusKm], [10, 20, 500]);
});

test('a report without a headline has no query', () => {
  assert.equal(buildEyewitnessQuery(null, NOW), null);
  assert.equal(buildEyewitnessQuery(report({ title: '  ' }), NOW), null);
  assert.equal(
    buildEyewitnessQuery(report({ title: 'the of and' }), NOW),
    null,
  );
});

test('the route parameters carry the query, window and place', () => {
  const params = eyewitnessQueryParams(buildEyewitnessQuery(report(), NOW), {
    limit: 40,
  });
  assert.equal(
    params.toString(),
    'q=missile+Kharkiv&since=2026-12-04T03%3A00%3A00.000Z&lat=49.99&lon=36.23&radiusKm=25&limit=40',
  );
  const placeless = eyewitnessQueryParams(
    buildEyewitnessQuery(report({ geo: null }), NOW),
  );
  assert.deepEqual([...placeless.keys()], ['q', 'since']);
});

test('the rewrite hook replaces q only with a usable answer in time', async () => {
  const base = buildEyewitnessQuery(report(), NOW);
  assert.deepEqual(
    await rewriteEyewitnessQuery(report(), { nowMs: NOW }),
    base,
  );
  let seen;
  const rewritten = await rewriteEyewitnessQuery(report(), {
    nowMs: NOW,
    rewrite: async (input) => {
      seen = input;
      return '  Kharkiv   explosion  ';
    },
  });
  assert.equal(seen.query.q, base.q);
  assert.equal(rewritten.q, 'Kharkiv explosion');
  assert.equal(rewritten.rewritten, true);
  assert.equal(rewritten.since, base.since);
  for (const rewrite of [
    async () => '',
    async () => 'x'.repeat(201),
    async () => 42,
    async () => {
      throw new Error('model down');
    },
    () => new Promise(() => {}),
  ])
    assert.deepEqual(
      await rewriteEyewitnessQuery(report(), {
        nowMs: NOW,
        rewrite,
        timeoutMs: 10,
      }),
      base,
    );
});
