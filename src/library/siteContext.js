/**
 * What a New York tax lot sits in or near, for its parcel card: flood zone,
 * buildings on it, historic status, incentive geography and contamination
 * nearby (`display.parcel.context: "nys-reuse"`).
 *
 * Each check is one query of a public service with the lot's own outline
 * (or a circle around it), made only when the card asks, so a check answers
 * for the lot whatever layers are on. Where a Data Library entry already
 * names the service, the check uses that entry's URL and filter, so the two
 * stay in step.
 */
import { msg } from '../i18n/marker.js';
import { libraryEntry } from './catalog.js';
import { greatCircleMeters } from '../geoDistance.js';
import { PARCEL_CONTEXT_SETS } from './manifest.js';

/** The context sets a parcel mapping can ask for. */
export const SITE_CONTEXT_SETS = PARCEL_CONTEXT_SETS;

const NFHL_FLOOD_ZONES =
  'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28';
const NYS_DEC_SITES = 'https://data.ny.gov/resource/c6ci-rzpg.json';
/** A lot outline longer than this is sent as its bounding box instead. */
const MAX_QUERY_VERTICES = 300;
const MAX_ITEMS = 5;
/** How long one check waits for its service. */
const CHECK_TIMEOUT_MS = 15_000;
const SQ_FT_PER_SQ_M = 10.7639;

/** DEC remediation program codes, as the dataset writes them. */
const DEC_PROGRAMS = Object.freeze({
  BCP: msg('Brownfield Cleanup'),
  ERP: msg('Environmental Restoration'),
  HW: msg('State Superfund'),
  RCRA: msg('RCRA corrective action'),
  VCP: msg('Voluntary Cleanup'),
});
/** DEC site classes that say where a site stands. */
const DEC_CLASSES = Object.freeze({
  '01': msg('Class 1: imminent danger'),
  '02': msg('Class 2: significant threat'),
  '03': msg('Class 3: no significant threat'),
  '04': msg('Class 4: closed, monitored'),
  '05': msg('Class 5: no further action'),
  A: msg('Active'),
  C: msg('Completed'),
  N: msg('No further action'),
  P: msg('Potential'),
  PR: msg('Potential, under review'),
});

/** SHPO eligibility, as the inventory writes it. */
const ELIGIBILITY = Object.freeze({
  Listed: msg('Listed on the State or National Register'),
  Eligible: msg('Eligible for listing'),
  Undetermined: msg('Eligibility undetermined'),
});
const eligibility = (value) => ELIGIBILITY[text(value)] || text(value);

/** Twice a ring's signed area in degrees²: positive when anticlockwise. */
function ringArea(ring) {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++)
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return area;
}

/**
 * The lot as a query shape: its outer rings, a centre and a radius that
 * reaches its far corner.
 * @param {number[][][]} rings Polygon rings of `[lon, lat]`.
 * @returns {{ rings: number[][][], centre: {lat: number, lon: number}, radiusM: number }|null}
 */
export function lotShape(rings) {
  const clean = (Array.isArray(rings) ? rings : [])
    .map((ring) =>
      (Array.isArray(ring) ? ring : []).filter(
        (point) => Number.isFinite(point?.[0]) && Number.isFinite(point?.[1]),
      ),
    )
    .filter((ring) => ring.length >= 4);
  if (!clean.length) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of clean.flat()) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const centre = { lat: (south + north) / 2, lon: (west + east) / 2 };
  const vertices = clean.reduce((sum, ring) => sum + ring.length, 0);
  const round = ([lon, lat]) => [
    Math.round(lon * 1e6) / 1e6,
    Math.round(lat * 1e6) / 1e6,
  ];
  const shapeRings =
    vertices > MAX_QUERY_VERTICES
      ? [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ].map(round),
        ]
      : clean.map((ring) => ring.map(round));
  return {
    // ArcGIS reads an outer ring clockwise and a hole anticlockwise, the
    // reverse of GeoJSON; some services refuse the other way round.
    rings: shapeRings.map((ring, index) =>
      (index === 0) === ringArea(ring) > 0 ? [...ring].reverse() : ring,
    ),
    centre,
    bbox: [west, south, east, north].map(
      (value) => Math.round(value * 1e6) / 1e6,
    ),
    radiusM: greatCircleMeters(centre, { lat: north, lon: east }),
  };
}

