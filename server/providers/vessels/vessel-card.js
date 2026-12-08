import { readFileSync } from 'node:fs';
import {
  decodeEta,
  decodeRateOfTurn,
  hazardCategory,
} from '../../../src/data/aisFields.js';
import { createPortIndex, portStatus } from '../../../src/data/portIndex.js';
import {
  classifyActivity,
  mergeSamples,
  speedSeries,
  stillSpell,
} from '../../../src/data/vesselActivity.js';
import {
  MARITIME_ZONE_LAYERS,
  pickMaritimeZone,
  pickShipEntity,
  readSeaConditions,
  readShipEntity,
  vesselLinks,
  withLabels,
  entityLabel,
} from '../../../src/data/vesselContext.js';
import { flagStateOfMmsi } from '../../../src/layers/vesselAnomalies/mid.js';
import { clientKey, makeRateLimiter } from '../common/rate-limit.js';
import { readResponseJsonCapped } from '../common/http.js';
import { providerUserAgent } from '../common/userAgent.js';
import { aisVesselDetail, readAisHistory, readAisTrack } from './ais-store.js';
import { sharedLandMask } from './anomalies.js';

// The vessel card's enrichment, served under /api/vessels/ (see ais-live.js):
//
// - detail:   what the AIS store knows of one ship, decoded, with what can be
//             worked out from it locally: flag from the MMSI, destination
//             matched to a port, nearest port and whether the ship is in it,
//             distance offshore, recent activity and a speed series. No
//             upstream request.
// - context:  the maritime zone at a position (Marine Regions, CC BY 4.0,
//             queried; its terms ask that the data not be redistributed, so
//             nothing is bundled) and the sea there (Open-Meteo Marine and
//             Forecast, CC BY 4.0).
// - identity: the ship's Wikidata item (CC0), by IMO or MMSI.
//
// Each is fetched by the card only when a vessel is selected, cached here,
// and spaced so the upstreams see a handful of requests a minute at most.

const DAY_MS = 86_400_000;
const MAX_BODY_BYTES = 512 * 1024;
const TIMEOUT_MS = 12_000;

let _ports;
/** The bundled World Port Index, indexed on first use; null when missing. */
export function sharedPortIndex() {
  if (_ports !== undefined) return _ports;
  try {
    _ports = createPortIndex(
      JSON.parse(
        readFileSync(
          new URL(
            '../../../src/data/local_data/world_port_index/ports.json',
            import.meta.url,
          ),
          'utf8',
        ),
      ),
    );
  } catch (error) {
    _ports = null;
    console.warn(
      '[vessel-card] World Port Index unavailable',
      error?.message || '',
    );
  }
  return _ports;
}

const portOut = (port, km) =>
  port
    ? {
        name: port.name,
        locode: port.locode || null,
        country: port.country || null,
        lat: port.lat,
        lon: port.lon,
        size: port.size || null,
        ...(Number.isFinite(km) ? { km: Math.round(km * 10) / 10 } : {}),
      }
    : null;

/**
 * The card's detail for one ship, from the store alone. Pure apart from the
 * store, the port index and the land mask it is handed.
 * @param {string} mmsi
 * @param {{nowMs?: number, ports?: ?object, landMask?: ?object, detail?: ?object, history?: Array, track?: Array}} [options]
 */
