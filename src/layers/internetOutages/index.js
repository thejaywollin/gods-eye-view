import {
  formatDate,
  getLocale,
  formatNumber,
  msg,
  t,
} from '../../i18n/index.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { hexColor } from '../../render/color.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { translateFeedError } from '../../ui/statusText.js';
import { createOutageBoundaries } from './boundaries.js';
import {
  OUTAGE_PROVENANCE,
  OUTAGE_SEVERITY_BANDS,
  OUTAGE_SIGNALS,
  iodaDashboardUrl,
  severityBand,
} from './records.js';
export * from './records.js';
export { createInternetOutageSource } from './source.js';
export { createOutageBoundaries } from './boundaries.js';

export const INTERNET_OUTAGES_LAYER_ID = 'internet-outages';
export const INTERNET_OUTAGES_OVERLAY_SOURCE_ID = 'internet-outages';
const PICK_PREFIX = 'internet-outage:';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});
/** A severity band's name, in the page's language. */
export function severityLabel(id) {
  switch (id) {
    case 'severe':
      return t('Severe', { context: 'outage severity' });
    case 'major':
      return t('Major', { context: 'outage severity' });
    case 'moderate':
      return t('Moderate', { context: 'outage severity' });
    default:
      return t('Minor', { context: 'outage severity' });
  }
}
const SIGNAL_LABELS = Object.freeze({
  bgp: msg('BGP'),
  'ping-slash24': msg('Active probing'),
  'merit-nt': msg('Telescope'),
  gtr: msg('Google traffic'),
});
// Ongoing outages are shaded more strongly than ones that have ended.
const FILL_ALPHA = Object.freeze({ ongoing: 0.5, ended: 0.22 });
const OUTLINE_ALPHA = Object.freeze({ ongoing: 0.95, ended: 0.55 });
const EVENT_TIME = Object.freeze({
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

/** "45 min", "3 h 20 min", "2 d 4 h", in the page's language. */
export function formatOutageDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60)
    return t('{minutes} min', {
      context: 'duration',
      minutes: formatNumber(minutes),
    });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    const rest = minutes % 60;
    return rest
      ? t('{hours} h {minutes} min', {
          context: 'duration',
          hours: formatNumber(hours),
          minutes: formatNumber(rest),
        })
      : t('{hours} h', { context: 'duration', hours: formatNumber(hours) });
  }
  return t('{days} d {hours} h', {
    context: 'duration',
    days: formatNumber(Math.floor(hours / 24)),
    hours: formatNumber(hours % 24),
  });
}

/** "BGP and Active probing", joined as the page's language joins a list. */
const formatList = (items) =>
  new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items);

const signalName = (id) => (SIGNAL_LABELS[id] ? t(SIGNAL_LABELS[id]) : id);

/** Title and detail lines for an outage's card, in the page's language. */
export function describeOutage(outage, nowMs) {
  const title =
    outage.type === 'region' && outage.countryName
      ? t('{region}, {country}', {
          region: outage.name,
          country: outage.countryName,
        })
      : outage.name;
  const end = outage.ongoing ? nowMs : outage.until;
  const details = [
    t('{severity} Internet outage', {
      severity: severityLabel(outage.severity),
    }),
    t('Started {time}', { time: formatDate(outage.from, EVENT_TIME) }),
    outage.ongoing
      ? t('Ongoing for {duration}', {
          duration: formatOutageDuration(end - outage.from),
        })
      : t('Lasted {duration}, ended {time}', {
          duration: formatOutageDuration(end - outage.from),
          time: formatDate(outage.until, EVENT_TIME),
        }),
    t('Signals dropped: {signals}', {
      signals: formatList(outage.signals.map(({ id }) => signalName(id))),
    }),
  ];
  return { title, details };
}

const finiteOr = (value, fallback) =>
  Number.isFinite(value) ? value : fallback;

