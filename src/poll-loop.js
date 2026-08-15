import { ProviderError } from './providers/errors.js';

function shanghaiDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value;
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

function positiveJitter(milliseconds) {
  const factor = 1 + Math.random() * 0.2;
  return Math.max(250, Math.round(milliseconds * factor));
}

const MAX_TIMER_MS = 2_147_000_000;

export class PollLoop {
  #timer = null;
  #inFlight = null;
  #stopped = true;
  #failures = 0;

  constructor({ provider, processor, notifications, store, config, logger }) {
    this.provider = provider;
    this.processor = processor;
    this.notifications = notifications;
    this.store = store;
    this.config = config;
    this.logger = logger.child({ component: 'poller' });
  }

  async start() {
    if (!this.provider || !this.#stopped) return;
    this.#stopped = false;
    const state = await this.store.read();
    if (state.meta.sourceSuspended) {
      this.logger.warn('Source remains suspended pending administrator review', {
        reason: state.meta.sourceSuspendedReason,
      });
      return;
    }
    const remaining =
      this.provider.descriptor.externalNetwork && state.meta.nextPollNotBefore
        ? Math.max(0, new Date(state.meta.nextPollNotBefore).getTime() - Date.now())
        : 0;
    this.#schedule(remaining);
  }

  async stop() {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#inFlight;
  }

  pollOnce() {
    if (!this.provider) return Promise.resolve({ outcome: 'push-mode' });
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#pollOnceGuarded();
    return this.#inFlight.finally(() => {
      this.#inFlight = null;
    });
  }

  async #pollOnceGuarded() {
    const state = await this.store.read();
    if (state.meta.sourceSuspended) {
      return { outcome: 'suspended', fatal: true, reason: state.meta.sourceSuspendedReason };
    }
    if (this.provider.descriptor.externalNetwork && state.meta.nextPollNotBefore) {
      const remaining = new Date(state.meta.nextPollNotBefore).getTime() - Date.now();
      if (remaining > 0) return { outcome: 'deferred', retryAfterMs: remaining };
    }
    return this.#run();
  }

  async resume() {
    await this.store.update((state) => {
      state.meta.sourceSuspended = false;
      state.meta.sourceSuspendedReason = null;
      if (this.provider?.descriptor.externalNetwork && state.meta.lastPollAt) {
        const hardMinimum = Math.max(
          this.config.pollIntervalMs,
          this.provider.descriptor.minimumPollIntervalMs ?? 0,
        );
        const earliest = new Date(state.meta.lastPollAt).getTime() + hardMinimum;
        const existing = state.meta.nextPollNotBefore
          ? new Date(state.meta.nextPollNotBefore).getTime()
          : 0;
        state.meta.nextPollNotBefore = new Date(Math.max(existing, earliest)).toISOString();
      }
      state.meta.lastPollOutcome = 'manually-resumed';
      state.meta.lastManualResumeAt = new Date().toISOString();
    });
    this.#failures = 0;
    if (this.provider && !this.#stopped && !this.#timer && !this.#inFlight) this.#schedule(0);
  }

  async #run() {
    const descriptor = this.provider.descriptor;
    if (descriptor.externalNetwork) {
      const reservation = await this.#reserveExternalRequest();
      if (reservation.outcome === 'deferred') {
        return { outcome: 'deferred', retryAfterMs: reservation.retryAfterMs };
      }
      if (reservation.outcome === 'budget-exhausted') {
        await this.#recordOutcome('budget-exhausted');
        this.logger.warn('Daily source request budget exhausted');
        return { outcome: 'budget-exhausted' };
      }
    }

    try {
      const result = await this.provider.fetchSnapshot();
      this.#failures = 0;
      if (result.kind === 'not-modified') {
        await this.#recordOutcome('not-modified');
        await this.notifications.flushPending();
        return { outcome: 'not-modified', events: 0 };
      }
      const events = await this.processor.process(result.snapshot);
      this.provider.acknowledge?.(result);
      await this.notifications.dispatch(events);
      this.logger.info('Snapshot processed', {
        source: descriptor.id,
        showtimes: result.snapshot.showtimes.length,
        events: events.length,
      });
      return { outcome: 'ok', events: events.length };
    } catch (error) {
      this.#failures += 1;
      const providerError = error instanceof ProviderError ? error : null;
      const reason = providerError?.code ?? 'UNEXPECTED_ERROR';
      await this.#recordOutcome(providerError?.fatal ? 'suspended' : 'error', {
        suspended: Boolean(providerError?.fatal),
        reason,
        retryAfterMs: providerError?.retryAfterMs ?? null,
      });
      this.logger.error('Source poll failed', {
        source: descriptor.id,
        code: reason,
        fatal: Boolean(providerError?.fatal),
      });
      return {
        outcome: providerError?.fatal ? 'suspended' : 'error',
        retryAfterMs: providerError?.retryAfterMs ?? null,
        fatal: Boolean(providerError?.fatal),
      };
    }
  }

  async #reserveExternalRequest() {
    return this.store.update((state) => {
      const now = Date.now();
      if (state.meta.nextPollNotBefore) {
        const remaining = new Date(state.meta.nextPollNotBefore).getTime() - now;
        if (remaining > 0) return { outcome: 'deferred', retryAfterMs: remaining };
      }
      const day = shanghaiDay();
      if (state.meta.requestBudget.day !== day) {
        state.meta.requestBudget = { day, count: 0 };
      }
      if (state.meta.requestBudget.count >= this.config.dailyRequestBudget) {
        return { outcome: 'budget-exhausted' };
      }
      state.meta.requestBudget.count += 1;
      const hardMinimum = Math.max(
        this.config.pollIntervalMs,
        this.provider.descriptor.minimumPollIntervalMs ?? 0,
      );
      state.meta.lastPollAt = new Date(now).toISOString();
      state.meta.lastPollOutcome = 'request-started';
      state.meta.nextPollNotBefore = new Date(now + hardMinimum).toISOString();
      return { outcome: 'reserved' };
    });
  }

  async #recordOutcome(outcome, { suspended = false, reason = null, retryAfterMs = null } = {}) {
    await this.store.update((state) => {
      state.meta.lastPollAt = new Date().toISOString();
      state.meta.lastPollOutcome = outcome;
      if (suspended && !state.meta.sourceSuspended) {
        state.meta.sourceSuspended = true;
        state.meta.sourceSuspendedReason = reason;
      }
      if (retryAfterMs) {
        const retryAt = Date.now() + retryAfterMs;
        const existing = state.meta.nextPollNotBefore
          ? new Date(state.meta.nextPollNotBefore).getTime()
          : 0;
        state.meta.nextPollNotBefore = new Date(Math.max(existing, retryAt)).toISOString();
      }
    });
  }

  #schedule(delayMs) {
    if (this.#stopped) return;
    const timerDelay = Math.min(Math.max(delayMs, 0), MAX_TIMER_MS);
    this.#timer = setTimeout(async () => {
      this.#timer = null;
      if (delayMs > MAX_TIMER_MS) {
        this.#schedule(delayMs - MAX_TIMER_MS);
        return;
      }
      const result = await this.pollOnce();
      if (this.#stopped || result.fatal) return;
      const hardMinimum = Math.max(
        this.config.pollIntervalMs,
        this.provider.descriptor.minimumPollIntervalMs ?? 0,
      );
      const exponential = Math.min(
        hardMinimum * 2 ** Math.min(this.#failures, 6),
        60 * 60 * 1_000,
      );
      const retryDelay = Math.max(positiveJitter(exponential), result.retryAfterMs ?? 0, hardMinimum);
      this.#schedule(retryDelay);
    }, timerDelay);
    this.#timer.unref?.();
  }
}
