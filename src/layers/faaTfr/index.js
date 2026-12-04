import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findQuery } from '../../render/rendererOf.js';
import { heightsOf } from '../../queries/heights.js';
import { cssColor } from '../../render/color.js';
import { inputFor as defaultInputFor } from '../../input/dispatcher.js';
import { msg, t, tn } from '../../i18n/index.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';
import {
  FAA_TFR_OVERLAY_SOURCE_ID,
  buildFaaTfrCard,
  faaTfrAccent,
  faaTfrAnchorDegrees,
} from './cards.js';
import {
  FAA_TFR_CATEGORIES,
  tfrAltitudeLabel,
  tfrAltitudeMetres,
  tfrAltitudeOnGround,
  tfrRegulation,
  tfrStatus,
} from './records.js';
export {
  FAA_TFR_CATEGORIES,
  normalizeTfrList,
  parseTfrAltitude,
  parseTfrDetail,
  parseXml,
  tfrAltitudeLabel,
  tfrAltitudeMetres,
  tfrArcPoints,
  tfrBoundaryRing,
  tfrCategoryId,
  tfrCircleRing,
  tfrExcerpt,
} from './records.js';
export { createFaaTfrSource } from './source.js';
export * from './cards.js';

export const FAA_TFR_LAYER_ID = 'faa-tfr';
/**
 * The draw sets start with this; each layer instance has its own
 * (`faa-tfr:1:volumes`, …), so several can share a renderer.
 */
const SET_PREFIX = 'faa-tfr';
const PICK_PREFIX = 'faa-tfr:';
let instances = 0;

/** Fill alpha of a TFR in force, and of one announced but not yet started. */
const ACTIVE_ALPHA = 0.28;
const UPCOMING_ALPHA = 0.1;
/** Most points whose ground height is read at once. */
const MAX_GROUND_SAMPLES = 400;

const withAlpha = ([r, g, b], alpha) => [r, g, b, alpha];

/** One selected card at a time, as the airspace layer publishes its card. */
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});

/**
 * FNV-1a over an area's ring: a short, deterministic fingerprint so a
 * boundary change with unchanged attributes still alters the signature.
 */
