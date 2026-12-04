import { formatDate, formatNumber, msg, t } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { ANOMALY_KINDS, createAnomalyTracker } from './tracker.js';
export * from './detect.js';
export { HOLDING_AIRPORTS } from './airports.js';
export { ANOMALY_KINDS, createAnomalyTracker } from './tracker.js';

export const AIRCRAFT_ANOMALIES_LAYER_ID = 'aircraft-anomalies';
export const AIRCRAFT_ANOMALIES_OVERLAY_SOURCE_ID = 'aircraft-anomalies';
/** The layers whose loaded aircraft are read, in preference order. */
export const AIRCRAFT_ANOMALY_SOURCES = Object.freeze(['flights', 'military']);
/** Records read from each aircraft layer: well above a worldwide feed. */
const MAX_RECORDS = 50_000;
const PICK_PREFIX = 'aircraft-anomaly:';
const PATH_SUFFIX = '#path';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});

export const AIRCRAFT_ANOMALY_PROVENANCE = Object.freeze({
  provider: 'Derived from Live Flights and Military aircraft',
  dataset:
    'Emergency squawks and loiter patterns in the aircraft already loaded (adsb.lol, OpenSky Network)',
  url: 'https://adsb.lol',
  license: 'adsb.lol ODbL 1.0; OpenSky Network terms of use',
});

/** Colour and name of each anomaly kind. */
export const AIRCRAFT_ANOMALY_STYLES = Object.freeze({
  'squawk-7500': Object.freeze({
    color: '#e040fb',
    label: msg('Squawk 7500 · unlawful interference'),
    short: '7500',
  }),
  'squawk-7700': Object.freeze({
    color: '#ff1744',
    label: msg('Squawk 7700 · general emergency'),
    short: '7700',
  }),
  'squawk-7600': Object.freeze({
    color: '#ff9100',
    label: msg('Squawk 7600 · radio failure'),
    short: '7600',
  }),
  orbit: Object.freeze({
    color: '#18ffff',
    label: msg('Orbit pattern'),
    short: '⟳',
  }),
  racetrack: Object.freeze({
    color: '#76ff03',
    label: msg('Racetrack'),
    short: '⊂⊃',
  }),
  holding: Object.freeze({
    color: '#90a4ae',
    label: msg('Holding pattern'),
    short: 'H',
  }),
});

