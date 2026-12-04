import { createVesselAnomaliesLayer } from '../../layers/vesselAnomalies/index.js';
import * as picking from '../../data/pickRegistry.js';
import * as overlays from '../../overlays/worldOverlay.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { VESSEL_SELECT_EVENT } from '../../layers/vesselAnomalies/records.js';

/**
 * Wire the Vessel Anomalies layer into the application catalog. A card's
 * action asks the shell to select the vessel in Vessels
 * (`VESSEL_SELECT_EVENT`, handled in ui/applicationShell.js).
 */
export function createApplicationVesselAnomalies(options) {
  return createVesselAnomaliesLayer({
    overlayHost: {
      setEntries: overlays.setOverlayEntries,
      setVisible: overlays.setOverlaySourceVisible,
      clearSource: overlays.clearOverlaySource,
      hitTest: overlays.hitTestWorldOverlay,
    },
    picking,
    pointer: { isPointerFree },
    selectVessel: (detail) =>
      globalThis.dispatchEvent?.(
        new CustomEvent(VESSEL_SELECT_EVENT, { detail }),
      ),
    ...options,
  });
}
