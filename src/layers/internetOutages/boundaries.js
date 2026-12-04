/**
 * Country and region outlines for the Internet Outages layer, from the
 * bundled Natural Earth packs (public domain; see
 * src/data/local_data/natural_earth/README.md). A country is found by its
 * ISO 3166-1 alpha-2 code; an IODA region by its country's code and its name
 * (or one of its alternative names), which matches nearly every region IODA
 * reports. Each pack is read on first need and kept; a failed read is retried
 * on the next call.
 */
import { loadBundledJson } from '../../data/bundledJson.js';
import { decodeRing, normalizeAdminName } from '../../data/adminBoundaries.js';

const PACK_URLS = {
  country: new URL(
    '../../data/local_data/natural_earth/countries.json',
    import.meta.url,
  ),
  region: new URL(
    '../../data/local_data/natural_earth/states_provinces.json',
    import.meta.url,
  ),
};

function decodeFeature(feature, decimals) {
  return (feature.polygons || []).map((polygon) =>
    polygon.map((ring) => decodeRing(ring, feature.d ?? decimals)),
  );
}

const ringBoxArea = (ring) => {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return (
    (east - west) *
    (north - south) *
    Math.cos(((south + north) / 360) * Math.PI)
  );
};

/** A point inside the largest part's box, for the card: its vertex mean. */
export function polygonsAnchor(polygons) {
  let best = null;
  let bestArea = -1;
  for (const [outer] of polygons) {
    if (!outer?.length) continue;
    const area = ringBoxArea(outer);
    if (area > bestArea) {
      bestArea = area;
      best = outer;
    }
  }
  if (!best) return null;
  let lon = 0;
  let lat = 0;
  for (const [x, y] of best) {
    lon += x;
    lat += y;
  }
  return { lon: lon / best.length, lat: lat / best.length };
}

/** Index a countries pack by ISO alpha-2 code (map units are combined). */
export function indexCountries(pack) {
  if (!Array.isArray(pack?.features)) throw new Error('not a country pack');
  const decimals = pack.meta?.decimals;
  const byCode = new Map();
  for (const feature of pack.features) {
    const code = String(feature.iso2 || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) continue;
    const list = byCode.get(code) ?? [];
    list.push(feature);
    byCode.set(code, list);
  }
  return {
    find(code) {
      const features = byCode.get(String(code || '').toUpperCase());
      if (!features) return null;
      const polygons = features.flatMap((f) => decodeFeature(f, decimals));
      return polygons.length
        ? { polygons, anchor: polygonsAnchor(polygons) }
        : null;
    },
  };
}

/** Index a states/provinces pack by country code and folded name. */
export function indexRegions(pack) {
  if (!Array.isArray(pack?.features)) throw new Error('not a region pack');
  const decimals = pack.meta?.decimals;
  const byKey = new Map();
  for (const feature of pack.features) {
    const code = String(feature.iso2 || '').toUpperCase();
    for (const name of [feature.name, ...(feature.alt || [])]) {
      const key = `${code}|${normalizeAdminName(name)}`;
      if (!byKey.has(key)) byKey.set(key, feature);
    }
  }
  return {
    find(countryCode, name) {
      const feature = byKey.get(
        `${String(countryCode || '').toUpperCase()}|${normalizeAdminName(name)}`,
      );
      if (!feature) return null;
      const polygons = decodeFeature(feature, decimals);
      if (!polygons.length) return null;
      const [lon, lat] = Array.isArray(feature.label) ? feature.label : [];
      return {
        polygons,
        anchor:
          Number.isFinite(lon) && Number.isFinite(lat)
            ? { lon, lat }
            : polygonsAnchor(polygons),
      };
    },
  };
}

/**
 * A boundary finder over both packs. `locate(outage)` answers
 * `{polygons, anchor}` or null, reading the pack its level needs on first use.
 */
export function createOutageBoundaries({ loadPack = loadBundledJson } = {}) {
  const indexes = { country: null, region: null };
  const build = { country: indexCountries, region: indexRegions };
  async function index(type) {
    indexes[type] ||= loadPack(PACK_URLS[type])
      .then(build[type])
      .catch((error) => {
        indexes[type] = null;
        throw error;
      });
    return indexes[type];
  }
  return {
    async locate(outage) {
      if (outage.type === 'country')
        return (await index('country')).find(outage.code);
      if (outage.type === 'region')
        return (await index('region')).find(outage.countryCode, outage.name);
      return null;
    },
  };
}
