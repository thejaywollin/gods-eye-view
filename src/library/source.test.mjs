import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibrarySource } from './source.js';
import { libraryEntry } from './catalog.js';
import { libraryViewBox } from './manifest.js';
import { libraryImagerySpec } from './layers.js';

const tiles = libraryEntry('usgs-topo');
const view = libraryEntry('fema-usa-structures');
const entries = [tiles, view];

function serverSaying(rows, calls = []) {
  return async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/catalog'))
      return Response.json({ entries: rows });
    return Response.json({ features: [], truncated: false });
  };
}

test('the server can hide an entry and route a browser-direct one through itself', async () => {
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchImpl: serverSaying([
      { id: tiles.id, available: true, reason: null, fetch: 'proxied' },
      {
        id: view.id,
        available: false,
        reason: 'operator-disabled',
        listed: false,
      },
    ]),
  });
  assert.equal(source.tileTemplate(tiles), tiles.source.url);
  const { availability } = await source.getAvailability();
  assert.deepEqual(availability.get(view.id), {
    available: false,
    reason: 'operator-disabled',
    listed: false,
  });
  assert.equal(availability.get(tiles.id).available, true);
  assert.equal(
    source.tileTemplate(tiles),
    `/api/library/tile/${tiles.id}/{z}/{x}/{y}`,
  );
});

test('a routed view-bounded dataset asks the server for its snapped box, through the host fetch', async () => {
  const calls = [];
  const asked = [];
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchImpl: serverSaying(
      [{ id: view.id, available: true, reason: null, fetch: 'proxied' }],
      calls,
    ),
    fetchData: async ({ entry, url }) => {
      asked.push({ entry: entry.id, url });
      return Response.json({ features: [], truncated: true });
    },
  });
  await source.getAvailability();
  const bbox = [-77.031, 38.889, -77.02, 38.9];
  const result = await source.loadDataset(view, { bbox });
  assert.equal(result.truncated, true);
  assert.deepEqual(asked, [
    {
      entry: view.id,
      url: `/api/library/data/${view.id}?bbox=${libraryViewBox(bbox).join(',')}`,
    },
  ]);
  // No box, nothing asked.
  assert.deepEqual(await source.loadDataset(view), {
    features: [],
    truncated: false,
  });
  assert.equal(asked.length, 1);
  assert.equal(calls.length, 1);
});

test("a host's tile fetch reaches the imagery spec, told the entry", async () => {
  const seen = [];
  const source = createLibrarySource({
    entries,
    storage: null,
    fetchTile: async ({ entry, url }) => {
      seen.push([entry.id, url]);
      return { missing: true };
    },
  });
  const spec = libraryImagerySpec(
    tiles,
    source.tileTemplate(tiles),
    source.tileFetch(tiles),
  );
  assert.deepEqual(await spec.fetchTile({ tile: {}, url: 'u' }), {
    missing: true,
  });
  assert.deepEqual(seen, [[tiles.id, 'u']]);
  assert.equal(
    'fetchTile' in libraryImagerySpec(tiles, tiles.source.url),
    false,
  );
  assert.equal(
    createLibrarySource({ entries, storage: null }).tileFetch(tiles),
    null,
  );
});

/** A fetch that never answers until its signal ends it. */
function stalledFetch(calls = []) {
  return (url, init = {}) => {
    calls.push(String(url));
    return new Promise((resolve, reject) => {
      if (init.signal?.aborted) return reject(init.signal.reason);
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
    });
  };
}

test('a browser-direct dataset whose upstream never answers fails instead of loading forever', async () => {
  const calls = [];
  const source = createLibrarySource({
    entries,
    base: null,
    fetchImpl: stalledFetch(calls),
    responseTimeoutMs: 20,
  });
  await assert.rejects(
    source.loadDataset(view, { bbox: [-77.04, 38.88, -77.02, 38.9] }),
    /no answer in/,
  );
  assert.equal(calls.length, 1);
});

test("a browser-direct dataset still ends with the caller's signal", async () => {
  const source = createLibrarySource({
    entries,
    base: null,
    fetchImpl: stalledFetch(),
    responseTimeoutMs: 60_000,
  });
  const controller = new AbortController();
  const pending = source.loadDataset(view, {
    signal: controller.signal,
    bbox: [-77.04, 38.88, -77.02, 38.9],
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('an upstream that answered in time is not cut off while its body arrives', async () => {
  const source = createLibrarySource({
    entries,
    base: null,
    responseTimeoutMs: 20,
    fetchImpl: async () => {
      const body = JSON.stringify({ type: 'FeatureCollection', features: [] });
      const stream = new ReadableStream({
        async start(stream) {
          await new Promise((resolve) => setTimeout(resolve, 60));
          stream.enqueue(new TextEncoder().encode(body));
          stream.close();
        },
      });
      return new Response(stream, {
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const result = await source.loadDataset(view, {
    bbox: [-77.04, 38.88, -77.02, 38.9],
  });
  assert.deepEqual(result.features, []);
});
