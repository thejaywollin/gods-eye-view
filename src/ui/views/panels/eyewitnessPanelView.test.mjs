// The context rail renders the Eyewitness panel the eyewitness layer
// presents: cards in time order, pictures only where the layer gives one,
// and its clicks sent back to the layer's controls.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useEyewitnessPanelStore } from '../../stores/eyewitnessPanel.js';
import ContextView from '../ContextView.vue';
import {
  mergeMediaItems,
  normalizeRoutePayload,
  panelView,
} from '../../../layers/eyewitness/index.js';
import {
  fixtureEvent,
  fixtureGeoPayload,
  fixtureSocialPayload,
} from '../../../layers/eyewitness/fixtures.js';

const NOW = Date.parse('2026-12-04T12:00:00Z');

function presentation(patch = {}) {
  const items = mergeMediaItems(
    normalizeRoutePayload(fixtureSocialPayload(NOW)).items,
    normalizeRoutePayload(fixtureGeoPayload(NOW)).items,
  );
  return {
    owner: {},
    selectedKey: null,
    ...panelView({ event: fixtureEvent(NOW), items, now: NOW }),
    ...patch,
  };
}

function fixture(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const app = createApp(ContextView).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  const store = useEyewitnessPanelStore(pinia);
  const calls = [];
  store.connect(
    new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args) =>
            calls.push([name, ...args]),
      },
    ),
  );
  const rail = document.getElementById('right-context-rail');
  const $ = (selector) => rail.querySelector(selector);
  const $$ = (selector) => [...rail.querySelectorAll(selector)];
  return { store, calls, $, $$ };
}

test('the panel shows while the layer presents it', async (t) => {
  const { store, $ } = fixture(t);
  assert.equal($('#eyewitness-panel'), null);
  store.publish(presentation());
  await nextTick();
  const panel = $('#eyewitness-panel');
  assert.equal(panel.tagName, 'ASIDE');
  assert.equal(panel.getAttribute('aria-label'), 'Eyewitness Media');
  assert.match(panel.textContent, /Eyewitness Media/);
  assert.match(panel.textContent, /Landslide blocks highway/);
  store.publish(null);
  await nextTick();
  assert.equal($('#eyewitness-panel'), null);
});

test('social cards render no picture; licensed photos show their credit', async (t) => {
  const { store, $, $$ } = fixture(t);
  store.publish(presentation());
  await nextTick();
  const cards = $$('.eyewitness-card');
  assert.equal(cards.length, 7);
  for (const card of cards.filter((c) =>
    ['bluesky', 'reddit'].includes(c.dataset.source),
  )) {
    assert.equal(card.querySelector('img'), null, card.dataset.key);
    assert.doesNotMatch(card.innerHTML, /\/media\/|\/thumb\//);
  }
  const photo = cards.find(
    (c) => c.dataset.key === 'wikimedia:File:Fixture_landslide_1.jpg',
  );
  assert.equal(
    photo.querySelector('img').getAttribute('src'),
    'https://example.org/commons/thumb/fixture_landslide_1.jpg',
  );
  assert.equal(
    photo.querySelector('figcaption').textContent,
    'Fixture Photographer · CC BY-SA 4.0',
  );
  // The sensitive post is link-only and says so.
  const sensitive = cards.find((c) => c.dataset.key === 'reddit:reddit-2');
  assert.ok(sensitive.classList.contains('is-sensitive'));
  assert.match(sensitive.textContent, /Marked sensitive/);
  // Every card links out to its post in a new tab.
  for (const card of cards) {
    const link = card.querySelector('a.eyewitness-link');
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener noreferrer');
    assert.match(link.href, /^https:\/\//);
  }
});

test('the time filter and close call the connected controls', async (t) => {
  const { store, calls, $, $$ } = fixture(t);
  store.publish(presentation({ selectedKey: 'bluesky:bsky-1' }));
  await nextTick();
  assert.deepEqual(
    $$('.eyewitness-window').map((b) => [
      b.dataset.window,
      b.getAttribute('aria-pressed'),
    ]),
    [
      ['1h', 'false'],
      ['6h', 'false'],
      ['24h', 'false'],
      ['all', 'true'],
    ],
  );
  assert.ok(
    $('[data-key="bluesky:bsky-1"]').classList.contains('is-selected'),
  );
  $('[data-window="6h"]').click();
  $('[data-action="close"]').click();
  assert.deepEqual(calls, [['setWindow', '6h'], ['close']]);
});
