// Pure records for the Internet Outages layer (IODA, Georgia Tech Internet
// Intelligence Lab), shared by the local proxy
// (server/providers/internetOutages.js) and the browser. A portable module:
// no i18n, no renderer.

export const IODA_API_BASE = 'https://api.ioda.inetintel.cc.gatech.edu/v2';
export const IODA_DASHBOARD_BASE = 'https://ioda.inetintel.cc.gatech.edu';

/** The entity levels the layer reads, as IODA names them. */
export const OUTAGE_ENTITY_TYPES = Object.freeze(['country', 'region']);

/**
 * IODA's signals, in the order a card lists them. `bgp`: routed address
 * space seen by BGP collectors; `ping-slash24`: /24 blocks answering IODA's
 * active probes; `merit-nt`: unsolicited traffic reaching the Merit network
 * telescope; `gtr`: Google Transparency Report product traffic.
 */
export const OUTAGE_SIGNALS = Object.freeze([
  Object.freeze({ id: 'bgp', english: 'BGP' }),
  Object.freeze({ id: 'ping-slash24', english: 'Active probing' }),
  Object.freeze({ id: 'merit-nt', english: 'Telescope' }),
  Object.freeze({ id: 'gtr', english: 'Google traffic' }),
]);
const SIGNAL_RANK = new Map(OUTAGE_SIGNALS.map((s, index) => [s.id, index]));

/**
 * Severity bands, mildest first. IODA scores each event by how far and how
 * long a signal fell below its expected level; scores span ten orders of
 * magnitude, so the bands are read on the score's logarithm
 * (`minLog10`), and an outage seen by two or more of BGP, active probing and
 * the telescope moves up one band.
 */
export const OUTAGE_SEVERITY_BANDS = Object.freeze([
  Object.freeze({ id: 'minor', minLog10: -Infinity, color: '#f2d45c' }),
  Object.freeze({ id: 'moderate', minLog10: 3, color: '#f5a142' }),
  Object.freeze({ id: 'major', minLog10: 4.5, color: '#ec5a3c' }),
  Object.freeze({ id: 'severe', minLog10: 6, color: '#c0186b' }),
]);

/** An event whose end is this close to the window's end is still going on. */
export const ONGOING_SLACK_MS = 15 * 60_000;
const CORROBORATING = new Set(['bgp', 'ping-slash24', 'merit-nt']);

const finite = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The severity band for an IODA score and the signals that dropped. */
export function outageSeverity(score, signalIds = []) {
  const log = score > 0 ? Math.log10(score) : -Infinity;
  let index = 0;
  OUTAGE_SEVERITY_BANDS.forEach((band, i) => {
    if (log >= band.minLog10) index = i;
  });
  const corroborated = signalIds.filter((id) => CORROBORATING.has(id)).length;
  if (corroborated >= 2)
    index = Math.min(OUTAGE_SEVERITY_BANDS.length - 1, index + 1);
  return OUTAGE_SEVERITY_BANDS[index];
}

/** The band with this id, or the mildest. */
export function severityBand(id) {
  return (
    OUTAGE_SEVERITY_BANDS.find((band) => band.id === id) ??
    OUTAGE_SEVERITY_BANDS[0]
  );
}

const ENTITY_CODE = /^[A-Za-z0-9-]{1,16}$/;

/**
 * IODA `/outages/events` answers (`format=ioda`) folded into one outage per
 * country or region: when it began and last showed, whether it is still
 * going on at `untilMs`, which signals dropped and its severity. Region
 * outages IODA could not place ("Unknown Region in …") are dropped. Null
 * for a payload that is not an events answer.
 * @param {object[]} payloads one answer per entity type
 * @param {{untilMs: number}} window
 */
