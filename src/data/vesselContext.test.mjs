import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beaufortForce,
  claimValues,
  douglasSeaState,
  pickMaritimeZone,
  pickShipEntity,
  readSeaConditions,
  readShipEntity,
  vesselLinks,
  withLabels,
} from './vesselContext.js';
import { flagStateOfMmsi, isAllocatedMid } from '../layers/vesselAnomalies/mid.js';

const feature = (properties) => ({ features: [{ type: 'Feature', geometry: null, properties }] });
const EMPTY = { features: [] };

test('maritime zone: the innermost layer that holds the point', () => {
  const zone = pickMaritimeZone([
    EMPTY,
    feature({ geoname: 'Dutch 12 NM', pol_type: '12NM', territory1: 'Netherlands', sovereign1: 'Netherlands', mrgid: 49011 }),
  ]);
  assert.deepEqual(
    { kind: zone.kind, name: zone.name, sovereign: zone.sovereign, joint: zone.joint },
    { kind: 'territorial', name: 'Dutch 12 NM', sovereign: 'Netherlands', joint: false },
  );
});

test('maritime zone: a joint regime lists every party', () => {
  const zone = pickMaritimeZone([
    EMPTY,
    EMPTY,
    EMPTY,
    feature({ geoname: 'Joint regime', pol_type: 'Joint regime', sovereign1: 'Japan', sovereign2: 'South Korea' }),
  ]);
  assert.equal(zone.kind, 'eez');
  assert.equal(zone.joint, true);
  assert.deepEqual(zone.sovereigns, ['Japan', 'South Korea']);
});

test('maritime zone: high seas only when every layer answered empty', () => {
  assert.equal(pickMaritimeZone([EMPTY, EMPTY, EMPTY, EMPTY]).kind, 'high-seas');
  // One failed query: nothing can be said.
  assert.equal(pickMaritimeZone([EMPTY, null, EMPTY, EMPTY]), null);
  // A match outranks a failed query further in.
  assert.equal(pickMaritimeZone([null, EMPTY, EMPTY, feature({ geoname: 'EEZ' })]).kind, 'eez');
});

test('sea state and Beaufort scales', () => {
  assert.equal(douglasSeaState(0).name, 'Calm (glassy)');
  assert.equal(douglasSeaState(0.05).name, 'Calm (rippled)');
  assert.equal(douglasSeaState(1).name, 'Slight');
  assert.equal(douglasSeaState(1.25).degree, 3);
  assert.equal(douglasSeaState(3).name, 'Rough');
  assert.equal(douglasSeaState(20).name, 'Phenomenal');
  assert.equal(douglasSeaState(null), null);
  assert.equal(beaufortForce(0), 0);
  assert.equal(beaufortForce(14), 4);
  assert.equal(beaufortForce(70), 12);
  assert.equal(beaufortForce(NaN), null);
});

test('sea conditions read from Open-Meteo marine and forecast answers', () => {
  const sea = readSeaConditions(
    {
      current: {
        time: '2026-12-04T16:30',
        wave_height: 1.6,
        wave_direction: 300,
        wave_period: 7.2,
        swell_wave_height: 0.9,
        sea_surface_temperature: 8.1,
        ocean_current_velocity: 1.852,
        ocean_current_direction: 230,
      },
    },
    { current: { wind_speed_10m: 18.4, wind_direction_10m: 250, wind_gusts_10m: 26 } },
  );
  assert.equal(sea.waveM, 1.6);
  assert.equal(sea.seaState.name, 'Moderate');
  assert.equal(sea.currentKt, 1);
  assert.equal(sea.windKt, 18.4);
  assert.equal(sea.beaufort, 5);
  // A harbour cell: the marine model has nothing, the wind still counts.
  const harbour = readSeaConditions(
    { current: { wave_height: null, sea_surface_temperature: null } },
    { current: { wind_speed_10m: 6 } },
  );
  assert.equal(harbour.waveM, null);
  assert.equal(harbour.windKt, 6);
  assert.equal(readSeaConditions({ current: { wave_height: null } }, null), null);
});

/** A wbgetentities-style item. */
function item(id, claims, { labels = { en: { value: id } }, sitelinks = {} } = {}) {
  const snak = (value) =>
    typeof value === 'object' && value.time
      ? { mainsnak: { datavalue: { value } }, rank: 'normal' }
      : { mainsnak: { datavalue: { value: /^Q\d+$/.test(value) ? { id: value } : value } }, rank: 'normal' };
  return {
    id,
    labels,
    sitelinks,
    claims: Object.fromEntries(
      Object.entries(claims).map(([property, values]) => [
        property,
        values.map((value) => (value?.mainsnak ? value : snak(value))),
      ]),
    ),
  };
}

