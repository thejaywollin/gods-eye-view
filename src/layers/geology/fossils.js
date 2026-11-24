import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { createHorizonCull } from '../streetLevel/view.js';
import { GEOLOGIC_PERIODS, formatAgeRange, periodById } from './timescale.js';
import { FOSSIL_OCCURRENCE_LIMIT } from './source.js';

export const FOSSILS_LAYER_ID = 'fossils';
export const FOSSILS_OVERLAY_SOURCE_ID = 'fossils';
const PICK_PREFIX = 'fossil:';
/** Widest view, in degrees of latitude or longitude, that loads fossils. */
export const FOSSIL_MAX_VIEW_DEGREES = 12;
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});
const MAX_TAXA_SHOWN = 8;
const UNKNOWN_COLOR = '#b8b8b8';

const colorOf = (record) => periodById(record.period)?.color ?? UNKNOWN_COLOR;

/** 14 px for one occurrence, growing to 30 px around a hundred or more. */
export function fossilMarkerSize(occurrences) {
  const n = Number.isFinite(occurrences) && occurrences > 0 ? occurrences : 1;
  return Math.round(14 + Math.min(16, Math.log2(n) * 2.4));
}

/** A round marker in the period's colour with a spiral shell, as an SVG data URL. */
export function fossilMarkerImage(color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 32 32">` +
    `<circle cx="16" cy="16" r="14" fill="${color}" stroke="#ffffff" stroke-width="2"/>` +
    `<path d="M16 16.2a1.6 1.6 0 1 1 1.6-1.9a3.4 3.4 0 1 1-4.9 4.3a5.3 5.3 0 1 1 8.6-5.9a7.2 7.2 0 0 1-1.3 8.1" ` +
    `fill="none" stroke="#1a1408" stroke-width="1.8" stroke-linecap="round"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Split a view rectangle into boxes that do not cross the antimeridian; null when too wide. */
export function fossilQueryBoxes(rect, maxDegrees = FOSSIL_MAX_VIEW_DEGREES) {
  if (
    !rect ||
    !['west', 'south', 'east', 'north'].every((k) => Number.isFinite(rect[k]))
  )
    return null;
  const width =
    rect.east >= rect.west
      ? rect.east - rect.west
      : 360 - rect.west + rect.east;
  if (width <= 0 || rect.north <= rect.south) return null;
  if (Math.max(width, rect.north - rect.south) > maxDegrees) return null;
  if (rect.west <= rect.east) return [{ ...rect }];
  return [
    { west: rect.west, south: rect.south, east: 180, north: rect.north },
    { west: -180, south: rect.south, east: rect.east, north: rect.north },
  ];
}

/** Title, detail lines and the PBDB link for a collection's card. */
export function describeFossilCollection(record) {
  const period = periodById(record.period);
  const interval =
    record.earlyInterval &&
    record.lateInterval &&
    record.lateInterval !== record.earlyInterval
      ? `${record.earlyInterval}–${record.lateInterval}`
      : record.earlyInterval || record.lateInterval;
  const ages = formatAgeRange(record.minMa, record.maxMa);
  const details = [
    [period ? t(period.label) : '', interval, ages ? `(${ages})` : '']
      .filter(Boolean)
      .join(' · '),
    record.formation
      ? t('{unit} Formation', {
          unit: record.member
            ? `${record.formation} · ${record.member}`
            : record.formation,
        })
      : '',
    record.place,
    record.groups.length ? record.groups.slice(0, 4).join(', ') : '',
    tn(record.occurrences, '{count} occurrence', '{count} occurrences', {
      count: formatNumber(record.occurrences),
    }),
    ...record.taxa.slice(0, MAX_TAXA_SHOWN).map((name) => `• ${name}`),
    record.taxa.length > MAX_TAXA_SHOWN
      ? tn(
          record.taxa.length - MAX_TAXA_SHOWN,
          '+{count} more taxon',
          '+{count} more taxa',
          {
            count: formatNumber(record.taxa.length - MAX_TAXA_SHOWN),
          },
        )
      : '',
  ].filter(Boolean);
  const title =
    record.taxa.length === 1
      ? record.taxa[0]
      : record.formation
        ? t('Fossils of the {formation}', { formation: record.formation })
        : t('Fossil collection {id}', { id: record.id });
  return {
    title,
    details,
    link: /^\d+$/.test(record.id)
      ? `https://paleobiodb.org/classic/displayCollResults?collection_no=${record.id}`
      : null,
  };
}