/** A proxy outage row checked and copied, or null. */
export function validOutage(row) {
  if (
    !row ||
    typeof row.id !== 'string' ||
    !['country', 'region'].includes(row.type) ||
    typeof row.code !== 'string' ||
    typeof row.name !== 'string' ||
    !Number.isFinite(row.from) ||
    !Number.isFinite(row.until) ||
    !Array.isArray(row.signals)
  )
    return null;
  return {
    id: row.id,
    type: row.type,
    code: row.code,
    name: row.name,
    countryCode: typeof row.countryCode === 'string' ? row.countryCode : null,
    countryName: typeof row.countryName === 'string' ? row.countryName : null,
    from: row.from,
    until: row.until,
    ongoing: row.ongoing === true,
    score: finiteOr(row.score, 0),
    severity: severityBand(row.severity).id,
    signals: row.signals
      .filter((signal) => typeof signal?.id === 'string')
      .map((signal) => ({
        id: signal.id,
        from: finiteOr(signal.from, row.from),
        until: finiteOr(signal.until, row.until),
        score: finiteOr(signal.score, 0),
        ongoing: signal.ongoing === true,
      })),
  };
}

/**
 * Internet Outages: countries and regions where IODA (Georgia Tech Internet
 * Intelligence Lab) detected a drop in Internet connectivity in the last
 * day, shaded by severity on their Natural Earth outlines.
 */
