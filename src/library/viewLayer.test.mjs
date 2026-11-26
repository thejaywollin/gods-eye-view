import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryViewLayer } from './layers.js';
import { libraryEntry } from './catalog.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';

const entry = libraryEntry('fema-usa-structures');

/**
 * A viewer whose renderer has a camera at `height` over (lon, lat), a query
 * port picking that point on the ellipsoid, and a draw port.
 */
function fakeViewer(t, { height, lon = -77.03, lat = 38.89 }) {
  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const camera = fakeCameraPort();
  let centre = null;
  const moveTo = (nextLon, nextLat) => {
    centre = fromDegrees(nextLon, nextLat, 0);
    camera.setPose({
      lon: nextLon,
      lat: nextLat,
      height,
      position: fromDegrees(nextLon, nextLat, height),
    });
    camera.setViewRectangle({
      west: nextLon - 1,
      south: nextLat - 1,
      east: nextLon + 1,
      north: nextLat + 1,
    });
  };
  moveTo(lon, lat);
  const { draw, unbind } = bindFakeDraw(viewer, {
    camera: camera.port,
    query: { pickEllipsoid: () => centre },
  });
  t.after(unbind);
  /** The view's fill sets in the scene. */
  const drawn = () =>
    [...draw.sets.values()].filter(
      (set) => !set.disposed && set.spec.id.endsWith(':fills'),
    );
  return { viewer, camera, draw, drawn, moveTo };
}

const polygon = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-77.03, 38.89],
        [-77.029, 38.89],
        [-77.029, 38.891],
        [-77.03, 38.89],
      ],
    ],
  },
  properties: { OCC_CLS: 'Government' },
};