test('ship entity: an IMO match wins; an MMSI match naming another IMO is another ship', () => {
  const current = item('Q1', { P458: ['9811000'], P587: ['353136000'] }, { labels: { en: { value: 'Ever Given' } } });
  const former = item('Q2', { P458: ['9000001'], P587: ['353136000'] });
  assert.deepEqual(
    (({ entity, by }) => [entity.id, by])(pickShipEntity([former, current], { mmsi: '353136000', imo: '9811000' })),
    ['Q1', 'imo'],
  );
  // Without an IMO match, the former holder of the MMSI is not taken.
  assert.equal(pickShipEntity([former], { mmsi: '353136000', imo: '9811000' }), null);
  // A warship broadcasts no IMO: its MMSI is enough.
  const frigate = item('Q3', { P587: ['244123456'], P879: ['F802'] });
  assert.equal(pickShipEntity([frigate], { mmsi: '244123456' }).by, 'mmsi');
  // An item that carries neither number is not the ship.
  assert.equal(pickShipEntity([item('Q4', {})], { mmsi: '244123456' }), null);
});

test('ship entity: of several MMSI holders, the one named as the ship broadcasts', () => {
  const a = item('Q5', { P587: ['211000000'] }, { labels: { en: { value: 'Other Ship' } } });
  const b = item('Q6', { P587: ['211000000'] }, { labels: { en: { value: 'Gorch Fock' } } });
  assert.equal(pickShipEntity([a, b], { mmsi: '211000000', name: 'GORCH FOCK' }).entity.id, 'Q6');
});

test('claims: current values first, deprecated ones dropped', () => {
  const entity = {
    claims: {
      P137: [
        { mainsnak: { datavalue: { value: { id: 'Q10' } } }, rank: 'normal', qualifiers: { P582: [{}] } },
        { mainsnak: { datavalue: { value: { id: 'Q11' } } }, rank: 'normal' },
        { mainsnak: { datavalue: { value: { id: 'Q12' } } }, rank: 'deprecated' },
      ],
    },
  };
  assert.deepEqual(claimValues(entity, 'P137'), ['Q11', 'Q10']);
});

test('ship entity read: pennant, class, builder, year, image, article; then labels', () => {
  const entity = item(
    'Q7',
    {
      P879: ['F802'],
      P289: ['Q100'],
      P31: ['Q101'],
      P176: ['Q102'],
      P137: ['Q103'],
      P571: [{ time: '+2002-00-00T00:00:00Z' }],
      P18: ['HNLMS De Zeven Provincien.jpg'],
    },
    {
      labels: { en: { value: 'HNLMS De Zeven Provinciën' } },
      sitelinks: { enwiki: { title: 'HNLMS De Zeven Provinciën' } },
    },
  );
  const read = readShipEntity(entity, { lang: 'de' });
  assert.equal(read.pennant, 'F802');
  assert.equal(read.year, 2002);
  assert.deepEqual(read.labelIds, ['Q100', 'Q101', 'Q102', 'Q103']);
  assert.match(read.image.src, /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\//);
  // No German article: the English one.
  assert.equal(read.wikipedia, 'https://en.wikipedia.org/wiki/HNLMS_De_Zeven_Provinci%C3%ABn');
  const named = withLabels(read, { Q100: 'De Zeven Provinciën-class frigate', Q101: 'frigate', Q102: 'Damen Schelde', Q103: 'Royal Netherlands Navy' });
  assert.equal(named.vesselClass, 'De Zeven Provinciën-class frigate');
  assert.deepEqual(named.operators, ['Royal Netherlands Navy']);
  assert.equal('labelIds' in named, false);
});

test('links out: by IMO where there is one, Equasis only by IMO', () => {
  const withImo = vesselLinks({ mmsi: '353136000', imo: '9811000' });
  assert.deepEqual(
    withImo.map((link) => link.kind),
    ['marinetraffic', 'vesselfinder', 'equasis'],
  );
  assert.match(withImo[0].href, /imo:9811000$/);
  const mmsiOnly = vesselLinks({ mmsi: '244123456' });
  assert.deepEqual(mmsiOnly.map((link) => link.kind), ['marinetraffic', 'vesselfinder']);
  assert.match(mmsiOnly[0].href, /mmsi:244123456$/);
  assert.deepEqual(vesselLinks({ mmsi: 'x', imo: '12' }), []);
});

test('flag state from the MMSI: every allocated MID has one', () => {
  assert.deepEqual(flagStateOfMmsi('244060365'), { mid: '244', iso2: 'NL', area: null });
  assert.deepEqual(flagStateOfMmsi('303000001'), { mid: '303', iso2: 'US', area: 'Alaska' });
  assert.equal(flagStateOfMmsi('538001234').iso2, 'MH');
  assert.equal(flagStateOfMmsi('636012345').iso2, 'LR');
  assert.equal(flagStateOfMmsi('351234567').iso2, 'PA');
  // An auxiliary craft's 98MIDxxxx and a SAR aircraft's 111MIDxxx.
  assert.equal(flagStateOfMmsi('982440001').iso2, 'NL');
  assert.equal(flagStateOfMmsi('111232001').iso2, 'GB');
  // Distress beacons carry no MID; an unallocated MID names no flag.
  assert.equal(flagStateOfMmsi('970123456'), null);
  assert.equal(flagStateOfMmsi('200123456'), null);
  for (let mid = 200; mid < 800; mid += 1) {
    if (!isAllocatedMid(mid) || mid === 306) continue;
    assert.match(String(flagStateOfMmsi(`${mid}000001`)?.iso2), /^[A-Z]{2}$/, `MID ${mid}`);
  }
});
