import { createFossilsLayer } from '../../layers/geology/fossils.js';
import { createStratigraphyLayer } from '../../layers/geology/stratigraphy.js';
import * as picking from '../../data/pickRegistry.js';
import * as overlays from '../../overlays/worldOverlay.js';
import { isPointerFree } from '../../data/inputOwnership.js';

const overlayHost = () => ({
  setEntries: overlays.setOverlayEntries,
  setVisible: overlays.setOverlaySourceVisible,
  clearSource: overlays.clearOverlaySource,
  hitTest: overlays.hitTestWorldOverlay,
});
const openExternal = (url) => window.open(url, '_blank', 'noopener,noreferrer');

/** Wire the Paleobiology Database fossils layer into the application catalog. */
export function createApplicationFossils(options) {
  return createFossilsLayer({
    overlayHost: overlayHost(),
    openExternal,
    picking,
    pointer: { isPointerFree },
    ...options,
  });
}

/** Wire the Macrostrat stratigraphy probe into the application catalog. */
export function createApplicationStratigraphy(options) {
  return createStratigraphyLayer({
    overlayHost: overlayHost(),
    picking,
    pointer: { isPointerFree },
    ...options,
  });
}
