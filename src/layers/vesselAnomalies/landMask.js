// A coarse land raster for the vessel anomaly checks: whether a position is
// on land, and how far a position is from land or from sea. A portable, pure
// module: the caller hands it polygons (the bundled Natural Earth admin-0
// countries pack on the server, a square island in the tests).

import { EARTH_RADIUS_KM } from '../../geoDistance.js';

/** Raster cell size, degrees: about 5.5 km at the equator. */
export const LAND_CELL_DEG = 0.05;

const DEG = Math.PI / 180;

/** Decode one packed ring of integers in 10^-decimals degrees (see adminBoundaries). */
export function decodePackedRing(encoded, decimals) {
  const factor = 10 ** decimals;
  const ring = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    x += encoded[i];
    y += encoded[i + 1];
    ring.push([x / factor, y / factor]);
  }
  return ring;
}

/**
 * Rasterize polygons into a land bit grid, by scanline: for each row of
 * cells, the crossings of the row's centre latitude with each polygon's
 * edges (outer ring and holes, even-odd) are filled between in pairs. Cost
 * is the edges plus the filled cells, not a point-in-polygon test a cell.
 * @param {Array<Array<Array<[number, number]>>>} polygons Each polygon
 *   `[outer, ...holes]`, each ring `[[lon, lat], ...]`.
 * @param {{cellDeg?: number}} [options]
 * @returns {{cellDeg: number, cols: number, rows: number, bits: Uint8Array}}
 */
export function rasterizeLand(polygons, { cellDeg = LAND_CELL_DEG } = {}) {
  const cols = Math.round(360 / cellDeg);
  const rows = Math.round(180 / cellDeg);
  const bits = new Uint8Array(Math.ceil((cols * rows) / 8));
  const rowCrossings = new Map();
  for (const polygon of polygons || []) {
    rowCrossings.clear();
    for (const ring of polygon || []) {
      if (!Array.isArray(ring) || ring.length < 3) continue;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
        const [x1, y1] = ring[j];
        const [x2, y2] = ring[i];
        if (y1 === y2) continue;
        const low = Math.min(y1, y2);
        const high = Math.max(y1, y2);
        // Rows whose centre latitude lies in [low, high).
        const first = Math.max(0, Math.ceil((low + 90) / cellDeg - 0.5));
        const last = Math.min(
          rows - 1,
          Math.ceil((high + 90) / cellDeg - 0.5) - 1,
        );
        for (let row = first; row <= last; row += 1) {
          const lat = -90 + (row + 0.5) * cellDeg;
          const x = x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1);
          let list = rowCrossings.get(row);
          if (!list) rowCrossings.set(row, (list = []));
          list.push(x);
        }
      }
    }
    for (const [row, list] of rowCrossings) {
      list.sort((a, b) => a - b);
      for (let k = 0; k + 1 < list.length; k += 2) {
        // Cells whose centre longitude lies within [from, to).
        const from = Math.max(0, Math.ceil((list[k] + 180) / cellDeg - 0.5));
        const to = Math.min(
          cols - 1,
          Math.ceil((list[k + 1] + 180) / cellDeg - 0.5) - 1,
        );
        for (let col = from; col <= to; col += 1) {
          const index = row * cols + col;
          bits[index >> 3] |= 1 << (index & 7);
        }
      }
    }
  }
  return { cellDeg, cols, rows, bits };
}

/**
 * Land and sea lookups over a raster from {@link rasterizeLand}.
 * @param {{cellDeg: number, cols: number, rows: number, bits: Uint8Array}} raster
 */
export function createLandMask(raster) {
  const { cellDeg, cols, rows, bits } = raster;
  const cellAt = (row, col) => {
    if (row < 0 || row >= rows) return false;
    const wrapped = ((col % cols) + cols) % cols;
    const index = row * cols + wrapped;
    return (bits[index >> 3] & (1 << (index & 7))) !== 0;
  };
  const rowOf = (lat) =>
    Math.min(rows - 1, Math.max(0, Math.floor((lat + 90) / cellDeg)));
  const colOf = (lon) => Math.floor((lon + 180) / cellDeg);

  /** Whether the cell holding a position is land. */
  function isLand(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    return cellAt(rowOf(lat), colOf(lon));
  }

  /**
   * Distance in km (cell centre to cell centre, so within a cell's size) from
   * a position to the nearest cell that is land (`land: true`) or sea
   * (`land: false`), or Infinity when there is none within `maxKm`.
   */
  function distanceKm(lat, lon, { land = true, maxKm = 100 } = {}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Infinity;
    const row0 = rowOf(lat);
    const col0 = colOf(lon);
    if (cellAt(row0, col0) === land) return 0;
    const kmPerCellLat = cellDeg * DEG * EARTH_RADIUS_KM;
    const cosLat = Math.max(0.05, Math.cos(lat * DEG));
    const kmPerCellLon = kmPerCellLat * cosLat;
    const rowSpan = Math.ceil(maxKm / kmPerCellLat);
    const colSpan = Math.min(cols / 2, Math.ceil(maxKm / kmPerCellLon));
    let best = Infinity;
    // Rings of cells outward: the first ring with a hit bounds the search.
    const span = Math.max(rowSpan, colSpan);
    for (let r = 1; r <= span; r += 1) {
      if (r * Math.min(kmPerCellLat, kmPerCellLon) > Math.min(best, maxKm))
        break;
      for (let dr = -r; dr <= r; dr += 1) {
        if (Math.abs(dr) > rowSpan) continue;
        const edge = Math.abs(dr) === r;
        for (let dc = -r; dc <= r; dc += edge ? 1 : 2 * r) {
          if (Math.abs(dc) > colSpan) continue;
          if (cellAt(row0 + dr, col0 + dc) !== land) continue;
          const km = Math.hypot(dr * kmPerCellLat, dc * kmPerCellLon);
          if (km < best) best = km;
        }
      }
    }
    return best <= maxKm ? best : Infinity;
  }

  return { isLand, distanceKm, cellDeg };
}

/**
 * Land polygons from a Natural Earth pack as the repository bundles it
 * (`src/data/local_data/natural_earth/countries.json`: `meta.decimals`,
 * `features[].polygons` of packed rings).
 */
export function packPolygons(pack) {
  const decimals = pack?.meta?.decimals ?? 3;
  const polygons = [];
  for (const feature of pack?.features || []) {
    const featureDecimals = feature.d ?? decimals;
    for (const polygon of feature.polygons || [])
      polygons.push(
        polygon.map((ring) => decodePackedRing(ring, featureDecimals)),
      );
  }
  return polygons;
}
