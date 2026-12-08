import {
  formatDate,
  formatRelativeTime,
  msg,
  t,
  tn,
} from '../../i18n/index.js';
import {
  LICENSED_SOURCES,
  SOCIAL_SOURCES,
  TIME_WINDOWS,
  filterByTimeWindow,
  itemTime,
  mediaCloud,
  mediaPreview,
  normalizeTimeWindow,
} from './records.js';

export const EYEWITNESS_LAYER_ID = 'eyewitness';
export const EYEWITNESS_OVERLAY_SOURCE_ID = 'eyewitness';

export const SOURCE_STYLE = Object.freeze({
  bluesky: { label: 'Bluesky', color: '#4aa8ff' }, // i18n-ignore: provider product name
  reddit: { label: 'Reddit', color: '#ff7a45' }, // i18n-ignore: provider product name
  wikimedia: { label: 'Wikimedia Commons', color: '#4be3a0' }, // i18n-ignore: provider product name
  flickr: { label: 'Flickr', color: '#ff6b9a' }, // i18n-ignore: provider product name
});
export const CLUSTER_COLOR = '#ffb547';

const PRECISION_LABELS = Object.freeze({
  exif: msg('Photo GPS'),
  geotag: msg('Geotagged'),
  query: msg('Placed by search'),
  none: msg('Not placed'),
});
const ROUTE_NAMES = Object.freeze({
  social: 'Bluesky · Reddit', // i18n-ignore: provider product names
  geo: 'Wikimedia Commons · Flickr', // i18n-ignore: provider product names
});

/** "5 minutes ago", "3 hours ago", "2 days ago". */
export function ageLabel(at, now) {
  const minutes = Math.round((now - at) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (Math.abs(minutes) < 60) return formatRelativeTime(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return formatRelativeTime(-hours, 'hour');
  return formatRelativeTime(-Math.round(hours / 24), 'day');
}

const timeLabel = (at) =>
  Number.isFinite(at)
    ? formatDate(at, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

/** Why a card shows no picture, or null when it shows one or has none. */
function hiddenNote(item, preview) {
  if (preview) return null;
  if (item.sensitive) return t('Marked sensitive — open the post to view');
  if (SOCIAL_SOURCES.includes(item.source))
    return item.mediaUrl || item.thumbUrl
      ? t('Media not shown until faces and plates can be blurred')
      : null;
  if (LICENSED_SOURCES.includes(item.source) && !item.license)
    return t('No licence given — open the original');
  return null;
}

/**
 * One card of the panel. The only picture a card carries is the one
 * `mediaPreview` allows; the item's own media and thumbnail addresses never
 * reach the view.
 */
export function itemView(item, now = Date.now()) {
  const preview = mediaPreview(item);
  const at = itemTime(item);
  const style = SOURCE_STYLE[item.source];
  return {
    key: `${item.source}:${item.id}`,
    source: item.source,
    sourceLabel: style.label,
    color: style.color,
    author: item.author,
    time: timeLabel(at),
    iso: new Date(at).toISOString(),
    age: ageLabel(at, now),
    taken: Boolean(item.takenAt),
    text: item.text,
    kind: item.kind,
    postUrl: item.postUrl,
    precision: t(PRECISION_LABELS[item.locationPrecision]),
    placed:
      item.locationPrecision === 'exif' || item.locationPrecision === 'geotag',
    sensitive: item.sensitive,
    preview: preview
      ? {
          url: preview.thumbUrl,
          credit: [preview.author, preview.license].filter(Boolean).join(' · '),
        }
      : null,
    note: hiddenNote(item, preview),
  };
}

/** What the panel says of each route that found nothing it could use. */
export function routeNotices(routes) {
  const notes = [];
  for (const id of ['social', 'geo']) {
    const route = routes?.[id];
    if (!route) continue;
    const name = ROUTE_NAMES[id];
    if (route.keyRequired)
      notes.push(
        t('Some {sources} results need a key — add it in Provider Settings', {
          sources: name,
        }),
      );
    if (route.status === 'unavailable')
      notes.push(
        t('{sources} search is not on this server', { sources: name }),
      );
    else if (route.status === 'error')
      notes.push(t('{sources} search unavailable', { sources: name }));
  }
  return notes;
}

/** The time filter's buttons. */
export function windowChoices(active) {
  return Object.keys(TIME_WINDOWS).map((id) => ({
    id,
    label:
      id === 'all'
        ? t('All')
        : t('{hours} h', { hours: Number.parseInt(id, 10) }),
    active: id === active,
  }));
}

/**
 * The Eyewitness panel as its view renders it: the event, the time filter,
 * what each route said and the cards in the window, oldest first.
 */
export function panelView({
  event = null,
  items = [],
  window: windowId = 'all',
  routes = null,
  loading = false,
  error = null,
  now = Date.now(),
} = {}) {
  const active = normalizeTimeWindow(windowId);
  const shown = filterByTimeWindow(items, active, now);
  const cloud = mediaCloud(shown, event);
  const placed = cloud.markers.reduce((n, m) => n + m.items.length, 0);
  let status = 'ready';
  let statusText = null;
  if (!event) {
    status = 'idle';
    statusText = t('Open a News report and choose Eyewitness Media');
  } else if (loading && !items.length) {
    status = 'loading';
    statusText = t('Searching public posts and photo archives…');
  } else if (error && !items.length) {
    status = 'error';
    statusText = t('Eyewitness search unavailable');
  } else if (!items.length) {
    status = 'empty';
    statusText = t('No public media found for this event yet');
  } else if (!shown.length) {
    status = 'empty';
    statusText = t('Nothing in this time window');
  }
  return {
    event: event
      ? {
          title: event.title || '',
          place: event.place || '',
          when: timeLabel(Date.parse(event.at || event.firstAt)),
        }
      : null,
    window: active,
    windows: windowChoices(active),
    status,
    statusText,
    loading,
    notices: routeNotices(routes),
    summary: event
      ? tn(shown.length, '{count} item', '{count} items', {
          count: shown.length,
        }) +
        (shown.length
          ? ` · ${t('{placed} on the map · {cluster} near the event', {
              placed,
              cluster: cloud.cluster?.items.length ?? 0,
            })}`
          : '')
      : '',
    items: shown.map((item) => itemView(item, now)),
  };
}
