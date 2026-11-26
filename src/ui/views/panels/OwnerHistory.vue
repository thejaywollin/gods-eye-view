<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatDate, formatNumber, t, tn } from '../../../i18n/index.js';
import { bblOf, loadSaleHistory, ownersFromSales } from '../../../library/acris.js';
import { ownershipFromRolls } from '../../../library/parcel.js';
import { isCondoBillingLot, loadCondo } from '../../../library/nycCondo.js';

// Who has owned the lot, newest first. In New York City, from every deed
// ACRIS holds (decades back, with price and seller); elsewhere, from the
// state's yearly assessment rolls (2021 on), where a change of owner or
// deed between two rolls marks a recorded transfer.
const props = defineProps({
  /** `parcelOf()` for the lot. */
  parcel: { type: Object, required: true },
  /** The lot's assessment history, oldest first (from ParcelDetails). */
  history: { type: Array, default: () => [] },
  /** The history's state: 'idle', 'loading', 'ready', 'none' or 'failed'. */
  historyState: { type: String, default: 'idle' },
});

const bbl = computed(() => bblOf(props.parcel));
const deeds = ref([]);
/** A condo building's units, when the lot is its billing lot. */
const units = ref(null);
/** NYC deed lookup: 'idle', 'loading', 'ready' or 'failed'. */
const deedState = ref('idle');
let controller = null;

async function load() {
  controller?.abort();
  deeds.value = [];
  units.value = null;
  const lot = bbl.value;
  if (!lot) {
    deedState.value = 'idle';
    return;
  }
  const current = new AbortController();
  controller = current;
  deedState.value = 'loading';
  try {
    // A condo building has no owner of its own: its units do.
    if (isCondoBillingLot(lot)) {
      const condo = await loadCondo(lot, { signal: current.signal });
      if (controller !== current) return;
      if (condo) {
        units.value = condo.units;
        deedState.value = 'ready';
        return;
      }
    }
    // The Sale history section asks for the same lot; the lookup is shared.
    const found = await loadSaleHistory(lot, { signal: current.signal });
    if (controller !== current) return;
    deeds.value = found;
    deedState.value = 'ready';
  } catch (error) {
    if (controller !== current || error?.name === 'AbortError') return;
    deedState.value = 'failed';
  }
}

watch(() => String(props.parcel?.bbl ?? ''), load, { immediate: true });
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

/** One list for either source: `{ owners, when, price?, from?, deed? }`. */
const owners = computed(() => {
  if (units.value)
    return units.value.map((unit) => ({
      key: `unit:${unit.lot}`,
      owners: [unit.owner || t('Owner not published by the city')],
      unit: unit.apartment || String(unit.lot),
      value: unit.marketValue,
    }));
  if (bbl.value)
    return ownersFromSales(deeds.value).map((entry) => ({
      key: `${entry.since}:${entry.owners.join('|')}`,
      owners: entry.owners,
      since: entry.since,
      until: entry.until,
      price: entry.price,
      from: entry.from,
    }));
  return ownershipFromRolls(props.history).map((entry) => ({
    key: `${entry.from}:${entry.owners.join('|')}`,
    owners: entry.owners,
    fromYear: entry.from,
    toYear: entry.to,
    deed: entry.deed,
  }));
});
const latestRoll = computed(() => props.history.at(-1)?.year ?? null);

const state = computed(() => {
  if (bbl.value) return deedState.value;
  return props.historyState;
});

const money = (value) =>
  formatNumber(value, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const when = (date) =>
  date
    ? formatDate(new Date(`${date}T12:00:00Z`), { month: 'short', year: 'numeric', timeZone: 'UTC' })
    : '—';

function span(entry) {
  if (entry.unit !== undefined)
    return [t('Unit {units}', { units: entry.unit }), entry.value ? t('market value {price}', { price: money(entry.value) }) : '']
      .filter(Boolean)
      .join(' · ');
  if (entry.since !== undefined)
    return entry.until
      ? t('{from} to {to}', { from: when(entry.since), to: when(entry.until) })
      : t('Since {date}', { date: when(entry.since) });
  if (entry.toYear === latestRoll.value)
    return entry.fromYear === entry.toYear
      ? t('On the {year} roll', { year: entry.fromYear })
      : t('On the rolls since {year}', { year: entry.fromYear });
  return entry.fromYear === entry.toYear
    ? t('On the {year} roll', { year: entry.fromYear })
    : t('On the {from}–{to} rolls', { from: entry.fromYear, to: entry.toYear });
}
</script>

<template>
  <section v-if="bbl || parcel.history" class="entity-card__section owner-history" data-owner-history>
    <h4>{{ units ? tn(units.length, 'Owners · {count} unit', 'Owners · {count} units', { count: formatNumber(units.length) }) : t('Owners') }}</h4>
    <p v-if="state === 'loading'" class="owner-history__note">{{ t('Reading the records…') }}</p>
    <p v-else-if="state === 'failed'" class="owner-history__note">{{ t('The records did not answer. Try again later.') }}</p>
    <p v-else-if="!owners.length" class="owner-history__note">{{ t('No owners on record for this lot.') }}</p>
    <ol v-else class="owner-history__list">
      <li v-for="(entry, index) in owners" :key="entry.key" class="owner-history__entry" :class="{ 'owner-history__entry--now': index === 0 && !units }">
        <span class="owner-history__names">{{ entry.owners.join('; ') }}</span>
        <small>
          {{ span(entry) }}<template v-if="entry.price"> · {{ t('bought for {price}', { price: money(entry.price) }) }}</template><template v-if="entry.deed"> · {{ t('deed {ref}', { ref: entry.deed }) }}</template>
        </small>
        <small v-if="entry.from?.length">{{ t('From {names}', { names: entry.from.join('; ') }) }}</small>
      </li>
    </ol>
    <p class="owner-history__note">
      {{ units
        ? t('A condominium: each unit is a lot of its own, with its own owner and deeds (on the city’s latest roll).')
        : bbl
        ? t('From the deeds recorded in ACRIS: each buyer owns the lot until the next deed.')
        : t('From the state assessment rolls (2021 on): a change of owner between two rolls is a recorded transfer. Sale prices outside New York City are not published as open data; the county clerk records the deed.') }}
    </p>
  </section>
</template>

<style scoped>
.owner-history__list {
  display: grid;
  gap: 0.4rem;
  margin: 0 0 0.45rem;
  padding: 0;
  list-style: none;
}

.owner-history__entry {
  display: grid;
  gap: 0.08rem;
  padding-left: 0.45rem;
  border-left: 2px solid rgba(199, 214, 222, 0.14);
}

.owner-history__entry--now {
  border-left-color: rgba(54, 220, 255, 0.7);
}

.owner-history__names {
  font-size: 0.7rem;
}

.owner-history__entry small,
.owner-history__note {
  color: rgba(199, 214, 222, 0.55);
  font-size: 0.62rem;
}

.owner-history__note {
  margin: 0 0 0.4rem;
}
</style>
