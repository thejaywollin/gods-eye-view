<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import {
  lotShape,
  runSiteCheck,
  siteContextChecks,
} from '../../../library/siteContext.js';

// What a tax lot sits in or near: flood zone, buildings, historic status,
// incentive tracts and contamination nearby. Each row asks its own service
// for this lot and fills in when it answers.
const props = defineProps({
  /** `parcelOf()` for the lot, with `context` and `lotRings`. */
  parcel: { type: Object, required: true },
});

/** Per check id: `{ state: 'loading'|'ready'|'failed', items, more }`. */
const results = ref({});
let controller = null;

const checks = computed(() => siteContextChecks(props.parcel?.context));

function load() {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  const shape = lotShape(props.parcel?.lotRings);
  const next = {};
  for (const check of checks.value)
    next[check.id] = shape
      ? { state: 'loading', items: [], more: 0 }
      : { state: 'failed', items: [], more: 0 };
  results.value = next;
  if (!shape) return;
  for (const check of checks.value)
    runSiteCheck(check, shape, { signal: current.signal })
      .then(({ items, more }) => {
        if (controller !== current) return;
        results.value = {
          ...results.value,
          [check.id]: { state: 'ready', items, more },
        };
      })
      .catch((error) => {
        if (controller !== current || error?.name === 'AbortError') return;
        results.value = {
          ...results.value,
          [check.id]: { state: 'failed', items: [], more: 0 },
        };
      });
}

// The card re-reads every few seconds; only another lot looks again.
watch(
  () =>
    [props.parcel?.context, props.parcel?.swis, props.parcel?.printKey, props.parcel?.address].join('|'),
  load,
  { immediate: true },
);
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

function distance(item) {
  if (!Number.isFinite(item.distanceM)) return '';
  return item.distanceM < 1000
    ? t('{n} m', { n: formatNumber(item.distanceM) })
    : t('{n} km', { n: formatNumber(item.distanceM / 1000, { maximumFractionDigits: 1 }) });
}

function buildings(item) {
  return [
    tn(item.count, '{count} building', '{count} buildings', { count: formatNumber(item.count) }),
    item.areaSqFt > 0
      ? t('{sqft} sq ft ({sqm} m²)', {
          sqft: formatNumber(item.areaSqFt),
          sqm: formatNumber(item.areaSqM),
        })
      : '',
    Number.isFinite(item.heightM) ? t('up to {n} m tall', { n: formatNumber(item.heightM, { maximumFractionDigits: 1 }) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function line(check, item) {
  if (check.id === 'structures') return buildings(item);
  return [item.text, item.words ? t(item.words) : ''].filter(Boolean).join(' · ');
}

function detail(check, item) {
  const parts = [
    check.id === 'structures' ? item.detail : item.detail ? t(item.detail) : '',
    distance(item),
    item.approximate ? t('location approximate') : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

/** A row that found something worth a second look. */
function flagged(check, result) {
  if (result?.state !== 'ready' || !result.items.length) return false;
  if (check.id === 'flood') return result.items.some((item) => item.hazard);
  return ['decSites', 'brownfields', 'superfund'].includes(check.id);
}
</script>

<template>
  <section class="entity-card__section site-context" data-site-context>
    <h4>{{ t('Site context') }}</h4>
    <ul class="site-context__rows">
      <li v-for="check in checks" :key="check.id" class="site-context__row" :data-site-check="check.id" :class="{ 'site-context__row--flag': flagged(check, results[check.id]) }">
        <span class="site-context__label">{{ t(check.label) }}</span>
        <span v-if="results[check.id]?.state === 'loading'" class="site-context__quiet">{{ t('Checking…') }}</span>
        <span v-else-if="results[check.id]?.state === 'failed'" class="site-context__quiet">{{ t('Unavailable') }}</span>
        <span v-else-if="!results[check.id]?.items.length" class="site-context__quiet">{{ t(check.none) }}</span>
        <template v-else>
          <span v-for="(item, index) in results[check.id].items" :key="index" class="site-context__item">
            <span>{{ line(check, item) }}</span>
            <small v-if="detail(check, item)">{{ detail(check, item) }}</small>
          </span>
          <small v-if="results[check.id].more" class="site-context__quiet">{{ tn(results[check.id].more, 'and {count} more', 'and {count} more', { count: results[check.id].more }) }}</small>
        </template>
      </li>
    </ul>
    <p class="site-context__source">{{ t('FEMA, NYS SHPO, HUD, NYS DEC and EPA, looked up for this lot; distances from its centre. Screening only, not a site assessment.') }}</p>
  </section>
</template>

<style scoped>
.site-context__rows {
  display: grid;
  gap: 0.45rem;
  margin: 0 0 0.45rem;
  padding: 0;
  list-style: none;
}

.site-context__row {
  display: grid;
  gap: 0.1rem;
  padding-left: 0.45rem;
  border-left: 2px solid rgba(199, 214, 222, 0.14);
}

.site-context__row--flag {
  border-left-color: #ff8a65;
}

.site-context__label {
  color: rgba(199, 214, 222, 0.5);
  font-size: 0.56rem;
  letter-spacing: 0.05rem;
  text-transform: uppercase;
}

.site-context__item {
  display: grid;
  font-size: 0.7rem;
}

.site-context__item small,
.site-context__quiet,
.site-context__source {
  color: rgba(199, 214, 222, 0.55);
  font-size: 0.62rem;
}

.site-context__source {
  margin: 0 0 0.4rem;
}
</style>