export function buildVesselDetail(
  mmsi,
  {
    nowMs = Date.now(),
    ports = sharedPortIndex(),
    landMask = sharedLandMask(),
    detail = aisVesselDetail(mmsi),
    history = readAisHistory(mmsi),
    track = readAisTrack(mmsi),
  } = {},
) {
  if (!detail) return null;
  const here = { lat: detail.lat, lon: detail.lon };
  const nowT = Number.isFinite(detail.last_position_epoch)
    ? detail.last_position_epoch
    : Math.floor(nowMs / 1000);
  const samples = mergeSamples(history, track, [
    { ...here, t: nowT, sog: detail.speed },
  ]);
  const activity = classifyActivity({
    samples,
    navStatus: detail.navStatus ?? null,
    speed: detail.speed,
    course: detail.course,
    heading: detail.heading,
  });
  const still = stillSpell(samples);
  const nearest = ports?.nearest(here.lat, here.lon, { maxKm: 400 })[0] || null;
  const where = nearest
    ? portStatus({
        km: nearest.km,
        navStatus: detail.navStatus ?? null,
        speedKn: detail.speed,
        stillSec: still?.sec ?? null,
      })
    : null;
  const destinationText = String(detail.destination || '').trim();
  const match = destinationText
    ? ports?.matchDestination(destinationText, { near: here })
    : null;
  const offshoreKm = landMask
    ? landMask.distanceKm(here.lat, here.lon, { land: true, maxKm: 400 })
    : null;
  const etaMs = decodeEta(detail.eta, nowMs);
  const typeCode = Number(detail.type);
  const shipType = Number.isInteger(typeCode) ? typeCode : null;
  return {
    mmsi: detail.mmsi,
    name: detail.name,
    imo: detail.imo || null,
    callSign: detail.callSign || null,
    shipType,
    hazard: hazardCategory(shipType),
    aisClass: detail.aisClass || null,
    navStatus: detail.navStatus ?? null,
    draughtM: detail.draughtM ?? null,
    etaMs,
    rateOfTurn: decodeRateOfTurn(detail.rateOfTurn),
    positionAccuracy:
      detail.positionAccuracy === null || detail.positionAccuracy === undefined
        ? null
        : detail.positionAccuracy
          ? 'high'
          : 'low',
    length: detail.length ?? null,
    beam: detail.beam ?? null,
    flag: flagStateOfMmsi(detail.mmsi),
    destination: destinationText
      ? {
          text: destinationText,
          port: match ? portOut(match.port, null) : null,
          by: match?.by || null,
          km:
            match && Number.isFinite(here.lat)
              ? Math.round(distanceKmBetween(here, match.port) * 10) / 10
              : null,
        }
      : null,
    nearestPort: nearest
      ? {
          ...portOut(nearest.port, nearest.km),
          status: where.status,
          declared: where.declared,
        }
      : null,
    // The land mask is 0.05° cells: within one cell reads as at the coast.
    offshoreKm: Number.isFinite(offshoreKm) ? Math.round(offshoreKm) : null,
    activity,
    speedSeries: speedSeries(samples),
    heardSince: samples.length ? samples[0].t : null,
    links: vesselLinks({ mmsi: detail.mmsi, imo: detail.imo }),
  };
}

