import { createEyewitnessLayer } from '../../layers/eyewitness/index.js';
import { createEyewitnessSource } from '../../layers/eyewitness/source.js';
import {
  createFixtureFetch,
  fixtureEvent,
} from '../../layers/eyewitness/fixtures.js';
import * as picking from '../../data/pickRegistry.js';
import { useEyewitnessPanelStore } from '../../ui/stores/eyewitnessPanel.js';
import { applicationPinia } from '../../ui/vueRuntime.js';
import { overlayHost } from './overlayHost.js';

/**
 * A development page opened with `?eyewitnessFixtures=1` reads the contract
 * fixtures instead of the server routes and opens on their event, so the
 * layer can be seen before the routes exist. Never in a production build.
 */
function developmentFixtures() {
  if (!import.meta.env?.DEV) return null;
  const search = globalThis.location?.search || '';
  if (!new URLSearchParams(search).has('eyewitnessFixtures')) return null;
  return {
    source: createEyewitnessSource({ fetchImpl: createFixtureFetch() }),
    initialEvent: fixtureEvent(),
  };
}

/** Wire the Eyewitness media layer and its panel into the application catalog. */
export function createApplicationEyewitness(options) {
  return createEyewitnessLayer({
    overlayHost,
    picking,
    panelStore: useEyewitnessPanelStore(applicationPinia()),
    openExternal: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
    ...options,
    ...developmentFixtures(),
  });
}
