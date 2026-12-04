import { formatDate, formatNumber, msg, t, tn } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { greatCircleKm } from '../../geoDistance.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { translateFeedError } from '../../ui/statusText.js';
import { createHorizonCull } from '../streetLevel/view.js';
import {
  VESSEL_ANOMALY_CONFIDENCE,
  VESSEL_ANOMALY_KINDS,
  VESSEL_ANOMALY_PROVENANCE,
  confidenceRank,
  normalizeAnomalyRow,
} from './records.js';
export * from './records.js';
export { createVesselAnomalySource } from './source.js';

export const VESSEL_ANOMALIES_LAYER_ID = 'vessel-anomalies';
export const VESSEL_ANOMALIES_OVERLAY_SOURCE_ID = 'vessel-anomalies';
const PICK_PREFIX = 'vessel-anomaly:';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});

export const VESSEL_ANOMALY_KIND_LABELS = Object.freeze({
  teleport: msg('Position jump'),
  'on-land': msg('Position on land'),
  stack: msg('Vessels stacked on one spot'),
  ring: msg('Vessels in a circle'),
  'dark-gap': msg('AIS dark gap'),
  'invalid-mmsi': msg('Invalid MMSI'),
  'shared-mmsi': msg('Shared MMSI'),
});
const CONFIDENCE_LABELS = Object.freeze({
  low: msg('Low confidence'),
  medium: msg('Medium confidence'),
  high: msg('High confidence'),
});
const FILTER_LABELS = Object.freeze({
  low: msg('All'),
  medium: msg('Medium+'),
  high: msg('High'),
});
const FILTER_TITLES = Object.freeze({
  low: msg(
    'Show every inference, including likely receiver coverage holes far from shore',
  ),
  medium: msg('Show medium- and high-confidence inferences'),
  high: msg('Show only high-confidence inferences'),
});
const CONFIDENCE_ALPHA = Object.freeze({ low: 0.45, medium: 0.8, high: 1 });
const MARKER_PX = Object.freeze({ low: 18, medium: 22, high: 26 });
const EVENT_TIME = Object.freeze({
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});
const KIND_COLOR = Object.fromEntries(
  VESSEL_ANOMALY_KINDS.map((kind) => [kind.id, kind.color]),
);
/** Coverage reports from other vessels that count as "heard nearby". */
const HEARD_NEARBY = 10;
/** Terrestrial AIS reaches about 40 nautical miles from a shore receiver. */
const SHORE_RANGE_KM = 74;

