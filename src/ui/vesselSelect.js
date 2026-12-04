/** The layer that draws live AIS vessels. */
export const VESSELS_LAYER_ID = 'ais-live-vessels';

/**
 * Select a vessel by MMSI in the Vessels layer, as a click on it does, and
 * frame it (a Vessel Anomalies card's action). Vessels is switched on if it
 * is off (`setLayer`, as the layer row would), then the vessel is looked for
 * now and, if it is not loaded (the layer loads around the view), after the
 * camera is taken to where it was last placed (`centre`, with `lat`/`lon`),
 * again after each of the layer's loads (or a recheck), within `timeoutMs`.
 * @param {object} options
 * @param {string} options.mmsi The MMSI as the feed gives it (up to nine digits).
 * @param {object} options.dataManager The layers (`layers`, `isEnabled`,
 *   `subscribeActivity`).
 * @param {(id: string, enabled: boolean) => unknown} options.setLayer
 * @param {number} [options.lat] Where the vessel was last placed.
 * @param {number} [options.lon]
 * @param {(lat: number, lon: number) => unknown} [options.centre]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.recheckMs]
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
export async function selectVesselByMmsi({
  mmsi,
  dataManager,
  setLayer,
  lat = null,
  lon = null,
  centre = null,
  signal = null,
  timeoutMs = 15_000,
  recheckMs = 1_000,
  layerId = VESSELS_LAYER_ID,
}) {
  const id = String(mmsi ?? '').trim();
  if (!/^\d{1,9}$/.test(id)) return { ok: false, reason: 'invalid' };
  if (!dataManager?.layers?.has?.(layerId))
    return { ok: false, reason: 'no-layer' };
  if (!dataManager.isEnabled?.(layerId)) {
    const switched = await setLayer(layerId, true);
    if (signal?.aborted) return { ok: false, reason: 'cancelled' };
    if (switched === false || !dataManager.isEnabled?.(layerId))
      return { ok: false, reason: 'layer-off' };
  }
  const module = () => dataManager.layers.get(layerId)?.module;
  const trySelect = () => {
    try {
      const layer = module();
      if (!layer?.selectById?.(id)) return false;
      layer.focusSelectedVessel?.();
      return true;
    } catch {
      return false;
    }
  };
  if (trySelect()) return { ok: true };
  if (
    typeof centre === 'function' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon)
  )
    centre(lat, lon);
  return new Promise((resolve) => {
    let off = null;
    const timer = setTimeout(
      () => done({ ok: false, reason: 'not-loaded' }),
      timeoutMs,
    );
    const recheck = setInterval(check, recheckMs);
    const onAbort = () => done({ ok: false, reason: 'cancelled' });
    function done(result) {
      clearTimeout(timer);
      clearInterval(recheck);
      signal?.removeEventListener?.('abort', onAbort);
      off?.();
      off = null;
      resolve(result);
    }
    function check() {
      if (!dataManager.isEnabled?.(layerId))
        return done({ ok: false, reason: 'layer-off' });
      if (trySelect()) done({ ok: true });
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (typeof dataManager.subscribeActivity === 'function')
      off = dataManager.subscribeActivity((change) => {
        if (change?.layerId && change.layerId !== layerId) return;
        check();
      });
  });
}