function geometryHash(ring) {
  const text = JSON.stringify(ring);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const areaKey = (row, area) => `${row.stableId}:${area.id}`;

/** Mean of a ring's points (its closing point left out), degrees. */
function ringCentre(ring) {
  const count = ring.length - 1;
  let lon = 0;
  let lat = 0;
  for (let i = 0; i < count; i++) {
    lon += ring[i][0];
    lat += ring[i][1];
  }
  return { lon: lon / count, lat: lat / count };
}

/**
 * Own one FAA TFR display: each TFR area is a volume from its floor to its
 * ceiling, coloured by the TFR's category (dimmer before it starts), over
 * its boundary draped on the ground as the airspace layer draws its zones.
 * Floors and ceilings above ground stand on the terrain height read under
 * the area once (`query.sampleHeight` against terrain), else on the
 * ellipsoid. Clicking an area opens the TFR's card; clicking the card opens
 * the FAA's page for it.
 */
export function createFaaTfrLayer({
  source,
  overlayHost = null,
  inputFor = defaultInputFor,
  picking = null,
  openContextCard = null,
  openExternal = null,
  now = () => Date.now(),
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('FAA TFR requires a snapshot source');
  let _viewer = null;
  let _request = null;
  let _signature = null;
  let _volumes = null;
  let _lines = null;
  let _setIds = new Set();
  let _rows = [];
  let _unmapped = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _enabled = false;
  let _clickSubscription = null;
  let _selectedId = null;
  let _selectedCardId = null;
  let _groundEpoch = 0;
  /** `notam:area` → ground height under the area, metres (null: unknown). */
  const _ground = new Map();
  const _rowById = new Map();

  const canSelect = () => overlayHost && inputFor && picking;

  function publishSelectedCard() {
    if (!canSelect()) return;
    const row = _selectedId ? _rowById.get(_selectedId) : null;
    if (!row) {
      _selectedId = null;
      _selectedCardId = null;
      overlayHost.setEntries(FAA_TFR_OVERLAY_SOURCE_ID, [], CARD_HOST_OPTIONS);
      return;
    }
    const card = {
      ...buildFaaTfrCard(row, now()),
      interactive: Boolean(openExternal),
      position: fromDegrees(row.anchor.lon, row.anchor.lat),
    };
    if (openExternal) {
      card.accessibilityLabel = t('Open the FAA page for NOTAM {id}', {
        id: row.notamId,
      });
      card.activate = () => {
        openExternal(row.url);
        return true;
      };
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      FAA_TFR_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
  }

  /** The TFR a click's draw hit belongs to: an item of this layer's own sets. */
  function pickedTfrId(hit) {
    if (!hit || hit.surface || !_setIds.has(hit.set)) return null;
    if (typeof hit.id !== 'string' || !hit.id.startsWith(PICK_PREFIX))
      return null;
    const rest = hit.id.slice(PICK_PREFIX.length);
    const id = rest.slice(0, rest.lastIndexOf(':'));
    return _rowById.has(id) ? id : null;
  }

  function installClickHandler() {
    if (!canSelect() || _clickSubscription || !_viewer) return;
    // Not registered in the pick-ownership registry, as the airspace layer
    // is not: claiming these large volumes would make sibling layers' cards
    // inert anywhere over a TFR.
    _clickSubscription = inputFor(_viewer).onClick((event) => {
      const cardHit = picking.clickCard(event);
      if (cardHit) {
        // A click on our own card opens the FAA page; any other card is
        // another layer's to handle.
        if (
          cardHit.sourceId === FAA_TFR_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId &&
          openExternal
        ) {
          const row = _rowById.get(_selectedId);
          if (row) openExternal(row.url);
        }
        return;
      }
      const picked = event.topHit;
      const tfrId = picked ? pickedTfrId(event.drawHit) : null;
      if (tfrId) {
        // A camera drag that ends near its start is not a selection.
        if (!isTrackingSelectionGesture(event.gesture)) return;
        _selectedId = tfrId;
        publishSelectedCard();
        openContextCard?.({ layerId: layer.id, id: tfrId });
        return;
      }
      if (picked) {
        const pickId = picking.resolvePickId(picked);
        if (pickId && picking.isOwnedByOtherLayer(layer.id, pickId)) return;
      }
      if (_selectedId) {
        _selectedId = null;
        publishSelectedCard();
      }
    });
  }

  function removeClickHandler() {
    _clickSubscription?.();
    _clickSubscription = null;
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    if (overlayHost) {
      overlayHost.clearSource(FAA_TFR_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(FAA_TFR_OVERLAY_SOURCE_ID, false);
    }
  }

  /** Draw every area of `_rows` from what is known of the ground now. */
  function redraw() {
    if (!_volumes) return;
    const at = now();
    const volumes = [];
    const lines = [];
    for (const row of _rows) {
      const color = cssColor(faaTfrAccent(row.category));
      for (const area of row.areas) {
        const id = `${PICK_PREFIX}${row.stableId}:${area.id}`;
        const ground = _ground.get(areaKey(row, area)) ?? 0;
        const floor = tfrAltitudeMetres(area.lower, ground);
        let ceiling = tfrAltitudeMetres(area.upper, ground);
        if (floor === null || ceiling === null) continue;
        // A volume needs some height to be seen and picked.
        if (ceiling <= floor + 1) ceiling = floor + 30;
        const upcoming = tfrStatus(area, at) === 'upcoming';
        volumes.push({
          id,
          geometry: {
            kind: 'polygon',
            rings: [
              area.ring.map(([lon, lat]) => ({ lon, lat, height: floor })),
            ],
          },
          height: 'absolute',
          extrudeHeight: ceiling,
          fill: withAlpha(color, upcoming ? UPCOMING_ALPHA : ACTIVE_ALPHA),
          outline: withAlpha(color, upcoming ? 0.5 : 0.9),
        });
        lines.push({
          id,
          positions: area.ring.map(([lon, lat]) => fromDegrees(lon, lat)),
          widthPx: 2,
          mode: 'draped',
          style: {
            kind: 'solid',
            color: withAlpha(color, upcoming ? 0.45 : 0.9),
          },
        });
      }
    }
    _volumes.set(volumes);
    _lines.set(lines);
  }

  /**
   * Read the terrain height under each area whose floor or ceiling is
   * measured from the ground and has not been read, then draw again.
   */
  function readGround() {
    let query = null;
    try {
      query = _viewer ? findQuery(_viewer) : null;
    } catch {
      query = null;
    }
    // No renderer query port (a test double, a stub): nothing to ask.
    if (!query) return;
    const keys = [];
    const points = [];
    for (const row of _rows)
      for (const area of row.areas) {
        const key = areaKey(row, area);
        if (_ground.has(key) || keys.length >= MAX_GROUND_SAMPLES) continue;
        if (
          !tfrAltitudeOnGround(area.lower) &&
          !tfrAltitudeOnGround(area.upper)
        )
          continue;
        keys.push(key);
        points.push(ringCentre(area.ring));
      }
    if (!keys.length) return;
    // Asked once: a miss stays unknown (the ellipsoid) until the TFR changes.
    for (const key of keys) _ground.set(key, null);
    const epoch = _groundEpoch;
    Promise.resolve()
      .then(() =>
        heightsOf(_viewer).batch(points, {
          against: 'terrain',
          ellipsoidMisses: true,
        }),
      )
      .then((samples) => {
        if (epoch !== _groundEpoch || !_volumes) return;
        let changed = false;
        samples?.forEach((height, i) => {
          if (Number.isFinite(height)) {
            _ground.set(keys[i], height);
            changed = true;
          }
        });
        if (changed) redraw();
      })
      .catch(() => {});
  }

  function signatureOf(rows, at) {
    return JSON.stringify(
      rows
        .map((row) => [
          row.stableId,
          row.category,
          row.effective,
          row.expires,
          row.areas.map((area) => [
            area.id,
            area.lower,
            area.upper,
            tfrStatus(area, at),
            geometryHash(area.ring),
          ]),
        ])
        .sort((a, b) => a[0].localeCompare(b[0])),
    );
  }

  const layer = {
    id: FAA_TFR_LAYER_ID,
    name: 'FAA TFRs',
    icon: '⛔',
    source: 'FAA TFR',
    updateInterval: 600_000,

    init(viewer) {
      if (_viewer) throw new Error('FAA TFR layer is already initialized');
      const draw = drawOf(viewer);
      const prefix = `${SET_PREFIX}:${++instances}`;
      _volumes = draw.shapes({ id: `${prefix}:volumes`, show: false });
      _lines = draw.lines({
        id: `${prefix}:lines`,
        clampTo: 'both',
        show: false,
      });
      _setIds = new Set([_volumes.id, _lines.id]);
      _viewer = viewer;
      console.log('[Data:FaaTfr] Initialized');
    },

    enable() {
      _enabled = true;
      if (_volumes) _volumes.show = _lines.show = true;
      overlayHost?.setVisible(FAA_TFR_OVERLAY_SOURCE_ID, true);
      installClickHandler();
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      if (_volumes) _volumes.show = _lines.show = false;
      removeClickHandler();
      clearSelection();
    },

    async update() {
      if (!_enabled || !_volumes) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        // The source contract is getSnapshot; the FAA proxy source also says
        // how fresh its rows are and how many TFRs it could not map, through
        // getSnapshotDetail, as the airspace layer's source does.
        const snapshot =
          typeof source.getSnapshotDetail === 'function'
            ? await source.getSnapshotDetail({ signal: request.signal })
            : { rows: await source.getSnapshot({ signal: request.signal }) };
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        _stale = snapshot.stale === true;
        _unmapped = Number.isInteger(snapshot.unmapped) ? snapshot.unmapped : 0;
        const updatedAt =
          _stale && Number.isFinite(snapshot.fetchedAt)
            ? snapshot.fetchedAt
            : now();
        const at = now();
        // The proxy drops what has ended; a TFR that ends between refreshes
        // goes here.
        const rows = snapshot.rows
          .map((row) => ({
            ...row,
            areas: (row.areas ?? []).filter(
              (area) =>
                Array.isArray(area.ring) &&
                area.ring.length >= 4 &&
                !(Number.isFinite(area.expires) && area.expires <= at),
            ),
          }))
          .filter(
            (row) => typeof row.stableId === 'string' && row.areas.length,
          );
        const signature = signatureOf(rows, at);
        if (signature !== _signature) {
          _rowById.clear();
          for (const row of rows) {
            _rowById.set(row.stableId, {
              ...row,
              anchor: faaTfrAnchorDegrees(row),
            });
          }
          // Ground heights are kept for areas still drawn.
          const live = new Set(
            rows.flatMap((row) => row.areas.map((area) => areaKey(row, area))),
          );
          for (const key of _ground.keys())
            if (!live.has(key)) _ground.delete(key);
          _rows = rows;
          _signature = signature;
          redraw();
          readGround();
          console.log(`[Data:FaaTfr] Updated: ${rows.length} TFRs`);
        }
        if (_selectedId) publishSelectedCard();
        _lastUpdate = updatedAt;
        _lastError = null;
        return true;
      } catch (e) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:FaaTfr] Fetch error:', e);
        _lastError = e?.message || msg('FAA TFR source unavailable');
        // A failure now outranks the stale snapshot still drawn.
        _stale = false;
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      _request?.abort();
      _request = null;
      removeClickHandler();
      clearSelection();
      _rowById.clear();
      _ground.clear();
      _groundEpoch += 1;
      _rows = [];
      _signature = null;
      _viewer = null;
      _enabled = false;
      _volumes?.dispose();
      _lines?.dispose();
      _volumes = _lines = null;
      _setIds = new Set();
      _unmapped = 0;
      _lastUpdate = null;
      _lastError = null;
      _stale = false;
    },

    getAnalystRecords(maxCount = 2000) {
      if (!_volumes || !_volumes.show) return [];
      const limit = Number.isFinite(maxCount)
        ? Math.max(1, Math.floor(maxCount))
        : 2000;
      const at = now();
      const result = [];
      for (const row of _rowById.values()) {
        if (result.length >= limit) break;
        const category = FAA_TFR_CATEGORIES.find(
          ({ id }) => id === row.category,
        );
        const record = {
          id: row.stableId,
          name: `TFR ${row.notamId}`,
          notamId: row.notamId,
          category: category?.label ?? row.category,
          type: row.type,
          regulation: tfrRegulation(row.cfr) ?? row.cfr,
          place: row.title,
          status: tfrStatus(row, at),
          effective: Number.isFinite(row.effective)
            ? new Date(row.effective).toISOString()
            : null,
          expires: Number.isFinite(row.expires)
            ? new Date(row.expires).toISOString()
            : null,
          lowerAltitude: tfrAltitudeLabel(row.areas[0].lower),
          upperAltitude: tfrAltitudeLabel(row.areas[0].upper),
          areas: row.areas.length,
          url: row.url,
          lat: row.anchor.lat,
          lon: row.anchor.lon,
        };
        result.push(record);
      }
      return result;
    },

    getRowControls() {
      const counts = new Map();
      for (const row of _rowById.values())
        counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
      const bands = FAA_TFR_CATEGORIES.filter(
        ({ id }) => id !== 'other' || counts.get('other'),
      );
      return {
        chips: [],
        info:
          _unmapped > 0
            ? tn(
                _unmapped,
                '{count} TFR without a mapped shape is not drawn',
                '{count} TFRs without a mapped shape are not drawn',
              )
            : null,
        legend: bands.map((band, index) => ({
          label: t(band.label),
          color: band.color,
          count: counts.get(band.id) ?? 0,
          ...(index === 0
            ? {
                blurb: t(
                  'FAA Temporary Flight Restrictions in force or announced, each area drawn from its floor to its ceiling; fainter ones have not started yet. Heights above ground stand on the terrain under each area. Informational only — check NOTAMs and official briefings before any flight.',
                ),
              }
            : {}),
        })),
      };
    },

    getStats() {
      return {
        count: _rowById.size,
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
      };
    },
  };
  return layer;
}
