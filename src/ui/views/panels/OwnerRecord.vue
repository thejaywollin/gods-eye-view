<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { formatDate, t } from '../../../i18n/index.js';
import {
  NYS_ENTITY_SEARCH_URL,
  processCompany,
  searchOwnerRecords,
} from '../../../library/owner.js';
import UiButton from '../../kit/UiButton.vue';

// A business owner's record with the New York Department of State: the best
// few matches for the roll's name, each with who answers for the company and
// where. The tax roll's name is often cut short, so a match that is not exact
// says so.
const props = defineProps({
  /** The company name to look up. */
  name: { type: String, required: true },
});
const emit = defineEmits(['lookup']);

const matches = ref([]);
/** 'loading', 'ready', 'none' or 'failed'. */
const state = ref('loading');
let controller = null;

async function load(name) {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  matches.value = [];
  state.value = 'loading';
  try {
    const found = await searchOwnerRecords(name, { signal: current.signal });
    if (controller !== current) return;
    matches.value = found;
    state.value = found.length ? 'ready' : 'none';
  } catch (error) {
    if (controller !== current || error?.name === 'AbortError') return;
    state.value = 'failed';
  }
}

watch(() => props.name, (name) => void load(name), { immediate: true });
onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

function filed(date) {
  const when = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(when.getTime())
    ? date
    : formatDate(when, { year: 'numeric', month: 'short', day: 'numeric' });
}

function summary(entity) {
  return [
    entity.type,
    entity.jurisdiction && t('formed in {place}', { place: entity.jurisdiction }),
    entity.filed && t('filed {date}', { date: filed(entity.filed) }),
  ]
    .filter(Boolean)
    .join(' · ');
}

function parties(entity) {
  return [
    ['chief', t('Chief executive'), entity.chief],
    ['process', t('Service of process'), entity.process],
    ['agent', t('Registered agent'), entity.agent],
    ['office', t('Principal office'), entity.office],
  ].filter(([, , party]) => party);
}

const isLlc = (entity) => /LIMITED LIABILITY/i.test(entity.type || '');
</script>

<template>
  <section class="entity-card__section owner-record" data-owner-record>
    <h4>{{ t('Owner record') }}</h4>
    <p v-if="state === 'loading'" class="owner-record__note">{{ t('Searching the New York corporation records…') }}</p>
    <p v-else-if="state === 'none'" class="owner-record__note">{{ t('No active New York company matches this name. It may be dissolved, formed under another name, or not a company at all.') }}</p>
    <p v-else-if="state === 'failed'" class="owner-record__note">{{ t('The corporation records did not answer. Try again later.') }}</p>
    <article v-for="entity in matches" :key="entity.id" class="owner-record__match">
      <header class="owner-record__name">
        <strong>{{ entity.name }}</strong>
        <span v-if="entity.score < 1" class="owner-record__possible">{{ t('Possible match') }}</span>
      </header>
      <p class="owner-record__summary">{{ summary(entity) }}</p>
      <dl class="owner-record__parties">
        <div v-for="[key, label, party] in parties(entity)" :key="key">
          <dt>{{ label }}</dt>
          <dd>
            <span v-if="party.name">{{ party.name }}</span>
            <span v-if="party.address" class="owner-record__address">{{ party.address }}</span>
          </dd>
        </div>
      </dl>
      <UiButton
        v-if="processCompany(entity)"
        class="owner-record__lookup"
        @click="emit('lookup', processCompany(entity))"
      >
        {{ t('Look up {name}', { name: processCompany(entity) }) }}
      </UiButton>
      <p v-if="isLlc(entity)" class="owner-record__note">{{ t("New York does not publish an LLC's members. The process address and the tax bill address are the places to write.") }}</p>
    </article>
    <p class="owner-record__source">
      {{ t('NYS Department of State corporation records, data.ny.gov') }} ·
      <a :href="NYS_ENTITY_SEARCH_URL" target="_blank" rel="noopener noreferrer">{{ t('Filing history') }} ↗</a>
    </p>
  </section>
</template>

<style scoped>
.owner-record__note,
.owner-record__source {
  margin: 0 0 0.4rem;
  color: rgba(199, 214, 222, 0.55);
  font-size: 0.62rem;
}

.owner-record__source a {
  color: inherit;
}

.owner-record__match {
  margin: 0 0 0.55rem;
  padding: 0 0 0.45rem;
  border-bottom: 1px solid rgba(199, 214, 222, 0.08);
}

.owner-record__name {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: baseline;
  font-size: 0.72rem;
}

.owner-record__possible {
  color: #ffd166;
  font-size: 0.56rem;
  letter-spacing: 0.05rem;
  text-transform: uppercase;
}

.owner-record__summary {
  margin: 0.1rem 0 0.3rem;
  color: rgba(199, 214, 222, 0.7);
  font-size: 0.62rem;
}

.owner-record__parties {
  display: grid;
  gap: 0.25rem;
  margin: 0 0 0.3rem;
}

.owner-record__parties dt {
  color: rgba(199, 214, 222, 0.5);
  font-size: 0.56rem;
  letter-spacing: 0.05rem;
  text-transform: uppercase;
}

.owner-record__parties dd {
  display: flex;
  flex-direction: column;
  margin: 0;
  font-size: 0.68rem;
}

.owner-record__address {
  color: rgba(199, 214, 222, 0.75);
}

.owner-record__lookup {
  padding: 0;
  border: 0;
  background: none;
  color: #ffd166;
  font-size: 0.64rem;
  text-align: left;
  cursor: pointer;
}

.owner-record__lookup:hover {
  text-decoration: underline;
}
</style>
