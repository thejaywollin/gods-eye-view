// A Vessel Anomalies card's action: the vessel selected in Vessels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { selectVesselByMmsi, VESSELS_LAYER_ID } from './vesselSelect.js';

function layers({ enabled = true, loaded = [] } = {}) {
  const listeners = new Set();
  const calls = [];
  const module = {
    selectById: (id) =>
      loaded.includes(id) ? (calls.push(['select', id]), true) : false,
    focusSelectedVessel: () => calls.push(['focus']),
  };
  const state = { enabled };
  return {
    calls,
    load(id) {
      loaded.push(id);
      for (const listener of listeners) listener({ layerId: VESSELS_LAYER_ID });
    },
    dataManager: {
      layers: new Map([[VESSELS_LAYER_ID, { module }]]),
      isEnabled: () => state.enabled,
      subscribeActivity: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    setLayer: async (id, on) => {
      calls.push(['setLayer', id, on]);
      state.enabled = on;
      return true;
    },
  };
}

test('a loaded vessel is selected and framed at once', async () => {
  const scene = layers({ loaded: ['244123456'] });
  assert.deepEqual(await selectVesselByMmsi({ mmsi: '244123456', ...scene }), {
    ok: true,
  });
  assert.deepEqual(scene.calls, [['select', '244123456'], ['focus']]);
});

test('Vessels is switched on and the vessel selected once its load has it', async () => {
  const scene = layers({ enabled: false });
  const centred = [];
  const pending = selectVesselByMmsi({
    mmsi: '244123456',
    ...scene,
    lat: 52,
    lon: 3.5,
    centre: (lat, lon) => centred.push([lat, lon]),
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  scene.load('244123456');
  assert.deepEqual(await pending, { ok: true });
  assert.deepEqual(scene.calls[0], ['setLayer', VESSELS_LAYER_ID, true]);
  // Not loaded at first: the camera went where it was last placed.
  assert.deepEqual(centred, [[52, 3.5]]);
  assert.deepEqual(scene.calls.at(-1), ['focus']);
});

test('a vessel that never loads, or a bad MMSI, is not selected', async () => {
  const scene = layers();
  assert.deepEqual(
    await selectVesselByMmsi({
      mmsi: '244123456',
      ...scene,
      timeoutMs: 20,
      recheckMs: 5,
    }),
    { ok: false, reason: 'not-loaded' },
  );
  assert.equal(
    (await selectVesselByMmsi({ mmsi: 'abc', ...scene })).reason,
    'invalid',
  );
});
