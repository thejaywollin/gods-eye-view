import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * The Eyewitness panel as its view renders it. The eyewitness layer
 * (src/layers/eyewitness/index.js) presents the event, the time filter and
 * the cards (`panelView` in model.js); the view sends its clicks back to the
 * connected controls.
 */
export const useEyewitnessPanelStore = defineStore(
  'gev-eyewitness-panel',
  () => {
    /**
     * `{owner, selectedKey, event, window, windows, status, statusText,
     * loading, notices, summary, items}`, or null while the layer is off.
     */
    const panel = shallowRef(null);

    /** @param {?object} next A fresh presentation; every publish re-renders. */
    function publish(next) {
      panel.value = next && markRaw(next);
    }

    /** `{setWindow, select, open, refresh, close}`, or null. */
    const controls = shallowRef(null);

    /** @param {?object} next The controls, or null to disconnect. */
    function connect(next) {
      controls.value = next && markRaw(next);
    }

    return { panel, publish, controls, connect };
  },
);
