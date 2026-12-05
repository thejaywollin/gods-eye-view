<script setup>
import { nextTick, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { useEyewitnessPanelStore } from '../../stores/eyewitnessPanel.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';

// The Eyewitness media panel, at the end of the context rail, as the
// eyewitness layer (src/layers/eyewitness/index.js) presents it: the event,
// a time filter and the public posts and archive photos found around it,
// oldest first. A card shows a picture only when the layer gives it one
// (`preview`): social posts never do until their pictures can be blurred,
// archive photos do with their author and licence.
const { panel, controls } = storeToRefs(useEyewitnessPanelStore());
const call = (name, ...args) => controls.value?.[name]?.(...args);

// A marker picked on the globe brings its card into view.
const list = ref(null);
watch(
  () => panel.value?.selectedKey,
  (key) => {
    if (!key) return;
    void nextTick(() => {
      const card = [...(list.value?.children ?? [])].find((el) => el.dataset.key === key);
      card?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    });
  },
);
// A picture the archive no longer serves leaves its card without one.
const failed = ref(new Set());
const dropPicture = (key) => {
  failed.value = new Set([...failed.value, key]);
};
</script>

<template>
  <aside v-if="panel" id="eyewitness-panel" :aria-label="t('Eyewitness Media')">
    <header class="eyewitness-header">
      <div>
        <div class="eyewitness-kicker">{{ t('Eyewitness Media') }}</div>
        <div v-if="panel.event" class="eyewitness-title">{{ panel.event.title }}</div>
        <div v-if="panel.event" class="eyewitness-meta">{{ [panel.event.place, panel.event.when].filter(Boolean).join(' · ') }}</div>
      </div>
      <UiCloseButton class="eyewitness-icon-btn" data-action="close" :title="t('Close the event')" :label="t('Close the event')" @click="call('close')" />
    </header>
    <div class="eyewitness-windows" role="group" :aria-label="t('Time window')">
      <UiButton v-for="choice in panel.windows" :key="choice.id" class="eyewitness-window" :data-window="choice.id" :pressed="choice.active" @click="call('setWindow', choice.id)">{{ choice.label }}</UiButton>
    </div>
    <p v-if="panel.summary" class="eyewitness-summary" aria-live="polite">{{ panel.summary }}</p>
    <ul v-if="panel.notices.length" class="eyewitness-notices">
      <li v-for="notice in panel.notices" :key="notice">{{ notice }}</li>
    </ul>
    <p v-if="panel.statusText" class="eyewitness-status" :data-status="panel.status" role="status">{{ panel.statusText }}</p>
    <ol ref="list" class="eyewitness-list">
      <li v-for="item in panel.items" :key="item.key" class="eyewitness-card" :class="{ 'is-selected': item.key === panel.selectedKey, 'is-sensitive': item.sensitive }" :data-key="item.key" :data-source="item.source" :style="{ '--eyewitness-color': item.color }">
        <div class="eyewitness-card-head">
          <span class="eyewitness-source">{{ item.sourceLabel }}</span>
          <time :datetime="item.iso" :title="item.time">{{ item.age }}</time>
        </div>
        <figure v-if="item.preview && !failed.has(item.key)" class="eyewitness-preview">
          <img :src="item.preview.url" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" v-on="{ error: () => dropPicture(item.key) }" />
          <figcaption>{{ item.preview.credit }}</figcaption>
        </figure>
        <p v-if="item.text" class="eyewitness-text">{{ item.text }}</p>
        <p v-if="item.note" class="eyewitness-note">{{ item.note }}</p>
        <div class="eyewitness-card-foot">
          <span class="eyewitness-author">{{ item.author }}</span>
          <span class="eyewitness-precision" :class="{ placed: item.placed }">{{ item.precision }}</span>
          <a class="eyewitness-link" :href="item.postUrl" target="_blank" rel="noopener noreferrer">{{ t('OPEN ORIGINAL ↗') }}</a>
        </div>
      </li>
    </ol>
  </aside>
</template>
