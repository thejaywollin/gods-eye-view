<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import SiteContext from './SiteContext.vue';
import SaleHistory from './SaleHistory.vue';
import OwnerHistory from './OwnerHistory.vue';
import {
  buildingFacts,
  loadAssessmentHistory,
  mailsElsewhere,
  parcelFacts,
} from '../../../library/parcel.js';
import { classifyOwner } from '../../../library/owner.js';
import UiButton from '../../kit/UiButton.vue';
import OwnerRecord from './OwnerRecord.vue';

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
  () => [props.parcel?.history, props.parcel?.swis, props.parcel?.printKey, props.parcel?.bbl].join('|'),
  () => void load(props.parcel),
  { immediate: true },
);
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

// A company owner's name opens its state record; a record can lead on to
// the company named for its service of process.
const lookup = ref(null);
const lot = computed(() =>
  [props.parcel?.swis, props.parcel?.printKey, props.parcel?.address].join('|'),
);
watch(lot, () => {
  lookup.value = null;
});
const ownerKind = computed(() =>
  classifyOwner(props.parcel?.owner, props.parcel?.ownerType),
);
const ownerLooksUp = computed(() => ownerKind.value === 'business');
function toggleOwner() {
  lookup.value = lookup.value ? null : props.parcel.owner;
}
const elsewhere = computed(() => mailsElsewhere(props.parcel));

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
    case 'sqft':
      return t('{n} sq ft', { n: formatNumber(fact.value) });
    case 'number':
      return formatNumber(fact.value);
    case 'words':
      return t(fact.value);
    case 'rooms': {
      const [beds, baths] = fact.value;
      return [
        beds === null ? '—' : tn(beds, '{count} bedroom', '{count} bedrooms', { count: formatNumber(beds) }),
        baths === null ? '—' : tn(baths, '{count} full bath', '{count} full baths', { count: formatNumber(baths) }),
      ].join(' · ');
    }
    default:
      return String(fact.value);
  }
}

/** Facts that take the card's full width: long names and ids. */
const WIDE = new Set([
  'parcelId',
  'owner',
  'secondOwner',
  'mailingAddress',
  'propertyClass',
]);
const facts = computed(() => parcelFacts(props.parcel, history.value));
/** The building, from the roll's residential inventory. */
const building = computed(() => buildingFacts(props.parcel));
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
        <dd v-if="fact.field === 'owner' && ownerLooksUp">
          <UiButton
            class="parcel-details__owner"
            :pressed="Boolean(lookup)"
            :title="t('Look up this company in the New York corporation records')"
            @click="toggleOwner"
          >
            {{ shown(fact) }}
          </UiButton>
        </dd>
        <dd v-else :title="shown(fact)">{{ shown(fact) }}</dd>
      </div>
    </dl>
    <p v-if="elsewhere" class="parcel-details__note">{{ t('The tax bill goes to another address: a landlord, a company office or an owner who lives elsewhere.') }}</p>
  </section>
  <section v-if="building.length" class="entity-card__section parcel-details" data-parcel-building>
    <h4>{{ t('Building') }}</h4>
    <dl class="entity-card__facts">
      <div v-for="fact in building" :key="fact.field" class="entity-card__fact" :class="{ 'parcel-details__wide': fact.field === 'rooms' || fact.field === 'heating' }">
        <dt>{{ t(fact.label) }}</dt>
        <dd :title="shown(fact)">{{ shown(fact) }}</dd>
      </div>
    </dl>
    <p class="parcel-details__note">{{ t('From the assessment roll’s inventory, kept mainly for homes; commercial buildings often have none.') }}</p>
  </section>
  <OwnerHistory :parcel="parcel" :history="history" :history-state="state" />
  <SaleHistory v-if="parcel.sales" :parcel="parcel" />
  <OwnerRecord v-if="lookup" :name="lookup" @lookup="(name) => (lookup = name)" />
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
    <p class="parcel-details__source">{{ parcel.printKey ? t('NYS assessment rolls (ORPTS), data.ny.gov') : t('NYC Department of Finance assessment rolls by fiscal year, NYC Open Data') }}</p>
  </section>
  <SiteContext v-if="parcel.context" :parcel="parcel" />
</template>

<style scoped>
.parcel-details__wide {
  grid-column: 1 / -1;
}

.parcel-details__owner {
  padding: 0;
  border: 0;
  background: none;
  color: #ffd166;
  font: inherit;
  text-align: left;
  text-decoration: underline dotted;
  text-underline-offset: 0.15rem;
  cursor: pointer;
}

.parcel-details__owner:hover,
.parcel-details__owner.ui-button--pressed {
  text-decoration-style: solid;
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
