import { createHash, randomUUID } from 'node:crypto';

export const AVAILABILITY_STATES = Object.freeze([
  'unknown',
  'not_on_sale',
  'available',
  'limited',
  'sold_out',
  'cancelled',
  'ended',
]);
export const QUANTITY_BANDS = Object.freeze(['unknown', '1-5', '6-20', '20+']);
export const EVENT_TYPES = Object.freeze([
  'showtime_added',
  'sales_opened',
  'availability_returned',
  'availability_increased',
  'sold_out',
  'showtime_cancelled',
]);

const availabilitySet = new Set(AVAILABILITY_STATES);
const bandSet = new Set(QUANTITY_BANDS);
const eventSet = new Set(EVENT_TYPES);
const SNAPSHOT_KEYS = new Set(['schemaVersion', 'source', 'venue', 'generatedAt', 'showtimes']);
const SOURCE_KEYS = new Set(['id', 'name', 'kind']);
const VENUE_KEYS = new Set(['id', 'name', 'timezone']);
const SHOWTIME_KEYS = new Set([
  'id',
  'movieTitle',
  'startsAt',
  'auditorium',
  'format',
  'availability',
  'quantityBand',
  'purchaseUrl',
  'observedAt',
]);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return value;
}

function allowedKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new TypeError(`${label}.${key} is not allowed by the snapshot schema`);
    }
  }
}

function text(value, label, { min = 1, max = 160 } = {}) {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  const clean = value.trim();
  if (clean.length < min || clean.length > max) {
    throw new TypeError(`${label} must contain ${min}-${max} characters`);
  }
  return clean;
}

function isoDate(value, label) {
  const clean = text(value, label, { max: 40 });
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(clean);
  if (!match) throw new TypeError(`${label} must be an RFC 3339 date-time with an explicit timezone`);
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const daysInMonth = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
  const offsetHour = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
  const offsetMinute = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
  if (
    day < 1 ||
    day > daysInMonth ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 14 ||
    offsetMinute > 59 ||
    (offsetHour === 14 && offsetMinute !== 0)
  ) {
    throw new TypeError(`${label} must be a valid RFC 3339 date-time`);
  }
  const date = new Date(clean);
  if (Number.isNaN(date.getTime())) throw new TypeError(`${label} must be a valid RFC 3339 date-time`);
  return date.toISOString();
}

function enumValue(value, allowed, label) {
  if (!allowed.has(value)) throw new TypeError(`${label} has an unsupported value`);
  return value;
}

function safePurchaseUrl(value, allowedHosts) {
  if (value === undefined || value === null || value === '') return null;
  const url = new URL(text(value, 'purchaseUrl', { max: 1_024 }));
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new TypeError('purchaseUrl must be a credential-free HTTPS URL');
  }
  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new TypeError(`purchaseUrl host is not allowed: ${url.hostname}`);
  }
  return url.toString();
}