test('above its altitude a view-bounded layer loads nothing and asks to zoom in', async (t) => {
  const calls = [];
  const layer = createLibraryViewLayer(entry, {
    source: { loadDataset: async (...args) => calls.push(args) },
  });
  const { viewer, camera } = fakeViewer(t, { height: 900_000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  assert.equal(calls.length, 0);
  assert.equal(camera.listenerCount('moveEnd'), 1);
  assert.deepEqual(layer.getStats(), {
    count: 0,
    lastUpdate: null,
    status: 'zoom-in',
    statusMessage: 'zoom in to load this layer',
  });
  await layer.disable(viewer);
  assert.equal(camera.listenerCount('moveEnd'), 0);
});

test('below it, the layer loads the box around the view centre and reads PARTIAL when capped', async (t) => {
  const calls = [];
  const layer = createLibraryViewLayer(entry, {
    source: {
      loadDataset: async (target, options) => {
        calls.push(options.bbox);
        return { features: [polygon, polygon], truncated: true };
      },
    },
  });
  const { viewer, drawn } = fakeViewer(t, { height: 2000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  assert.equal(calls.length, 1);
  const [west, south, east, north] = calls[0];
  // A window around the centre sized by height (±1 km here), not the
  // ±1° visible rectangle.
  assert.ok(north - south < 0.05 && north - south > 0.005, String(calls[0]));
  assert.ok(west < -77.03 && east > -77.03 && south < 38.89 && north > 38.89);
  assert.equal(drawn().length, 1);
  const [fill] = drawn()[0].items.values();
  // On the ground and the 3D tiles, with no outline.
  assert.equal(fill.height, 'clampGround');
  assert.equal(fill.clampTo, 'both');
  assert.equal(fill.outline, undefined);
  assert.equal(drawn()[0].show, true);
  const stats = layer.getStats();
  assert.equal(stats.count, 2);
  assert.equal(stats.partial, true);
  // The same view does not refetch.
  await layer.enable(viewer);
  assert.equal(calls.length, 1);
  assert.deepEqual(layer.getExtent(), {
    west: -77.04,
    south: 38.885,
    east: -77.02,
    north: 38.9,
    maxAltitudeM: 4000,
  });
  await layer.destroy(viewer);
  assert.equal(drawn().length, 0);
});

test('an oblique view also loads the foreground between the camera and the screen centre', async (t) => {
  // As a share link over Niagara Falls opens: 5 km up, pitched down, the
  // screen centre ~5 km north of the camera and the city in the foreground.
  const calls = [];
  const layer = createLibraryViewLayer(
    libraryEntry('epa-toxic-release-facilities'),
    {
      source: {
        loadDataset: async (target, options) => {
          calls.push(options.bbox);
          return { features: [], truncated: false };
        },
      },
    },
  );
  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const camera = fakeCameraPort();
  const [lon, lat] = [-79.045, 43.093];
  camera.setPose({
    lon,
    lat,
    height: 5000,
    position: fromDegrees(lon, lat, 5000),
  });
  camera.setViewRectangle({
    west: -79.21,
    south: 43.12,
    east: -78.88,
    north: 43.315,
  });
  const centre = fromDegrees(lon, 43.157, 0);
  const { unbind } = bindFakeDraw(viewer, {
    camera: camera.port,
    query: { pickEllipsoid: () => centre },
  });
  t.after(unbind);
  await layer.init(viewer);
  await layer.enable(viewer);
  assert.equal(calls.length, 1);
  const [west, south, east, north] = calls[0];
  // Reaches back to the bottom of the screen, not only ±2.5 km of the centre.
  assert.ok(Math.abs(south - 43.12) < 1e-6, String(calls[0]));
  assert.ok(north > 43.157 && north < 43.19, String(calls[0]));
  assert.ok(west < lon && east > lon, String(calls[0]));
  await layer.destroy(viewer);
});

test('a steep low view still reaches back at most two windows from the centre', async (t) => {
  const calls = [];
  const layer = createLibraryViewLayer(entry, {
    source: {
      loadDataset: async (target, options) => {
        calls.push(options.bbox);
        return { features: [], truncated: false };
      },
    },
  });
  const viewer = { canvas: { clientWidth: 800, clientHeight: 600 } };
  const camera = fakeCameraPort();
  camera.setPose({
    lon: -77.03,
    lat: 38.5,
    height: 2000,
    position: fromDegrees(-77.03, 38.5, 2000),
  });
  const centre = fromDegrees(-77.03, 38.89, 0);
  const { unbind } = bindFakeDraw(viewer, {
    camera: camera.port,
    query: { pickEllipsoid: () => centre },
  });
  t.after(unbind);
  await layer.init(viewer);
  await layer.enable(viewer);
  const [, south, , north] = calls[0];
  const half = north - 38.89;
  assert.ok(Math.abs(38.89 - south - 3 * half) < 1e-9, String(calls[0]));
  await layer.destroy(viewer);
});

test('returning to the drawn view cancels the request for the view in between', async (t) => {
  let release;
  const signals = [];
  let call = 0;
  const layer = createLibraryViewLayer(entry, {
    source: {
      loadDataset: async (target, { signal }) => {
        signals.push(signal);
        call += 1;
        if (call === 2)
          await new Promise((resolve) => {
            release = resolve;
          });
        return { features: [polygon], truncated: false };
      },
    },
  });
  const { viewer, drawn, moveTo } = fakeViewer(t, { height: 2000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  const [first] = drawn();
  moveTo(-77.2, 38.95);
  const between = layer.enable(viewer);
  await new Promise((resolve) => setImmediate(resolve));
  moveTo(-77.03, 38.89);
  await layer.enable(viewer);
  assert.equal(signals[1].aborted, true);
  release();
  await between;
  assert.deepEqual(drawn(), [first]);
  assert.equal(layer.getStats().loading, false);
  await layer.destroy(viewer);
});

test('returning to the drawn view clears an error from the view in between', async (t) => {
  let call = 0;
  const layer = createLibraryViewLayer(entry, {
    source: {
      loadDataset: async () => {
        call += 1;
        if (call === 2) throw new Error('HTTP 503');
        return { features: [polygon], truncated: false };
      },
    },
    debounceMs: 0,
  });
  const env = fakeViewer(t, { height: 2000 });
  const { viewer } = env;
  const moveTo = async (lon, lat) => {
    env.moveTo(lon, lat);
    // The camera settles: the layer's moveEnd listener schedules a load.
    env.camera.emit('moveEnd');
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  await layer.init(viewer);
  await layer.enable(viewer);
  await moveTo(-77.2, 38.95);
  assert.ok(layer.getStats().error);
  await moveTo(-77.03, 38.89);
  assert.equal(layer.getStats().error, null);
  assert.equal(layer.getStats().count, 1);
  await layer.destroy(viewer);
});

test('the row legend labels each colour and counts what is in view', async (t) => {
  const { colorByLegend } = await import('./layers.js');
  const bridges = libraryEntry('ntad-national-bridges');
  assert.deepEqual(colorByLegend(bridges.display), [
    { label: 'Good', color: '#0ca30c' },
    { label: 'Fair', color: '#fab219' },
    { label: 'Poor', color: '#d03b3b' },
  ]);
  assert.deepEqual(
    colorByLegend(bridges.display, new Map([['P', 2]])).map(
      ({ count }) => count,
    ),
    [0, 0, 2],
  );
  // A tile layer's static scale.
  assert.equal(
    colorByLegend(libraryEntry('gbif-occurrence-density').display).length,
    6,
  );
  assert.deepEqual(
    colorByLegend(libraryEntry('nasa-black-marble').display),
    [],
  );
  // A loaded view layer counts by value.
  const layer = createLibraryViewLayer(bridges, {
    source: {
      loadDataset: async () => ({
        features: [
          { ...polygon, properties: { __gevColorKey: 'G' } },
          { ...polygon, properties: { __gevColorKey: 'G' } },
          { ...polygon, properties: { __gevColorKey: 'P' } },
        ],
        truncated: false,
      }),
    },
  });
  const { viewer, drawn } = fakeViewer(t, { height: 3000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  // Each polygon fills in its value's colour.
  const fills = [...drawn()[0].items.values()].map((item) =>
    item.fill.map((channel) => Math.round(channel * 255)),
  );
  assert.deepEqual(fills[0], [12, 163, 12, 115]);
  assert.deepEqual(fills[2], [208, 59, 59, 115]);
  assert.deepEqual(
    layer.getRowControls().legend.map(({ label, count }) => [label, count]),
    [
      ['Good', 2],
      ['Fair', 0],
      ['Poor', 1],
    ],
  );
  await layer.destroy(viewer);
});

test('values sharing a label are one legend group, and uncoloured values count as Other', async () => {
  const { colorByLegend } = await import('./layers.js');
  const legend = colorByLegend(
    libraryEntry('wri-global-power-plants').display,
    new Map([
      ['Coal', 3],
      ['Gas', 2],
      ['Wind', 4],
      ['Biomass', 1],
    ]),
  );
  assert.deepEqual(
    legend.map(({ label, count }) => [label, count]),
    [
      ['Fossil (coal, gas, oil)', 5],
      ['Nuclear', 0],
      ['Hydro', 0],
      ['Wind and solar', 4],
      ['Other', 1],
    ],
  );
  assert.equal(legend.at(-1).color, '#a0aec0');
});

test('features draw as the GeoJSON loader drew them: rhumb edges and their own simplestyle', async (t) => {
  // A long east-west edge: a rhumb line holds its latitude, a geodesic bows
  // toward the pole, so the edge is drawn as points along its rhumb line.
  const wide = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [-80, 38.89],
          [-74, 38.89],
          [-74, 38.9],
          [-80, 38.89],
        ],
      ],
    },
    properties: { fill: '#ff0000', 'fill-opacity': 0.5 },
  };
  const road = {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [-80, 38.89],
        [-74, 38.89],
      ],
    },
    properties: { stroke: '#00ff00', 'stroke-width': 5 },
  };
  // An entry with no colorBy (a colorBy fill is drawn over simplestyle).
  const plainEntry = {
    ...entry,
    display: { ...entry.display, colorBy: undefined },
  };
  const layer = createLibraryViewLayer(plainEntry, {
    source: { loadDataset: async () => ({ features: [wide, road, polygon] }) },
  });
  const { viewer, drawn, draw } = fakeViewer(t, { height: 2000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  const [own, plain] = drawn()[0].items.values();
  const ring = own.geometry.rings[0];
  assert.ok(ring.length > 40, `densified (${ring.length} points)`);
  for (const { lat } of ring.slice(0, ring.length / 2))
    assert.ok(Math.abs(lat - 38.89) < 1e-9, 'the long edge holds its latitude');
  assert.deepEqual(own.fill, [1, 0, 0, 0.5]);
  // Without simplestyle, the entry's colour at 0.35.
  assert.equal(plain.fill[3], 0.35);
  const [line] = [...draw.sets.values()]
    .find((set) => !set.disposed && set.spec.id.endsWith(':lines'))
    .items.values();
  assert.equal(line.widthPx, 5);
  assert.deepEqual(line.style.color.slice(0, 3), [0, 1, 0]);
  assert.ok(line.positions.length > 40);
  await layer.destroy(viewer);
});

test('an entry with display.edges draws each polygon ring as a clickable property line over a faint fill', async (t) => {
  const parcels = libraryEntry('nys-tax-parcels');
  const layer = createLibraryViewLayer(parcels, {
    source: {
      loadDataset: async () => ({
        // Two condominium units on one lot share its outline.
        features: [
          { ...polygon, id: 'lot-1' },
          { ...polygon, id: 'lot-1-unit-2' },
        ],
        truncated: false,
      }),
    },
  });
  const { viewer, draw } = fakeViewer(t, { height: 1000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  const live = (suffix) =>
    [...draw.sets.values()].find(
      (set) => !set.disposed && set.spec.id.endsWith(suffix),
    );
  const [fill] = live(':fills').items.values();
  const [edge, ...more] = live(':lines').items.values();
  assert.equal(more.length, 0);
  assert.equal(live(':fills').items.size, 1);
  assert.equal(fill.fill[3], 0.06);
  assert.equal(edge.id, 'lot-1:edge:0');
  assert.equal(edge.mode, 'draped');
  assert.equal(edge.clampTo, 'both');
  assert.equal(edge.widthPx, 1.5);
  // The ring closes, and a click on the line names the same feature as
  // a click on the fill.
  assert.ok(edge.positions.length >= 4);
  assert.deepEqual(edge.positions.at(0), edge.positions.at(-1));
  assert.deepEqual(edge.meta, fill.meta);
  await layer.destroy(viewer);
});

test('without display.edges a view-bounded polygon draws no lines', async (t) => {
  const layer = createLibraryViewLayer(entry, {
    source: {
      loadDataset: async () => ({ features: [polygon], truncated: false }),
    },
  });
  const { viewer, draw } = fakeViewer(t, { height: 2000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  const lines = [...draw.sets.values()].find(
    (set) => !set.disposed && set.spec.id.endsWith(':lines'),
  );
  assert.equal(lines.items.size, 0);
  await layer.destroy(viewer);
});

test('a click on a lot opens its Context card under its address and outlines it until the card closes', async (t) => {
  const parcels = libraryEntry('nys-tax-parcels');
  // The page's window carries the card's events; node has none.
  const events = new EventTarget();
  const saved = ['addEventListener', 'removeEventListener', 'dispatchEvent'];
  const before = saved.map((name) => globalThis[name]);
  for (const name of saved) globalThis[name] = events[name].bind(events);
  t.after(() =>
    saved.forEach((name, index) => {
      if (before[index] === undefined) delete globalThis[name];
      else globalThis[name] = before[index];
    }),
  );
  let click = null;
  const calls = [];
  const services = {
    registerEntityContext: (carrier, metadata) =>
      calls.push(['register', metadata, carrier]),
    selectEntityContext: (carrier) => calls.push(['select', carrier]),
    removeEntityContextsForLayer: (layerId) => calls.push(['remove', layerId]),
    clearSelectedEntityContextForLayer: (layerId) =>
      calls.push(['clear', layerId]),
  };
  const layer = createLibraryViewLayer(parcels, {
    services,
    inputFor: () => ({
      onClick: (handler) => {
        click = handler;
        return () => (click = null);
      },
    }),
    source: {
      loadDataset: async () => ({
        features: [
          {
            ...polygon,
            id: 'lot-1',
            properties: {
              PARCEL_ADDR: '30 Court St',
              SWIS: '140200',
              PRINT_KEY: '111.53-3-3.1',
            },
          },
        ],
        truncated: false,
      }),
    },
  });
  const { viewer, draw } = fakeViewer(t, { height: 1000 });
  await layer.init(viewer);
  await layer.enable(viewer);
  const lines = [...draw.sets.values()].find(
    (set) => !set.disposed && set.spec.id.endsWith(':lines'),
  );
  // Another layer's shape is not this layer's click.
  click({ drawHit: { set: 'lib-other:view:1:lines', id: 'lot-1:edge:0' } });
  assert.equal(calls.length, 0);
  // A click on the lot's edge names the lot.
  click({ drawHit: { set: lines.spec.id, id: 'lot-1:edge:0' } });
  const register = calls.find(([kind]) => kind === 'register');
  assert.equal(register[1].id, 'lib-nys-tax-parcels:lot-1');
  assert.equal(register[1].label, '30 Court St');
  assert.equal(register[1].properties.PRINT_KEY, '111.53-3-3.1');
  assert.ok(Math.abs(register[1].latitude - 38.8905) < 0.001);
  assert.equal(register[2].show, true);
  assert.equal(calls.at(-1)[0], 'select');
  const outlined = () =>
    [...draw.sets.values()].find(
      (set) => !set.disposed && set.spec.id === 'lib-nys-tax-parcels:selected',
    );
  assert.equal(outlined().items.size, 1);
  // Closing the card lets the outline go.
  globalThis.dispatchEvent(new CustomEvent('gev:entity-card-cleared'));
  assert.equal(outlined(), undefined);
  assert.ok(calls.some(([kind]) => kind === 'clear'));
  await layer.disable(viewer);
  assert.equal(click, null);
  assert.equal(register[2].show, false);
  await layer.destroy(viewer);
});
