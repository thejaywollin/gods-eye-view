<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatDate, formatNumber, getLocale, t } from '../../../i18n/index.js';
import { MARITIME_ZONE_NAMES } from '../../../data/vesselContext.js';
import { countryName } from '../../../data/wikidataCities.js';
import { compassName } from '../../spotConditions.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The live AIS vessel card's own sections: its voyage, what it has been doing,
// where it is (port, maritime zone, distance offshore), the sea there, and who
// it is (flag, call sign, Wikidata, the public ship databases). Each section
// says where its figures come from, and anything without a value is left out.
// Read from the dev server's /api/vessels/detail, /context and /identity
// (server/providers/vessels/vessel-card.js) only while the vessel is selected.
const props = defineProps({
  mmsi: { type: String, required: true },
  lat: { type: Number, default: null },
  lon: { type: Number, default: null },
  name: { type: String, default: '' },
});
const emit = defineEmits(['destination']);

const detail = ref(null);
const context = ref(null);
const identity = ref(null);
const failedImage = ref('');

const API = '/api/vessels';
async function getJson(path) {
  try {
    const response = await fetch(`${API}${path}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

// Per ship: the place the zone and sea were last asked for, the identity
// asked for, and whether its line to its destination is shown. Declared
// before the watcher below, which resets them when the ship changes.
let contextAt = null;
let contextTimer = 0;
let identityKey = '';
const showRoute = ref(false);

// The detail is the store's, read locally: again every half minute.
let detailTimer = 0;
let detailFor = '';
async function readDetail() {
  const mmsi = props.mmsi;
  const next = await getJson(`/detail?mmsi=${encodeURIComponent(mmsi)}`);
  if (mmsi !== props.mmsi) return;
  detail.value = next;
}
watch(
  () => props.mmsi,
  (mmsi) => {
    clearInterval(detailTimer);
    detail.value = null;
    context.value = null;
    identity.value = null;
    contextAt = null;
    identityKey = '';
    showRoute.value = false;
    detailFor = mmsi;
    if (!/^\d{5,10}$/.test(mmsi)) return;
    void readDetail();
    detailTimer = setInterval(() => void readDetail(), 30_000);
  },
  { immediate: true },
);

const moved = (a, b) => !a || Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((b.lat * Math.PI) / 180)) * 111 > 5;
// Zone and sea: again once the ship has gone 5 km, and the server caches them.
watch(
  () => [props.lat, props.lon, props.mmsi],
  () => {
    if (!Number.isFinite(props.lat) || !Number.isFinite(props.lon)) return;
    const at = { lat: props.lat, lon: props.lon };
    if (!moved(contextAt, at)) return;
    clearTimeout(contextTimer);
    contextTimer = setTimeout(async () => {
      contextAt = at;
      const mmsi = props.mmsi;
      const next = await getJson(`/context?lat=${at.lat.toFixed(4)}&lon=${at.lon.toFixed(4)}`);
      if (mmsi === props.mmsi) context.value = next;
    }, 400);
  },
  { immediate: true },
);

// Identity: once a ship, by its IMO when the detail has one.
watch(
  () => [detail.value?.imo, props.mmsi],
  async () => {
    if (!detail.value || detailFor !== props.mmsi) return;
    const imo = detail.value.imo || '';
    const lang = getLocale();
    const key = `${props.mmsi}|${imo}|${lang}`;
    if (key === identityKey) return;
    identityKey = key;
    const query = new URLSearchParams({ mmsi: props.mmsi, lang });
    if (imo) query.set('imo', imo);
    if (props.name) query.set('name', props.name);
    const next = await getJson(`/identity?${query}`);
    if (identityKey === key) identity.value = next;
  },
);

onBeforeUnmount(() => {
  clearInterval(detailTimer);
  clearTimeout(contextTimer);
  emit('destination', null);
});

const number = (value, digits = 1) => formatNumber(Number(value.toFixed(digits)));
const km = (value) => (value < 10 ? number(value, 1) : formatNumber(Math.round(value)));

function duration(sec) {
  const minutes = Math.round(sec / 60);
  if (minutes < 60) return t('{n} min', { n: Math.max(1, minutes) });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? t('{h} h {m} min', { h: hours, m: rest }) : t('{n} h', { n: hours });
  return t('{n} d', { n: Math.round(hours / 24) });
}

const portName = (port) => (port ? (port.locode ? `${port.name} (${port.locode})` : port.name) : '');

// --- Voyage ---------------------------------------------------------------
const voyage = computed(() => {
  const d = detail.value;
  if (!d) return [];
  const rows = [];
  if (d.destination?.text) {
    const port = d.destination.port;
    rows.push({
      key: 'destination',
      label: t('Destination'),
      value: port
        ? t('{text} → {port} · {km} km', { text: d.destination.text, port: portName(port), km: km(d.destination.km ?? 0) })
        : d.destination.text,
    });
  }
  if (Number.isFinite(d.etaMs)) {
    const left = d.etaMs - Date.now();
    const when = formatDate(d.etaMs, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hourCycle: 'h23' });
    rows.push({
      key: 'eta',
      label: t('ETA'),
      value: left > 0 ? t('{when} UTC · in {left}', { when, left: duration(left / 1000) }) : t('{when} UTC · passed', { when }),
    });
  }
  if (Number.isFinite(d.draughtM)) rows.push({ key: 'draught', label: t('Draught'), value: t('{n} m', { n: number(d.draughtM) }) });
  const rot = d.rateOfTurn;
  if (rot && rot.direction !== 'none') {
    const side = rot.direction === 'starboard' ? t('to starboard') : t('to port');
    rows.push({
      key: 'rot',
      label: t('Rate of turn'),
      value: rot.fast ? t('Turning fast {side}', { side }) : t('{n}°/min {side}', { n: number(rot.degPerMin), side }),
    });
  }
  if (d.hazard) rows.push({ key: 'hazard', label: t('Hazardous cargo'), value: t('Category {category}', { category: d.hazard }) });
  return rows;
});

// --- Activity -------------------------------------------------------------
const activity = computed(() => {
  const a = detail.value?.activity;
  if (!a) return '';
  const span = Number.isFinite(a.sec) && a.sec > 0 ? duration(a.sec) : '';
  const forSpan = (what, atLeast) =>
    !span ? what : atLeast ? t('{what} for at least {span}', { what, span }) : t('{what} for {span}', { what, span });
  switch (a.kind) {
    case 'moored':
      return forSpan(t('Moored'), a.atLeast);
    case 'anchored':
      return forSpan(t('At anchor'), a.atLeast);
    case 'aground':
      return forSpan(t('Aground'), a.atLeast);
    case 'stationary':
      return forSpan(t('Stationary'), a.atLeast);
    case 'drifting':
      return a.declared ? t('Drifting, not under command') : t('Drifting: making way off its heading');
    case 'fishing':
      return t('Engaged in fishing (its own status)');
    case 'fishing-pattern':
      return t('Fishing-like pattern over the last {span}', { span });
    case 'loitering':
      return t('Loitering in a small area for {span}', { span });
    case 'under-way':
      return Number.isFinite(a.meanKn) ? t('Under way, averaging {n} kt', { n: number(a.meanKn) }) : t('Under way');
    default:
      return '';
  }
});
const sparkline = computed(() => {
  const series = detail.value?.speedSeries || [];
  if (series.length < 3) return null;
  const t0 = series[0][0];
  const t1 = series[series.length - 1][0];
  if (t1 - t0 < 600) return null;
  const max = Math.max(1, ...series.map(([, v]) => v));
  const W = 220;
  const H = 34;
  const points = series
    .map(([time, v]) => `${(((time - t0) / (t1 - t0)) * W).toFixed(1)},${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`)
    .join(' ');
  return { points, W, H, max: number(max), span: duration(t1 - t0) };
});
const heardSince = computed(() => {
  const since = detail.value?.heardSince;
  return Number.isFinite(since) ? formatDate(since * 1000, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hourCycle: 'h23' }) : '';
});

// --- Location -------------------------------------------------------------
const location = computed(() => {
  const d = detail.value;
  const rows = [];
  const port = d?.nearestPort;
  if (port) {
    const name = portName(port);
    const value =
      port.status === 'in-port'
        ? t('In port: {port}', { port: name })
        : port.status === 'at-anchorage'
          ? t('At anchorage off {port} · {km} km', { port: name, km: km(port.km) })
          : t('{port} · {km} km', { port: name, km: km(port.km) });
    rows.push({ key: 'port', label: port.status === 'near' ? t('Nearest port') : t('Port'), value, inferred: port.status !== 'near' && !port.declared });
  }
  const zone = context.value?.zone;
  // No zone holds the point: the high seas only when the coast is beyond the
  // land mask's 400 km search (past any 200 NM zone). Nearer, a miss is a
  // harbour, river or gap in the polygons, so the row is left out.
  const highSeasHere = d && d.offshoreKm === null && !port;
  // A ship in port is in internal waters or the territorial sea: an outer
  // zone there is a harbour the inner polygons leave out.
  const outer = zone && ['contiguous', 'eez', 'high-seas'].includes(zone.kind);
  const shown = zone && (zone.kind === 'high-seas' ? highSeasHere : !(outer && port?.status === 'in-port'));
  if (shown) {
    const kind = t(MARITIME_ZONE_NAMES[zone.kind] || '');
    const who = zone.joint ? zone.sovereigns.join(' / ') : zone.territory && zone.territory !== zone.sovereign ? `${zone.territory} (${zone.sovereign})` : zone.sovereign;
    rows.push({ key: 'zone', label: t('Waters'), value: who ? `${kind} · ${who}` : kind });
  }
  if (Number.isFinite(d?.offshoreKm) && port?.status !== 'in-port')
    rows.push({
      key: 'offshore',
      label: t('Offshore'),
      value: d.offshoreKm <= 5 ? t('Within about 5 km of the coast') : t('About {n} km from the coast', { n: formatNumber(d.offshoreKm) }),
    });
  return rows;
});

// --- Sea ------------------------------------------------------------------
const sea = computed(() => {
  const s = context.value?.sea;
  if (!s) return [];
  const rows = [];
  const from = (deg) => (Number.isFinite(deg) ? t(compassName(deg)) : '');
  if (Number.isFinite(s.waveM)) {
    const parts = [t('{n} m', { n: number(s.waveM) })];
    if (from(s.waveDirDeg)) parts.push(t('from {dir}', { dir: from(s.waveDirDeg) }));
    if (Number.isFinite(s.wavePeriodS)) parts.push(t('{n} s', { n: formatNumber(Math.round(s.wavePeriodS)) }));
    rows.push({ key: 'waves', label: s.seaState ? t('Sea · {state}', { state: t(s.seaState.name) }) : t('Waves'), value: parts.join(' · ') });
  }
  if (Number.isFinite(s.swellM) && s.swellM >= 0.1)
    rows.push({ key: 'swell', label: t('Swell'), value: [t('{n} m', { n: number(s.swellM) }), from(s.swellDirDeg) && t('from {dir}', { dir: from(s.swellDirDeg) })].filter(Boolean).join(' · ') });
  if (Number.isFinite(s.windKt)) {
    const parts = [t('{n} kt', { n: formatNumber(Math.round(s.windKt)) })];
    if (Number.isFinite(s.beaufort)) parts[0] += ` (${t('F{n}', { n: s.beaufort })})`;
    if (from(s.windDirDeg)) parts.push(t('from {dir}', { dir: from(s.windDirDeg) }));
    if (Number.isFinite(s.gustKt) && s.gustKt > s.windKt + 3) parts.push(t('gusts {n} kt', { n: formatNumber(Math.round(s.gustKt)) }));
    rows.push({ key: 'wind', label: t('Wind'), value: parts.join(' · ') });
  }
  if (Number.isFinite(s.seaTempC)) rows.push({ key: 'sst', label: t('Sea temperature'), value: t('{n} °C', { n: number(s.seaTempC) }) });
  if (Number.isFinite(s.currentKt) && s.currentKt >= 0.1)
    rows.push({
      key: 'current',
      label: t('Current'),
      value: [t('{n} kt', { n: number(s.currentKt) }), Number.isFinite(s.currentDirDeg) && t('toward {dir}', { dir: t(compassName(s.currentDirDeg)) })].filter(Boolean).join(' · '),
    });
  return rows;
});

// --- Identity -------------------------------------------------------------
const ship = computed(() => identity.value?.ship || null);
const identityRows = computed(() => {
  const d = detail.value;
  const rows = [];
  const flag = d?.flag;
  if (flag) {
    const country = flag.iso2 ? countryName(flag.iso2, getLocale()) : '';
    const area = flag.area ? t(flag.area) : '';
    const shown = [country, area && area !== country ? area : ''].filter(Boolean).join(' · ');
    if (shown) rows.push({ key: 'flag', label: t('Flag (MID {mid})', { mid: flag.mid }), value: shown });
  }
  if (d?.callSign) rows.push({ key: 'callsign', label: t('Call sign'), value: d.callSign });
  if (d?.imo) rows.push({ key: 'imo', label: t('IMO'), value: d.imo });
  if (d?.aisClass) rows.push({ key: 'class', label: t('AIS transponder'), value: t('Class {letter}', { letter: d.aisClass }) });
  if (d?.positionAccuracy) rows.push({ key: 'accuracy', label: t('Position accuracy'), value: d.positionAccuracy === 'high' ? t('High (under 10 m)') : t('Low (over 10 m)') });
  if (Number.isFinite(d?.length) && Number.isFinite(d?.beam)) rows.push({ key: 'size', label: t('Size'), value: t('{length} × {beam} m', { length: formatNumber(d.length), beam: formatNumber(d.beam) }) });
  const s = ship.value;
  if (s) {
    if (s.label && s.label.toUpperCase() !== String(props.name).toUpperCase()) rows.push({ key: 'wd-name', label: t('Name'), value: s.label, wikidata: true });
    if (s.pennant) rows.push({ key: 'pennant', label: t('Pennant number'), value: s.pennant, wikidata: true });
    if (s.kind) rows.push({ key: 'kind', label: t('Type'), value: s.kind, wikidata: true });
    if (s.vesselClass) rows.push({ key: 'vclass', label: t('Class'), value: s.vesselClass, wikidata: true });
    if (s.operators?.length) rows.push({ key: 'operator', label: t('Operator'), value: s.operators.join(', '), wikidata: true });
    if (s.builders?.length) rows.push({ key: 'builder', label: t('Builder'), value: s.builders.join(', '), wikidata: true });
    if (Number.isFinite(s.year)) rows.push({ key: 'year', label: t('Built'), value: String(s.year), wikidata: true });
  }
  return rows;
});
const onImageError = () => (failedImage.value = shipImage.value?.src || '');
const shipImage = computed(() => {
  const image = ship.value?.image;
  return image && image.src !== failedImage.value ? image : null;
});
const identitySource = computed(() => {
  const parts = [t('AIS via AISStream.io')];
  if (detail.value?.flag) parts.push(t('flag from the MMSI (ITU MID table)'));
  if (ship.value)
    parts.push(ship.value.matchedBy === 'imo' ? t('Wikidata (CC0), matched by IMO') : t('Wikidata (CC0), matched by MMSI'));
  return parts.join(' · ');
});
const links = computed(() => detail.value?.links || []);

// --- The line to its destination port, drawn by the vessel layer ---------------
const destinationPort = computed(() => detail.value?.destination?.port || null);
function toggleRoute() {
  showRoute.value = !showRoute.value;
}
watch(
  [showRoute, destinationPort, () => props.lat, () => props.lon],
  () => {
    const port = destinationPort.value;
    emit(
      'destination',
      showRoute.value && port && Number.isFinite(props.lat) && Number.isFinite(props.lon)
        ? { from: { lat: props.lat, lon: props.lon }, to: { lat: port.lat, lon: port.lon, name: port.name } }
        : null,
    );
  },
);

const anything = computed(
  () => voyage.value.length || activity.value || location.value.length || sea.value.length || identityRows.value.length || links.value.length,
);
</script>

<template>
  <div v-if="anything" class="vessel-details">
    <section v-if="voyage.length" class="entity-card__section vessel-details__block" data-vessel-voyage>
      <h4>{{ t('Voyage') }}</h4>
      <dl class="vessel-details__rows">
        <div v-for="row in voyage" :key="row.key">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </div>
      </dl>
      <UiButton v-if="destinationPort" class="vessel-details__toggle" :pressed="showRoute" @click="toggleRoute">
        <UiIcon name="timeline" :size="null" />{{ showRoute ? t('Hide line to destination') : t('Show line to destination') }}
      </UiButton>
      <p class="vessel-details__source">{{ destinationPort ? t('AIS via AISStream.io · port matched in the NGA World Port Index') : t('AIS via AISStream.io') }}</p>
    </section>

    <section v-if="activity" class="entity-card__section vessel-details__block" data-vessel-activity>
      <h4>{{ t('Recent activity') }}</h4>
      <p class="vessel-details__line">{{ activity }}</p>
      <figure v-if="sparkline" class="vessel-details__spark">
        <svg :viewBox="`0 0 ${sparkline.W} ${sparkline.H}`" preserveAspectRatio="none" role="img" :aria-label="t('Speed over the last {span}', { span: sparkline.span })">
          <polyline :points="sparkline.points" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
        </svg>
        <figcaption>{{ t('Speed, last {span} · peak {n} kt', { span: sparkline.span, n: sparkline.max }) }}</figcaption>
      </figure>
      <p class="vessel-details__source">{{ t('Inferred from the AIS reports heard since {time} UTC', { time: heardSince }) }}</p>
    </section>

    <section v-if="location.length" class="entity-card__section vessel-details__block" data-vessel-location>
      <h4>{{ t('Location') }}</h4>
      <dl class="vessel-details__rows">
        <div v-for="row in location" :key="row.key">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}<small v-if="row.inferred"> · {{ t('inferred') }}</small></dd>
        </div>
      </dl>
      <p class="vessel-details__source">
        {{ [t('Ports: NGA World Port Index'), location.some((row) => row.key === 'zone') ? t('waters: Marine Regions (CC BY 4.0)') : '', Number.isFinite(detail?.offshoreKm) ? t('coast: Natural Earth') : ''].filter(Boolean).join(' · ') }}
      </p>
    </section>

    <section v-if="sea.length" class="entity-card__section vessel-details__block" data-vessel-sea>
      <h4>{{ t('Sea and wind') }}</h4>
      <dl class="vessel-details__rows">
        <div v-for="row in sea" :key="row.key">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </div>
      </dl>
      <p class="vessel-details__source"><a href="https://open-meteo.com/" target="_blank" rel="noopener">{{ t('Weather data by Open-Meteo.com') }}</a> · {{ t('model values for this spot, not the ship’s own') }}</p>
    </section>

    <section v-if="identityRows.length || shipImage || links.length" class="entity-card__section vessel-details__block" data-vessel-identity>
      <h4>{{ t('Identity') }}</h4>
      <a v-if="shipImage" class="vessel-details__image" :href="shipImage.link" target="_blank" rel="noopener">
        <img :src="shipImage.src" :alt="t('Photo of {name}', { name: ship?.label || name })" loading="lazy" v-on="{ error: onImageError }" />
        <small>{{ t('Image: Wikimedia Commons (see its licence)') }}</small>
      </a>
      <dl v-if="identityRows.length" class="vessel-details__rows">
        <div v-for="row in identityRows" :key="row.key">
          <dt>{{ row.label }}</dt>
          <dd>{{ row.value }}</dd>
        </div>
      </dl>
      <div v-if="links.length || ship?.wikipedia || ship?.qid" class="entity-card__links vessel-details__links">
        <a v-for="link in links" :key="link.kind" :href="link.href" target="_blank" rel="noopener noreferrer">{{ t(link.label) }} ↗</a>
        <a v-if="ship?.qid" :href="`https://www.wikidata.org/wiki/${ship.qid}`" target="_blank" rel="noopener noreferrer">{{ t('Wikidata') }} ↗</a>
        <a v-if="ship?.wikipedia" :href="ship.wikipedia" target="_blank" rel="noopener noreferrer">{{ t('Wikipedia') }} ↗</a>
      </div>
      <p class="vessel-details__source">{{ identitySource }}</p>
    </section>
  </div>
</template>
