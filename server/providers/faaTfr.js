import {
  FAA_TFR_LIST_URL,
  faaTfrDetailUrl,
  normalizeTfrList,
  parseTfrDetail,
  tfrExpired,
} from '../../src/layers/faaTfr/records.js';
import {
  coalesceProxyRequest,
  readResponseJsonCapped,
  readResponseTextCapped,
} from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import { admitSameSiteKeyless } from './common/same-site.js';
import { providerUserAgent } from './common/userAgent.js';

// FAA TFRs (tfr.faa.gov, public and keyless): the list of every TFR in
// force or announced, then each one's XNOTAM document for its areas'
// boundaries, floors and ceilings. A document is read again only when the
// list says the TFR changed (`mod_abs_time`), so a refresh is one list
// request plus the new and amended TFRs.
const TTL_MS = 10 * 60_000;
/** Longest a failed refresh keeps serving the last snapshot, marked stale. */
const STALE_MAX_MS = 24 * 60 * 60_000;
const FAILURE_COOLDOWN_MS = 60_000;
const LIST_TIMEOUT_MS = 20_000;
const DETAIL_TIMEOUT_MS = 20_000;
const MAX_LIST_BYTES = 2 * 1024 * 1024;
const MAX_DETAIL_BYTES = 2 * 1024 * 1024;
/** More entries than the FAA has ever listed at once; a runaway list stops here. */
const MAX_ENTRIES = 400;
const DETAIL_CONCURRENCY = 6;

/** `/api/faa-tfr`: active and upcoming TFRs with their shapes, normalized and cached. */
export function faaTfrProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  warn = (...args) => console.warn(...args),
} = {}) {
  const inFlight = new Map();
  /** notamId → { modified, row } from the last read of its document. */
  const details = new Map();
  let snapshot = null;
  let cooldownUntil = 0;
  const allow = makeRateLimiter({
    windowMs: 60_000,
    max: 30,
    globalMax: 600,
    now,
  });

  const headers = (accept) => ({
    Accept: accept,
    'User-Agent': providerUserAgent('faa-tfr'),
  });

  async function upstream(url, accept, timeoutMs) {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      headers: headers(accept),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`HTTP ${response.status}`);
    }
    return { response, signal };
  }

  async function readDetail(entry) {
    const { response, signal } = await upstream(
      faaTfrDetailUrl(entry.notam_id),
      'application/xml, text/xml',
      DETAIL_TIMEOUT_MS,
    );
    const xml = await readResponseTextCapped(
      response,
      MAX_DETAIL_BYTES,
      signal,
    );
    const row = parseTfrDetail(entry, xml);
    if (!row) throw new Error('invalid_detail');
    return row;
  }

  async function load() {
    const { response, signal } = await upstream(
      FAA_TFR_LIST_URL,
      'application/json',
      LIST_TIMEOUT_MS,
    );
    const entries = normalizeTfrList(
      await readResponseJsonCapped(response, MAX_LIST_BYTES, signal),
    );
    if (!entries) throw new Error('invalid_list');
    const listed = entries.slice(0, MAX_ENTRIES);
    const modified = (entry) => String(entry.mod_abs_time ?? entry.mod_date);
    const queue = listed.filter(
      (entry) => details.get(entry.notam_id)?.modified !== modified(entry),
    );
    let failed = 0;
    const worker = async () => {
      while (queue.length) {
        const entry = queue.shift();
        try {
          const row = await readDetail(entry);
          details.set(entry.notam_id, { modified: modified(entry), row });
        } catch (error) {
          // A TFR read before keeps its last shape until it reads again.
          failed += 1;
          warn(
            `[faa-tfr-proxy] ${entry.notam_id} detail failed:`,
            error?.message,
          );
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(DETAIL_CONCURRENCY, queue.length) },
        worker,
      ),
    );
    const ids = new Set(listed.map((entry) => entry.notam_id));
    for (const id of details.keys()) if (!ids.has(id)) details.delete(id);
    const at = now();
    const rows = [];
    let unmapped = 0;
    for (const entry of listed) {
      const row = details.get(entry.notam_id)?.row;
      if (!row || tfrExpired(row, at)) continue;
      const areas = row.areas.filter((area) => !tfrExpired(area, at));
      if (areas.length) rows.push({ ...row, areas });
      else if (!row.areas.length) unmapped += 1;
    }
    // A list whose every document failed is an outage, not an empty sky.
    if (listed.length && failed && !rows.length && !unmapped)
      throw new Error('details_unavailable');
    return { fetchedAt: at, rows, unmapped };
  }

  const age = () => {
    if (!snapshot) return Infinity;
    const elapsed = now() - snapshot.savedAt;
    return elapsed < 0 ? Infinity : elapsed;
  };

  async function acquire() {
    if (age() < TTL_MS) return { value: snapshot.value, stale: false };
    if (age() > STALE_MAX_MS) snapshot = null;
    const previous = snapshot;
    try {
      if (now() < cooldownUntil) throw new Error('cooling_down');
      const { promise } = coalesceProxyRequest(inFlight, 'tfrs', async () => {
        try {
          const value = await load();
          snapshot = { value, savedAt: now() };
          return value;
        } catch (error) {
          cooldownUntil = now() + FAILURE_COOLDOWN_MS;
          warn('[faa-tfr-proxy] refresh failed:', error?.message);
          throw error;
        }
      });
      return { value: await promise, stale: false };
    } catch (error) {
      if (previous) return { value: previous.value, stale: true };
      throw error;
    }
  }

  async function handler(req, res) {
    const json = (status, value, { stale = false, retryAfterS } = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...(retryAfterS ? { 'Retry-After': String(retryAfterS) } : {}),
        ...(stale ? { 'X-Data-Stale': 'true' } : {}),
      });
      res.end(JSON.stringify(value));
    };
    // Keyless and needed to draw the layer: refuse cross-site browsers
    // before they spend a client's quota or start a refresh, but keep the
    // documented reverse-proxy deployment working.
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    const path = (req.url || '/').split('?')[0];
    if (path !== '/' && path !== '')
      return json(404, { error: 'unknown_route' });
    if (!allow(clientKey(req)))
      return json(429, { error: 'rate_limited' }, { retryAfterS: 60 });
    try {
      const { value, stale } = await acquire();
      return json(200, stale ? { ...value, stale: true } : value, { stale });
    } catch {
      return json(
        502,
        { error: 'faa_tfr_unavailable' },
        {
          retryAfterS: Math.max(1, Math.ceil((cooldownUntil - now()) / 1000)),
        },
      );
    }
  }

  return {
    name: 'faa-tfr',
    configureServer({ middlewares }) {
      middlewares.use('/api/faa-tfr', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/faa-tfr', handler);
    },
  };
}