function distanceKmBetween(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------------------------------------------------------------------------
// Upstream fetching: one bounded JSON read, a TTL cache that also remembers
// misses, in-flight sharing, and a minimum spacing per upstream.
// ---------------------------------------------------------------------------

async function fetchJson(url, { headers = {}, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...headers },
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
    return await readResponseJsonCapped(
      response,
      MAX_BODY_BYTES,
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A cache of `key → value` for `ttlMs`, at most `max` entries (oldest out
 * first), sharing a lookup already under way. A failed lookup is not kept.
 */
export function createLookupCache({
  ttlMs,
  max = 2000,
  now = () => Date.now(),
}) {
  const entries = new Map();
  const pending = new Map();
  return async function lookup(key, load) {
    const hit = entries.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    if (pending.has(key)) return pending.get(key);
    const promise = (async () => {
      try {
        const value = await load();
        entries.delete(key);
        entries.set(key, { at: now(), value });
        while (entries.size > max) entries.delete(entries.keys().next().value);
        return value;
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, promise);
    return promise;
  };
}

/**
 * Space calls to one upstream at least `gapMs` apart, one at a time: a
 * queue, so a burst of selections becomes a trickle rather than a spike.
 */
export function createSpacer(
  gapMs,
  {
    now = () => Date.now(),
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  let chain = Promise.resolve();
  let last = -Infinity;
  return function spaced(task) {
    const run = chain.then(async () => {
      const due = last + gapMs - now();
      if (due > 0) await wait(due);
      last = now();
      return task();
    });
    chain = run.catch(() => {});
    return run;
  };
}

const ZONE_TTL_MS = 30 * DAY_MS;
const SEA_TTL_MS = 30 * 60_000;
const IDENTITY_TTL_MS = DAY_MS;
/** A position snapped to a `deg` grid, as "lat,lon": a cache key and the point asked for. */
const cellOf = (lat, lon, deg) =>
  `${(Math.round(lat / deg) * deg).toFixed(3)},${(Math.round(lon / deg) * deg).toFixed(3)}`;
/**
 * Zones are cached per 0.02° cell (about 2 km; boundaries do not move): a
 * coarser cell's centre can fall on land beside a ship near the coast.
 */
const ZONE_CELL_DEG = 0.02;

const zoneCache = createLookupCache({ ttlMs: ZONE_TTL_MS, max: 5000 });
const seaCache = createLookupCache({ ttlMs: SEA_TTL_MS, max: 2000 });
const identityCache = createLookupCache({ ttlMs: IDENTITY_TTL_MS, max: 2000 });
const marineRegionsSpacer = createSpacer(250);
const openMeteoSpacer = createSpacer(200);
const wikidataSpacer = createSpacer(500);

const MARINE_REGIONS_WFS = 'https://geo.vliz.be/geoserver/MarineRegions/wfs';

/** The maritime zone at a position, or null when Marine Regions did not answer. */
export async function maritimeZoneAt(lat, lon, { fetchImpl = fetch } = {}) {
  const cell = cellOf(lat, lon, ZONE_CELL_DEG);
  return zoneCache(cell, async () => {
    const [cellLat, cellLon] = cell.split(',').map(Number);
    const answers = [];
    // Innermost first; stop at the first layer that holds the point.
    for (const { layer } of MARITIME_ZONE_LAYERS) {
      const params = new URLSearchParams({
        service: 'WFS',
        version: '1.0.0',
        request: 'GetFeature',
        typeName: `MarineRegions:${layer}`,
        outputFormat: 'application/json',
        // Only the EEZ layer has the second and third sovereign (joint
        // regimes); a field a layer lacks turns the whole answer into an error.
        propertyName:
          layer === 'eez'
            ? 'mrgid,geoname,pol_type,sovereign1,sovereign2,sovereign3,territory1'
            : 'mrgid,geoname,pol_type,sovereign1,territory1',
        // WFS 1.0.0 in EPSG:4326 takes x (longitude) first.
        CQL_FILTER: `INTERSECTS(the_geom,POINT(${cellLon} ${cellLat}))`,
      });
      let answer = null;
      try {
        answer = await marineRegionsSpacer(() =>
          fetchJson(`${MARINE_REGIONS_WFS}?${params}`, {
            headers: { 'User-Agent': providerUserAgent('vessel-card') },
            fetchImpl,
          }),
        );
      } catch {
        answer = null;
      }
      // A layer that did not answer leaves the point unplaced: an outer
      // layer's hit could be wrong (an EEZ for a port in the territorial sea).
      if (!Array.isArray(answer?.features))
        throw new Error('Marine Regions did not answer');
      answers.push(answer);
      if (answer.features.length) break;
    }
    const zone = pickMaritimeZone(answers);
    // An incomplete answer is not cached for a month.
    if (!zone) throw new Error('Marine Regions did not answer');
    return zone;
  }).catch(() => null);
}

/** The sea at a position, or null. */
export async function seaConditionsAt(lat, lon, { fetchImpl = fetch } = {}) {
  const cell = cellOf(lat, lon, 0.1);
  return seaCache(cell, async () => {
    const [cellLat, cellLon] = cell.split(',').map(Number);
    const at = {
      latitude: cellLat.toFixed(3),
      longitude: cellLon.toFixed(3),
      timezone: 'UTC',
    };
    const marineParams = new URLSearchParams({
      ...at,
      current:
        'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,sea_surface_temperature,ocean_current_velocity,ocean_current_direction',
    });
    const windParams = new URLSearchParams({
      ...at,
      current: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
      wind_speed_unit: 'kn',
    });
    const [marine, forecast] = await Promise.all([
      openMeteoSpacer(() =>
        fetchJson(
          `https://marine-api.open-meteo.com/v1/marine?${marineParams}`,
          { fetchImpl },
        ),
      ).catch(() => null),
      openMeteoSpacer(() =>
        fetchJson(`https://api.open-meteo.com/v1/forecast?${windParams}`, {
          fetchImpl,
        }),
      ).catch(() => null),
    ]);
    if (!marine && !forecast) throw new Error('Open-Meteo did not answer');
    return readSeaConditions(marine, forecast);
  }).catch(() => null);
}

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';

async function wikidata(params, fetchImpl) {
  const query = new URLSearchParams({ format: 'json', ...params });
  return wikidataSpacer(() =>
    fetchJson(`${WIKIDATA_API}?${query}`, {
      headers: { 'User-Agent': providerUserAgent('vessel-card') },
      fetchImpl,
    }),
  );
}

/**
 * A ship's Wikidata item by IMO (P458) or MMSI (P587): CirrusSearch's
 * haswbstatement finds the candidates, wbgetentities reads them, a second
 * wbgetentities names the items they link to. `{ship: null}` when there is
 * none; null when Wikidata did not answer.
 */
export async function shipIdentity(
  { mmsi = '', imo = '', name = '', lang = 'en' },
  { fetchImpl = fetch } = {},
) {
  const key = `${imo}|${mmsi}|${lang}`;
  return identityCache(key, async () => {
    const searches = [];
    if (/^\d{7}$/.test(imo)) searches.push(`haswbstatement:P458=${imo}`);
    if (/^\d{9}$/.test(mmsi)) searches.push(`haswbstatement:P587=${mmsi}`);
    const ids = new Set();
    for (const srsearch of searches) {
      const found = await wikidata(
        { action: 'query', list: 'search', srsearch, srlimit: '5' },
        fetchImpl,
      );
      for (const hit of found?.query?.search || [])
        if (/^Q\d+$/.test(hit?.title)) ids.add(hit.title);
    }
    if (!ids.size) return { ship: null };
    const languages = [...new Set([lang, 'en'])].join('|');
    const read = await wikidata(
      {
        action: 'wbgetentities',
        ids: [...ids].slice(0, 10).join('|'),
        props: 'labels|claims|sitelinks',
        languages,
        sitefilter: [...new Set([`${lang}wiki`, 'enwiki'])].join('|'),
      },
      fetchImpl,
    );
    const picked = pickShipEntity(Object.values(read?.entities || {}), {
      mmsi,
      imo,
      name,
    });
    if (!picked) return { ship: null };
    const ship = readShipEntity(picked.entity, { lang });
    let labels = {};
    if (ship.labelIds.length) {
      const named = await wikidata(
        {
          action: 'wbgetentities',
          ids: ship.labelIds.slice(0, 20).join('|'),
          props: 'labels',
          languages,
        },
        fetchImpl,
      );
      for (const [id, entity] of Object.entries(named?.entities || {}))
        labels[id] = entityLabel(entity, lang) || null;
    }
    return { ship: { ...withLabels(ship, labels), matchedBy: picked.by } };
  }).catch(() => null);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Per client: a card opens three requests; a busy user clicks a ship every few seconds. */
const allowRemote = makeRateLimiter({
  windowMs: 60_000,
  max: 40,
  globalMax: 400,
});

function send(res, status, body, cacheSeconds = 0) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    cacheSeconds > 0 ? `private, max-age=${cacheSeconds}` : 'no-store',
  );
  res.end(JSON.stringify(body));
}

const LANG = /^[a-z]{2,3}(-[a-z0-9]+)?$/i;

/**
 * Answer /api/vessels/detail, /context and /identity. Returns false for any
 * other path, so the caller serves it.
 * @param {string} pathname The path under /api/vessels.
 * @param {URLSearchParams} params
 */
export async function handleVesselCardRoute(pathname, params, req, res) {
  if (pathname === '/detail') {
    const mmsi = String(params.get('mmsi') || '').trim();
    if (!/^\d{5,10}$/.test(mmsi)) {
      send(res, 400, { error: 'mmsi query param required' });
      return true;
    }
    const detail = buildVesselDetail(mmsi);
    send(
      res,
      detail ? 200 : 404,
      detail || { error: 'vessel not in the live feed' },
    );
    return true;
  }
  if (pathname === '/context' || pathname === '/identity') {
    if (!allowRemote(clientKey(req))) {
      send(res, 429, { error: 'Too many requests' });
      return true;
    }
  }
  if (pathname === '/context') {
    const lat = Number(params.get('lat'));
    const lon = Number(params.get('lon'));
    if (
      !(Math.abs(lat) <= 90) ||
      !(Math.abs(lon) <= 180) ||
      params.get('lat') === null ||
      params.get('lon') === null
    ) {
      send(res, 400, { error: 'lat and lon query params required' });
      return true;
    }
    const [zone, sea] = await Promise.all([
      maritimeZoneAt(lat, lon),
      seaConditionsAt(lat, lon),
    ]);
    send(
      res,
      200,
      {
        zone,
        sea,
        sources: {
          zone: 'Marine Regions (VLIZ), CC BY 4.0',
          sea: 'Open-Meteo Marine and Forecast, CC BY 4.0',
        },
      },
      300,
    );
    return true;
  }
  if (pathname === '/identity') {
    const mmsi = String(params.get('mmsi') || '').trim();
    const imo = String(params.get('imo') || '').trim();
    const lang = String(params.get('lang') || 'en').trim();
    if (!/^\d{9}$/.test(mmsi) && !/^\d{7}$/.test(imo)) {
      send(res, 400, { error: 'mmsi or imo query param required' });
      return true;
    }
    const identity = await shipIdentity({
      mmsi: /^\d{9}$/.test(mmsi) ? mmsi : '',
      imo: /^\d{7}$/.test(imo) ? imo : '',
      name: String(params.get('name') || '').slice(0, 40),
      lang: LANG.test(lang) ? lang.toLowerCase().split('-')[0] : 'en',
    });
    if (!identity) send(res, 502, { error: 'Wikidata did not answer' });
    else send(res, 200, { ...identity, source: 'Wikidata, CC0' }, 3600);
    return true;
  }
  return false;
}
