import { createAircraftAnomaliesLayer } from '../../layers/aircraftAnomalies/index.js';
import * as picking from '../../data/pickRegistry.js';
import * as overlays from '../../overlays/worldOverlay.js';
import { isPointerFree } from '../../data/inputOwnership.js';
import { createToast } from '../../ui/toast.js';

/**
 * Wire the Aircraft Anomalies layer into the application catalog, reading
 * the same Live Flights and Military instances that draw the aircraft.
 */
export function createApplicationAircraftAnomalies({ flights, military }) {
  let toast = null;
  return createAircraftAnomaliesLayer({
    flights,
    military,
    overlayHost: {
      setEntries: overlays.setOverlayEntries,
      setVisible: overlays.setOverlaySourceVisible,
      clearSource: overlays.clearOverlaySource,
      hitTest: overlays.hitTestWorldOverlay,
    },
    picking,
    pointer: { isPointerFree },
    notify: (message) => {
      toast ??= createToast({ durationMs: 6000 });
      toast.show(message);
    },
  });
}
