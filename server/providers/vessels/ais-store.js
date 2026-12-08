import { isRecognizedAisEnvelope } from '../../../src/data/aisStreamAdapter.js';
import {
  aisClassOf,
  callSignText,
  draughtMetres,
  navStatusCode,
} from '../../../src/data/aisFields.js';
import {
  aidToNavigationTypeName,
  isAidToNavigation,
} from '../../../src/data/vesselTypes.js';
export const AISSTREAM_CACHE_MAX = 50000;
export const AISSTREAM_STALE_MS = 30 * 60 * 1000;
// Per-MMSI recent-path ring buffers (PRD WS-F F3). Float32 lat/lon (~1m
// precision, fine for 25m thinning) + Uint32 epoch seconds ≈ 12B/sample;
// 64 samples × 50k MMSIs worst case ≈ 38MB. Tracks exist only while the dev
// server runs — this is "recent path", not voyage history.
const AIS_TRACK_SAMPLES = 64;
const AIS_TRACK_MIN_GAP_SEC = 30;
const AIS_TRACK_MIN_MOVE_M = 25;
// A coarser per-MMSI history for the vessel card's activity line and speed
// sparkline: one sample every five minutes whether or not the ship moved, so
// a ship at anchor still has a history. 48 samples (four hours) of Float32
// lat/lon, Uint32 time and Uint16 speed ≈ 670B a ship, allocated on its
// second sample like the track.
const AIS_HISTORY_SAMPLES = 48;
const AIS_HISTORY_MIN_GAP_SEC = 300;
/** Uint16 tenths of a knot; this code is "no speed reported". */
const AIS_SOG_NONE = 0xffff;
/** @type {Map<string,object>} */
const _aisStreamVessels = new Map();
/** @type {Map<string,object>} */
const _aisStreamStatic = new Map();
/** @type {Map<string,{lats:Float32Array,lons:Float32Array,times:Uint32Array,head:number,len:number}>} mmsi -> track ring buffer */
const _aisStreamTracks = new Map();
/** @type {Map<string,{lat:number,lon:number,epochSec:number}>} mmsi -> first fix awaiting second (lazy buffer allocation) */
const _aisStreamTrackPending = new Map();
/** @type {Map<string,{lats:Float32Array,lons:Float32Array,times:Uint32Array,sogs:Uint16Array,head:number,len:number}>} mmsi -> activity history */
const _aisStreamHistory = new Map();
/** @type {Map<string,{lat:number,lon:number,epochSec:number,sog:number|null}>} mmsi -> first history sample awaiting a second */
const _aisStreamHistoryPending = new Map();
// Position reports a ship sends of itself: the fixes the anomaly tracker reads.
const AIS_SHIP_POSITION_MESSAGES = new Set([
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
]);
/** @type {((fix: object) => void)|null} */
let _aisFixObserver = null;

/**
 * Hand every ship position report the store takes to `observer` as
 * `{mmsi, lat, lon, t, sog, navStatus, type, name, kind}` (`t` epoch
 * seconds), or stop with null. One observer: the vessel anomaly tracker
 * (./anomalies.js). It is called after the store has the row, and an
 * observer that throws does not lose the report.
 * @param {((fix: object) => void)|null} observer
 */
export function setAisFixObserver(observer) {
  _aisFixObserver = typeof observer === 'function' ? observer : null;
}

/**
 * Store one parsed AIS envelope.
 *
 * The return value is the feed's ONLY liveness proof, so it is true strictly
 * when the envelope carried a real AIS record. Malformed frames and error
 * envelopes never reach here — the adapter classifies those — and a JSON
 * object without an MMSI proves nothing about the feed.
 *
 * @param {Object} envelope Parsed, non-error AIS envelope.
 * @returns {boolean} True when an AIS record was recognised.
 */