const TIME = Object.freeze({
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** A tag pinned above the aircraft, as an SVG data URL. */
export function anomalyMarkerImage(kind) {
  const style = AIRCRAFT_ANOMALY_STYLES[kind];
  const emergency = kind.startsWith('squawk-');
  const width = emergency ? 72 : 40;
  const body = emergency
    ? `<text x="${width / 2}" y="21" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="17" font-weight="700" fill="#ffffff">${style.short}</text>`
    : kind === 'holding'
      ? `<text x="20" y="21" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="16" font-weight="700" fill="#10161a">H</text>`
      : kind === 'racetrack'
        ? `<rect x="8" y="8" width="24" height="12" rx="6" fill="none" stroke="#10161a" stroke-width="2.6"/>`
        : `<path d="M27 14a7 7 0 1 1-3-5.7" fill="none" stroke="#10161a" stroke-width="2.6"/><path d="M21 5.5l5 3-4.6 3.6z" fill="#10161a"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 2}" height="72" viewBox="0 0 ${width} 36">` +
    `<rect x="1" y="1" width="${width - 2}" height="27" rx="6" fill="${style.color}" stroke="#ffffff" stroke-width="${emergency ? 2 : 1.2}"/>` +
    `<path d="M${width / 2 - 5} 27.5h10L${width / 2} 35z" fill="${style.color}"/>` +
    body +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** How long ago `sinceMs` was, as "4 min" or "1 h 12 min". */
function elapsed(sinceMs, nowMs) {
  const minutes = Math.max(0, Math.round((nowMs - sinceMs) / 60_000));
  if (minutes < 60)
    return t('{minutes} min', { minutes: formatNumber(minutes) });
  return t('{hours} h {minutes} min', {
    hours: formatNumber(Math.floor(minutes / 60)),
    minutes: formatNumber(minutes % 60),
  });
}

/** Title and detail lines for an anomaly's card, in the page's language. */
export function describeAnomaly(anomaly, nowMs, { canFollow = false } = {}) {
  const style = AIRCRAFT_ANOMALY_STYLES[anomaly.kind];
  const hex = anomaly.icao24.toUpperCase();
  const title = anomaly.callsign ? `${anomaly.callsign} · ${hex}` : hex;
  const details = [t(style.label)];
  details.push(
    t('Since {time} ({elapsed})', {
      time: formatDate(anomaly.sinceMs, TIME),
      elapsed: elapsed(anomaly.sinceMs, nowMs),
    }),
  );
  if (anomaly.type === 'emergency') {
    if (anomaly.source === 'ads-b')
      details.push(t('Reported in the ADS-B emergency status, not the squawk'));
    details.push(
      t(
        'A broadcast code, not a confirmed incident: crews pass through 7x00 while dialling.',
      ),
    );
  } else {
    const loiter = anomaly.loiter;
    details.push(
      t('{laps} laps, {length} × {width} km, one lap every {minutes} min', {
        laps: formatNumber(loiter.laps, { maximumFractionDigits: 1 }),
        length: formatNumber(loiter.lengthM / 1000, {
          maximumFractionDigits: 0,
        }),
        width: formatNumber(loiter.widthM / 1000, { maximumFractionDigits: 0 }),
        minutes: formatNumber(loiter.lapMs / 60_000, {
          maximumFractionDigits: 1,
        }),
      }),
    );
    if (anomaly.kind === 'holding' && anomaly.airport)
      details.push(
        t('Routine hold, {km} km from {airport}', {
          km: formatNumber(anomaly.airport.distanceM / 1000, {
            maximumFractionDigits: 0,
          }),
          airport: anomaly.airport.code,
        }),
      );
  }
  if (Number.isFinite(anomaly.altM))
    details.push(
      t('Altitude {feet} ft', {
        feet: formatNumber(Math.round(anomaly.altM / 0.3048 / 100) * 100),
      }),
    );
  if (anomaly.military) details.push(t('Military aircraft'));
  if (canFollow)
    details.push(t('Click this card to select and follow the aircraft'));
  return { title, details };
}

const positionOf = (anomaly) =>
  fromDegrees(
    anomaly.lon,
    anomaly.lat,
    Number.isFinite(anomaly.altM) ? anomaly.altM : 0,
  );

/**
 * Aircraft Anomalies: emergency squawks (7500, 7600, 7700) and loiter
 * patterns (orbits and racetracks, holds told apart) among the aircraft Live
 * Flights and Military have already loaded. No feed of its own: it reads the
 * records those layers hold, and turns Live Flights on when neither is.
 */
export function createAircraftAnomaliesLayer({
  flights = null,
  military = null,
  overlayHost = null,
  picking = null,
  pointer = null,
  notify = null,
  input = (viewer) => inputFor(viewer),
  now = () => Date.now(),
  drawOf: drawPort = drawOf,
  frameOf = findFrame,
  tracker = createAnomalyTracker(),
} = {}) {
  const sources = { flights, military };
  let _viewer = null;
  let _enabled = false;
  let _markers = null;
  let _paths = null;
  let _anomalies = [];
  let _byId = new Map();
  let _clickHandler = null;
  let _selectedId = null;
  let _selectedCardId = null;
  let _lastUpdate = null;
  let _dataManager = null;
  let _ownsFlights = false;
  let _unwatch = null;
  let _rowListener = null;
  let _rowSignature = '';
  const params = { alerts: true, holding: true };
  const images = Object.fromEntries(
    ANOMALY_KINDS.map((kind) => [kind, anomalyMarkerImage(kind)]),
  );
  const canSelect = () => Boolean(overlayHost && picking);

  const render = () => {
    if (_viewer) frameOf(_viewer)?.requestRender?.(AIRCRAFT_ANOMALIES_LAYER_ID);
  };

  const shown = () =>
    _anomalies.filter(
      (anomaly) => params.holding || anomaly.kind !== 'holding',
    );

  function sourceLayer(anomaly) {
    return sources[anomaly.layerId] ?? null;
  }

  function canFollow(anomaly) {
    return typeof sourceLayer(anomaly)?.trackById === 'function';
  }

  function follow(anomaly) {
    const layer = sourceLayer(anomaly);
    if (!layer?.trackById) return false;
    return layer.trackById(anomaly.icao24, { origin: 'user' }) !== false;
  }

  function redraw() {
    const visible = shown();
    _markers?.set(
      visible.map((anomaly) => ({
        id: `${PICK_PREFIX}${anomaly.id}`,
        pos: positionOf(anomaly),
        image: images[anomaly.kind],
        size: anomaly.type === 'emergency' ? [72, 36] : [40, 36],
        anchor: 'bottom',
        pixelOffset: [0, -14],
        height: 'absolute',
        disableDepthTest: Number.POSITIVE_INFINITY,
        show: true,
      })),
    );
    _paths?.set(
      visible
        .filter((anomaly) => anomaly.loiter)
        .map((anomaly) => {
          const color = AIRCRAFT_ANOMALY_STYLES[anomaly.kind].color;
          const selected = anomaly.id === _selectedId;
          return {
            id: `${PICK_PREFIX}${anomaly.id}${PATH_SUFFIX}`,
            positions: anomaly.loiter.path.map((point) =>
              fromDegrees(
                point.lon,
                point.lat,
                point.altM ?? anomaly.altM ?? 0,
              ),
            ),
            widthPx: selected ? 4 : 2.5,
            mode: '3d',
            style:
              anomaly.kind === 'holding'
                ? { kind: 'dash', color, length: 12 }
                : { kind: 'glow', color, power: 0.25 },
          };
        }),
    );
    render();
  }

  function publishCard() {
    if (!canSelect()) return;
    const anomaly = _selectedId ? _byId.get(_selectedId) : null;
    if (!anomaly) return clearSelection();
    const followable = canFollow(anomaly);
    const { title, details } = describeAnomaly(anomaly, now(), {
      canFollow: followable,
    });
    const card = {
      id: `aircraft-anomaly-card:${anomaly.id}`,
      selected: true,
      interactive: followable,
      title,
      details,
      accent: AIRCRAFT_ANOMALY_STYLES[anomaly.kind].color,
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 54,
      verticalOnly: true,
      placement: 'above',
      stateless: true,
      horizonCull: true,
      position: positionOf(anomaly),
    };
    if (followable) {
      card.accessibilityLabel = t('Select and follow {title}', { title });
      card.activate = () => follow(anomaly);
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      AIRCRAFT_ANOMALIES_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
    overlayHost.setVisible?.(AIRCRAFT_ANOMALIES_OVERLAY_SOURCE_ID, true);
  }

  function clearSelection() {
    const had = _selectedId !== null;
    _selectedId = null;
    _selectedCardId = null;
    overlayHost?.setEntries(
      AIRCRAFT_ANOMALIES_OVERLAY_SOURCE_ID,
      [],
      CARD_HOST_OPTIONS,
    );
    if (had) redraw();
  }

  function select(id) {
    _selectedId = id;
    publishCard();
    redraw();
  }

  function pickedAnomalyId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    let id = pickId.slice(PICK_PREFIX.length);
    if (id.endsWith(PATH_SUFFIX)) id = id.slice(0, -PATH_SUFFIX.length);
    return _byId.has(id) ? id : null;
  }

  function installClicks() {
    if (!_viewer || !canSelect() || _clickHandler) return;
    picking.registerPickOwner?.(
      AIRCRAFT_ANOMALIES_LAYER_ID,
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
          cardHit.sourceId === AIRCRAFT_ANOMALIES_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId
        ) {
          const anomaly = _byId.get(_selectedId);
          if (anomaly) follow(anomaly);
        }
        return;
      }
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedAnomalyId(pickId);
      if (id) return select(id);
      if (
        pickId &&
        picking.isOwnedByOtherLayer?.(AIRCRAFT_ANOMALIES_LAYER_ID, pickId)
      )
        return;
      if (_selectedId) clearSelection();
    });
  }

  function removeClicks() {
    _clickHandler?.();
    _clickHandler = null;
    picking?.unregisterPickOwner?.(AIRCRAFT_ANOMALIES_LAYER_ID);
  }

  const sourceEnabled = (layerId) =>
    _dataManager?.isEffectivelyEnabled?.(layerId) ??
    _dataManager?.isEnabled?.(layerId) ??
    false;

  /** Without either aircraft layer there is nothing to read: turn Live Flights on. */
  function ensureSource() {
    if (!_dataManager || AIRCRAFT_ANOMALY_SOURCES.some(sourceEnabled)) return;
    _ownsFlights = true;
    Promise.resolve(_dataManager.setEnabled('flights', true)).catch((error) => {
      _ownsFlights = false;
      console.warn('[Data:AircraftAnomalies] could not enable flights', error);
    });
  }

  function releaseSource() {
    if (!_ownsFlights) return;
    _ownsFlights = false;
    Promise.resolve(_dataManager?.setEnabled('flights', false)).catch(() => {});
  }

  function notifyRow() {
    const counts = kindCounts();
    const signature = `${JSON.stringify(counts)}|${params.alerts}|${params.holding}|${hasSource()}`;
    if (signature === _rowSignature) return;
    _rowSignature = signature;
    _rowListener?.();
  }

  function kindCounts() {
    const counts = Object.fromEntries(ANOMALY_KINDS.map((kind) => [kind, 0]));
    for (const anomaly of _anomalies) counts[anomaly.kind] += 1;
    return counts;
  }

  const hasSource = () =>
    AIRCRAFT_ANOMALY_SOURCES.some(
      (layerId) =>
        sources[layerId] && (_dataManager ? sourceEnabled(layerId) : true),
    );

  function announce(started) {
    if (!params.alerts || !notify) return;
    for (const anomaly of started) {
      const style = AIRCRAFT_ANOMALY_STYLES[anomaly.kind];
      const aircraft = anomaly.callsign || anomaly.icao24.toUpperCase();
      notify(`${aircraft} · ${t(style.label)}`); // i18n-ignore: callsign and a translated status
    }
  }

  const layer = {
    id: AIRCRAFT_ANOMALIES_LAYER_ID,
    name: 'Aircraft Anomalies',
    icon: '🚨',
    source: 'Live Flights · Military',
    provenance: AIRCRAFT_ANOMALY_PROVENANCE,
    // Reads the aircraft layers' records; they refresh every 15 to 30 s.
    updateInterval: 10_000,

    attachDataManager(dataManager) {
      _unwatch?.();
      _dataManager = dataManager ?? null;
      // A layer this one turned on stays on once the user takes it up.
      _unwatch =
        _dataManager?.subscribe?.((change) => {
          if (
            change?.type === 'visibility' &&
            change.layerId === 'flights' &&
            change.adopted &&
            change.enabled
          )
            _ownsFlights = false;
        }) || null;
    },

    init(viewer) {
      if (_viewer)
        throw new Error('Aircraft Anomalies layer is already initialized');
      _viewer = viewer;
      const draw = drawPort(viewer);
      _paths = draw.lines({ id: 'aircraft-anomalies:paths', show: false });
      _markers = draw.icons({
        id: 'aircraft-anomalies:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(AIRCRAFT_ANOMALIES_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      if (_markers) _markers.show = true;
      if (_paths) _paths.show = true;
      installClicks();
      ensureSource();
      redraw();
    },

    disable() {
      _enabled = false;
      if (_markers) _markers.show = false;
      if (_paths) _paths.show = false;
      removeClicks();
      clearSelection();
      tracker.clear();
      _anomalies = [];
      _byId = new Map();
      releaseSource();
      render();
      notifyRow();
    },

    update() {
      if (!_enabled) return false;
      const at = now();
      const batches = AIRCRAFT_ANOMALY_SOURCES.map((layerId) => {
        let records = [];
        try {
          records = sources[layerId]?.getAnalystRecords?.(MAX_RECORDS) ?? [];
        } catch (error) {
          console.warn(`[Data:AircraftAnomalies] ${layerId} records`, error);
        }
        return { layerId, records };
      });
      const { anomalies, started } = tracker.ingest(batches, at);
      _anomalies = anomalies;
      _byId = new Map(anomalies.map((anomaly) => [anomaly.id, anomaly]));
      _lastUpdate = at;
      if (_selectedId && !_byId.has(_selectedId)) clearSelection();
      else if (_selectedId) publishCard();
      redraw();
      announce(started);
      notifyRow();
      return true;
    },

    destroy() {
      layer.disable();
      _unwatch?.();
      _unwatch = null;
      _dataManager = null;
      _markers?.dispose();
      _paths?.dispose();
      _markers = null;
      _paths = null;
      _viewer = null;
      _lastUpdate = null;
    },

    getParams() {
      return { ...params };
    },

    setParams(next = {}) {
      let changed = false;
      for (const key of ['alerts', 'holding'])
        if (typeof next[key] === 'boolean' && next[key] !== params[key]) {
          params[key] = next[key];
          changed = true;
        }
      if (changed) {
        if (!params.holding && _byId.get(_selectedId)?.kind === 'holding')
          clearSelection();
        redraw();
        notifyRow();
      }
      return true;
    },

    setRowControlsListener(listener) {
      _rowListener = typeof listener === 'function' ? listener : null;
    },

    getRowControls() {
      const counts = kindCounts();
      return {
        info: hasSource()
          ? ''
          : t('Turn on Live Flights or Military aircraft to find anomalies'),
        infoTitle: t(
          'Emergency squawks (7500 unlawful interference, 7600 radio failure, 7700 emergency) and aircraft flying orbits or racetracks, found in the aircraft Live Flights and Military have loaded for the area in view. A loiter needs about ten minutes of reports to show. Compact patterns near airports are marked as routine holding. A broadcast code is not a confirmed incident.',
        ),
        chips: [
          {
            id: 'alerts',
            label: t('Alerts'),
            active: params.alerts,
            params: { alerts: !params.alerts },
            title: t(
              'Show a notice when an aircraft starts squawking an emergency',
            ),
          },
          {
            id: 'holding',
            label: t('Holds'),
            active: params.holding,
            params: { holding: !params.holding },
            title: t('Show aircraft in holding patterns near airports'),
          },
        ],
        legend: ANOMALY_KINDS.map((kind) => ({
          label: t(AIRCRAFT_ANOMALY_STYLES[kind].label),
          color: AIRCRAFT_ANOMALY_STYLES[kind].color,
          count: counts[kind],
        })),
      };
    },

    /** The anomalies as plain records, for Context and analyst reads. */
    getAnalystRecords(maxCount = Infinity) {
      if (!_enabled) return [];
      return shown()
        .slice(0, maxCount)
        .map((anomaly) => ({
          id: anomaly.id,
          key: `${PICK_PREFIX}${anomaly.id}`,
          name: `${anomaly.callsign || anomaly.icao24.toUpperCase()} ${anomaly.kind}`,
          icao24: anomaly.icao24,
          callsign: anomaly.callsign,
          anomaly: anomaly.kind,
          sinceMs: anomaly.sinceMs,
          lat: anomaly.lat,
          lon: anomaly.lon,
          altitudeM: anomaly.altM,
          military: anomaly.military,
          squawk: anomaly.squawk,
          laps: anomaly.loiter ? anomaly.loiter.laps : null,
          nearAirport: anomaly.airport?.code ?? null,
        }));
    },

    /** Select an anomaly by id, as a click on its marker does. */
    selectAnomaly(id) {
      if (!_byId.has(id)) return false;
      select(id);
      return true;
    },

    /** Select and follow the anomaly's aircraft in its own layer. */
    followAnomaly(id) {
      const anomaly = _byId.get(id);
      return anomaly ? follow(anomaly) : false;
    },

    getStats() {
      return {
        count: shown().length,
        kinds: kindCounts(),
        tracked: tracker.size,
        lastUpdate: _lastUpdate,
        error: null,
        stale: false,
        provenance: AIRCRAFT_ANOMALY_PROVENANCE,
        // Load-bearing: without an explicit boolean, layerFeedState reads the
        // source name as a fallback (src/data/feedState.js).
        fallback: false,
      };
    },
  };
  return layer;
}
