import test from 'node:test';
import assert from 'node:assert/strict';
import { faaTfrProxy } from './faaTfr.js';
import {
  DURING,
  ENDED_XML,
  LIST,
  NOTICE_XML,
  SECURITY_XML,
} from '../../src/layers/faaTfr/fixtures.mjs';

const xml = (text) =>
  new Response(text, { headers: { 'Content-Type': 'application/xml' } });

/** The FAA as these tests see it: the list, and a document per NOTAM. */
function faa({ list = LIST, documents = {} } = {}) {
  const calls = [];
  const docs = {
    '6_1125': SECURITY_XML,
    '6_8818': NOTICE_XML,
    '6_0513': ENDED_XML,
    ...documents,
  };
  const fetchImpl = async (url, options) => {
    calls.push(String(url));
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'error');
    assert.match(options.headers['User-Agent'], /faa-tfr/);
    if (url === 'https://tfr.faa.gov/tfrapi/getTfrList') {
      if (list instanceof Response) return list;
      return Response.json(list);
    }
    const match = /\/download\/detail_(\d_\d{4})\.xml$/.exec(url);
    const doc = match && docs[match[1]];
    if (doc instanceof Response) return doc;
    return doc ? xml(doc) : new Response('missing', { status: 404 });
  };
  return { calls, fetchImpl };
}

function install(options = {}, hook = 'configureServer') {
  let handler;
  const plugin = faaTfrProxy({ warn: () => {}, ...options });
  plugin[hook]({
    middlewares: {
      use(path, callback) {
        assert.equal(path, '/api/faa-tfr');
        handler = callback;
      },
    },
  });
  return async (url = '/', method = 'GET', headers = {}) => {
    const res = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      setHeader(name, value) {
        (this.headers ??= {})[name] = value;
      },
      end(body) {
        this.status ??= this.statusCode;
        this.body = JSON.parse(body);
      },
    };
    await handler(
      { url, method, headers, socket: { remoteAddress: '127.0.0.1' } },
      res,
    );
    return res;
  };
}

for (const hook of ['configureServer', 'configurePreviewServer']) {
  test(`${hook}: the list and each document become TFR rows; ended and shapeless ones are left out`, async () => {
    const upstream = faa();
    const request = install(
      { fetchImpl: upstream.fetchImpl, now: () => DURING },
      hook,
    );
    const res = await request();
    assert.equal(res.status, 200);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(res.body.fetchedAt, DURING);
    assert.deepEqual(
      res.body.rows.map(({ notamId }) => notamId),
      ['6/1125'],
    );
    assert.equal(res.body.rows[0].areas.length, 2);
    // The nationwide notice has no shape; the space TFR has ended.
    assert.equal(res.body.unmapped, 1);
    // One list read and one read per distinct, valid NOTAM.
    assert.deepEqual(upstream.calls.sort(), [
      'https://tfr.faa.gov/download/detail_6_0513.xml',
      'https://tfr.faa.gov/download/detail_6_1125.xml',
      'https://tfr.faa.gov/download/detail_6_8818.xml',
      'https://tfr.faa.gov/tfrapi/getTfrList',
    ]);
  });
}

test('a refresh reads again only the documents whose TFR changed', async () => {
  let now = DURING;
  let list = LIST.slice(0, 3);
  const upstream = faa();
  const fetchImpl = (url, options) =>
    url.endsWith('getTfrList')
      ? Promise.resolve(Response.json(list))
      : upstream.fetchImpl(url, options);
  const request = install({ fetchImpl, now: () => now });
  await request();
  assert.equal(upstream.calls.length, 3);
  // Within the TTL nothing is read.
  await request();
  assert.equal(upstream.calls.length, 3);
  now += 10 * 60_000 + 1;
  list = [{ ...LIST[0], mod_abs_time: '202612041000' }, LIST[1]];
  const res = await request();
  assert.deepEqual(upstream.calls.slice(3), [
    'https://tfr.faa.gov/download/detail_6_1125.xml',
  ]);
  assert.deepEqual(
    res.body.rows.map(({ notamId }) => notamId),
    ['6/1125'],
  );
});

test('a document that fails keeps the shape read before; a cold failure leaves it out', async () => {
  let now = DURING;
  let broken = false;
  const upstream = faa();
  const fetchImpl = (url, options) =>
    broken && url.includes('detail_6_1125')
      ? Promise.resolve(new Response('down', { status: 503 }))
      : upstream.fetchImpl(url, options);
  const list = [{ ...LIST[0] }, LIST[1]];
  const listing = (url, options) =>
    url.endsWith('getTfrList')
      ? Promise.resolve(Response.json(list))
      : fetchImpl(url, options);
  const request = install({ fetchImpl: listing, now: () => now });
  assert.equal((await request()).body.rows.length, 1);
  broken = true;
  list[0].mod_abs_time = 'changed';
  now += 10 * 60_000 + 1;
  const kept = await request();
  assert.equal(kept.status, 200);
  assert.equal(kept.body.rows.length, 1);
  const cold = install({ fetchImpl: listing, now: () => now });
  const res = await cold();
  assert.equal(res.status, 200);
  assert.equal(res.body.rows.length, 0);
  assert.equal(res.body.unmapped, 1);
});

test('a failed list serves the last snapshot stale, and a cold one answers 502', async () => {
  let now = DURING;
  let down = false;
  const upstream = faa();
  const fetchImpl = (url, options) =>
    down
      ? Promise.resolve(new Response('down', { status: 500 }))
      : upstream.fetchImpl(url, options);
  const request = install({ fetchImpl, now: () => now });
  const first = await request();
  down = true;
  now += 10 * 60_000 + 1;
  const stale = await request();
  assert.equal(stale.status, 200);
  assert.equal(stale.headers['X-Data-Stale'], 'true');
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.fetchedAt, first.body.fetchedAt);
  const cold = install({ fetchImpl, now: () => now });
  const res = await cold();
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'faa_tfr_unavailable');
  assert.ok(Number(res.headers['Retry-After']) >= 1);
});

test('a list that is not a list, or whose every document fails, is refused', async () => {
  const notAList = install({
    fetchImpl: faa({ list: { rows: [] } }).fetchImpl,
    now: () => DURING,
  });
  assert.equal((await notAList()).status, 502);
  const allFail = install({
    fetchImpl: faa({
      list: [LIST[0]],
      documents: { '6_1125': new Response('x', { status: 500 }) },
    }).fetchImpl,
    now: () => DURING,
  });
  assert.equal((await allFail()).status, 502);
});

test('only GET on the root, and not from another site', async () => {
  const request = install({ fetchImpl: faa().fetchImpl, now: () => DURING });
  assert.equal((await request('/', 'POST')).status, 405);
  assert.equal((await request('/other')).status, 404);
  const foreign = await request('/', 'GET', {
    origin: 'https://evil.example',
    host: 'localhost:5173',
  });
  assert.equal(foreign.status, 403);
});
