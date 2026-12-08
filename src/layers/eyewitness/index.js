import { fromDegrees } from '../../geo/ellipsoid.js';
import { findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { msg, t, tn } from '../../i18n/index.js';
import {
  CLUSTER_COLOR,
  EYEWITNESS_LAYER_ID,
  EYEWITNESS_OVERLAY_SOURCE_ID,
  SOURCE_STYLE,
  panelView,
} from './model.js';
import { eventSearch } from './query.js';
import {
  filterByTimeWindow,
  mediaCloud,
  normalizeTimeWindow,
} from './records.js';
export * from './model.js';
export * from './records.js';
export { createEyewitnessSource } from './source.js';

const UNAVAILABLE = msg('Eyewitness search unavailable');
const OVERLAY_OPTIONS = Object.freeze({ moving: false, maxVisible: 120 });
const MARKER_PREFIX = 'eyewitness-marker:';
const CLUSTER_ID = 'eyewitness-cluster';

/**
 * The event as the News card hands it over, kept to what the search and the
 * panel read, or null when it names no event.
 */
export function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const num = (v, lim) =>
    typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim
      ? v
      : null;
  const time = (v) =>
    typeof v === 'string' && Number.isFinite(Date.parse(v))
      ? new Date(Date.parse(v)).toISOString()
      : null;
  const title = str(raw.title, 300);
  if (!title) return null;
  const lat = num(raw.lat, 90);
  const lon = num(raw.lon, 180);
  return {
    id: str(raw.id, 128) || null,
    title,
    place: str(raw.place, 120),
    lat: lat !== null && lon !== null ? lat : null,
    lon: lat !== null && lon !== null ? lon : null,
    precision: str(raw.precision, 16) || null,
    at: time(raw.at),
    firstAt: time(raw.firstAt),
  };
}

/**
 * Eyewitness media for one news event: public posts (Bluesky, Reddit) and
 * geotagged photo archives (Wikimedia Commons, Flickr) found around it, as a
 * media cloud on the globe — geotagged items as small markers at their own
 * coordinates, the rest one floating cluster over the event with its count —
 * and a panel listing them in time order with a time filter. Social posts
 * show as text cards with a link out, never their pictures
 * (`SOCIAL_MEDIA_BLUR_READY`).
 *
 * The event arrives with `setParams({ event })`, from a News card's
 * "Eyewitness media" button; `panelStore` is `{publish, connect}` (the Pinia
 * store the Eyewitness panel renders).
 */
