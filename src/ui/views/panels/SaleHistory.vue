<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatDate, formatNumber, t, tn } from '../../../i18n/index.js';
import { bblOf, loadSaleHistory } from '../../../library/acris.js';
import { isCondoBillingLot, loadCondo } from '../../../library/nycCondo.js';
import UiButton from '../../kit/UiButton.vue';

// A New York City lot's recorded deeds from ACRIS, newest first: date,
// price, buyer and seller, and when a price covers more than this lot.
const props = defineProps({
  /** `parcelOf()` for the lot, with `bbl` and `swis`. */
  parcel: { type: Object, required: true },
});

const SHOWN = 6;
const sales = ref([]);
/** 'loading', 'ready', 'none' or 'failed'. */
const state = ref('loading');
const all = ref(false);
/** A condo building's units by lot: their apartment numbers. */
const apartments = ref(new Map());
/** A condo too large to read every unit's deeds for. */
const tooManyUnits = ref(0);
const MAX_UNIT_LOTS = 60;
let controller = null;

const bbl = computed(() => bblOf(props.parcel));

async function load() {
  controller?.abort();
  sales.value = [];
  all.value = false;
  apartments.value = new Map();
  tooManyUnits.value = 0;
  const lot = bbl.value;
  if (!lot) return;
  const current = new AbortController();
  controller = current;
  state.value = 'loading';
  try {
    // A condo building's deeds are its units' deeds.
    let lots = [lot.lot];
    if (isCondoBillingLot(lot)) {
      const condo = await loadCondo(lot, { signal: current.signal });
      if (controller !== current) return;
      const units = condo?.units || [];
      if (units.length > MAX_UNIT_LOTS) {
        tooManyUnits.value = units.length;
        state.value = 'none';
        return;
      }
      if (units.length) {
        lots = units.map((unit) => unit.lot);
        apartments.value = new Map(units.map((unit) => [unit.lot, unit.apartment || String(unit.lot)]));
      }
    }
    const found = await loadSaleHistory(lot, { signal: current.signal, lots });
    if (controller !== current) return;
    sales.value = found;
    state.value = found.length ? 'ready' : 'none';
  } catch (error) {
    if (controller !== current || error?.name === 'AbortError') return;
    state.value = 'failed';
  }
}

// The card re-reads every few seconds; only another lot looks again.
watch(() => String(props.parcel?.bbl ?? ''), load, { immediate: true });
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

const shown = computed(() => (all.value ? sales.value : sales.value.slice(0, SHOWN)));
/** The last priced sale, for the section's headline. */
const lastPriced = computed(() => sales.value.find((sale) => sale.amount !== null) || null);

const money = (value) =>
  formatNumber(value, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const when = (date) =>
  date ? formatDate(new Date(`${date}T12:00:00Z`), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
</script>

<template>
  <section v-if="bbl" class="entity-card__section sale-history" data-sale-history>
    <h4>{{ t('Sale history') }}</h4>
    <p v-if="state === 'loading'" class="sale-history__note">{{ t('Reading the city register (ACRIS)…') }}</p>
    <p v-else-if="state === 'none' && tooManyUnits" class="sale-history__note">{{ tn(tooManyUnits, 'A condominium of {count} unit: too many to read every unit’s deeds here.', 'A condominium of {count} units: too many to read every unit’s deeds here.', { count: formatNumber(tooManyUnits) }) }}</p>
    <p v-else-if="state === 'none'" class="sale-history__note">{{ t('No deeds recorded against this lot. A condominium’s sales are recorded against each unit’s own lot.') }}</p>
    <p v-else-if="state === 'failed'" class="sale-history__note">{{ t('The city register did not answer. Try again later.') }}</p>
    <template v-else>
      <p v-if="lastPriced" class="sale-history__headline">
        {{ t('Last sold for {price} on {date}', { price: money(lastPriced.amount), date: when(lastPriced.date) }) }}
      </p>
      <ol class="sale-history__list">
        <li v-for="sale in shown" :key="sale.id" class="sale-history__sale">
          <div class="sale-history__row">
            <strong>{{ when(sale.date) }}</strong>
            <span>{{ sale.amount === null ? t('No price recorded') : money(sale.amount) }}</span>
          </div>
          <small>
            <template v-if="apartments.size && sale.namedLots?.length">{{ t('Unit {units}', { units: sale.namedLots.map((lot) => apartments.get(lot) || lot).join(', ') }) }} · </template>{{ t(sale.typeName) }}<template v-if="sale.percent !== null && sale.percent < 100"> · {{ t('{n}% interest', { n: formatNumber(sale.percent, { maximumFractionDigits: 1 }) }) }}</template>
          </small>
          <small v-if="sale.lots > 1" class="sale-history__warn">{{ tn(sale.lots, 'One price for {count} lot', 'One price for {count} lots', { count: formatNumber(sale.lots) }) }}</small>
          <small v-if="sale.buyers.length">{{ t('To {names}', { names: sale.buyers.join('; ') }) }}</small>
          <small v-if="sale.sellers.length">{{ t('From {names}', { names: sale.sellers.join('; ') }) }}</small>
        </li>
      </ol>
      <UiButton v-if="sales.length > SHOWN" class="sale-history__more" @click="all = !all">
        {{ all ? t('Show fewer') : tn(sales.length, 'Show all {count} deed', 'Show all {count} deeds', { count: formatNumber(sales.length) }) }}
      </UiButton>
    </template>
    <p class="sale-history__note">{{ t('Deeds recorded with the NYC Department of Finance (ACRIS, NYC Open Data). No price recorded means a transfer for nothing, such as to an heir or the owner’s own company, or an older deed indexed without one.') }}</p>
  </section>
</template>

<style scoped>
.sale-history__headline {
  margin: 0 0 0.45rem;
  font-family: var(--font-mono);
  font-size: 0.72rem;
}

.sale-history__list {
  display: grid;
  gap: 0.45rem;
  margin: 0 0 0.45rem;
  padding: 0;
  list-style: none;
}

.sale-history__sale {
  display: grid;
  gap: 0.08rem;
  padding-left: 0.45rem;
  border-left: 2px solid rgba(199, 214, 222, 0.14);
}

.sale-history__row {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  font-family: var(--font-mono);
  font-size: 0.7rem;
}

.sale-history__sale small,
.sale-history__note {
  color: rgba(199, 214, 222, 0.55);
  font-size: 0.62rem;
}

.sale-history__note {
  margin: 0 0 0.4rem;
}

.sale-history__warn {
  color: #ffb74d !important;
}

.sale-history__more {
  margin: 0 0 0.45rem;
  padding: 0;
  border: 0;
  color: rgba(54, 220, 255, 0.85);
  font-size: 0.62rem;
  background: none;
  cursor: pointer;
}
</style>
