import { WebhookNotifier } from './webhook-notifier.js';

const MAX_ATTEMPTS = 5;
const MAX_DELIVERIES = 2_000;
const MAX_FLUSH_BATCH = 5;

export class NotificationService {
  #flushInFlight = null;
  #retryTimer = null;
  #started = false;

  constructor({ store, config, logger }) {
    this.store = store;
    this.logger = logger.child({ component: 'notifications' });
    this.webhook = config.webhookUrl
      ? new WebhookNotifier({
          url: config.webhookUrl,
          secret: config.webhookSecret,
          allowedHosts: config.allowedWebhookHosts,
          logger,
        })
      : null;
  }

  async start() {
    if (this.#started) return;
    this.#started = true;
    void this.flushPending().catch((error) => {
      this.logger.warn('Webhook worker failed to start', {
        error: error instanceof Error ? error.message : 'unknown error',
      });
    });
  }

  async stop() {
    this.#started = false;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    await this.#flushInFlight;
  }

  async dispatch(events) {
    const deliverable = events.filter((event) => event.matchedSubscriptionIds.length > 0);
    for (const event of deliverable) {
      this.logger.info('Availability event', {
        eventId: event.id,
        eventType: event.type,
        showtimeId: event.showtimeId,
        subscribers: event.matchedSubscriptionIds.length,
      });
    }
    if (!this.webhook) return;
    if (deliverable.length > 0) {
      await this.store.update((state) => {
        for (const event of deliverable) {
          const key = `${event.id}:webhook`;
          const subscriptions = state.subscriptions
            .filter((subscription) => event.matchedSubscriptionIds.includes(subscription.id))
            .map(({ id, name }) => ({ id, name }));
          const existing = state.deliveries.find((delivery) => delivery.key === key);
          if (existing) {
            existing.event ??= structuredClone(event);
            existing.subscriptions ??= subscriptions;
            continue;
          }
          state.deliveries.push({
            key,
            eventId: event.id,
            channel: 'webhook',
            status: 'pending',
            attempts: 0,
            nextAttemptAt: new Date().toISOString(),
            leaseUntil: null,
            lastError: null,
            event: structuredClone(event),
            subscriptions,
          });
        }
        const active = state.deliveries.filter((delivery) =>
          ['pending', 'sending'].includes(delivery.status),
        );
        if (active.length > MAX_DELIVERIES) {
          throw new Error('Notification outbox capacity is exhausted');
        }
        const terminal = state.deliveries.filter((delivery) =>
          ['delivered', 'failed'].includes(delivery.status),
        );
        const terminalSlots = MAX_DELIVERIES - active.length;
        state.deliveries = [
          ...(terminalSlots > 0 ? terminal.slice(-terminalSlots) : []),
          ...active,
        ];
      });
    }
    void this.flushPending().catch((error) => {
      this.logger.warn('Webhook worker dispatch failed', {
        error: error instanceof Error ? error.message : 'unknown error',
      });
    });
  }

  flushPending() {
    if (!this.webhook) return Promise.resolve();
    if (this.#flushInFlight) return this.#flushInFlight;
    this.#flushInFlight = this.#flushPending().finally(() => {
      this.#flushInFlight = null;
      void this.#scheduleNext().catch((error) => {
        this.logger.warn('Could not schedule webhook retry', {
          error: error instanceof Error ? error.message : 'unknown error',
        });
      });
    });
    return this.#flushInFlight;
  }

  async #scheduleNext() {
    if (!this.#started || !this.webhook) return;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    const state = await this.store.read();
    const dueTimes = state.deliveries
      .filter(
        (delivery) =>
          delivery.channel === 'webhook' &&
          delivery.attempts < MAX_ATTEMPTS &&
          ['pending', 'sending'].includes(delivery.status),
      )
      .map((delivery) =>
        new Date(delivery.status === 'sending' ? delivery.leaseUntil ?? 0 : delivery.nextAttemptAt).getTime(),
      )
      .filter(Number.isFinite);
    if (dueTimes.length === 0) return;
    const delay = Math.min(Math.max(250, Math.min(...dueTimes) - Date.now()), 2_147_000_000);
    this.#retryTimer = setTimeout(async () => {
      this.#retryTimer = null;
      try {
        await this.flushPending();
      } catch (error) {
        this.logger.warn('Webhook retry loop failed', {
          error: error instanceof Error ? error.message : 'unknown error',
        });
        await this.#scheduleNext();
      }
    }, delay);
    this.#retryTimer.unref?.();
  }

  async #flushPending() {
    let processed = 0;
    while (processed < MAX_FLUSH_BATCH) {
      const claimed = await this.store.update((state) => {
        const now = Date.now();
        const delivery = state.deliveries.find(
          (item) =>
            item.channel === 'webhook' &&
            item.attempts < MAX_ATTEMPTS &&
            ((item.status === 'pending' && new Date(item.nextAttemptAt).getTime() <= now) ||
              (item.status === 'sending' && new Date(item.leaseUntil ?? 0).getTime() <= now)),
        );
        if (!delivery) return null;
        const event = delivery.event ?? state.events.find((item) => item.id === delivery.eventId);
        if (!event) {
          delivery.status = 'failed';
          delivery.lastError = 'event no longer retained';
          return { skip: true };
        }
        delivery.status = 'sending';
        delivery.leaseUntil = new Date(now + 60_000).toISOString();
        const subscriptions =
          delivery.subscriptions ??
          state.subscriptions
            .filter((item) => event.matchedSubscriptionIds.includes(item.id))
            .map(({ id, name }) => ({ id, name }));
        return {
          delivery: structuredClone(delivery),
          event: structuredClone(event),
          subscriptions: structuredClone(subscriptions),
        };
      });
      if (!claimed) return;
      processed += 1;
      if (claimed.skip) continue;
      try {
        await this.webhook.send(claimed.event, claimed.subscriptions);
        await this.#markDelivery(claimed.delivery.key, true, null);
      } catch (error) {
        this.logger.warn('Webhook delivery failed', {
          eventId: claimed.event.id,
          error: error instanceof Error ? error.message : 'unknown error',
        });
        await this.#markDelivery(
          claimed.delivery.key,
          false,
          error instanceof Error ? error.message : 'unknown',
        );
      }
    }
  }

  async #markDelivery(key, success, errorMessage) {
    await this.store.update((state) => {
      const delivery = state.deliveries.find((item) => item.key === key);
      if (!delivery) return;
      delivery.attempts += 1;
      delivery.status = success ? 'delivered' : delivery.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
      delivery.leaseUntil = null;
      delivery.lastError = success ? null : String(errorMessage).slice(0, 200);
      const delayMinutes = Math.min(2 ** delivery.attempts, 60);
      delivery.nextAttemptAt = new Date(Date.now() + delayMinutes * 60_000).toISOString();
      if (success || delivery.status === 'failed') {
        delete delivery.event;
        delete delivery.subscriptions;
      }
    });
  }
}
