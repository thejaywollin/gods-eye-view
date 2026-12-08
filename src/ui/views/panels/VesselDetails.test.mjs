import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../../testSupport/vueDom.mjs';

let mount;
let flushPromises;
let VesselDetails;
let uninstall;
let originalFetch;
const asked = [];

const ANSWERS = {
  '/api/vessels/detail': {
    mmsi: '563186400',
    name: 'HAFNIA AZURITE',
    imo: '9938925',
    callSign: '9V2345',
    shipType: 80,
    navStatus: 1,
    draughtM: 9.4,
    flag: { mid: '563', iso2: 'SG', area: null },
    destination: {
      text: 'FRPJE',
      port: { name: 'Port Jerome', locode: 'FRPJE', country: 'FR', lat: 49.47, lon: 0.55 },
      by: 'locode',
      km: 48,
    },
    nearestPort: null,
    offshoreKm: null,
    activity: { kind: 'anchored', sec: 7200, atLeast: true, declared: true },
    speedSeries: [],
    heardSince: null,
    links: [{ kind: 'equasis', label: 'Equasis', href: 'https://www.equasis.org/' }],
  },
  '/api/vessels/context': { zone: null, sea: null, sources: {} },
  '/api/vessels/identity': { ship: null, source: 'Wikidata, CC0' },
};

before(async () => {
  uninstall = installVueDom();
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url).split('?')[0];
    asked.push(path);
    return new Response(JSON.stringify(ANSWERS[path] ?? null), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  ({ mount, flushPromises } = await import('@vue/test-utils'));
  VesselDetails = (await import('./VesselDetails.vue')).default;
});
after(() => {
  globalThis.fetch = originalFetch;
  uninstall();
});

test('mounts for a ship, reads its detail, identity and context, and shows the voyage', async (t) => {
  const errors = [];
  const wrapper = mount(VesselDetails, {
    attachTo: document.body,
    props: { mmsi: '563186400', lat: 49.48, lon: -0.11, name: 'HAFNIA AZURITE' },
    global: { config: { errorHandler: (error) => errors.push(error) } },
  });
  t.after(() => wrapper.unmount());
  await new Promise((resolve) => setTimeout(resolve, 450));
  await flushPromises();
  assert.deepEqual(errors, []);
  assert.ok(asked.includes('/api/vessels/detail'));
  assert.ok(asked.includes('/api/vessels/identity'));
  assert.ok(asked.includes('/api/vessels/context'));
  const text = wrapper.text();
  assert.match(text, /Port Jerome/);
  assert.match(text, /At anchor/);
  assert.match(text, /Equasis/);
  // No sea, zone or Wikidata answer: those sections are left out.
  assert.doesNotMatch(text, /Sea and wind/i);
});

async function mountWith(detail, zone) {
  ANSWERS['/api/vessels/detail'] = { ...ANSWERS['/api/vessels/detail'], ...detail };
  ANSWERS['/api/vessels/context'] = { zone, sea: null, sources: {} };
  const wrapper = mount(VesselDetails, {
    attachTo: document.body,
    props: { mmsi: '563186400', lat: 10, lon: -30, name: 'TEST' },
  });
  await new Promise((resolve) => setTimeout(resolve, 450));
  await flushPromises();
  return wrapper;
}

const HIGH_SEAS = { kind: 'high-seas', name: '', territory: '', sovereign: '', sovereigns: [], joint: false, mrgid: null };

test('no zone near a port is not the high seas: the waters row is left out', async (t) => {
  const port = { name: 'Zeebrugge', locode: 'BEZEE', country: 'BE', lat: 51.33, lon: 3.2, km: 1, status: 'in-port', declared: true };
  const wrapper = await mountWith({ nearestPort: port, offshoreKm: 0 }, HIGH_SEAS);
  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /In port: Zeebrugge/);
  assert.doesNotMatch(wrapper.text(), /High seas/);
  assert.doesNotMatch(wrapper.text(), /Marine Regions/);
});

test('no zone with the coast beyond 400 km is the high seas', async (t) => {
  const wrapper = await mountWith({ nearestPort: null, offshoreKm: null }, HIGH_SEAS);
  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /High seas/);
  assert.match(wrapper.text(), /Marine Regions/);
});

test('a ship in port shows no outer zone the harbour fell through to', async (t) => {
  const port = { name: 'Zeebrugge', locode: 'BEZEE', country: 'BE', lat: 51.33, lon: 3.2, km: 1, status: 'in-port', declared: true };
  const eez = { kind: 'eez', name: 'Belgian Exclusive Economic Zone', territory: 'Belgium', sovereign: 'Belgium', sovereigns: ['Belgium'], joint: false, mrgid: 3293 };
  const wrapper = await mountWith({ nearestPort: port, offshoreKm: 0 }, eez);
  t.after(() => wrapper.unmount());
  assert.doesNotMatch(wrapper.text(), /Exclusive economic zone/);
  const territorial = { ...eez, kind: 'territorial', name: 'Belgian 12 NM' };
  const atSea = await mountWith({ nearestPort: { ...port, status: 'near', km: 20 }, offshoreKm: 15 }, territorial);
  t.after(() => atSea.unmount());
  assert.match(atSea.text(), /Territorial sea · Belgium/);
});