export function normalizeOutageEvents(payloads, { untilMs }) {
  const byId = new Map();
  for (const payload of payloads) {
    if (!Array.isArray(payload?.data)) return null;
    for (const event of payload.data) {
      const entity = event?.entity;
      const type = entity?.type;
      const code = typeof entity?.code === 'string' ? entity.code : null;
      if (
        !OUTAGE_ENTITY_TYPES.includes(type) ||
        !code ||
        !ENTITY_CODE.test(code)
      )
        continue;
      const name = typeof entity.name === 'string' ? entity.name.trim() : '';
      if (!name || /^unknown region\b/i.test(name)) continue;
      const from = finite(event.from);
      const until = finite(event.until);
      const datasource =
        typeof event.datasource === 'string' ? event.datasource : null;
      if (from === null || until === null || until < from || !datasource)
        continue;
      const score = Math.max(0, finite(event.score) ?? 0);
      const id = `${type}:${code}`;
      let outage = byId.get(id);
      if (!outage) {
        const attrs = entity.attrs || {};
        outage = {
          id,
          type,
          code,
          name,
          countryCode:
            type === 'country'
              ? code.toUpperCase()
              : typeof attrs.country_code === 'string'
                ? attrs.country_code.toUpperCase()
                : null,
          countryName:
            type === 'country'
              ? name
              : typeof attrs.country_name === 'string'
                ? attrs.country_name
                : null,
          from: Infinity,
          until: -Infinity,
          score: 0,
          signals: new Map(),
        };
        byId.set(id, outage);
      }
      const startMs = from * 1000;
      const endMs = until * 1000;
      outage.from = Math.min(outage.from, startMs);
      outage.until = Math.max(outage.until, endMs);
      outage.score = Math.max(outage.score, score);
      const signal = outage.signals.get(datasource);
      if (!signal)
        outage.signals.set(datasource, {
          id: datasource,
          from: startMs,
          until: endMs,
          score,
        });
      else {
        signal.from = Math.min(signal.from, startMs);
        signal.until = Math.max(signal.until, endMs);
        signal.score = Math.max(signal.score, score);
      }
    }
  }
  const rank = (id) => SIGNAL_RANK.get(id) ?? OUTAGE_SIGNALS.length;
  return [...byId.values()]
    .map((outage) => {
      const signals = [...outage.signals.values()]
        .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
        .map((signal) => ({
          ...signal,
          ongoing: signal.until >= untilMs - ONGOING_SLACK_MS,
        }));
      return {
        ...outage,
        signals,
        ongoing: outage.until >= untilMs - ONGOING_SLACK_MS,
        severity: outageSeverity(
          outage.score,
          signals.map(({ id }) => id),
        ).id,
      };
    })
    .sort(
      (a, b) =>
        OUTAGE_SEVERITY_BANDS.findIndex(({ id }) => id === b.severity) -
          OUTAGE_SEVERITY_BANDS.findIndex(({ id }) => id === a.severity) ||
        b.score - a.score ||
        a.id.localeCompare(b.id),
    );
}

/** The display label of an IODA signal id (English; the layer translates). */
export function signalLabel(id) {
  return OUTAGE_SIGNALS.find((signal) => signal.id === id)?.english ?? id;
}

/**
 * The IODA dashboard page for an outage's entity, over the outage's span
 * (padded an hour each side so the drop shows against its baseline).
 */
export function iodaDashboardUrl(outage) {
  const url = new URL(
    `/${outage.type}/${encodeURIComponent(outage.code)}`,
    IODA_DASHBOARD_BASE,
  );
  if (Number.isFinite(outage.from) && Number.isFinite(outage.until)) {
    url.searchParams.set('from', String(Math.floor(outage.from / 1000) - 3600));
    url.searchParams.set(
      'until',
      String(Math.ceil(outage.until / 1000) + 3600),
    );
  }
  return url.href;
}

/** Where the layer's data comes from. */
export const OUTAGE_PROVENANCE = Object.freeze({
  provider:
    'IODA (Internet Outage Detection and Analysis), Georgia Tech Internet Intelligence Lab',
  dataset: 'Country and regional outage events',
  url: IODA_DASHBOARD_BASE,
  license:
    'Copyright Georgia Tech Research Corporation; IODA open data, attribution given',
});