export function parseSnapshot(input, { purchaseHosts = [] } = {}) {
  const root = object(input, 'snapshot');
  allowedKeys(root, SNAPSHOT_KEYS, 'snapshot');
  if (root.schemaVersion !== 1) throw new TypeError('schemaVersion must equal 1');
  const source = object(root.source, 'source');
  const venue = object(root.venue, 'venue');
  allowedKeys(source, SOURCE_KEYS, 'source');
  allowedKeys(venue, VENUE_KEYS, 'venue');
  if (!Array.isArray(root.showtimes) || root.showtimes.length > 500) {
    throw new TypeError('showtimes must be an array with at most 500 entries');
  }

  const normalized = {
    schemaVersion: 1,
    source: {
      id: text(source.id, 'source.id', { max: 80 }),
      name: text(source.name, 'source.name', { max: 160 }),
      kind: text(source.kind, 'source.kind', { max: 40 }),
    },
    venue: {
      id: text(venue.id, 'venue.id', { max: 100 }),
      name: text(venue.name, 'venue.name', { max: 160 }),
      timezone: venue.timezone ? text(venue.timezone, 'venue.timezone', { max: 64 }) : 'Asia/Shanghai',
    },
    generatedAt: isoDate(root.generatedAt, 'generatedAt'),
    showtimes: root.showtimes.map((raw, index) => {
      const showtime = object(raw, `showtimes[${index}]`);
      for (const forbidden of ['seats', 'seatMap', 'seatIds', 'availableSeatIds', 'holdToken']) {
        if (Object.hasOwn(showtime, forbidden)) {
          throw new TypeError(`showtimes[${index}].${forbidden} is intentionally unsupported`);
        }
      }
      allowedKeys(showtime, SHOWTIME_KEYS, `showtimes[${index}]`);
      return {
        id: text(showtime.id, `showtimes[${index}].id`, { max: 120 }),
        movieTitle: text(showtime.movieTitle, `showtimes[${index}].movieTitle`, { max: 200 }),
        startsAt: isoDate(showtime.startsAt, `showtimes[${index}].startsAt`),
        auditorium: text(showtime.auditorium, `showtimes[${index}].auditorium`, { max: 120 }),
        format: text(showtime.format, `showtimes[${index}].format`, { max: 80 }),
        availability: enumValue(
          showtime.availability,
          availabilitySet,
          `showtimes[${index}].availability`,
        ),
        quantityBand: enumValue(
          showtime.quantityBand ?? 'unknown',
          bandSet,
          `showtimes[${index}].quantityBand`,
        ),
        purchaseUrl: safePurchaseUrl(showtime.purchaseUrl, purchaseHosts),
        observedAt: isoDate(showtime.observedAt ?? root.generatedAt, `showtimes[${index}].observedAt`),
      };
    }),
  };

  const ids = new Set();
  for (const showtime of normalized.showtimes) {
    const namespacedId = `${normalized.source.id}:${showtime.id}`;
    if (ids.has(namespacedId)) throw new TypeError(`duplicate showtime id: ${showtime.id}`);
    ids.add(namespacedId);
    showtime.id = namespacedId;
    if (new Date(showtime.observedAt).getTime() > new Date(normalized.generatedAt).getTime() + 5 * 60_000) {
      throw new TypeError('showtime observedAt cannot be more than 5 minutes after generatedAt');
    }
  }
  return normalized;
}

export function parseSubscription(input) {
  const root = object(input, 'subscription');
  const movieKeywords = Array.isArray(root.movieKeywords)
    ? root.movieKeywords.map((item, index) => text(item, `movieKeywords[${index}]`, { max: 80 }))
    : [];
  const formats = Array.isArray(root.formats)
    ? root.formats.map((item, index) => text(item, `formats[${index}]`, { max: 80 }))
    : [];
  const eventTypes = Array.isArray(root.eventTypes)
    ? root.eventTypes.map((item, index) => enumValue(item, eventSet, `eventTypes[${index}]`))
    : [...EVENT_TYPES];
  return {
    id: typeof root.id === 'string' && root.id ? text(root.id, 'id', { max: 100 }) : randomUUID(),
    name: text(root.name, 'name', { max: 100 }),
    movieKeywords: [...new Set(movieKeywords)],
    formats: [...new Set(formats)],
    eventTypes: [...new Set(eventTypes)],
    enabled: root.enabled !== false,
    createdAt: root.createdAt ? isoDate(root.createdAt, 'createdAt') : new Date().toISOString(),
  };
}

export function matchesSubscription(subscription, event) {
  if (!subscription.enabled || !subscription.eventTypes.includes(event.type)) return false;
  const showtime = event.current ?? event.previous;
  if (!showtime) return false;
  const title = showtime.movieTitle.toLocaleLowerCase('zh-CN');
  const keywordMatch =
    subscription.movieKeywords.length === 0 ||
    subscription.movieKeywords.some((keyword) => title.includes(keyword.toLocaleLowerCase('zh-CN')));
  const formatMatch =
    subscription.formats.length === 0 ||
    subscription.formats.some(
      (format) => format.toLocaleLowerCase('zh-CN') === showtime.format.toLocaleLowerCase('zh-CN'),
    );
  return keywordMatch && formatMatch;
}

export function stableEventId(showtimeId, type, previous, current) {
  return createHash('sha256')
    .update(JSON.stringify({ showtimeId, type, previous, current }))
    .digest('hex')
    .slice(0, 32);
}