export function ingestAisStreamEnvelope(envelope) {
  // Single shared recognition rule (also used by the adapter's tests), so the
  // liveness predicate that ships is the one under test. An envelope carrying
  // only an MMSI is not proof the feed works.
  if (!isRecognizedAisEnvelope(envelope)) return false;

  const messageType = envelope?.MessageType;
  const message = envelope?.Message?.[messageType] || {};
  const metadata = envelope?.MetaData || envelope?.Metadata || {};
  const mmsi = stringValue(
    metadata.MMSI ?? message.UserID ?? message.UserId ?? message.Mmsi,
  );
  if (!mmsi) return false;

  if (messageType === 'ShipStaticData' || messageType === 'StaticDataReport') {
    const previous = _aisStreamStatic.get(mmsi) || {};
    const live = _aisStreamVessels.get(mmsi);
    const liveName = live?.name === `MMSI ${mmsi}` ? '' : live?.name;
    const fields =
      messageType === 'StaticDataReport'
        ? {
            Name:
              message.ReportA?.Valid === false
                ? undefined
                : message.ReportA?.Name,
            Type:
              message.ReportB?.Valid === false
                ? undefined
                : message.ReportB?.ShipType,
            Dimension:
              message.ReportB?.Valid === false
                ? undefined
                : message.ReportB?.Dimension,
          }
        : message;
    if (messageType === 'StaticDataReport' && message.ReportB?.Valid !== false)
      fields.CallSign = message.ReportB?.CallSign;
    const dimensions = aisDimensions(fields.Dimension);
    // Static reports may be partial (including Class B's separate A/B parts).
    // Keep known values in the cache as well as in the current live row.
    const staticData = {
      // The envelope repeats a cached name even on Class B's type-only part.
      // Only an actual static name report replaces a known live name.
      name:
        stringValue(fields.Name ?? fields.ShipName) ||
        liveName ||
        previous.name ||
        stringValue(metadata.ShipName),
      type:
        staticCode(fields.Type ?? fields.ShipType) ||
        staticCode(live?.type) ||
        staticCode(previous.type) ||
        '',
      destination:
        stringValue(fields.Destination) ||
        live?.destination ||
        previous.destination ||
        '',
      imo:
        staticCode(fields.ImoNumber ?? fields.IMO) ||
        staticCode(live?.imo) ||
        staticCode(previous.imo) ||
        '',
      length: dimensions.length ?? live?.length ?? previous.length ?? null,
      beam: dimensions.beam ?? live?.beam ?? previous.beam ?? null,
      // Card-only fields (see aisVesselDetail): kept apart from the rows.
      callSign:
        callSignText(fields.CallSign ?? message.ReportB?.CallSign) ||
        previous.callSign ||
        '',
      draughtM:
        draughtMetres(fields.MaximumStaticDraught) ?? previous.draughtM ?? null,
      eta: validEta(fields.Eta) || previous.eta || null,
      aisClass: aisClassOf(messageType) || previous.aisClass || null,
    };
    _aisStreamStatic.set(mmsi, staticData);
    mergeAisStaticIntoLiveVessel(mmsi, staticData);
    // AISStream repeats the last known position in a static message's
    // MetaData, but the message has no speed, course or heading and is not a
    // new fix. Rebuilding a tracked vessel from it would blank its motion and
    // restamp its position time, so only merge the static fields.
    if (_aisStreamVessels.has(mmsi)) return true;
  }

  const lat = numberValue(
    metadata.latitude ?? metadata.Latitude ?? message.Latitude,
  );
  const lon = numberValue(
    metadata.longitude ?? metadata.Longitude ?? message.Longitude,
  );
  // A positionless but well-formed record (static data) is still the feed
  // delivering AIS traffic, so it counts as liveness.
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return true;

  const staticData = _aisStreamStatic.get(mmsi) || {};
  const aidReport = messageType === 'AidsToNavigationReport';
  const previousRow = _aisStreamVessels.get(mmsi);
  const shipReport = AIS_SHIP_POSITION_MESSAGES.has(messageType);
  // Class B reports carry no navigational status: theirs stays unknown.
  const navStatus = shipReport
    ? navStatusCode(message.NavigationalStatus)
    : (previousRow?.navStatus ?? null);
  const aisClass =
    aisClassOf(messageType) ||
    previousRow?.aisClass ||
    staticData.aisClass ||
    null;
  _aisStreamVessels.set(mmsi, {
    lat,
    lon,
    name:
      (aidReport && aidNameFromAis(message)) ||
      vesselNameFromAis(metadata, message, staticData) ||
      `MMSI ${mmsi}`,
    mmsi,
    imo: stringValue(message.ImoNumber ?? message.IMO ?? staticData.imo),
    // An aid-to-navigation report's type is the kind of aid (0 to 31), not
    // a ship type: it is carried as the aid's name ("Cardinal Mark N").
    type: aidReport
      ? aidToNavigationTypeName(message.Type)
      : vesselTypeFromAis(message, staticData),
    destination: stringValue(message.Destination ?? staticData.destination),
    length: staticData.length ?? null,
    beam: staticData.beam ?? null,
    speed: normalizedSpeedOverGround(message.Sog ?? message.SOG),
    course: normalizedCourseOverGround(message.Cog ?? message.COG),
    heading: normalizedHeading(message.TrueHeading ?? message.Heading),
    last_position_UTC: normalizeAisTimestamp(
      metadata.time_utc ?? metadata.TimeUtc,
    ),
    // Use the AIS message's own report time, not server ingest wall-clock —
    // trail spacing and dead reckoning depend on true fix epochs.
    last_position_epoch: aisEpochSeconds(metadata.time_utc ?? metadata.TimeUtc),
    // A virtual aid is broadcast where nothing physical stands. Only such a
    // row carries the field, so ship rows stay their size.
    ...(aidReport && message.VirtualAtoN === true && { virtual: true }),
    // Ships only: an aid's row stays its size.
    ...(!aidReport && { navStatus, aisClass }),
    // What only the card asks for (aisVesselDetail); never in the rows.
    _detail: shipReport
      ? {
          rateOfTurn: integerOrNull(message.RateOfTurn),
          positionAccuracy:
            typeof message.PositionAccuracy === 'boolean'
              ? message.PositionAccuracy
              : null,
          heardAt: Date.now(),
        }
      : previousRow?._detail || null,
    _updatedAt: Date.now(),
  });

  appendAisTrackSample(
    mmsi,
    lat,
    lon,
    aisEpochSeconds(metadata.time_utc ?? metadata.TimeUtc),
  );
  if (shipReport)
    appendAisHistorySample(
      mmsi,
      lat,
      lon,
      aisEpochSeconds(metadata.time_utc ?? metadata.TimeUtc),
      _aisStreamVessels.get(mmsi).speed,
    );

  if (_aisFixObserver && AIS_SHIP_POSITION_MESSAGES.has(messageType)) {
    const row = _aisStreamVessels.get(mmsi);
    try {
      _aisFixObserver({
        mmsi,
        lat,
        lon,
        t: row.last_position_epoch,
        sog: row.speed,
        navStatus: Number.isInteger(message.NavigationalStatus)
          ? message.NavigationalStatus
          : null,
        type: row.type,
        name: row.name,
        kind: isAidToNavigation(row) ? 'aid' : null,
      });
    } catch (error) {
      console.warn('[AISStream] fix observer failed', error?.message || '');
    }
  }

  pruneAisStreamCache();
  return true;
}

