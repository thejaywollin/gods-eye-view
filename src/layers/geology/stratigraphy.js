import { formatNumber, msg, t, tn } from '../../i18n/index.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { inputFor } from '../../input/dispatcher.js';
import { GEOLOGIC_PERIODS, formatAgeRange, periodById } from './timescale.js';

export const STRATIGRAPHY_LAYER_ID = 'stratigraphy';
export const STRATIGRAPHY_OVERLAY_SOURCE_ID = 'stratigraphy';
const PIN_ID = 'stratigraphy:probe';
const CARD_HOST_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 1,
  moving: false,
});
const MAX_CARD_LINES = 12;
const PIN_COLOR = '#ffd166';

/** A drill-core pin: a striped column on a stem, as an SVG data URL. */
export function stratigraphyPinImage() {
  const bands = ['#f9f97f', '#7fc64e', '#34b2c9', '#f04028', '#cb8c37'];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="144" viewBox="0 0 24 36">` +
    `<rect x="5" y="1" width="14" height="24" rx="2" fill="#10151d" stroke="#ffffff" stroke-width="1.6"/>` +
    bands
      .map(
        (color, i) =>
          `<rect x="6.5" y="${2.5 + i * 4.4}" width="11" height="4.4" fill="${color}"/>`,
      )
      .join('') +
    `<path d="M12 25v10" stroke="#ffffff" stroke-width="2"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const thicknessText = (unit) => {
  const max = unit.maxThicknessM;
  const min = unit.minThicknessM;
  if (!Number.isFinite(max) || max <= 0) return '';
  if (Number.isFinite(min) && min > 0 && min !== max)
    return `${formatNumber(min)}–${formatNumber(max)} m`;
  return t('up to {metres} m', { metres: formatNumber(max) });
};

const unitName = (unit) => unit.name || unit.formation || t('Unnamed unit');

/** Card lines do not wrap: break text at words into at most `maxLines` lines of `width` characters, the last one ending in … when cut. */
export function wrapLines(value, maxLines, width = 56) {
  const words = String(value ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= width || !line) {
      line = next.length > width ? `${next.slice(0, width - 1)}…` : next;
      continue;
    }
    lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  else if (lines.length === maxLines && line) {
    const last = lines[maxLines - 1];
    lines[maxLines - 1] =
      last.length >= width - 1 ? `${last.slice(0, width - 2)}…` : `${last}…`;
  }
  return lines;
}

/** The row list line for one unit: lithology and thickness after its name. */
export function describeUnitLine(unit) {
  return [
    unitName(unit),
    unit.lithology.slice(0, 2).join(', '),
    thicknessText(unit),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Totals over a column: thickness of its units, fossils, its age span. */
export function columnSummary(units) {
  let thickness = 0;
  let fossils = 0;
  let oldest = null;
  for (const unit of units) {
    if (Number.isFinite(unit.maxThicknessM)) thickness += unit.maxThicknessM;
    fossils += unit.fossilOccurrences || 0;
    if (
      Number.isFinite(unit.baseMa) &&
      (oldest === null || unit.baseMa > oldest)
    )
      oldest = unit.baseMa;
  }
  return { thickness, fossils, oldest, count: units.length };
}

/** The card for the probe: the map unit at the point and the column summary. */
export function describeProbe(probe) {
  const map = probe.mapUnit;
  const summary = columnSummary(probe.units);
  const details = [];
  if (map) {
    const interval =
      map.topInterval &&
      map.baseInterval &&
      map.topInterval !== map.baseInterval
        ? `${map.baseInterval}–${map.topInterval}`
        : map.topInterval || map.baseInterval;
    details.push(
      [interval, formatAgeRange(map.topMa, map.baseMa)]
        .filter(Boolean)
        .join(' · '),
    );
    if (map.stratName && map.stratName !== map.name)
      details.push(...wrapLines(map.stratName, 1));
    if (map.lithology) details.push(...wrapLines(map.lithology, 2));
    if (map.description) details.push(...wrapLines(map.description, 3));
  } else details.push(t('No geologic map covers this point'));
  if (summary.count) {
    details.push(
      [
        probe.columnName ? t('Column: {name}', { name: probe.columnName }) : '',
        tn(summary.count, '{count} unit', '{count} units', {
          count: formatNumber(summary.count),
        }),
        summary.thickness > 0
          ? t('{metres} m thick', {
              metres: formatNumber(Math.round(summary.thickness)),
            })
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    );
    if (Number.isFinite(summary.oldest))
      details.push(
        t('Record reaches back {age}', { age: formatAgeRange(summary.oldest) }),
      );
    if (summary.fossils > 0)
      details.push(
        tn(
          summary.fossils,
          '{count} fossil occurrence in the column',
          '{count} fossil occurrences in the column',
          {
            count: formatNumber(summary.fossils),
          },
        ),
      );
  } else
    details.push(
      t(
        'No Macrostrat column here (mostly North America, New Zealand and parts of the oceans)',
      ),
    );
  return {
    title:
      map?.name ||
      t('Geology at {lat}, {lon}', {
        lat: probe.lat.toFixed(3),
        lon: probe.lon.toFixed(3),
      }),
    details: details.filter(Boolean).slice(0, MAX_CARD_LINES),
    accent: map?.color || periodById(map?.period)?.color || PIN_COLOR,
  };
}

/** The card for one unit of the column. */
export function describeUnit(unit) {
  const interval =
    unit.baseInterval &&
    unit.topInterval &&
    unit.baseInterval !== unit.topInterval
      ? `${unit.baseInterval}–${unit.topInterval}`
      : unit.topInterval || unit.baseInterval;
  const period = periodById(unit.period);
  const hierarchy = [
    unit.member ? t('{name} Member', { name: unit.member }) : '',
    unit.formation ? t('{name} Formation', { name: unit.formation }) : '',
    unit.group ? t('{name} Group', { name: unit.group }) : '',
  ].filter(Boolean);
  return {
    title: unitName(unit),
    details: [
      [
        period ? t(period.label) : '',
        interval,
        formatAgeRange(unit.topMa, unit.baseMa),
      ]
        .filter(Boolean)
        .join(' · '),
      hierarchy.join(' › '),
      unit.lithology.length
        ? t('Lithology: {list}', { list: unit.lithology.join(', ') })
        : '',
      unit.environments.length
        ? t('Environment: {list}', { list: unit.environments.join(', ') })
        : '',
      thicknessText(unit),
      unit.fossilOccurrences > 0
        ? tn(
            unit.fossilOccurrences,
            '{count} fossil occurrence',
            '{count} fossil occurrences',
            {
              count: formatNumber(unit.fossilOccurrences),
            },
          )
        : '',
      unit.outcrop === 'surface' ? t('Exposed at the surface') : '',
    ].filter(Boolean),
    accent: period?.color ?? PIN_COLOR,
  };
}

/**
 * Stratigraphy: a probe. While it is on, a click on the ground drills a
 * point: Macrostrat's geologic map unit there, and its stratigraphic
 * column, youngest unit first, listed in the layer's row. Choosing a unit
 * shows its lithology, environment, thickness and fossils on the card.
 */
export function createStratigraphyLayer({
  source,
  overlayHost = null,
  picking = null,
  pointer = null,
  input = (viewer) => inputFor(viewer),
} = {}) {
  if (typeof source?.getColumnAt !== 'function')
    throw new TypeError('Stratigraphy requires a column source');
  let _viewer = null;
  let _enabled = false;
  let _pins = null;
  let _request = null;
  let _probe = null;
  let _loading = false;
  let _lastError = null;
  let _lastUpdate = null;
  let _selectedUnitId = null;
  let _clickHandler = null;
  let _rowListener = null;
  const _pinImage = stratigraphyPinImage();

  const render = () => {
    if (_viewer) findFrame(_viewer)?.requestRender('stratigraphy');
  };
  const notifyRow = () => _rowListener?.();

  function showPin(lat, lon) {
    if (!_pins) return;
    _pins.set([
      {
        id: PIN_ID,
        pos: fromDegrees(lon, lat),
        image: _pinImage,
        size: [20, 30],
        anchor: 'bottom',
        height: 'clampGround',
        disableDepthTest: Number.POSITIVE_INFINITY,
        show: true,
      },
    ]);
  }

  function clearProbe() {
    _request?.abort();
    _request = null;
    _probe = null;
    _loading = false;
    _selectedUnitId = null;
    _pins?.set([]);
    overlayHost?.setEntries(
      STRATIGRAPHY_OVERLAY_SOURCE_ID,
      [],
      CARD_HOST_OPTIONS,
    );
    notifyRow();
    render();
  }

  function publishCard() {
    if (!overlayHost || !_probe) return;
    const unit = _selectedUnitId
      ? _probe.units.find((entry) => entry.id === _selectedUnitId)
      : null;
    const { title, details, accent } = unit
      ? describeUnit(unit)
      : describeProbe(_probe);
    overlayHost.setEntries(
      STRATIGRAPHY_OVERLAY_SOURCE_ID,
      [
        {
          id: `stratigraphy-card:${unit ? unit.id : 'probe'}`,
          selected: true,
          title,
          details: details.slice(0, MAX_CARD_LINES),
          accent,
          priority: Number.MAX_SAFE_INTEGER,
          gapPx: 34,
          verticalOnly: true,
          placement: 'above',
          stateless: true,
          horizonCull: true,
          position: fromDegrees(_probe.lon, _probe.lat),
        },
      ],
      CARD_HOST_OPTIONS,
    );
    overlayHost.setVisible?.(STRATIGRAPHY_OVERLAY_SOURCE_ID, true);
    render();
  }

  async function probe(lat, lon) {
    _request?.abort();
    const request = new AbortController();
    _request = request;
    _loading = true;
    _lastError = null;
    _selectedUnitId = null;
    showPin(lat, lon);
    overlayHost?.setEntries(
      STRATIGRAPHY_OVERLAY_SOURCE_ID,
      [],
      CARD_HOST_OPTIONS,
    );
    notifyRow();
    render();
    try {
      const result = await source.getColumnAt(lat, lon, {
        signal: request.signal,
      });
      if (request.signal.aborted || _request !== request || !_enabled) return;
      _probe = result;
      _lastUpdate = Date.now();
      _lastError = result.partial
        ? msg('Part of the Macrostrat answer is missing')
        : null;
      publishCard();
    } catch (error) {
      if (request.signal.aborted || _request !== request || !_enabled) return;
      console.warn('[Data:Stratigraphy] Fetch error:', error);
      _lastError = error?.message || msg('Macrostrat unavailable');
    } finally {
      if (_request === request) {
        _request = null;
        _loading = false;
        notifyRow();
      }
    }
  }

  function installClickHandler() {
    if (_clickHandler || !_viewer) return;
    let clicks = null;
    try {
      clicks = input(_viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    _clickHandler = clicks.onClick((click) => {
      if (!_enabled) return;
      if (pointer && !pointer.isPointerFree()) return;
      // A card or label on top, or anything another layer drew, is that
      // layer's click: only bare ground is drilled.
      if (picking?.clickCard?.(click)) return;
      if (picking?.isUnderOtherCard?.(click)) return;
      if (click.topHit && !click.surface) {
        const pickId = picking?.resolvePickId?.(click.topHit) ?? click.id;
        if (pickId !== PIN_ID) return;
      }
      let ground = null;
      try {
        ground = click.ground?.() ?? null;
      } catch {
        ground = null;
      }
      const at = ground ? toLonLatH(ground) : null;
      if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lon)) return;
      probe(at.lat, at.lon);
    });
  }

  function removeClickHandler() {
    _clickHandler?.();
    _clickHandler = null;
  }

  function periodLegend() {
    if (!_probe) return [];
    const counts = new Map();
    for (const unit of _probe.units)
      if (unit.period)
        counts.set(unit.period, (counts.get(unit.period) ?? 0) + 1);
    return GEOLOGIC_PERIODS.filter((period) => counts.has(period.id)).map(
      (period) => ({
        label: t(period.label),
        color: period.color,
        count: counts.get(period.id),
        blurb: tn(counts.get(period.id), '{count} unit', '{count} units', {
          count: formatNumber(counts.get(period.id)),
        }),
      }),
    );
  }

  const layer = {
    id: STRATIGRAPHY_LAYER_ID,
    name: 'Stratigraphy',
    icon: '🪨',
    source: 'Macrostrat',
    updateInterval: 0,

    init(viewer) {
      if (_viewer) throw new Error('Stratigraphy layer is already initialized');
      _viewer = viewer;
      _pins = drawOf(viewer).icons({ id: 'stratigraphy:pin', show: false });
    },

    enable() {
      _enabled = true;
      if (_pins) _pins.show = true;
      installClickHandler();
      notifyRow();
      render();
    },

    disable() {
      _enabled = false;
      removeClickHandler();
      clearProbe();
      if (_pins) _pins.show = false;
      render();
    },

    async update() {
      return true;
    },

    destroy() {
      layer.disable();
      _pins?.dispose();
      _pins = null;
      _viewer = null;
      _rowListener = null;
    },

    /** `{ lat, lon }` drills that point; `{ unitId }` selects a unit (null for the summary); `{ clear: true }` removes the probe. */
    getParams() {
      return _probe
        ? { lat: _probe.lat, lon: _probe.lon, unitId: _selectedUnitId }
        : {};
    },

    setParams(params = {}) {
      if (params.clear === true) {
        clearProbe();
        return true;
      }
      if (Number.isFinite(params.lat) && Number.isFinite(params.lon)) {
        if (Math.abs(params.lat) > 90 || Math.abs(params.lon) > 180)
          return false;
        if (_enabled) probe(params.lat, params.lon);
        return true;
      }
      if ('unitId' in params && _probe) {
        const next =
          params.unitId &&
          _probe.units.some((unit) => unit.id === params.unitId)
            ? params.unitId === _selectedUnitId
              ? null
              : params.unitId
            : null;
        _selectedUnitId = next;
        publishCard();
        notifyRow();
        return true;
      }
      return true;
    },

    setRowControlsListener(listener) {
      _rowListener = listener;
    },

    getRowControls() {
      const units = _probe?.units ?? [];
      const info = _loading
        ? t('Drilling…')
        : _probe
          ? [
              _probe.mapUnit?.name || t('No geologic map unit'),
              _probe.columnName,
              units.length
                ? tn(units.length, '{count} unit', '{count} units', {
                    count: formatNumber(units.length),
                  })
                : t('No column here'),
            ]
              .filter(Boolean)
              .join(' · ')
          : t('Click the ground to see the rock column beneath it');
      return {
        chips: _probe
          ? [
              {
                id: 'summary',
                label: t('Summary'),
                active: _selectedUnitId === null,
                params: { unitId: null },
              },
              { id: 'clear', label: t('Clear'), params: { clear: true } },
            ]
          : [],
        legend: periodLegend(),
        info,
        infoTitle: t(
          'Macrostrat geologic map unit and stratigraphic column at the point you click, youngest rock at the top. Choose a unit for its lithology, depositional environment, thickness and fossil count. Columns cover North America in detail and some other regions; the geologic map covers most of the world. Data CC BY 4.0, Macrostrat.',
        ),
        list: units.length
          ? {
              ariaLabel: t('Stratigraphic column, youngest unit first'),
              items: units.map((unit, index) => ({
                id: unit.id,
                ordinal: index + 1,
                lead: formatAgeRange(unit.topMa, unit.baseMa),
                text: describeUnitLine(unit),
                active: unit.id === _selectedUnitId,
                params: { unitId: unit.id },
              })),
            }
          : null,
      };
    },

    getStats() {
      return {
        count: _probe?.units.length ?? 0,
        lastUpdate: _lastUpdate,
        stale: false,
        error: _lastError,
      };
    },

    getAnalystRecords(maxCount = 200) {
      if (!_enabled || !_probe) return [];
      return _probe.units.slice(0, maxCount).map((unit) => ({
        id: unit.id,
        name: unit.name,
        topMa: unit.topMa,
        baseMa: unit.baseMa,
        period: unit.period,
        lithology: unit.lithology,
        maxThicknessM: unit.maxThicknessM,
        fossilOccurrences: unit.fossilOccurrences,
      }));
    },
  };
  return layer;
}
