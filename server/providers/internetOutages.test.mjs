import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OUTAGE_WINDOW_MS,
  iodaEventsUrl,
  internetOutagesProxy,
} from './internetOutages.js';

const START = Date.parse('2026-12-04T07:00:00Z');

const payloadFor = (url) => {
  const type = new URL(url).searchParams.get('entityType');
  const until = Number(new URL(url).searchParams.get('until'));
  return {
    type: 'outages.events',
    error: null,
    data:
      type === 'country'
        ? [
            {
              entity: {
                code: 'ZW',
                name: 'Zimbabwe',
                type: 'country',
                attrs: {},
              },
              from: until - 3600,
              until,
              score: 20_000,
              datasource: 'bgp',
              method: 'median',
            },
          ]
        : [],
  };
};

function harness({ respond, start = START } = {}) {
  let clock = start;
  const calls = [];
  const plugin = internetOutagesProxy({
    now: () => clock,
    warn: () => {},
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return respond(url, calls.length);
    },
  });
  let handler = null;
  plugin.configureServer({
    middlewares: {
      use(path, fn) {
        assert.equal(path, '/api/internet-outages');
        handler = fn;
      },
    },
  });
  async function get(url = '/events', method = 'GET') {
    const req = {
      url,
      method,
      headers: { host: 'localhost:4173', 'sec-fetch-site': 'same-origin' },
      socket: { remoteAddress: '127.0.0.1' },
    };
    return new Promise((resolve) => {
      const res = {
        destroyed: false,
        statusCode: 200,
        headers: {},
        writeHead(status, headers) {
          this.statusCode = status;
          this.headers = headers;
        },
        setHeader(name, value) {
          this.headers[name] = value;
        },
        end(body) {
          resolve({
            status: this.statusCode,
            headers: this.headers,
            body: body ? JSON.parse(body) : null,
          });
        },
      };
      handler(req, res);
    });
  }
  return {
    get,
    calls,
    advance: (ms) => {
      clock += ms;
    },
  };
}

test('the events query asks IODA for one entity type over the window', () => {
  const url = new URL(iodaEventsUrl('region', 1_000_000, 2_000_500));
  assert.equal(
    url.origin + url.pathname,
    'https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events',
  );
  assert.equal(url.searchParams.get('from'), '1000');
  assert.equal(url.searchParams.get('until'), '2000');
  assert.equal(url.searchParams.get('entityType'), 'region');
  assert.equal(url.searchParams.get('format'), 'ioda');
});

test('the proxy reads countries and regions every ten minutes and serves the copy stale while IODA is down', async () => {
  let down = false;
  const proxy = harness({
    respond: (url) =>
      down
        ? new Response('nope', { status: 503 })
        : Response.json(payloadFor(url)),
  });
  const first = await proxy.get();
  assert.equal(first.status, 200);
  assert.equal(proxy.calls.length, 2);
  assert.deepEqual(
    proxy.calls.map(({ url }) => new URL(url).searchParams.get('entityType')),
    ['country', 'region'],
  );
  assert.equal(proxy.calls[0].init.redirect, 'error');
  assert.equal(
    new URL(proxy.calls[0].url).searchParams.get('from'),
    String((START - OUTAGE_WINDOW_MS) / 1000),
  );
  assert.equal(first.body.fetchedAt, START);
  assert.equal(first.body.outages.length, 1);
  assert.equal(first.body.outages[0].id, 'country:ZW');
  assert.equal(first.body.outages[0].ongoing, true);
  // Within ten minutes: from cache.
  proxy.advance(5 * 60_000);
  await proxy.get();
  assert.equal(proxy.calls.length, 2);
  // Past them with IODA down: the last copy, marked stale.
  down = true;
  proxy.advance(6 * 60_000);
  const stale = await proxy.get();
  assert.equal(stale.status, 200);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.headers['X-Data-Stale'], 'true');
  assert.equal(stale.body.outages.length, 1);
});

test('the proxy answers only GET /events and reports an outage with nothing cached', async () => {
  const proxy = harness({
    respond: () => Response.json({ error: 'bad request', data: null }),
  });
  assert.equal((await proxy.get('/other')).status, 404);
  assert.equal((await proxy.get('/events', 'POST')).status, 405);
  const failed = await proxy.get();
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: 'internet_outages_unavailable' });
  assert.ok(Number(failed.headers['Retry-After']) >= 1);
});
