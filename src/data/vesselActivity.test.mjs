import test from 'node:test';
import assert from 'node:assert/strict';
import {
  angleBetween,
  classifyActivity,
  mergeSamples,
  speedSeries,
  stillSpell,
} from './vesselActivity.js';

const T0 = 1_780_000_000;
const KM_PER_DEG_LAT = 111.2;

/** Samples every `stepSec`, from a function of the sample index. */
function series(count, stepSec, at) {
  return Array.from({ length: count }, (_, i) => ({ t: T0 + i * stepSec, ...at(i) }));
}

test('merge keeps one sample a second, a speed beating none, in time order', () => {
  const merged = mergeSamples(
    [{ t: 20, lat: 1, lon: 1, sog: null }, { t: 10, lat: 0, lon: 0, sog: 5 }],
    [{ t: 20, lat: 1, lon: 1, sog: 6 }, { t: 30, lat: NaN, lon: 1, sog: 1 }],
  );
  assert.deepEqual(merged.map((s) => [s.t, s.sog]), [
    [10, 5],
    [20, 6],
  ]);
});

test('at anchor: still within the swing circle, for as long as it has been heard', () => {
  // Swinging about 200 m round its anchor for three hours.
  const samples = series(37, 300, (i) => ({
    lat: 51.98 + (Math.sin(i) * 0.2) / KM_PER_DEG_LAT,
    lon: 3.9,
    sog: 0.1,
  }));
  const activity = classifyActivity({ samples, navStatus: 1, speed: 0.1 });
  assert.equal(activity.kind, 'anchored');
  assert.equal(activity.sec, 36 * 300);
  assert.equal(activity.atLeast, true);
  assert.equal(activity.declared, true);
});

test('stationary since it arrived, without a status that says so', () => {
  const arriving = series(6, 300, (i) => ({ lat: 50 + i * 0.01, lon: 0, sog: 10 }));
  const last = arriving[arriving.length - 1];
  const waiting = series(12, 300, () => ({ lat: last.lat, lon: 0, sog: 0 })).map((s) => ({
    ...s,
    t: s.t + 6 * 300,
  }));
  const samples = [...arriving, ...waiting];
  const spell = stillSpell(samples);
  assert.equal(spell.atLeast, false);
  // From the arrival sample (moving at 10 kn, so not part of it) onward.
  assert.equal(spell.sec, 11 * 300);
  const activity = classifyActivity({ samples, navStatus: 0, speed: 0 });
  assert.equal(activity.kind, 'stationary');
  assert.equal(activity.declared, false);
});

test('moored is named at once, however short the history', () => {
  const samples = series(2, 300, () => ({ lat: 1, lon: 1, sog: 0 }));
  assert.equal(classifyActivity({ samples, navStatus: 5, speed: 0 }).kind, 'moored');
});

test('drifting: slow, with its course well off its heading', () => {
  const samples = series(4, 300, (i) => ({ lat: 10 + i * 0.001, lon: 10, sog: 1.2 }));
  assert.equal(
    classifyActivity({ samples, navStatus: 0, speed: 1.2, course: 0, heading: 90 }).kind,
    'drifting',
  );
  // The same speed on its heading is just slow steaming.
  assert.notEqual(
    classifyActivity({ samples, navStatus: 0, speed: 1.2, course: 0, heading: 5 }).kind,
    'drifting',
  );
  // Not under command and making way: drifting, by its own status.
  const nuc = classifyActivity({ samples, navStatus: 2, speed: 1.2, course: 0, heading: 0 });
  assert.deepEqual([nuc.kind, nuc.declared], ['drifting', true]);
});

test('fishing-like: slow and turning back and forth over an hour and more', () => {
  // A zig-zag at about 3 kn: legs of ~0.5 km, turning ~150° at each end.
  const samples = series(25, 300, (i) => ({
    lat: 60 + (i % 2) * 0.0045,
    lon: 2 + i * 0.0004,
    sog: 3,
  }));
  const activity = classifyActivity({ samples, navStatus: 0, speed: 3, course: 10, heading: 12 });
  assert.equal(activity.kind, 'fishing-pattern');
  assert.equal(activity.declared, false);
  // Its own status says fishing: that is named instead.
  assert.equal(classifyActivity({ samples, navStatus: 7, speed: 3 }).kind, 'fishing');
});

test('loitering: an hour and more going round within a small area', () => {
  // A 1.5 km circle at about 2 kn, every five minutes for 90 minutes.
  const samples = series(19, 300, (i) => {
    const a = (i / 18) * 2 * Math.PI * 1.5;
    return {
      lat: 30 + (Math.sin(a) * 1.5) / KM_PER_DEG_LAT,
      lon: -40 + (Math.cos(a) * 1.5) / (KM_PER_DEG_LAT * Math.cos((30 * Math.PI) / 180)),
      sog: 2,
    };
  });
  const activity = classifyActivity({ samples, navStatus: 0, speed: 2, course: 0, heading: 0 });
  assert.equal(activity.kind, 'loitering');
});

test('under way on a straight course reads as under way', () => {
  const samples = series(13, 300, (i) => ({ lat: 40, lon: -30 + i * 0.03, sog: 12 }));
  const activity = classifyActivity({ samples, navStatus: 0, speed: 12, course: 90, heading: 90 });
  assert.equal(activity.kind, 'under-way');
  assert.ok(Math.abs(activity.meanKn - 12) < 0.01);
});

test('no history and no speed: nothing to say', () => {
  assert.equal(classifyActivity({ samples: [] }), null);
  assert.equal(
    classifyActivity({ samples: [{ t: T0, lat: 1, lon: 1, sog: null }], speed: null }),
    null,
  );
});

test('speed series: the window, newest kept, thinned to the cap', () => {
  const samples = series(100, 300, (i) => ({ lat: 0, lon: 0, sog: i % 2 ? null : i / 10 }));
  const points = speedSeries(samples, { windowSec: 4 * 3600, max: 10 });
  assert.equal(points.length, 10);
  assert.ok(points.every(([t]) => t >= samples.at(-1).t - 4 * 3600));
  assert.equal(points.at(-1)[0], samples.at(-2).t);
  assert.deepEqual(speedSeries([], {}), []);
});

test('angle between bearings wraps at north', () => {
  assert.equal(angleBetween(350, 10), 20);
  assert.equal(angleBetween(0, 180), 180);
  assert.equal(angleBetween(90, 90), 0);
});