/** Whether a point lies in the lot: inside its outer ring and no hole. */
export function inLot(shape, lon, lat) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  const inside = (ring) => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        yi > lat !== yj > lat &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
      )
        hit = !hit;
    }
    return hit;
  };
  const [outer, ...holes] = shape.rings;
  return inside(outer) && !holes.some(inside);
}

/**
 * An ArcGIS layer query for what intersects the lot, or lies within
 * `distanceM` of it: `{ url, body }`, posted as a form, since a detailed
 * lot outline runs past the ~2 KB query string ArcGIS Online accepts (a
 * form post needs no CORS preflight).
 */
export function arcgisLotQuery(
  url,
  shape,
  {
    where = '1=1',
    outFields = '*',
    distanceM = 0,
    points = false,
    envelope = false,
    centroids = false,
  } = {},
) {
  const params = {
    where,
    outFields,
    // A large layer can stall on a polygon test: its bounding box is
    // cheap, and the caller keeps what falls in the lot.
    geometry: envelope
      ? shape.bbox.join(',')
      : JSON.stringify({
          rings: shape.rings,
          spatialReference: { wkid: 4326 },
        }),
    geometryType: envelope ? 'esriGeometryEnvelope' : 'esriGeometryPolygon',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    returnGeometry: points ? 'true' : 'false',
    outSR: '4326',
    f: 'json',
  };
  if (centroids) params.returnCentroid = 'true';
  if (distanceM > 0) {
    params.distance = String(distanceM);
    params.units = 'esriSRUnit_Meter';
  }
  return { url: `${url}/query`, body: new URLSearchParams(params) };
}

/** The DEC remediation sites within `radiusM` of the lot's centre. */
export function decSitesQuery(shape, radiusM) {
  const query = new URL(NYS_DEC_SITES);
  const fields =
    'program_number,program_facility_name,program_type,siteclass,latitude,longitude';
  query.searchParams.set('$select', fields);
  // One row per operable unit: group them back into sites.
  query.searchParams.set('$group', fields);
  query.searchParams.set(
    '$where',
    `within_circle(georeference, ${shape.centre.lat.toFixed(6)}, ${shape.centre.lon.toFixed(6)}, ${Math.round(radiusM)})`,
  );
  query.searchParams.set('$limit', '50');
  return query.href;
}

const text = (value) =>
  value === null || value === undefined ? '' : String(value).trim();

function entryQuery(id) {
  const entry = libraryEntry(id);
  if (!entry) throw new Error(`library entry ${id} is missing`);
  return { url: entry.source.url, where: entry.source.query?.where || '1=1' };
}

/** Distance from the lot's centre to a feature, in whole metres, or null. */
function metresFrom(shape, lat, lon) {
  const distance = greatCircleMeters(shape.centre, {
    lat: Number(lat),
    lon: Number(lon),
  });
  return Number.isFinite(distance) ? Math.round(distance) : null;
}

/**
 * The checks for a context set, in card order. Each `query(shape)` names its
 * request and `read(body, shape)` turns the answer into items `{ text,
 * detail?, distanceM?, words? }` (`words`: a `msg()` the UI translates).
 */
