import { createFaaTfrLayer } from '../../layers/faaTfr/index.js';
import * as picking from '../../data/pickRegistry.js';
import { overlayHost } from './overlayHost.js';

/** Wire FAA Temporary Flight Restrictions into the application catalog. */
export function createApplicationFaaTfr(options) {
  return createFaaTfrLayer({
    overlayHost,
    openExternal: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
    picking,
    ...options,
  });
}