/** A warning-ring marker in the kind's colour, as an SVG data URL. */
export function anomalyMarkerImage(color, confidence = 'high') {
  const dash = confidence === 'low' ? ' stroke-dasharray="4 3"' : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32">` +
    `<circle cx="16" cy="16" r="13" fill="${color}" fill-opacity="0.18" stroke="${color}" stroke-width="3"${dash}/>` +
    `<circle cx="16" cy="16" r="13" fill="none" stroke="#0b0f14" stroke-opacity="0.55" stroke-width="1"/>` +
    `<path d="M16 8.5v9" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>` +
    `<circle cx="16" cy="22.5" r="1.9" fill="#ffffff"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** A hollow ring where a dark vessel was heard again. */
function reappearanceImage(color) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 32 32">` +
    `<circle cx="16" cy="16" r="10" fill="none" stroke="${color}" stroke-width="3"/>` +
    `<circle cx="16" cy="16" r="3" fill="${color}"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const degrees = (value, positive, negative) =>
  `${formatNumber(Math.abs(value), { maximumFractionDigits: 3 })}°${value < 0 ? negative : positive}`;
const position = (point) =>
  `${degrees(point.lat, 'N', 'S')} ${degrees(point.lon, 'E', 'W')}`;
const when = (point) => formatDate(point.t * 1000, EVENT_TIME);
const km = (value) =>
  formatNumber(value, {
    maximumFractionDigits: value < 10 ? 1 : 0,
  });

/** A length of time in the page's language, as Context writes it. */
function duration(seconds) {
  const minutes = Math.max(0, Math.round(seconds / 60));
  if (minutes < 60) return t('{n} min', { n: formatNumber(minutes) });
  return t('{h} h {m} min', {
    h: formatNumber(Math.floor(minutes / 60)),
    m: formatNumber(minutes % 60),
  });
}

/** What a card calls the vessel: its name, else its MMSI. */
export function anomalyVesselLabel(anomaly) {
  if (anomaly.kind === 'stack' || anomaly.kind === 'ring')
    return tn(anomaly.members.length, '{n} vessel', '{n} vessels', {
      n: formatNumber(anomaly.members.length),
    });
  if (anomaly.name) return anomaly.name;
  return anomaly.mmsi ? t('MMSI {id}', { id: anomaly.mmsi }) : '';
}

/**
 * Title and detail lines for an anomaly's card, in the page's language: what
 * was inferred, how sure, where and when, the evidence, and that it is an
 * inference, not proof.
 */
export function describeVesselAnomaly(anomaly) {
  const { facts } = anomaly;
  const details = [t(CONFIDENCE_LABELS[anomaly.confidence])];
  if (anomaly.mmsi && anomaly.name)
    details.push(t('MMSI {id}', { id: anomaly.mmsi }));
  const fromTo = () => {
    if (anomaly.from)
      details.push(
        t('From {position} at {time}', {
          position: position(anomaly.from),
          time: when(anomaly.from),
        }),
      );
    if (anomaly.to)
      details.push(
        t('To {position} at {time}', {
          position: position(anomaly.to),
          time: when(anomaly.to),
        }),
      );
  };
  switch (anomaly.kind) {
    case 'teleport':
      details.push(
        t(
          'Moved {km} km in {duration}: {speed} kn, over the {limit} kn this type can make',
          {
            km: km(facts.distanceKm ?? 0),
            duration: duration(facts.seconds ?? 0),
            speed: formatNumber(Math.round(facts.impliedKn ?? 0)),
            limit: formatNumber(facts.limitKn ?? 0),
          },
        ),
      );
      if (facts.spike)
        details.push(
          t('A single stray position: the track went back after it'),
        );
      fromTo();
      break;
    case 'on-land':
      details.push(
        t('Reported {km} km or more inland, straight from the sea', {
          km: km(facts.inlandKm ?? 0),
        }),
      );
      fromTo();
      break;
    case 'shared-mmsi':
      details.push(
        t('Heard alternately at two places {km} km apart ({count} switches)', {
          km: km(facts.distanceKm ?? 0),
          count: formatNumber(facts.switches ?? 0),
        }),
      );
      fromTo();
      break;
    case 'dark-gap':
      details.push(
        t('Last heard at {position} at {time}', {
          position: position(anomaly.from ?? anomaly.at),
          time: when(anomaly.from ?? anomaly.at),
        }),
      );
      if (anomaly.to) {
        details.push(
          t('Heard again at {position} at {time}', {
            position: position(anomaly.to),
            time: when(anomaly.to),
          }),
        );
        details.push(
          t('Silent for {duration}, {km} km apart', {
            duration: duration(facts.seconds ?? 0),
            km: km(facts.distanceKm ?? 0),
          }),
        );
      } else
        details.push(
          t('Silent for {duration} so far', {
            duration: duration(facts.seconds ?? 0),
          }),
        );
      details.push(
        Number.isFinite(facts.heard) && facts.heard >= HEARD_NEARBY
          ? t('Other vessels nearby were heard meanwhile')
          : t(
              'No other vessels nearby were heard meanwhile: possibly a receiver coverage hole',
            ),
      );
      details.push(
        Number.isFinite(facts.shoreKm) && facts.shoreKm <= SHORE_RANGE_KM
          ? t('{km} km from the coast, within shore receiver range', {
              km: km(facts.shoreKm),
            })
          : t('Beyond shore receiver range'),
      );
      break;
    case 'invalid-mmsi':
      details.push(
        facts.reason === 'unallocated-mid'
          ? t('Its country code (MID {mid}) is not allocated to any country', {
              mid: facts.mid ?? '',
            })
          : facts.reason === 'placeholder'
            ? t('A placeholder MMSI, not an assigned one')
            : t('Not a valid ship MMSI'),
      );
      details.push(
        t('Last heard at {position} at {time}', {
          position: position(anomaly.at),
          time: when(anomaly.at),
        }),
      );
      break;
    case 'stack':
      details.push(
        t('{count} vessels report positions within 100 m of each other', {
          count: formatNumber(facts.count ?? anomaly.members.length),
        }),
      );
      details.push(
        t('At {position} at {time}', {
          position: position(anomaly.at),
          time: when(anomaly.at),
        }),
      );
      break;
    case 'ring':
      details.push(
        t('{count} vessels report positions on a circle {km} km across', {
          count: formatNumber(facts.count ?? anomaly.members.length),
          km: km(2 * (facts.radiusKm ?? 0)),
        }),
      );
      details.push(
        t('At {position} at {time}', {
          position: position(anomaly.at),
          time: when(anomaly.at),
        }),
      );
      break;
    default:
      break;
  }
  details.push(t('An inference from public AIS reports, not proof.'));
  const vessel = anomalyVesselLabel(anomaly);
  return {
    title: vessel
      ? t('{kind}: {vessel}', {
          kind: t(VESSEL_ANOMALY_KIND_LABELS[anomaly.kind]),
          vessel,
        })
      : t(VESSEL_ANOMALY_KIND_LABELS[anomaly.kind]),
    details,
  };
}

/** Characters a card's detail row shows before the overlay cuts it. */
const CARD_LINE_CHARS = 34;

/**
 * One card detail as rows short enough for the overlay card, which cuts a
 * long row with an ellipsis rather than wrapping it: broken between words,
 * or anywhere in text written without spaces (Chinese, Japanese).
 */
export function wrapCardLine(text, max = CARD_LINE_CHARS) {
  const glyphs = [...String(text)];
  if (glyphs.length <= max) return [String(text)];
  const rows = [];
  let row = '';
  for (const word of String(text).split(/(?<=\s)/)) {
    if ([...row].length + [...word].length <= max) {
      row += word;
      continue;
    }
    if (row.trim()) rows.push(row.trimEnd());
    row = '';
    let rest = [...word];
    while (rest.length > max) {
      rows.push(rest.slice(0, max).join('').trimEnd());
      rest = rest.slice(max);
    }
    row = rest.join('');
  }
  if (row.trim()) rows.push(row.trimEnd());
  return rows;
}

/** The MMSI a card's button selects: the vessel's, or a stack's first. */
export function anomalySelectableMmsi(anomaly) {
  return anomaly.mmsi ?? anomaly.members[0] ?? null;
}

/** Points along the great circle between two points, at most 64 steps. */
function arc(from, to) {
  const span = greatCircleKm(from, to);
  const steps = Math.min(64, Math.max(1, Math.ceil(span / 25)));
  const lat1 = (from.lat * Math.PI) / 180;
  const lon1 = (from.lon * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const lon2 = (to.lon * Math.PI) / 180;
  const a = [
    Math.cos(lat1) * Math.cos(lon1),
    Math.cos(lat1) * Math.sin(lon1),
    Math.sin(lat1),
  ];
  const b = [
    Math.cos(lat2) * Math.cos(lon2),
    Math.cos(lat2) * Math.sin(lon2),
    Math.sin(lat2),
  ];
  const angle = Math.acos(
    Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])),
  );
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const f = i / steps;
    let p;
    if (angle < 1e-9) p = a;
    else {
      const wa = Math.sin((1 - f) * angle) / Math.sin(angle);
      const wb = Math.sin(f * angle) / Math.sin(angle);
      p = [wa * a[0] + wb * b[0], wa * a[1] + wb * b[1], wa * a[2] + wb * b[2]];
    }
    const lat = Math.atan2(p[2], Math.hypot(p[0], p[1]));
    const lon = Math.atan2(p[1], p[0]);
    points.push(fromDegrees((lon * 180) / Math.PI, (lat * 180) / Math.PI, 0));
  }
  return points;
}

const withAlpha = (hex, alpha) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
    alpha,
  ];
};

/**
 * Vessel Anomalies: inferences from the AIS feed the Vessels layer already
 * reads (AISStream), made by the local tracker: position jumps no ship
 * could make, positions deep on land, vessels stacked on one spot or laid in
 * a circle (GNSS spoofing signatures), dark gaps, and invalid or shared
 * MMSIs. Each carries a confidence level; none is proof.
 * `selectVessel({mmsi, name, lat, lon})` selects the vessel in the Vessels
 * layer (the card's action); without it the card has no action.
 */
export function createVesselAnomaliesLayer({
  source,
  overlayHost = null,
  picking = null,
  pointer = null,
  selectVessel = null,
  input = (viewer) => inputFor(viewer),
  now = () => Date.now(),
  drawOf: drawPort = drawOf,
  frameOf = findFrame,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Vessel anomalies require a snapshot source');
  let _viewer = null;
  let _enabled = false;
  let _markers = null;
  let _lines = null;
  let _request = null;
  let _anomalies = new Map();
  let _pins = [];
  let _lastUpdate = null;
  let _lastError = null;
  let _feedStatus = null;
  let _trackedVessels = null;
  let _clickHandler = null;
  let _selectedId = null;
  let _selectedCardId = null;
  let _minConfidence = 'medium';
  let _panel = null;
  const _images = {};
  for (const kind of VESSEL_ANOMALY_KINDS)
    for (const level of VESSEL_ANOMALY_CONFIDENCE)
      _images[`${kind.id}:${level}`] = anomalyMarkerImage(kind.color, level);
  const _reappearImage = reappearanceImage(KIND_COLOR['dark-gap']);
  const changedPins = new Set();
  const canSelect = () => Boolean(overlayHost && picking);
  const shown = (anomaly) =>
    confidenceRank(anomaly.confidence) >= confidenceRank(_minConfidence);

  const render = () => {
    if (changedPins.size) {
      _markers?.upsert([...changedPins].map((pin) => pin.item));
      changedPins.clear();
    }
    if (_viewer) frameOf(_viewer)?.requestRender?.('vessel-anomalies');
  };
  const horizon = createHorizonCull({
    getViewer: () => _viewer,
    items: () => _pins,
    onChange: render,
  });

  function pin(id, point, image, sizePx, anomaly) {
    const at = fromDegrees(point.lon, point.lat, 0);
    return {
      item: {
        id,
        pos: at,
        image,
        size: [sizePx, sizePx],
        height: 'clampGround',
        disableDepthTest: Number.POSITIVE_INFINITY,
        show: true,
      },
      anomaly,
      position: at,
      get show() {
        return this.item.show;
      },
      set show(value) {
        if (this.item.show === value) return;
        this.item = { ...this.item, show: value };
        changedPins.add(this);
      },
    };
  }

  function redraw() {
    changedPins.clear();
    const visible = [..._anomalies.values()]
      .filter(shown)
      // Least sure first, so the surest draw on top.
      .sort(
        (a, b) =>
          confidenceRank(a.confidence) - confidenceRank(b.confidence) ||
          a.at.t - b.at.t,
      );
    const pins = [];
    const lines = [];
    for (const anomaly of visible) {
      const color = KIND_COLOR[anomaly.kind];
      const alpha = CONFIDENCE_ALPHA[anomaly.confidence];
      const size = MARKER_PX[anomaly.confidence];
      pins.push(
        pin(
          `${PICK_PREFIX}${anomaly.id}`,
          anomaly.at,
          _images[`${anomaly.kind}:${anomaly.confidence}`],
          size,
          anomaly,
        ),
      );
      if (!anomaly.from || !anomaly.to) continue;
      if (anomaly.kind === 'dark-gap')
        pins.push(
          pin(
            `${PICK_PREFIX}${anomaly.id}`,
            anomaly.to,
            _reappearImage,
            Math.round(size * 0.75),
            anomaly,
          ),
        );
      lines.push({
        id: `vessel-anomaly-line:${anomaly.id}`,
        positions: arc(anomaly.from, anomaly.to),
        widthPx: anomaly.kind === 'dark-gap' ? 2 : 1.5,
        mode: 'draped',
        style:
          anomaly.kind === 'dark-gap'
            ? {
                kind: 'dash',
                color: withAlpha(color, 0.85 * alpha),
                length: 14,
              }
            : { kind: 'solid', color: withAlpha(color, 0.7 * alpha) },
        pickable: false,
      });
    }
    // Pins share an id across a gap's two ends; the draw set needs unique ids.
    const seen = new Map();
    for (const p of pins) {
      const n = seen.get(p.item.id) ?? 0;
      seen.set(p.item.id, n + 1);
      if (n) p.item = { ...p.item, id: `${p.item.id}#${n}` };
    }
    _pins = pins;
    _markers?.set(_pins.map((p) => p.item));
    _lines?.set(lines);
    horizon.update();
    if (
      _selectedId &&
      !(_anomalies.has(_selectedId) && shown(_anomalies.get(_selectedId)))
    )
      clearSelection();
    else if (_selectedId) publishCard();
    render();
  }

  function rebuild(rows) {
    _anomalies = new Map(rows.map((row) => [row.id, row]));
    redraw();
  }

  function publishCard() {
    if (!canSelect()) return;
    const anomaly = _selectedId ? _anomalies.get(_selectedId) : null;
    if (!anomaly) return clearSelection();
    const { title, details } = describeVesselAnomaly(anomaly);
    const mmsi = anomalySelectableMmsi(anomaly);
    const actionable = Boolean(selectVessel && mmsi);
    if (actionable) details.push(t('Select the vessel ›'));
    const card = {
      id: `vessel-anomaly-card:${anomaly.id}`,
      selected: true,
      interactive: actionable,
      title,
      details: details.flatMap((line) => wrapCardLine(line)),
      accent: KIND_COLOR[anomaly.kind],
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 15,
      verticalOnly: true,
      placement: 'above',
      stateless: true,
      horizonCull: true,
      position: fromDegrees(anomaly.at.lon, anomaly.at.lat, 0),
    };
    if (actionable) {
      card.accessibilityLabel = t('Select {vessel} in Vessels', {
        vessel: anomaly.name || t('MMSI {id}', { id: mmsi }),
      });
      card.activate = () => selectAnomalyVessel(anomaly);
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      VESSEL_ANOMALIES_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
    overlayHost.setVisible?.(VESSEL_ANOMALIES_OVERLAY_SOURCE_ID, true);
  }

  function selectAnomalyVessel(anomaly) {
    const mmsi = anomalySelectableMmsi(anomaly);
    if (!selectVessel || !mmsi) return false;
    const point = anomaly.to && !anomaly.open ? anomaly.to : anomaly.at;
    selectVessel({
      mmsi,
      name: anomaly.mmsi ? anomaly.name : '',
      lat: point.lat,
      lon: point.lon,
    });
    return true;
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    overlayHost?.setEntries(
      VESSEL_ANOMALIES_OVERLAY_SOURCE_ID,
      [],
      CARD_HOST_OPTIONS,
    );
  }

  function pickedAnomalyId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    const id = pickId.slice(PICK_PREFIX.length).replace(/#\d+$/, '');
    return _anomalies.has(id) ? id : null;
  }

  function installClicks() {
    if (!_viewer || !canSelect() || _clickHandler) return;
    picking.registerPickOwner?.(
      VESSEL_ANOMALIES_LAYER_ID,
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
          cardHit.sourceId === VESSEL_ANOMALIES_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId
        ) {
          const anomaly = _anomalies.get(_selectedId);
          if (anomaly) selectAnomalyVessel(anomaly);
        }
        return;
      }
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedAnomalyId(pickId);
      if (id) {
        _selectedId = id;
        publishCard();
        render();
        return;
      }
      if (
        pickId &&
        picking.isOwnedByOtherLayer(VESSEL_ANOMALIES_LAYER_ID, pickId)
      )
        return;
      if (_selectedId) {
        clearSelection();
        render();
      }
    });
  }

  function removeClicks() {
    _clickHandler?.();
    _clickHandler = null;
    picking?.unregisterPickOwner?.(VESSEL_ANOMALIES_LAYER_ID);
  }

  function kindCounts() {
    const counts = Object.fromEntries(
      VESSEL_ANOMALY_KINDS.map((kind) => [kind.id, 0]),
    );
    for (const anomaly of _anomalies.values())
      if (shown(anomaly)) counts[anomaly.kind] += 1;
    return counts;
  }

  function setMinConfidence(level) {
    if (_minConfidence === level) return;
    _minConfidence = level;
    redraw();
    _panel?.invalidate?.();
  }

  const layer = {
    id: VESSEL_ANOMALIES_LAYER_ID,
    name: 'Vessel Anomalies',
    icon: '⚠️',
    source: 'AISStream.io',
    provenance: VESSEL_ANOMALY_PROVENANCE,
    updateInterval: 60_000,

    init(viewer, { panel } = {}) {
      if (_viewer)
        throw new Error('Vessel anomalies layer is already initialized');
      _viewer = viewer;
      _panel = panel ?? null;
      const draw = drawPort(viewer);
      _lines = draw.lines({
        id: 'vessel-anomalies:lines',
        clampTo: 'both',
        show: false,
      });
      _markers = draw.icons({
        id: 'vessel-anomalies:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(VESSEL_ANOMALIES_LAYER_ID),
        show: false,
      });
    },

    enable() {
      _enabled = true;
      if (_markers) _markers.show = true;
      if (_lines) _lines.show = true;
      installClicks();
      if (_pins.length) horizon.update();
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      if (_markers) _markers.show = false;
      if (_lines) _lines.show = false;
      removeClicks();
      clearSelection();
      horizon.stop();
      render();
    },

    async update(_viewerArg, { signal } = {}) {
      if (!_enabled || !_markers || signal?.aborted) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const onAbort = () => request.abort(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      let snapshot;
      try {
        snapshot = await source.getSnapshot({ signal: request.signal });
      } catch (error) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:VesselAnomalies] Fetch error:', error);
        _lastError = error?.message || String(error);
        return error?.retryable !== false || _anomalies.size > 0;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        if (_request === request) _request = null;
      }
      if (request.signal.aborted || !_enabled) return false;
      rebuild(snapshot.rows.map(normalizeAnomalyRow).filter(Boolean));
      _lastUpdate = snapshot.fetchedAt ?? now();
      _feedStatus = snapshot.status;
      _trackedVessels = snapshot.trackedVessels;
      _lastError =
        snapshot.status && snapshot.status !== 'live' ? snapshot.error : null;
      return true;
    },

    destroy() {
      layer.disable();
      _markers?.dispose();
      _lines?.dispose();
      _markers = null;
      _lines = null;
      _viewer = null;
      _anomalies = new Map();
      _pins = [];
      _lastUpdate = null;
      _lastError = null;
    },

    getRowControls() {
      const counts = kindCounts();
      return {
        chips: [],
        segmented: {
          id: 'confidence',
          label: t('Confidence'),
          ariaLabel: t('Lowest confidence shown'),
          options: VESSEL_ANOMALY_CONFIDENCE.map((level) => ({
            id: `confidence-${level}`,
            label: t(FILTER_LABELS[level]),
            title: t(FILTER_TITLES[level]),
            active: level === _minConfidence,
            onClick: () => setMinConfidence(level),
          })),
        },
        info: _lastError
          ? translateFeedError(_lastError)
          : Number.isFinite(_trackedVessels)
            ? tn(
                _trackedVessels,
                'Watching {n} vessel',
                'Watching {n} vessels',
                {
                  n: formatNumber(_trackedVessels),
                },
              )
            : '',
        infoTitle: t(
          'Inferred from the AISStream feed the Vessels layer reads, since this server started: position jumps no ship could make, positions deep on land, vessels stacked on one spot or in a circle (GNSS spoofing signatures), dark gaps while under way, and invalid or shared MMSIs. AIS is self-reported and receivers have gaps, so each is an inference with a confidence level, not proof.',
        ),
        legend: VESSEL_ANOMALY_KINDS.map((kind) => ({
          label: t(VESSEL_ANOMALY_KIND_LABELS[kind.id]),
          color: kind.color,
          count: counts[kind.id],
        })),
      };
    },

    /** The drawn anomalies as plain records, for Context and analyst reads. */
    getAnalystRecords(maxCount = Infinity) {
      if (!_enabled) return [];
      const records = [];
      for (const anomaly of _anomalies.values()) {
        if (records.length >= maxCount) break;
        if (!shown(anomaly)) continue;
        records.push({
          id: anomaly.id,
          key: `${PICK_PREFIX}${anomaly.id}`,
          name: `${VESSEL_ANOMALY_KIND_LABELS[anomaly.kind]}: ${anomaly.name || anomaly.mmsi || `${anomaly.members.length} vessels`}`,
          lat: anomaly.at.lat,
          lon: anomaly.at.lon,
          eventTime: anomaly.at.t * 1000,
          anomaly: anomaly.kind,
          confidence: anomaly.confidence,
          mmsi: anomaly.mmsi,
          inference: 'Inferred from public AIS reports; not proof.',
        });
      }
      return records;
    },

    getStats() {
      return {
        count: [..._anomalies.values()].filter(shown).length,
        kinds: kindCounts(),
        lastUpdate: _lastUpdate,
        error: _lastError,
        feedStatus: _feedStatus,
        provenance: VESSEL_ANOMALY_PROVENANCE,
        // Load-bearing: without an explicit boolean, layerFeedState reads the
        // source name as a fallback (src/data/feedState.js).
        fallback: false,
      };
    },
  };
  return layer;
}
