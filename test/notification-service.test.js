import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NotificationService } from '../src/notification-service.js';
import { StateStore } from '../src/state-store.js';
import { testConfig } from '../test-support/helpers.js';

const quietLogger = {
  child() { return this; },
  info() {},
  warn() {},
  error() {},
};

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fairseat-notify-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(path.join(directory, 'state.json'));
  await store.initialize();
  await store.update((state) => {
    state.subscriptions.push({ id: 'sub-1', name: '提醒', enabled: true });
    state.events.push({
      id: 'event-1',
      type: 'sales_opened',
      showtimeId: 'source:show-1',
      previous: null,
      current: { movieTitle: '影片', format: 'IMAX GT' },
      createdAt: new Date().toISOString(),
      matchedSubscriptionIds: ['sub-1'],
    });
    state.deliveries.push({
      key: 'event-1:webhook',
      eventId: 'event-1',
      channel: 'webhook',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date().toISOString(),
      leaseUntil: null,
      lastError: null,
    });
  });
  const service = new NotificationService({ store, config: testConfig(), logger: quietLogger });
  return { store, service };
}

test('concurrent flush calls claim and send one delivery only once', async (t) => {
  const { store, service } = await fixture(t);
  let sends = 0;
  let release;
  let startedResolve;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  service.webhook = {
    async send() {
      sends += 1;
      startedResolve();
      await gate;
    },
  };
  const first = service.flushPending();
  const second = service.flushPending();
  await started;
  assert.equal(sends, 1);
  release();
  await Promise.all([first, second]);
  const delivery = (await store.read()).deliveries[0];
  assert.equal(delivery.status, 'delivered');
  assert.equal(delivery.attempts, 1);
});

test('dispatch with no new events still flushes a due retry', async (t) => {
  const { store, service } = await fixture(t);
  let sends = 0;
  service.webhook = { async send() { sends += 1; } };
  await service.dispatch([]);
  await service.flushPending();
  assert.equal(sends, 1);
  assert.equal((await store.read()).deliveries[0].status, 'delivered');
});

test('embedded outbox payload survives event history retention', async (t) => {
  const { store, service } = await fixture(t);
  await store.update((state) => {
    state.deliveries[0].event = structuredClone(state.events[0]);
    state.deliveries[0].subscriptions = [{ id: 'sub-1', name: '提醒' }];
    state.events = [];
  });
  let deliveredEventId = null;
  service.webhook = {
    async send(event) {
      deliveredEventId = event.id;
    },
  };
  await service.flushPending();
  assert.equal(deliveredEventId, 'event-1');
  const delivery = (await store.read()).deliveries[0];
  assert.equal(delivery.status, 'delivered');
  assert.equal(Object.hasOwn(delivery, 'event'), false);
});

test('notification startup recovers an outbox persisted before dispatch', async (t) => {
  const { store, service } = await fixture(t);
  let sends = 0;
  service.webhook = { async send() { sends += 1; } };
  await service.start();
  await service.stop();
  assert.equal(sends, 1);
  assert.equal((await store.read()).deliveries[0].status, 'delivered');
});

test('expired sending lease is reclaimed after a crash', async (t) => {
  const { store, service } = await fixture(t);
  await store.update((state) => {
    state.deliveries[0].status = 'sending';
    state.deliveries[0].leaseUntil = new Date(Date.now() - 1_000).toISOString();
  });
  let sends = 0;
  service.webhook = { async send() { sends += 1; } };
  await service.flushPending();
  assert.equal(sends, 1);
  assert.equal((await store.read()).deliveries[0].status, 'delivered');
});

test('worker processes a bounded batch instead of blocking on the full backlog', async (t) => {
  const { store, service } = await fixture(t);
  await store.update((state) => {
    const baseEvent = state.events[0];
    state.deliveries[0].event = structuredClone(baseEvent);
    state.deliveries[0].subscriptions = [{ id: 'sub-1', name: '提醒' }];
    for (let index = 2; index <= 6; index += 1) {
      const event = { ...structuredClone(baseEvent), id: `event-${index}` };
      state.deliveries.push({
        ...structuredClone(state.deliveries[0]),
        key: `${event.id}:webhook`,
        eventId: event.id,
        event,
      });
    }
  });
  let sends = 0;
  service.webhook = { async send() { sends += 1; } };
  await service.flushPending();
  assert.equal(sends, 5);
  assert.equal(
    (await store.read()).deliveries.filter((delivery) => delivery.status === 'pending').length,
    1,
  );
  await service.flushPending();
  assert.equal(sends, 6);
});