function nysReuseChecks() {
  const brownfields = entryQuery('epa-brownfields');
  const superfund = entryQuery('epa-superfund-sites');
  const buildings = entryQuery('nys-historic-buildings');
  const districts = entryQuery('nys-historic-districts');
  const creditTracts = entryQuery('nys-historic-credit-tracts');
  const opportunity = entryQuery('hud-opportunity-zones-2');
  const qct = entryQuery('hud-qualified-census-tracts');
  const structures = entryQuery('fema-usa-structures');
  const features = (body) => {
    if (body?.error) throw new Error(body.error.message || 'query refused');
    return Array.isArray(body?.features) ? body.features : [];
  };
  // EPA places some sites at their grant recipient's office (a city hall):
  // several sites on one exact point are marked as placed approximately.
  const near = (body, shape, describe) => {
    const found = features(body);
    const at = (feature) => `${feature.geometry?.x},${feature.geometry?.y}`;
    const shared = new Map();
    for (const feature of found)
      shared.set(at(feature), (shared.get(at(feature)) || 0) + 1);
    return found
      .map((feature) => ({
        ...describe(feature.attributes || {}),
        approximate: shared.get(at(feature)) > 1,
        distanceM: metresFrom(shape, feature.geometry?.y, feature.geometry?.x),
      }))
      .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
  };
  return [
    {
      id: 'flood',
      label: msg('Flood zone'),
      none: msg('No FEMA flood zone mapped'),
      source: 'FEMA NFHL',
      query: (shape) =>
        arcgisLotQuery(NFHL_FLOOD_ZONES, shape, {
          outFields: 'FLD_ZONE,ZONE_SUBTY,SFHA_TF',
        }),
      read: (body) => {
        const zones = new Map();
        for (const { attributes: a = {} } of features(body)) {
          const zone = text(a.FLD_ZONE);
          if (!zone || zones.has(zone)) continue;
          zones.set(zone, {
            text: zone,
            words:
              a.SFHA_TF === 'T'
                ? msg('Special flood hazard area (1% annual chance)')
                : msg('Outside the special flood hazard area'),
            hazard: a.SFHA_TF === 'T',
          });
        }
        // The high-risk zone first.
        return [...zones.values()].sort((a, b) => b.hazard - a.hazard);
      },
    },
    {
      id: 'structures',
      label: msg('Buildings on the lot'),
      none: msg('No building footprints on the lot'),
      source: 'FEMA USA Structures',
      query: (shape) =>
        arcgisLotQuery(structures.url, shape, {
          outFields: 'OCC_CLS,PRIM_OCC,HEIGHT,SQFEET',
          envelope: true,
          centroids: true,
        }),
      read: (body, shape) => {
        // A footprint belongs to the lot its centre is in.
        const found = features(body)
          .filter(({ centroid }) => inLot(shape, centroid?.x, centroid?.y))
          .map(({ attributes: a = {} }) => a);
        if (!found.length) return [];
        const area = found.reduce(
          (sum, a) => sum + (Number(a.SQFEET) > 0 ? Number(a.SQFEET) : 0),
          0,
        );
        const heights = found
          .map((a) => Number(a.HEIGHT))
          .filter((height) => height > 0);
        const uses = [
          ...new Set(
            found.map((a) => text(a.PRIM_OCC || a.OCC_CLS)).filter(Boolean),
          ),
        ];
        return [
          {
            count: found.length,
            areaSqFt: Math.round(area),
            areaSqM: Math.round(area / SQ_FT_PER_SQ_M),
            heightM: heights.length ? Math.max(...heights) : null,
            detail: uses.join(', '),
          },
        ];
      },
    },
    {
      id: 'historicBuilding',
      label: msg('Historic building'),
      none: msg('None inventoried on the lot'),
      source: 'NYS SHPO',
      query: (shape) =>
        arcgisLotQuery(buildings.url, shape, {
          where: buildings.where,
          outFields: 'USNName,EligibilityDesc',
          distanceM: 10,
        }),
      read: (body) =>
        features(body).map(({ attributes: a = {} }) => ({
          text: text(a.USNName) || msg('Inventoried building'),
          words: eligibility(a.EligibilityDesc),
        })),
    },
    {
      id: 'historicDistrict',
      label: msg('Historic district'),
      none: msg('Not in a listed or eligible district'),
      source: 'NYS SHPO',
      query: (shape) =>
        arcgisLotQuery(districts.url, shape, {
          where: districts.where,
          outFields: 'USNName,EligibilityDesc',
        }),
      read: (body) =>
        features(body).map(({ attributes: a = {} }) => ({
          text: text(a.USNName),
          words: eligibility(a.EligibilityDesc),
        })),
    },
    {
      id: 'creditTract',
      label: msg('State historic tax credit'),
      none: msg('Tract does not qualify'),
      source: 'NYS SHPO',
      query: (shape) =>
        arcgisLotQuery(creditTracts.url, shape, {
          where: creditTracts.where,
          outFields: 'Tract_Name',
        }),
      read: (body) =>
        features(body).map(({ attributes: a = {} }) => ({
          words: msg('Qualifying tract (commercial)'),
          detail: text(a.Tract_Name),
        })),
    },
    {
      id: 'opportunityZone',
      label: msg('Opportunity Zone 2.0'),
      none: msg('Not in a designated zone'),
      source: 'HUD',
      query: (shape) =>
        arcgisLotQuery(opportunity.url, shape, {
          where: opportunity.where,
          outFields: 'GEOID',
        }),
      read: (body) =>
        features(body).map(({ attributes: a = {} }) => ({
          words: msg('Designated'),
          detail: text(a.GEOID),
        })),
    },
    {
      id: 'qct',
      label: msg('Qualified Census Tract (2026)'),
      none: msg('Not in a QCT'),
      source: 'HUD',
      query: (shape) =>
        arcgisLotQuery(qct.url, shape, {
          where: qct.where,
          outFields: 'NAME,GEOID',
        }),
      read: (body) =>
        features(body).map(({ attributes: a = {} }) => ({
          text: text(a.NAME),
          detail: text(a.GEOID),
        })),
    },
    {
      id: 'decSites',
      label: msg('DEC remediation sites within 250 m'),
      none: msg('None within 250 m'),
      source: 'NYS DEC',
      query: (shape) => decSitesQuery(shape, 250 + shape.radiusM),
      read: (body, shape) => {
        if (!Array.isArray(body)) throw new Error('unexpected answer');
        const sites = new Map();
        for (const row of body) {
          const number = text(row.program_number);
          if (!number || sites.has(number)) continue;
          const type = text(row.program_type);
          const siteClass = text(row.siteclass);
          sites.set(number, {
            text: text(row.program_facility_name) || number,
            words: DEC_PROGRAMS[type] || type,
            detail: DEC_CLASSES[siteClass] || siteClass,
            distanceM: metresFrom(shape, row.latitude, row.longitude),
          });
        }
        return [...sites.values()].sort(
          (a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity),
        );
      },
    },
    {
      id: 'brownfields',
      label: msg('EPA brownfields within 250 m'),
      none: msg('None within 250 m'),
      source: 'EPA ACRES',
      query: (shape) =>
        arcgisLotQuery(brownfields.url, shape, {
          where: brownfields.where,
          outFields: 'primary_name,location_address',
          distanceM: 250,
          points: true,
        }),
      read: (body, shape) =>
        near(body, shape, (a) => ({
          text: text(a.primary_name),
          detail: text(a.location_address),
        })),
    },
    {
      id: 'superfund',
      label: msg('EPA Superfund sites within 1 km'),
      none: msg('None within 1 km'),
      source: 'EPA',
      query: (shape) =>
        arcgisLotQuery(superfund.url, shape, {
          where: superfund.where,
          outFields: 'primary_name,location_address',
          distanceM: 1000,
          points: true,
        }),
      read: (body, shape) =>
        near(body, shape, (a) => ({
          text: text(a.primary_name),
          detail: text(a.location_address),
        })),
    },
  ];
}

/**
 * The checks a context set makes for a lot.
 * @param {string} set One of {@link SITE_CONTEXT_SETS}.
 * @returns {Array<{ id: string, label: string, none: string, source: string, query: Function, read: Function }>}
 */
export function siteContextChecks(set) {
  return set === 'nys-reuse' ? nysReuseChecks() : [];
}

/**
 * Run one check for a lot.
 * @returns {Promise<{ items: object[], more: number }>} Up to five items,
 *   and how many more there were.
 */
export async function runSiteCheck(
  check,
  shape,
  { fetchImpl = globalThis.fetch, signal } = {},
) {
  // A slow service reads as unavailable rather than checking forever.
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const request = check.query(shape);
  const { url, body } =
    typeof request === 'string' ? { url: request, body: null } : request;
  const response = await fetchImpl(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body ? { method: 'POST', body } : {}),
    headers: { Accept: 'application/json' },
  });
  if (!response.ok)
    throw new Error(`${check.source} answered ${response.status}`);
  const items = check.read(await response.json(), shape);
  return {
    items: items.slice(0, MAX_ITEMS),
    more: Math.max(0, items.length - MAX_ITEMS),
  };
}