export function createInternetOutagesLayer({
  source,
  boundaries = createOutageBoundaries(),
  overlayHost = null,
  picking = null,
  pointer = null,
  openExternal = null,
  input = (viewer) => inputFor(viewer),
  now = () => Date.now(),
  drawOf: drawPort = drawOf,
  frameOf = findFrame,
} = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Internet outages require a snapshot source');
  let _viewer = null;
  let _enabled = false;
  let _fills = null;
  let _request = null;
  let _outages = new Map();
  let _anchors = new Map();
  let _unplaced = 0;
  let _lastUpdate = null;
  let _lastError = null;
  let _stale = false;
  let _clickHandler = null;
  let _selectedId = null;
  let _selectedCardId = null;
  const canSelect = () => Boolean(overlayHost && picking);

  const render = () => {
    if (_viewer) frameOf(_viewer)?.requestRender?.('internet-outages');
  };

  function rebuild(placed) {
    const items = [];
    // Countries first, so a region's shade draws over its country's.
    const ordered = [...placed].sort(
      (a, b) =>
        (a.outage.type === 'region') - (b.outage.type === 'region') ||
        a.outage.score - b.outage.score,
    );
    for (const { outage, polygons } of ordered) {
      const band = severityBand(outage.severity);
      const state = outage.ongoing ? 'ongoing' : 'ended';
      polygons.forEach(([outer, ...holes], part) => {
        if (!outer || outer.length < 3) return;
        const ring = (r) => r.map(([lon, lat]) => ({ lon, lat }));
        items.push({
          id: `${PICK_PREFIX}${outage.id}#${part}`,
          geometry: {
            kind: 'polygon',
            rings: [ring(outer), ...holes.map(ring)],
          },
          fill: hexColor(band.color, FILL_ALPHA[state]),
          outline: hexColor(band.color, OUTLINE_ALPHA[state]),
          outlineWidth: 1,
          height: 'clampGround',
        });
      });
    }
    _fills?.set(items);
    if (_selectedId && !_outages.has(_selectedId)) clearSelection();
    else if (_selectedId) publishCard();
    render();
  }

  function publishCard() {
    if (!canSelect()) return;
    const outage = _selectedId ? _outages.get(_selectedId) : null;
    const anchor = outage ? _anchors.get(outage.id) : null;
    if (!outage || !anchor) return clearSelection();
    const { title, details } = describeOutage(outage, now());
    const url = iodaDashboardUrl(outage);
    const card = {
      id: `internet-outage-card:${outage.id}`,
      selected: true,
      interactive: Boolean(openExternal),
      title,
      details,
      accent: severityBand(outage.severity).color,
      priority: Number.MAX_SAFE_INTEGER,
      gapPx: 15,
      verticalOnly: true,
      placement: 'above',
      stateless: true,
      horizonCull: true,
      position: fromDegrees(anchor.lon, anchor.lat, 0),
    };
    if (card.interactive) {
      card.accessibilityLabel = t('Open the IODA dashboard for {title}', {
        title,
      });
      card.activate = () => {
        openExternal(url);
        return true;
      };
    }
    _selectedCardId = card.id;
    overlayHost.setEntries(
      INTERNET_OUTAGES_OVERLAY_SOURCE_ID,
      [card],
      CARD_HOST_OPTIONS,
    );
    overlayHost.setVisible?.(INTERNET_OUTAGES_OVERLAY_SOURCE_ID, true);
  }

  function clearSelection() {
    _selectedId = null;
    _selectedCardId = null;
    overlayHost?.setEntries(
      INTERNET_OUTAGES_OVERLAY_SOURCE_ID,
      [],
      CARD_HOST_OPTIONS,
    );
  }

  /** The outage id a pick id names, or null. */
  function pickedOutageId(pickId) {
    if (typeof pickId !== 'string' || !pickId.startsWith(PICK_PREFIX))
      return null;
    const id = pickId.slice(PICK_PREFIX.length).replace(/#\d+$/, '');
    return _outages.has(id) ? id : null;
  }

  function select(id) {
    _selectedId = id;
    publishCard();
    render();
  }

  function installClicks() {
    if (!_viewer || !canSelect() || _clickHandler) return;
    picking.registerPickOwner?.(
      INTERNET_OUTAGES_LAYER_ID,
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
          cardHit.sourceId === INTERNET_OUTAGES_OVERLAY_SOURCE_ID &&
          cardHit.entryId === _selectedCardId &&
          openExternal
        ) {
          const outage = _outages.get(_selectedId);
          if (outage) openExternal(iodaDashboardUrl(outage));
        }
        return;
      }
      const picked = click.topHit;
      const pickId = picked ? (picking.resolvePickId(picked) ?? null) : null;
      const id = pickedOutageId(pickId);
      if (id) return select(id);
      if (
        pickId &&
        picking.isOwnedByOtherLayer(INTERNET_OUTAGES_LAYER_ID, pickId)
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
    picking?.unregisterPickOwner?.(INTERNET_OUTAGES_LAYER_ID);
  }

  function severityCounts() {
    const counts = Object.fromEntries(
      OUTAGE_SEVERITY_BANDS.map((band) => [band.id, 0]),
    );
    for (const outage of _outages.values()) counts[outage.severity] += 1;
    return counts;
  }

  const ongoingCount = () =>
    [..._outages.values()].filter(({ ongoing }) => ongoing).length;

  const layer = {
    id: INTERNET_OUTAGES_LAYER_ID,
    name: 'Internet Outages',
    icon: '📶',
    source: 'IODA (Georgia Tech)',
    provenance: OUTAGE_PROVENANCE,
    // The proxy refreshes from IODA every ten minutes.
    updateInterval: 10 * 60_000,

    init(viewer) {
      if (_viewer)
        throw new Error('Internet outages layer is already initialized');
      _viewer = viewer;
      // Drawn flat over tiles and terrain (a country-wide shade would streak
      // through 3D tiles if draped), and pickable so a click opens its card.
      _fills = drawPort(viewer).shapes({
        id: 'internet-outages:fills',
        clampTo: 'overlay',
        pickable: true,
        show: false,
      });
    },

    enable() {
      _enabled = true;
      if (_fills) _fills.show = true;
      installClicks();
      render();
    },

    disable() {
      _enabled = false;
      _request?.abort();
      _request = null;
      if (_fills) _fills.show = false;
      removeClicks();
      clearSelection();
      render();
    },

    async update(_viewerArg, { signal } = {}) {
      if (!_enabled || !_fills || signal?.aborted) return false;
      _request?.abort();
      const request = new AbortController();
      _request = request;
      const onAbort = () => request.abort(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      let snapshot;
      let placed;
      try {
        snapshot = await source.getSnapshot({ signal: request.signal });
        const outages = snapshot.outages.map(validOutage).filter(Boolean);
        placed = await Promise.all(
          outages.map(async (outage) => {
            const found = await boundaries.locate(outage);
            return found ? { outage, ...found } : { outage, polygons: null };
          }),
        );
      } catch (error) {
        if (request.signal.aborted || _request !== request || !_enabled)
          return false;
        console.warn('[Data:InternetOutages] Fetch error:', error);
        _lastError = error?.message || String(error);
        return error?.retryable !== false || _outages.size > 0;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        if (_request === request) _request = null;
      }
      if (request.signal.aborted || !_enabled) return false;
      _outages = new Map(placed.map(({ outage }) => [outage.id, outage]));
      _anchors = new Map(
        placed
          .filter(({ anchor }) => anchor)
          .map(({ outage, anchor }) => [outage.id, anchor]),
      );
      _unplaced = placed.filter(({ polygons }) => !polygons).length;
      rebuild(placed.filter(({ polygons }) => polygons));
      _lastUpdate = snapshot.fetchedAt ?? now();
      _stale = snapshot.stale;
      _lastError = null;
      return true;
    },

    destroy() {
      layer.disable();
      _fills?.dispose();
      _fills = null;
      _viewer = null;
      _outages = new Map();
      _anchors = new Map();
      _lastUpdate = null;
      _lastError = null;
    },

    getRowControls() {
      const counts = severityCounts();
      const parts = [];
      if (_outages.size)
        parts.push(
          t('{ongoing} ongoing of {total} in the last 24 h', {
            ongoing: formatNumber(ongoingCount()),
            total: formatNumber(_outages.size),
          }),
        );
      if (_unplaced)
        parts.push(
          t('{count} not on the map', { count: formatNumber(_unplaced) }),
        );
      if (_lastError) parts.push(translateFeedError(_lastError));
      return {
        chips: [],
        info: parts.join(' · '),
        infoTitle: t(
          'Countries and regions where IODA (Georgia Tech Internet Intelligence Lab) detected a drop in Internet connectivity in the last 24 hours, from BGP routing, active probing, the network telescope and Google traffic. Colour shows severity from IODA’s outage score, one step higher when two or more signals agree; ongoing outages are shaded darker. Click an area for its signals and a link to the IODA dashboard. A drop can be a power cut, a cable cut, a government shutdown or a measurement gap.',
        ),
        legend: [...OUTAGE_SEVERITY_BANDS].reverse().map((band) => ({
          label: severityLabel(band.id),
          color: band.color,
          count: counts[band.id],
        })),
      };
    },

    /** The outages as plain records, for Context and analyst reads. */
    getAnalystRecords(maxCount = Infinity) {
      if (!_enabled) return [];
      const records = [];
      for (const outage of _outages.values()) {
        if (records.length >= maxCount) break;
        const anchor = _anchors.get(outage.id);
        records.push({
          id: outage.id,
          // The first part's pick id, so a clicked area finds its record.
          key: `${PICK_PREFIX}${outage.id}#0`,
          name:
            outage.type === 'region' && outage.countryName
              ? `Internet outage: ${outage.name}, ${outage.countryName}`
              : `Internet outage: ${outage.name}`,
          ...(anchor ? { lat: anchor.lat, lon: anchor.lon } : {}),
          eventTime: outage.from,
          endTime: outage.ongoing ? null : outage.until,
          ongoing: outage.ongoing,
          severity: outage.severity,
          iodaScore: outage.score,
          signalsDropped: outage.signals.map(
            ({ id }) => OUTAGE_SIGNALS.find((s) => s.id === id)?.english ?? id,
          ),
          url: iodaDashboardUrl(outage),
        });
      }
      return records;
    },

    getStats() {
      return {
        count: _outages.size,
        ongoing: ongoingCount(),
        unplaced: _unplaced,
        severities: severityCounts(),
        lastUpdate: _lastUpdate,
        error: _lastError,
        stale: _stale,
        provenance: OUTAGE_PROVENANCE,
        // Load-bearing: without an explicit boolean, layerFeedState reads the
        // source name as a fallback (src/data/feedState.js).
        fallback: false,
      };
    },
  };
  return layer;
}
