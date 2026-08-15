import { detectChange } from './change-detector.js';
import { EVENT_TYPES, matchesSubscription } from './domain.js';
import { ProviderError } from './providers/errors.js';

const MAX_EVENTS = 1_000;
const MAX_SHOWTIMES = 500;
const MAX_DELIVERIES = 2_000;

export class SnapshotProcessor {
  constructor(
    store,
    {
      targetVenueId = null,
      deliveryChannels = [],
      maxSnapshotAgeMs = Infinity,
      eventCooldownMs = 0,
      clock = Date.now,
    } = {},
  ) {
    this.store = store;
    this.targetVenueId = targetVenueId;
    this.deliveryChannels = deliveryChannels;
    this.maxSnapshotAgeMs = maxSnapshotAgeMs;
    this.eventCooldownMs = eventCooldownMs;
    this.clock = clock;
  }

  async process(snapshot) {
    if (this.targetVenueId && snapshot.venue.id !== this.targetVenueId) {
      throw new ProviderError(`Snapshot venue must be ${this.targetVenueId}`, {
        fatal: true,
        code: 'VENUE_POLICY',
      });
    }
    const now = this.clock();
    const generatedAt = new Date(snapshot.generatedAt).getTime();
    if (generatedAt > now + 5 * 60_000) {
      throw new ProviderError('Snapshot generatedAt is too far in the future', {
        fatal: true,
        code: 'FUTURE_SNAPSHOT',
      });
    }
    if (now - generatedAt > this.maxSnapshotAgeMs) {
      throw new ProviderError('Snapshot is too stale to produce availability events', {
        fatal: true,
        code: 'STALE_SNAPSHOT',
      });
    }
    if (
      snapshot.showtimes.some(
        (showtime) => now - new Date(showtime.observedAt).getTime() > this.maxSnapshotAgeMs,
      )
    ) {
      throw new ProviderError('Snapshot contains stale showtime observations', {
        fatal: true,
        code: 'STALE_OBSERVATION',
      });
    }
    return this.store.update((state) => {
      if (state.meta.sourceSuspended) {
        throw new ProviderError('Source is suspended pending administrator review', {
          fatal: true,
          code: 'SOURCE_SUSPENDED',
        });
      }
      const sourceIdentity = `${snapshot.source.id}|${snapshot.venue.id}`;
      if (state.meta.sourceIdentity && state.meta.sourceIdentity !== sourceIdentity) {
        throw new ProviderError('Snapshot source identity changed; use a separate DATA_FILE after review', {
          fatal: true,
          code: 'SOURCE_IDENTITY_CHANGED',
        });
      }
      state.meta.sourceIdentity = sourceIdentity;
      if (
        state.meta.lastSnapshotAt &&
        new Date(snapshot.generatedAt).getTime() <= new Date(state.meta.lastSnapshotAt).getTime()
      ) {
        state.meta.lastPollAt = new Date().toISOString();
        state.meta.lastPollOutcome = 'stale-snapshot';
        return [];
      }
      const isBaseline = !state.meta.hasBaseline;
      const previousShowtimes = state.showtimes;
      const nextIds = new Set(snapshot.showtimes.map((showtime) => showtime.id));
      const newEvents = [];
      state.meta.eventCooldowns ??= {};

      const acceptChange = (change) => {
        if (!change || state.events.some((item) => item.id === change.id)) return;
        const cooldownKey = `${change.showtimeId}:${change.type}`;
        const lastAcceptedAt = new Date(state.meta.eventCooldowns[cooldownKey] ?? 0).getTime();
        if (this.eventCooldownMs > 0 && now - lastAcceptedAt < this.eventCooldownMs) return;
        state.meta.eventCooldowns[cooldownKey] = new Date(now).toISOString();
        newEvents.push(change);
      };

      for (const showtime of snapshot.showtimes) {
        state.absentCounts[showtime.id] = 0;
        const previous = previousShowtimes[showtime.id] ?? null;
        if (!isBaseline) {
          const change = detectChange(previous, showtime, snapshot.generatedAt);
          acceptChange(change);
        }
        state.showtimes[showtime.id] = showtime;
      }

      for (const [id, previous] of Object.entries(previousShowtimes)) {
        if (nextIds.has(id)) continue;
        const startsAt = new Date(previous.startsAt).getTime();
        if (startsAt < this.clock() - 3_600_000) {
          delete state.showtimes[id];
          delete state.absentCounts[id];
          continue;
        }
        state.absentCounts[id] = (state.absentCounts[id] ?? 0) + 1;
        if (state.absentCounts[id] === 2 && !isBaseline) {
          const change = detectChange(previous, null, snapshot.generatedAt);
          if (change) {
            acceptChange(change);
            state.showtimes[id] = change.current;
          } else {
            delete state.showtimes[id];
            delete state.absentCounts[id];
          }
        }
      }

      for (const event of newEvents) {
        event.matchedSubscriptionIds = state.subscriptions
          .filter((subscription) => matchesSubscription(subscription, event))
          .map((subscription) => subscription.id);
        state.events.push(event);
        if (event.matchedSubscriptionIds.length > 0) {
          const subscriptions = state.subscriptions
            .filter((subscription) => event.matchedSubscriptionIds.includes(subscription.id))
            .map(({ id, name }) => ({ id, name }));
          for (const channel of this.deliveryChannels) {
            const key = `${event.id}:${channel}`;
            if (state.deliveries.some((delivery) => delivery.key === key)) continue;
            state.deliveries.push({
              key,
              eventId: event.id,
              channel,
              status: 'pending',
              attempts: 0,
              nextAttemptAt: new Date().toISOString(),
              leaseUntil: null,
              lastError: null,
              event: structuredClone(event),
              subscriptions,
            });
          }
        }
      }

      const currentShowtimes = snapshot.showtimes
        .map((item) => state.showtimes[item.id])
        .filter(Boolean)
        .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
      const currentIds = new Set(currentShowtimes.map((item) => item.id));
      const retainedMissingShowtimes = Object.values(state.showtimes)
        .filter((item) => !currentIds.has(item.id))
        .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
      const orderedShowtimes = [...currentShowtimes, ...retainedMissingShowtimes].slice(0, MAX_SHOWTIMES);
      state.showtimes = Object.fromEntries(orderedShowtimes.map((item) => [item.id, item]));
      const retainedIds = new Set(orderedShowtimes.map((item) => item.id));
      state.absentCounts = Object.fromEntries(
        Object.entries(state.absentCounts).filter(([id]) => retainedIds.has(id)),
      );
      state.events = state.events.slice(-MAX_EVENTS);
      const activeDeliveries = state.deliveries.filter((delivery) =>
        ['pending', 'sending'].includes(delivery.status),
      );
      if (activeDeliveries.length > MAX_DELIVERIES) {
        throw new ProviderError('Notification outbox capacity is exhausted', {
          code: 'OUTBOX_CAPACITY',
          retryAfterMs: 60_000,
          statusCode: 503,
        });
      }
      const terminalDeliveries = state.deliveries.filter((delivery) =>
        ['delivered', 'failed'].includes(delivery.status),
      );
      const terminalSlots = MAX_DELIVERIES - activeDeliveries.length;
      state.deliveries = [
        ...(terminalSlots > 0 ? terminalDeliveries.slice(-terminalSlots) : []),
        ...activeDeliveries,
      ];
      if (this.eventCooldownMs > 0) {
        const cutoff = now - this.eventCooldownMs * 2;
        const cooldownEntries = Object.entries(state.meta.eventCooldowns)
          .filter(([key, value]) => {
            if (new Date(value).getTime() < cutoff) return false;
            const type = EVENT_TYPES.find((candidate) => key.endsWith(`:${candidate}`));
            const showtimeId = type ? key.slice(0, -(type.length + 1)) : null;
            return Boolean(showtimeId && retainedIds.has(showtimeId));
          })
          .sort(([, left], [, right]) => new Date(right) - new Date(left))
          .slice(0, MAX_SHOWTIMES * EVENT_TYPES.length);
        state.meta.eventCooldowns = Object.fromEntries(cooldownEntries);
      } else {
        state.meta.eventCooldowns = {};
      }
      state.meta.hasBaseline = true;
      state.meta.lastSnapshotAt = snapshot.generatedAt;
      state.meta.lastPollAt = new Date().toISOString();
      state.meta.lastPollOutcome = 'ok';
      return structuredClone(newEvents);
    });
  }
}
