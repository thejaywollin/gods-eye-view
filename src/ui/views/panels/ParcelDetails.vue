<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import {
  loadAssessmentHistory,
  parcelFacts,
} from '../../../library/parcel.js';

// A tax parcel's card section: the lot's facts from the parcel layer, then
// its assessment history from the state rolls, newest year first.
const props = defineProps({
  /** `parcelOf()` for the lot. */
  parcel: { type: Object, required: true },
});

const history = ref([]);
/** 'idle', 'loading', 'ready', 'none' or 'failed'. */
const state = ref('idle');
let controller = null;

async function load(parcel) {
  controller?.abort();
  controller = null;
  history.value = [];
  if (!parcel?.history) {
    state.value = 'idle';
    return;
  }
  const current = new AbortController();
  controller = current;
  state.value = 'loading';
  try {
    const rows = await loadAssessmentHistory(parcel, { signal: current.signal });
    if (controller !== current) return;
    history.value = rows;
    state.value = rows.length ? 'ready' : 'none';
  } catch (error) {
    if (controller !== current || error?.name === 'AbortError') return;
    state.value = 'failed';
  }
}

// The card re-reads every few seconds; only another lot loads again.
watch(
  () => [props.parcel?.history, props.parcel?.swis, props.parcel?.printKey].join('|'),
  () => void load(props.parcel),
  { immediate: true },
);
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

const money = (value) =>
  formatNumber(value, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });

function shown(fact) {
  switch (fact.format) {
    case 'money':
      return money(fact.value);
    case 'acres':
      return t('{n} ac', { n: formatNumber(fact.value, { maximumFractionDigits: 2 }) });
    case 'feet':
      return t('{front} × {depth} ft', {
        front: formatNumber(fact.value[0]),
        depth: formatNumber(fact.value[1]),
      });
    case 'year':
      return String(fact.value);
    default:
      return String(fact.value);
  }
}

/** Facts that take the card's full width: long names and ids. */
const WIDE = new Set(['parcelId', 'owner', 'propertyClass']);
const facts = computed(() => parcelFacts(props.parcel, history.value));
/** Newest roll first. */
const rows = computed(() => [...history.value].reverse());

function change(row) {
  if (row.change === null) return '';
  const percent = formatNumber(row.change, {
    style: 'percent',
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  });
  return percent;
}
</script>

<template>
  <section class="entity-card__section parcel-details" data-parcel-details>
    <h4>{{ t('Tax parcel') }}</h4>
    <dl class="entity-card__facts">
      <div
        v-for="fact in facts"
        :key="fact.field"
        class="entity-card__fact"
        :class="{ 'parcel-details__wide': WIDE.has(fact.field) }"
      >
        <dt>{{ t(fact.label) }}</dt>
        <dd :title="shown(fact)">{{ shown(fact) }}</dd>
      </div>
    </dl>
  </section>
  <section v-if="parcel.history" class="entity-card__section parcel-details" data-parcel-history>
    <h4>{{ t('Assessment history') }}</h4>
    <p v-if="state === 'loading'" class="parcel-details__note">{{ t('Loading the assessment rolls…') }}</p>
    <p v-else-if="state === 'none'" class="parcel-details__note">{{ t('No assessment roll rows for this parcel.') }}</p>
    <p v-else-if="state === 'failed'" class="parcel-details__note">{{ t('The assessment rolls did not answer. Try again later.') }}</p>
    <table v-else-if="state === 'ready'" class="parcel-details__history">
      <thead>
        <tr>
          <th scope="col">{{ t('Roll') }}</th>
          <th scope="col">{{ t('Assessed') }}</th>
          <th scope="col">{{ t('Market') }}</th>
          <th scope="col">{{ t('Change') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.year" :class="{ 'parcel-details__drop': row.dropped }">
          <th scope="row">{{ row.year }}</th>
          <td>{{ row.totalValue === null ? '—' : money(row.totalValue) }}</td>
          <td>{{ row.marketValue === null ? '—' : money(row.marketValue) }}</td>
          <td :title="row.dropped ? t('Assessed value fell 15% or more from the year before') : undefined">{{ change(row) }}</td>
        </tr>
      </tbody>
    </table>
    <p class="parcel-details__source">{{ t('NYS assessment rolls (ORPTS), data.ny.gov') }}</p>
  </section>
</template>

<style scoped>
.parcel-details__wide {
  grid-column: 1 / -1;
}

.parcel-details__note,
.parcel-details__source {
  margin: 0 0 0.4rem;
  color: rgba(199, 214, 222, 0.55);
  font-size: 0.62rem;
}

.parcel-details__history {
  width: 100%;
  margin: 0 0 0.35rem;
  border-collapse: collapse;
  font-family: var(--font-mono);
  font-size: 0.68rem;
}

.parcel-details__history th,
.parcel-details__history td {
  padding: 0.18rem 0.3rem 0.18rem 0;
  text-align: right;
  white-space: nowrap;
}

.parcel-details__history th:first-child {
  text-align: left;
}

.parcel-details__history thead th {
  color: rgba(199, 214, 222, 0.5);
  font-family: inherit;
  font-size: 0.56rem;
  font-weight: 500;
  letter-spacing: 0.05rem;
  text-transform: uppercase;
}

.parcel-details__history tbody tr + tr {
  border-top: 1px solid rgba(199, 214, 222, 0.08);
}

.parcel-details__drop td:last-child {
  color: #ff8a65;
}
</style>