/**
 * Fossils: Paleobiology Database occurrences in view, one marker per
 * collection, coloured by geologic period. Loads only when zoomed in to
 * a region (`FOSSIL_MAX_VIEW_DEGREES`) and reloads when the camera stops.
 */
export function createFossilsLayer({
  source,
  overlayHost = null,
  picking = null,
  pointer = null,
  openExternal = null,
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getCollections !== 'function')
    throw new TypeError('Fossils require a collection source');
  let _viewer = null;
  let _enabled = false;
  let _markers = null;
  let _request = null;
  let _records = new Map();
  let _pins = [];
  let _lastKey = null;
  let _lastUpdate = null;
  let _lastError = null;
  let _tooWide = false;
  let _capped = false;
  let _clickHandler = null;
  let _removeCamera = null;
  let _rowListener = null;
  let _selectedId = null;
  let _selectedCardId = null;
  let _selectedLink = null;
  let _hidden = new Set();
  const _images = Object.fromEntries([
    ...GEOLOGIC_PERIODS.map((p) => [p.id, fossilMarkerImage(p.color)]),
    ['unknown', fossilMarkerImage(UNKNOWN_COLOR)],
  ]);

  const render = () => {
    flushPins();
    if (_viewer) findFrame(_viewer)?.requestRender('fossils');
  };
  const notifyRow = () => _rowListener?.();
  const canSelect = () => overlayHost && picking;
  const changedPins = new Set();
  const _horizon = createHorizonCull({
    getViewer: () => _viewer,
    items: () => _pins,
    onChange: render,
  });

  const visible = (record) =>
    Boolean(record) && !_hidden.has(record.period ?? 'unknown');

  function applyPin(pin) {
    const show = pin.inFront && visible(pin.record);
    if (pin.item.show === show) return;
    pin.item = { ...pin.item, show };
    changedPins.add(pin);
  }

  function flushPins() {
    if (!changedPins.size) return;
    const items = [...changedPins].map((pin) => pin.item);
    changedPins.clear();
    _markers?.upsert(items);
  }

  function rebuild(records) {
    _records = new Map(records.map((record) => [record.id, record]));
    _pins = [];
    changedPins.clear();
    if (!_markers) return;
    const ordered = [...records].sort((a, b) => a.occurrences - b.occurrences);
    for (const record of ordered) {
      const position = fromDegrees(record.lon, record.lat);
      const size = fossilMarkerSize(record.occurrences);
      const pin = {
        item: {
          id: `${PICK_PREFIX}${record.id}`,
          pos: position,
          image: _images[record.period ?? 'unknown'],
          size: [size, size],
          height: 'clampGround',
          disableDepthTest: Number.POSITIVE_INFINITY,
          show: true,
        },
        record,
        position,
        inFront: true,
        get show() {
          return this.inFront;
        },
        set show(value) {
          this.inFront = value;
          applyPin(this);
        },
      };
      applyPin(pin);
      _pins.push(pin);
    }
    changedPins.clear();
    _markers.set(_pins.map((pin) => pin.item));
    _horizon.update();
    if (_selectedId && !_records.has(_selectedId)) clearSelection();
    else if (_selectedId) publishCard();
    render();
  }

  function applyFilter() {
    for (const pin of _pins) applyPin(pin);
    if (_selectedId && !visible(_records.get(_selectedId))) clearSelection();
    notifyRow();
    render();
  }

  function publishCard() {
    if (!canSelect()) return;
    const record = _selectedId ? _records.get(_selectedId) : null;
    if (!visible(record)) {
      clearSelection();
      return;
    }
    const { title, details, link } = describeFossilCollection(record);
    _selectedLink = link && openExternal ? link : null;
    const card = {
      id: `fossil-card:${record.id}`,
      selected: true,
      interactive: Boolean(_selectedLink),
      title,
      details,
      accent: colorOf(record),
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 15,
      verticalOnly: true,
      placement: 'above',
      stateless: true,
      horizonCull: true,
      position: fromDegrees(record.lon, record.lat),
    };
    if (card.interactive) {
      const target = _selectedLink;
      card.accessibilityLabel = t('Open the source for {title}', { title });
      card.activate = () => {
        openExternal(target);
        return true;
      };
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      FOSSILS_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
    overlayHost.setVisible?.(FOSSILS_OVERLAY_SOURCE_ID, true);
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    _selectedLink = null;
    overlayHost?.setEntries(FOSSILS_OVERLAY_SOURCE_ID, [], CARD_HOST_OPTIONS);
  }

  function pickedRecordId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    const id = pickId.slice(PICK_PREFIX.length);
    return _records.has(id) ? id : null;
  }

  function installHandlers() {
    if (!_viewer) return;
    if (!_removeCamera) {
      const camera = findCamera(_viewer);
      const off = camera?.on?.('moveEnd', () => {
        if (_enabled) layer.update();
      });
      _removeCamera = typeof off === 'function' ? off : null;
    }
    if (!canSelect() || _clickHandler) return;
    picking.registerPickOwner?.(
      FOSSILS_LAYER_ID,
      (pickedId) =>
        typeof pickedId === 'string' && pickedId.startsWith(PICK_PREFIX),
    );
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (pointer && !pointer.isPointerFree()) return;
      const cardHit = picking.clickCard?.(click) ?? null;
      if (cardHit) {
        if (
          cardHit.sourceId === FOSSILS_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId &&
          _selectedLink
        )
          openExternal(_selectedLink);
        return;
      }
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedRecordId(pickId);
      if (id) {
        _selectedId = id;
        publishCard();
        render();
        return;
      }
      if (pickId && picking.isOwnedByOtherLayer(FOSSILS_LAYER_ID, pickId))
        return;
      if (_selectedId) {
        clearSelection();
        render();
      }
    });
  }

  function removeHandlers() {
    _clickHandler?.();
    _clickHandler = null;
    _removeCamera?.();
    _removeCamera = null;
    picking?.unregisterPickOwner?.(FOSSILS_LAYER_ID);
  }

  function periodCounts() {
    const counts = new Map();
    for (const record of _records.values()) {
      const key = record.period ?? 'unknown';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  const layer = {
    id: FOSSILS_LAYER_ID,
    name: 'Fossils',
    icon: '🐚',
    source: 'Paleobiology Database',
    // Reloads when the camera stops; this only refreshes a still view.
    updateInterval: 60 * 60 * 1000,

    init(viewer) {
      if (_viewer) throw new Error('Fossils layer is already initialized');
      _viewer = viewer;
      _markers = drawOf(viewer).icons({
        id: 'fossils:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(FOSSILS_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      if (_markers) _markers.show = true;
      installHandlers();
      if (_pins.length) _horizon.update();
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      _lastKey = null;
      if (_markers) _markers.show = false;
      removeHandlers();
      clearSelection();
      _horizon.stop();
      render();
    },

    async update() {
      if (!_enabled || !_markers || !_viewer) return false;
      const rect = findCamera(_viewer)?.viewRectangle?.() ?? null;
      const boxes = fossilQueryBoxes(rect);
      if (!boxes) {
        _request?.abort();
        _request = null;
        _tooWide = true;
        _lastKey = null;
        _capped = false;
        if (_records.size) rebuild([]);
        notifyRow();
        return true;
      }
      _tooWide = false;
      // Snap to a 0.05° grid so small nudges reuse the last answer.
      const key = boxes
        .map((b) =>
          [b.west, b.south, b.east, b.north]
            .map((v) => Math.round(v * 20))
            .join(','),
        )
        .join('|');
      if (key === _lastKey && _request === null && !_lastError) return true;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      try {
        const answers = await Promise.all(
          boxes.map((box) =>
            source.getCollections(box, { signal: request.signal }),
          ),
        );
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        _lastKey = key;
        _lastUpdate = Date.now();
        _lastError = null;
        _capped = answers.some((answer) => answer.capped);
        rebuild(answers.flatMap((answer) => answer.collections));
        notifyRow();
        return true;
      } catch (error) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:Fossils] Fetch error:', error);
        _lastError = error?.message || msg('Fossils unavailable');
        notifyRow();
        return false;
      } finally {
        if (_request === request) _request = null;
      }
    },

    destroy() {
      layer.disable();
      _markers?.dispose();
      _markers = null;
      _records = new Map();
      _pins = [];
      _viewer = null;
      _rowListener = null;
    },

    /** `hidden`: period ids whose fossils are hidden. */
    getParams() {
      return { hidden: [..._hidden] };
    },

    setParams(params = {}) {
      if (typeof params.toggle === 'string') {
        const next = new Set(_hidden);
        if (next.has(params.toggle)) next.delete(params.toggle);
        else next.add(params.toggle);
        _hidden = next;
      } else if (Array.isArray(params.hidden)) {
        _hidden = new Set(params.hidden.filter((id) => typeof id === 'string'));
      } else return true;
      applyFilter();
      return true;
    },

    setRowControlsListener(listener) {
      _rowListener = listener;
    },

    getRowControls() {
      const counts = periodCounts();
      const periods = [
        ...GEOLOGIC_PERIODS,
        { id: 'unknown', label: msg('Age unknown'), color: UNKNOWN_COLOR },
      ].filter((period) => counts.has(period.id));
      return {
        // The chips are the legend too: a period's colour, its count, and a
        // click hides or shows it.
        chips: periods.map((period) => ({
          id: period.id,
          label: t(period.label),
          swatch: period.color,
          count: counts.get(period.id),
          active: !_hidden.has(period.id),
          params: { toggle: period.id },
        })),
        info: _tooWide
          ? t('Zoom in to a region to load fossils')
          : _capped
            ? t(
                'Showing the first {count} occurrences in view; zoom in for all',
                {
                  count: formatNumber(FOSSIL_OCCURRENCE_LIMIT),
                },
              )
            : t('Paleobiology Database · click a marker for its taxa'),
        infoTitle: t(
          'Fossil occurrences from the Paleobiology Database, grouped by the collection (site) they come from. Colour is the geologic period of the collection; marker size grows with the number of occurrences. They load for the area in view once you zoom in to a region. Click a chip to hide or show a period.',
        ),
      };
    },

    getStats() {
      let shown = 0;
      for (const record of _records.values()) if (visible(record)) shown++;
      return {
        count: shown,
        lastUpdate: _lastUpdate,
        stale: false,
        error: _lastError,
      };
    },

    getAnalystRecords(maxCount = 2000) {
      if (!_enabled) return [];
      const out = [];
      for (const record of _records.values()) {
        if (out.length >= maxCount) break;
        if (!visible(record)) continue;
        out.push({
          id: record.id,
          // The marker's pick id, so Context finds the record it was opened for.
          key: `${PICK_PREFIX}${record.id}`,
          name: describeFossilCollection(record).title,
          place: record.place,
          lat: record.lat,
          lon: record.lon,
          period: record.period,
          formation: record.formation,
          maxMa: record.maxMa,
          minMa: record.minMa,
          taxa: record.taxa.slice(0, 20),
          occurrences: record.occurrences,
        });
      }
      return out;
    },
  };
  return layer;
}