/**
 * Parses an AISStream UTC timestamp into epoch seconds (fallback: now).
 */
function aisEpochSeconds(value) {
  const ms = Date.parse(normalizeAisTimestamp(value));
  return Number.isFinite(ms)
    ? Math.floor(ms / 1000)
    : Math.floor(Date.now() / 1000);
}

/**
 * Appends a thinned position sample to a vessel's track ring buffer.
 * Buffers allocate lazily on the second fix (most MMSIs are seen once);
 * samples are kept only when >=AIS_TRACK_MIN_GAP_SEC and
 * >=AIS_TRACK_MIN_MOVE_M from the previous stored sample, so anchored
 * vessels collapse to a single point.
 */
function appendAisTrackSample(mmsi, lat, lon, epochSec) {
  let track = _aisStreamTracks.get(mmsi);
  if (!track) {
    const pending = _aisStreamTrackPending.get(mmsi);
    if (!pending) {
      _aisStreamTrackPending.set(mmsi, { lat, lon, epochSec });
      return;
    }
    if (epochSec - pending.epochSec < AIS_TRACK_MIN_GAP_SEC) return;
    if (
      approxMetersBetween(pending.lat, pending.lon, lat, lon) <
      AIS_TRACK_MIN_MOVE_M
    )
      return;
    track = {
      lats: new Float32Array(AIS_TRACK_SAMPLES),
      lons: new Float32Array(AIS_TRACK_SAMPLES),
      times: new Uint32Array(AIS_TRACK_SAMPLES),
      head: 0,
      len: 0,
    };
    _aisStreamTracks.set(mmsi, track);
    _aisStreamTrackPending.delete(mmsi);
    writeAisTrackSample(track, pending.lat, pending.lon, pending.epochSec);
    writeAisTrackSample(track, lat, lon, epochSec);
    return;
  }

  const lastIdx = (track.head - 1 + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  const lastEpoch = track.times[lastIdx];
  if (epochSec - lastEpoch < AIS_TRACK_MIN_GAP_SEC) return;
  if (
    approxMetersBetween(track.lats[lastIdx], track.lons[lastIdx], lat, lon) <
    AIS_TRACK_MIN_MOVE_M
  )
    return;
  writeAisTrackSample(track, lat, lon, epochSec);
}

function writeAisTrackSample(track, lat, lon, epochSec) {
  track.lats[track.head] = lat;
  track.lons[track.head] = lon;
  track.times[track.head] = epochSec;
  track.head = (track.head + 1) % AIS_TRACK_SAMPLES;
  track.len = Math.min(track.len + 1, AIS_TRACK_SAMPLES);
}

/**
 * Reads a vessel's accumulated track in chronological order.
 * @returns {Array<{lat:number,lon:number,t:number}>}
 */
export function readAisTrack(mmsi) {
  const track = _aisStreamTracks.get(mmsi);
  if (!track || !track.len) return [];
  const samples = [];
  const start =
    (track.head - track.len + AIS_TRACK_SAMPLES) % AIS_TRACK_SAMPLES;
  for (let i = 0; i < track.len; i++) {
    const idx = (start + i) % AIS_TRACK_SAMPLES;
    samples.push({
      lat: track.lats[idx],
      lon: track.lons[idx],
      t: track.times[idx],
    });
  }
  return samples;
}

/**
 * Appends a five-minute sample to a ship's activity history. Unlike the
 * track, a ship that has not moved still gets its sample: the card's
 * "anchored for 3 h" and its speed sparkline read from here.
 */
function appendAisHistorySample(mmsi, lat, lon, epochSec, sog) {
  let history = _aisStreamHistory.get(mmsi);
  if (!history) {
    const pending = _aisStreamHistoryPending.get(mmsi);
    if (!pending) {
      _aisStreamHistoryPending.set(mmsi, { lat, lon, epochSec, sog });
      return;
    }
    if (epochSec - pending.epochSec < AIS_HISTORY_MIN_GAP_SEC) return;
    history = {
      lats: new Float32Array(AIS_HISTORY_SAMPLES),
      lons: new Float32Array(AIS_HISTORY_SAMPLES),
      times: new Uint32Array(AIS_HISTORY_SAMPLES),
      sogs: new Uint16Array(AIS_HISTORY_SAMPLES),
      head: 0,
      len: 0,
    };
    _aisStreamHistory.set(mmsi, history);
    _aisStreamHistoryPending.delete(mmsi);
    writeAisHistorySample(history, pending);
    writeAisHistorySample(history, { lat, lon, epochSec, sog });
    return;
  }
  const lastIdx =
    (history.head - 1 + AIS_HISTORY_SAMPLES) % AIS_HISTORY_SAMPLES;
  if (epochSec - history.times[lastIdx] < AIS_HISTORY_MIN_GAP_SEC) return;
  writeAisHistorySample(history, { lat, lon, epochSec, sog });
}

function writeAisHistorySample(history, { lat, lon, epochSec, sog }) {
  history.lats[history.head] = lat;
  history.lons[history.head] = lon;
  history.times[history.head] = epochSec;
  history.sogs[history.head] = Number.isFinite(sog)
    ? Math.min(AIS_SOG_NONE - 1, Math.round(sog * 10))
    : AIS_SOG_NONE;
  history.head = (history.head + 1) % AIS_HISTORY_SAMPLES;
  history.len = Math.min(history.len + 1, AIS_HISTORY_SAMPLES);
}

/**
 * A ship's activity history in time order: `{lat, lon, t, sog}` with `t`
 * epoch seconds and `sog` knots or null. A ship heard once has its one
 * sample.
 * @returns {Array<{lat:number,lon:number,t:number,sog:number|null}>}
 */
export function readAisHistory(mmsi) {
  const history = _aisStreamHistory.get(mmsi);
  if (!history || !history.len) {
    const pending = _aisStreamHistoryPending.get(mmsi);
    return pending
      ? [
          {
            lat: pending.lat,
            lon: pending.lon,
            t: pending.epochSec,
            sog: Number.isFinite(pending.sog) ? pending.sog : null,
          },
        ]
      : [];
  }
  const samples = [];
  const start =
    (history.head - history.len + AIS_HISTORY_SAMPLES) % AIS_HISTORY_SAMPLES;
  for (let i = 0; i < history.len; i++) {
    const idx = (start + i) % AIS_HISTORY_SAMPLES;
    const sog = history.sogs[idx];
    samples.push({
      lat: history.lats[idx],
      lon: history.lons[idx],
      t: history.times[idx],
      sog: sog === AIS_SOG_NONE ? null : sog / 10,
    });
  }
  return samples;
}

/**
 * Everything the store knows of one vessel for its card: the row's fields
 * plus the ones the rows leave out (call sign, draught, ETA as AIS sent it,
 * rate of turn, position accuracy). Null when the vessel is not in the store.
 * @param {string} mmsi
 */
export function aisVesselDetail(mmsi) {
  const row = _aisStreamVessels.get(String(mmsi));
  if (!row) return null;
  const staticData = _aisStreamStatic.get(String(mmsi)) || {};
  const { _updatedAt, _detail, ...shown } = row;
  return {
    ...shown,
    callSign: staticData.callSign || '',
    draughtM: staticData.draughtM ?? null,
    eta: staticData.eta || null,
    rateOfTurn: _detail?.rateOfTurn ?? null,
    positionAccuracy: _detail?.positionAccuracy ?? null,
  };
}

/** Equirectangular distance approximation — plenty for 25m thinning. */
function approxMetersBetween(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * 111320;
  const dLon =
    (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function mergeAisStaticIntoLiveVessel(mmsi, staticData) {
  const existing = _aisStreamVessels.get(mmsi);
  if (!existing) return;
  if (staticData.name) existing.name = staticData.name;
  if (staticData.type) existing.type = staticData.type;
  if (staticData.destination) existing.destination = staticData.destination;
  if (staticData.imo) existing.imo = staticData.imo;
  if (staticData.length) existing.length = staticData.length;
  if (staticData.beam) existing.beam = staticData.beam;
  if (staticData.aisClass && !existing.aisClass && 'navStatus' in existing)
    existing.aisClass = staticData.aisClass;
}

/**
 * A static report's hull size from its AIS dimensions: the antenna's
 * distances to bow (A), stern (B), port (C) and starboard (D), in metres.
 * Zero is AIS's "not available", so a side missing its two parts has none.
 * @param {{A?: number, B?: number, C?: number, D?: number}|undefined} dimension
 * @returns {{length: number|null, beam: number|null}}
 */
function aisDimensions(dimension) {
  const part = (value) => {
    const number = numberValue(value);
    return number !== null && number > 0 ? number : 0;
  };
  const length = part(dimension?.A) + part(dimension?.B);
  const beam = part(dimension?.C) + part(dimension?.D);
  return { length: length > 0 ? length : null, beam: beam > 0 ? beam : null };
}

function vesselNameFromAis(metadata, message, staticData = {}) {
  return stringValue(
    metadata.ShipName ??
      message.Name ??
      message.ShipName ??
      message.ReportA?.Name ??
      staticData.name,
  );
}

/**
 * An aid's whole name: an aid-to-navigation report carries the first 20
 * characters in `Name` and the rest, up to 14 more, in `NameExtension`.
 */
function aidNameFromAis(message) {
  const name = stringValue(message.Name);
  return name ? stringValue(name + stringValue(message.NameExtension)) : '';
}

function vesselTypeFromAis(message, staticData = {}) {
  return stringValue(
    message.Type ??
      message.ShipType ??
      message.ReportB?.ShipType ??
      staticData.type,
  );
}

/**
 * The current rows, newest first, with every vessel ahead of every aid to
 * navigation: a capped request never gives up a ship for a buoy.
 */
export function aisStreamRows(maxRows) {
  const cutoff = Date.now() - AISSTREAM_STALE_MS;
  const vessels = [];
  const aids = [];
  for (const row of _aisStreamVessels.values()) {
    if (row._updatedAt >= cutoff)
      (isAidToNavigation(row) ? aids : vessels).push(row);
  }
  const newestFirst = (a, b) => b._updatedAt - a._updatedAt;
  vessels.sort(newestFirst);
  if (vessels.length < maxRows) aids.sort(newestFirst);
  return vessels
    .concat(aids)
    .slice(0, maxRows)
    .map(({ _updatedAt, _detail, ...row }) => row);
}

function pruneAisStreamCache() {
  const cutoff = Date.now() - AISSTREAM_STALE_MS;
  for (const [mmsi, row] of _aisStreamVessels) {
    if (row._updatedAt < cutoff) {
      _aisStreamVessels.delete(mmsi);
      _aisStreamTracks.delete(mmsi);
      _aisStreamTrackPending.delete(mmsi);
      _aisStreamHistory.delete(mmsi);
      _aisStreamHistoryPending.delete(mmsi);
    }
  }
  // Pending single-fix entries for vessels never seen again must not leak
  const pendingCutoffSec = Math.floor(cutoff / 1000);
  for (const [mmsi, pending] of _aisStreamTrackPending) {
    if (pending.epochSec < pendingCutoffSec)
      _aisStreamTrackPending.delete(mmsi);
  }
  for (const [mmsi, pending] of _aisStreamHistoryPending) {
    if (pending.epochSec < pendingCutoffSec)
      _aisStreamHistoryPending.delete(mmsi);
  }
  if (_aisStreamVessels.size <= AISSTREAM_CACHE_MAX) return;
  const ordered = [..._aisStreamVessels.entries()].sort(
    (a, b) => a[1]._updatedAt - b[1]._updatedAt,
  );
  for (const [mmsi] of ordered.slice(
    0,
    _aisStreamVessels.size - AISSTREAM_CACHE_MAX,
  )) {
    _aisStreamVessels.delete(mmsi);
    _aisStreamTracks.delete(mmsi);
    _aisStreamTrackPending.delete(mmsi);
    _aisStreamHistory.delete(mmsi);
    _aisStreamHistoryPending.delete(mmsi);
  }
}

export function newestAisPositionAt(rows) {
  return rows[0]?.last_position_UTC || null;
}

function stringValue(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

// AIS uses zero for unavailable ship type and IMO, not as a replacement value.
function staticCode(value) {
  const number = numberValue(value);
  return Number.isInteger(number) && number > 0 ? String(number) : '';
}

function integerOrNull(value) {
  const number = numberValue(value);
  return Number.isInteger(number) ? number : null;
}

/** An ETA object as AIS sent it, or null when it names no month and day. */
function validEta(eta) {
  if (!eta || typeof eta !== 'object') return null;
  const month = numberValue(eta.Month);
  const day = numberValue(eta.Day);
  if (!(month >= 1 && month <= 12 && day >= 1 && day <= 31)) return null;
  return {
    Month: month,
    Day: day,
    Hour: numberValue(eta.Hour) ?? 24,
    Minute: numberValue(eta.Minute) ?? 60,
  };
}

function numberValue(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizedHeading(value) {
  const heading = numberValue(value);
  return heading !== null && heading >= 0 && heading <= 360 ? heading : null;
}

/**
 * Speed over ground in knots, or null when the report carries AIS's "not
 * available" code. ITU-R M.1371 encodes SOG in 0.1-knot units where 1022 means
 * "102.2 knots or higher" and 1023 means unavailable, so 102.3 is a sentinel
 * and not a reading. It is finite, so every consumer would otherwise treat it
 * as a genuine speed.
 */
function normalizedSpeedOverGround(value) {
  const speed = numberValue(value);
  return speed !== null && speed >= 0 && speed < 102.3 ? speed : null;
}

/**
 * Course over ground in degrees, or null when the report carries AIS's "not
 * available" code (3600 in 0.1-degree units, i.e. 360). Valid courses stop at
 * 359.9; heading keeps its own separate sentinel of 511.
 */
function normalizedCourseOverGround(value) {
  const course = numberValue(value);
  return course !== null && course >= 0 && course < 360 ? course : null;
}

function normalizeAisTimestamp(value) {
  const text = stringValue(value);
  if (!text) return new Date().toISOString();
  const normalized = text.replace(' +0000 UTC', 'Z').replace(' UTC', 'Z');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime())
    ? new Date().toISOString()
    : date.toISOString();
}
