import { stableEventId } from './domain.js';

const AVAILABLE = new Set(['available', 'limited']);
const BAND_RANK = new Map([
  ['unknown', 0],
  ['1-5', 1],
  ['6-20', 2],
  ['20+', 3],
]);

function event(type, previous, current, createdAt) {
  const showtime = current ?? previous;
  const id = stableEventId(showtime.id, type, previous, current);
  return {
    id,
    type,
    showtimeId: showtime.id,
    previous,
    current,
    createdAt,
    matchedSubscriptionIds: [],
  };
}

export function detectChange(previous, current, createdAt = new Date().toISOString()) {
  if (!previous && current) return event('showtime_added', null, current, createdAt);
  if (previous && !current) {
    if (['cancelled', 'ended'].includes(previous.availability)) return null;
    const cancelled = { ...previous, availability: 'cancelled', observedAt: createdAt };
    return event('showtime_cancelled', previous, cancelled, createdAt);
  }
  if (!previous || !current) return null;

  const wasAvailable = AVAILABLE.has(previous.availability);
  const isAvailable = AVAILABLE.has(current.availability);
  if (previous.availability === 'sold_out' && isAvailable) {
    return event('availability_returned', previous, current, createdAt);
  }
  if (!wasAvailable && isAvailable) return event('sales_opened', previous, current, createdAt);
  if (wasAvailable && current.availability === 'sold_out') {
    return event('sold_out', previous, current, createdAt);
  }
  if (
    isAvailable &&
    wasAvailable &&
    (BAND_RANK.get(current.quantityBand) ?? 0) > (BAND_RANK.get(previous.quantityBand) ?? 0)
  ) {
    return event('availability_increased', previous, current, createdAt);
  }
  if (previous.availability !== 'cancelled' && current.availability === 'cancelled') {
    return event('showtime_cancelled', previous, current, createdAt);
  }
  return null;
}
