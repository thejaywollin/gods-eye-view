// Where the receivers behind the feed were hearing vessels, and when: a grid
// of one-degree cells, each with the number of distinct reports heard in each
// of the last hours. A vessel that falls silent in a cell where others kept
// being heard did not simply sail out of range. A portable, pure module.

/** Grid cell size, degrees. */
export const COVERAGE_CELL_DEG = 1;
/** Hours of history each cell keeps. */
export const COVERAGE_HOURS = 72;

const HOUR_SEC = 3600;

const cellKey = (lat, lon, cellDeg) =>
  `${Math.floor(lat / cellDeg)}:${Math.floor(((((lon + 180) % 360) + 360) % 360) / cellDeg)}`;

/**
 * A coverage grid. `record(lat, lon, epochSec)` counts a report heard there;
 * `heardBetween(lat, lon, fromSec, toSec)` counts the reports heard in the
 * cell holding the position and its eight neighbours during whole hours
 * inside the span.
 * @param {{cellDeg?: number, hours?: number}} [options]
 */
export function createCoverageGrid({
  cellDeg = COVERAGE_CELL_DEG,
  hours = COVERAGE_HOURS,
} = {}) {
  /** @type {Map<string, {hours: Float64Array, counts: Uint32Array}>} */
  const cells = new Map();
  let newestHour = -Infinity;

  function record(lat, lon, epochSec) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (!Number.isFinite(epochSec)) return;
    const hour = Math.floor(epochSec / HOUR_SEC);
    if (hour <= newestHour - hours) return;
    if (hour > newestHour) newestHour = hour;
    const key = cellKey(lat, lon, cellDeg);
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        hours: new Float64Array(hours).fill(-1),
        counts: new Uint32Array(hours),
      };
      cells.set(key, cell);
    }
    const slot = ((hour % hours) + hours) % hours;
    if (cell.hours[slot] !== hour) {
      cell.hours[slot] = hour;
      cell.counts[slot] = 0;
    }
    cell.counts[slot] += 1;
  }

  function countIn(key, fromHour, toHour) {
    const cell = cells.get(key);
    if (!cell) return 0;
    let total = 0;
    for (let slot = 0; slot < hours; slot += 1) {
      const hour = cell.hours[slot];
      if (hour >= fromHour && hour <= toHour) total += cell.counts[slot];
    }
    return total;
  }

  function heardBetween(lat, lon, fromSec, toSec) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
    // Whole hours only, so the vessel's own last reports, in the hour it was
    // last heard, do not count as others being heard.
    const fromHour = Math.ceil(fromSec / HOUR_SEC);
    const toHour = Math.floor(toSec / HOUR_SEC) - 1;
    if (toHour < fromHour) return 0;
    let total = 0;
    for (const dLat of [-cellDeg, 0, cellDeg])
      for (const dLon of [-cellDeg, 0, cellDeg]) {
        const neighbourLat = lat + dLat;
        if (neighbourLat < -90 || neighbourLat >= 90) continue;
        total += countIn(
          cellKey(neighbourLat, lon + dLon, cellDeg),
          fromHour,
          toHour,
        );
      }
    return total;
  }

  /** Drop cells with nothing heard within the kept hours. */
  function prune() {
    for (const [key, cell] of cells) {
      if (!cell.hours.some((hour) => hour > newestHour - hours))
        cells.delete(key);
    }
  }

  return { record, heardBetween, prune, size: () => cells.size };
}