export function createEyewitnessLayer({
  source,
  overlayHost = null,
  panelStore = null,
  picking = null,
  openExternal = (url) =>
    globalThis.open?.(url, '_blank', 'noopener,noreferrer'),
  now = () => Date.now(),
  input = (viewer) => inputFor(viewer),
  // An event to open with when none was handed over (the development
  // fixtures' own).
  initialEvent = null,
} = {}) {
  if (typeof source?.getMedia !== 'function')
    throw new TypeError('Eyewitness requires a media source');
  let _viewer = null;
  let _enabled = false;
  let _event = normalizeEvent(initialEvent);
  let _eventKey = null;
  let _items = [];
  let _routes = null;
  let _loading = false;
  let _error = null;
  let _lastUpdate = null;
  let _window = 'all';
  let _selectedKey = null;
  let _request = null;
  let _rowListener = null;
  let _clickOff = null;
  // Activations by overlay entry id, for clicks on the painted entries.
  let _activations = new Map();
  const panelOwner = {};

  const requestRender = () =>
    _viewer && findFrame(_viewer)?.requestRender?.(EYEWITNESS_LAYER_ID);
  const notifyRow = () => _rowListener?.();
  const keyOf = (event) =>
    event
      ? JSON.stringify([event.title, event.lat, event.lon, event.at])
      : null;

  // ---- globe --------------------------------------------------------------
  function overlayEntries() {
    const shown = filterByTimeWindow(_items, _window, now());
    const cloud = mediaCloud(shown, _event);
    const entries = [];
    _activations = new Map();
    for (const marker of cloud.markers) {
      const first = marker.items[0];
      const style = SOURCE_STYLE[first.source];
      const single = marker.items.length === 1;
      const id = `${MARKER_PREFIX}${marker.key}`;
      const key = `${first.source}:${first.id}`;
      const activate = () => {
        select(key);
        return true;
      };
      _activations.set(id, activate);
      entries.push({
        id,
        position: fromDegrees(marker.lon, marker.lat),
        variant: 'label',
        collisionGroup: 'ambient-label',
        paintLane: 'ambient-label',
        title: single
          ? style.label
          : tn(marker.items.length, '{count} item', '{count} items', {
              count: marker.items.length,
            }),
        details: [],
        accent: style.color,
        anchorDot: true,
        placement: 'above',
        gapPx: 6,
        priority: marker.items.some(
          (item) => `${item.source}:${item.id}` === _selectedKey,
        )
          ? 900_000
          : 400_000 + marker.items.length,
        interactive: true,
        accessibilityLabel: single
          ? [style.label, first.author].filter(Boolean).join(' · ')
          : tn(marker.items.length, '{count} item', '{count} items', {
              count: marker.items.length,
            }),
        activate,
        horizonCull: true,
        terrainOcclusion: false,
      });
    }
    if (cloud.cluster) {
      const count = cloud.cluster.items.length;
      const activate = () => {
        select(null);
        return true;
      };
      _activations.set(CLUSTER_ID, activate);
      entries.push({
        id: CLUSTER_ID,
        position: fromDegrees(cloud.cluster.lon, cloud.cluster.lat),
        variant: 'card',
        title: tn(count, '{count} post near here', '{count} posts near here'),
        details: [_event.place || _event.title].filter(Boolean),
        accent: CLUSTER_COLOR,
        anchorDot: true,
        placement: 'above',
        verticalOnly: true,
        gapPx: 64,
        priority: 950_000,
        stateless: true,
        interactive: true,
        accessibilityLabel: tn(
          count,
          '{count} post near here',
          '{count} posts near here',
        ),
        activate,
        horizonCull: true,
        terrainOcclusion: false,
      });
    }
    return entries;
  }

  function renderGlobe() {
    if (!overlayHost) return;
    if (!_enabled) {
      overlayHost.clearSource?.(EYEWITNESS_OVERLAY_SOURCE_ID);
      overlayHost.setVisible?.(EYEWITNESS_OVERLAY_SOURCE_ID, false);
      return;
    }
    overlayHost.setEntries(
      EYEWITNESS_OVERLAY_SOURCE_ID,
      overlayEntries(),
      OVERLAY_OPTIONS,
    );
    overlayHost.setVisible?.(EYEWITNESS_OVERLAY_SOURCE_ID, true);
    requestRender();
  }

  // ---- panel --------------------------------------------------------------
  function publishPanel() {
    if (!panelStore) return;
    if (!_enabled) {
      if (panelStore.panel?.owner === panelOwner) {
        panelStore.connect?.(null);
        panelStore.publish(null);
      }
      return;
    }
    panelStore.publish({
      owner: panelOwner,
      selectedKey: _selectedKey,
      ...panelView({
        event: _event,
        items: _items,
        window: _window,
        routes: _routes,
        // An event not read yet reads as loading, not as empty.
        loading: _loading || Boolean(_event && _eventKey !== keyOf(_event)),
        error: _error,
        now: now(),
      }),
    });
  }

  function render() {
    renderGlobe();
    publishPanel();
    notifyRow();
  }

  function select(key) {
    _selectedKey = key;
    render();
  }

  const controls = Object.freeze({
    setWindow: (windowId) => layer.setParams({ window: windowId }),
    select: (key) => select(key),
    open: (url) => {
      // Only the posts this panel lists open from it.
      if (_items.some((item) => item.postUrl === url)) openExternal(url);
    },
    refresh: () => void load(),
    close: () => layer.setParams({ clear: true }),
  });

  // ---- clicks on the painted cloud ----------------------------------------
  function installClicks() {
    if (_clickOff || !_viewer || !picking?.clickCard) return;
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickOff = clicks.onClick((click) => {
      const hit = picking.clickCard(click);
      if (hit?.sourceId !== EYEWITNESS_OVERLAY_SOURCE_ID) return;
      _activations.get(hit.entryId)?.();
    });
  }
  function removeClicks() {
    _clickOff?.();
    _clickOff = null;
  }

  // ---- reads --------------------------------------------------------------
  async function load({ signal } = {}) {
    if (!_enabled || !_event) return false;
    _request?.abort();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    _request = controller;
    const key = keyOf(_event);
    _loading = true;
    render();
    try {
      const result = await source.getMedia(eventSearch(_event, now()), {
        signal: controller.signal,
      });
      if (_request !== controller || !_enabled || key !== keyOf(_event))
        return false;
      _items = result.items;
      _routes = result.routes;
      _eventKey = key;
      const statuses = Object.values(result.routes || {}).map((r) => r.status);
      _error =
        statuses.length && statuses.every((s) => s !== 'ok')
          ? UNAVAILABLE
          : null;
      _lastUpdate = now();
      return true;
    } catch (cause) {
      if (controller.signal.aborted || _request !== controller) return false;
      console.warn('[Data:Eyewitness] Fetch error:', cause);
      if (key === keyOf(_event)) _eventKey = key;
      _error = UNAVAILABLE;
      return true;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (_request === controller) {
        _request = null;
        _loading = false;
        render();
      }
    }
  }

  const layer = {
    id: EYEWITNESS_LAYER_ID,
    name: 'Eyewitness Media',
    icon: '◉',
    source: 'Bluesky · Reddit · Wikimedia Commons · Flickr', // i18n-ignore: provider product names
    // Posts keep arriving after an event: read again every five minutes.
    updateInterval: 5 * 60 * 1000,

    init(viewer) {
      _viewer = viewer;
    },

    enable() {
      _enabled = true;
      panelStore?.connect?.(controls);
      installClicks();
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      _loading = false;
      removeClicks();
      render();
    },

    async update(_v, { signal } = {}) {
      if (!_enabled) return false;
      if (!_event) return true;
      return load({ signal });
    },

    /**
     * `{event}` opens an event (as the News card hands it over), `{window}`
     * sets the time filter ('1h', '6h', '24h' or 'all'), `{clear: true}`
     * closes the event.
     */
    setParams(params = {}) {
      if (!params || typeof params !== 'object') return false;
      let reload = false;
      if (params.clear === true) {
        _request?.abort();
        _request = null;
        _loading = false;
        _event = null;
        _eventKey = null;
        _items = [];
        _routes = null;
        _error = null;
        _selectedKey = null;
      }
      if (params.event !== undefined) {
        const next = normalizeEvent(params.event);
        if (!next) return false;
        if (keyOf(next) !== keyOf(_event) || _eventKey !== keyOf(next)) {
          _event = next;
          _items = [];
          _routes = null;
          _error = null;
          _selectedKey = null;
          reload = true;
        }
      }
      if (params.window !== undefined)
        _window = normalizeTimeWindow(params.window);
      render();
      if (reload && _enabled) void load();
      return true;
    },

    getParams() {
      return { window: _window };
    },

    setRowControlsListener(listener) {
      _rowListener = typeof listener === 'function' ? listener : null;
    },

    getRowControls() {
      return {
        chips: [],
        legend: Object.entries(SOURCE_STYLE).map(([id, style]) => ({
          label: style.label,
          color: style.color,
          count: _items.filter((item) => item.source === id).length,
        })),
        info: t(
          'Public posts and openly licensed photos around a news event. Open a News report and choose Eyewitness Media.',
        ),
        infoTitle: t(
          'Geotagged items stand at their own place; the rest gather over the event. Social posts show as text with a link: their pictures stay hidden until faces and number plates can be blurred. Archive photos show with their author and licence. Places and times come from the posts and can be wrong.',
        ),
      };
    },

    getStats() {
      return {
        count: filterByTimeWindow(_items, _window, now()).length,
        lastUpdate: _lastUpdate,
        // An event not read yet reads as loading, not as empty.
        loading: _loading || Boolean(_event && _eventKey !== keyOf(_event)),
        error: _error,
      };
    },

    /** The listed items as plain records, for tools and QA (no media URLs). */
    getAnalystRecords(maxCount = 500) {
      if (!_enabled) return [];
      return filterByTimeWindow(_items, _window, now())
        .slice(0, maxCount)
        .map((item) => ({
          id: item.id,
          source: item.source,
          postUrl: item.postUrl,
          postedAt: item.postedAt,
          takenAt: item.takenAt,
          author: item.author,
          lat: item.lat,
          lon: item.lon,
          locationPrecision: item.locationPrecision,
          license: item.license,
          sensitive: item.sensitive,
        }));
    },

    destroy() {
      layer.disable();
      _viewer = null;
      _rowListener = null;
      _items = [];
    },
  };
  return layer;
}
