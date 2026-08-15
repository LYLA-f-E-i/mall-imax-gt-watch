import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PollLoop } from '../src/poll-loop.js';
import { ProviderError } from '../src/providers/errors.js';
import { StateStore } from '../src/state-store.js';
import { testConfig } from '../test-support/helpers.js';

async function storeFixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fairseat-poll-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new StateStore(path.join(directory, 'state.json'));
  await store.initialize();
  return store;
}

const quietLogger = {
  child() { return this; },
  info() {},
  warn() {},
  error() {},
};

test('external provider request budget is independent of subscriber count', async (t) => {
  const store = await storeFixture(t);
  let calls = 0;
  const provider = {
    descriptor: { id: 'external', externalNetwork: true },
    async fetchSnapshot() {
      calls += 1;
      return { kind: 'not-modified' };
    },
  };
  const poller = new PollLoop({
    provider,
    processor: { process: async () => [] },
    notifications: { dispatch: async () => {}, flushPending: async () => {} },
    store,
    config: testConfig({ dailyRequestBudget: 1 }),
    logger: quietLogger,
  });
  assert.equal((await poller.pollOnce()).outcome, 'not-modified');
  await store.update((state) => {
    state.meta.nextPollNotBefore = new Date(Date.now() - 1_000).toISOString();
  });
  assert.equal((await poller.pollOnce()).outcome, 'budget-exhausted');
  assert.equal(calls, 1);
});

test('fatal provider policy error suspends the source', async (t) => {
  const store = await storeFixture(t);
  const provider = {
    descriptor: { id: 'external', externalNetwork: false },
    async fetchSnapshot() {
      throw new ProviderError('captcha page detected', { fatal: true, code: 'CONTENT_POLICY' });
    },
  };
  const poller = new PollLoop({
    provider,
    processor: { process: async () => [] },
    notifications: { dispatch: async () => {}, flushPending: async () => {} },
    store,
    config: testConfig(),
    logger: quietLogger,
  });
  assert.equal((await poller.pollOnce()).outcome, 'suspended');
  const state = await store.read();
  assert.equal(state.meta.sourceSuspended, true);
  assert.equal(state.meta.sourceSuspendedReason, 'CONTENT_POLICY');
});

test('concurrent pollOnce calls share one in-flight provider request', async (t) => {
  const store = await storeFixture(t);
  let calls = 0;
  let release;
  let startedResolve;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const provider = {
    descriptor: { id: 'slow', externalNetwork: false, minimumPollIntervalMs: 0 },
    async fetchSnapshot() {
      calls += 1;
      startedResolve();
      await gate;
      return { kind: 'not-modified' };
    },
  };
  const poller = new PollLoop({
    provider,
    processor: { process: async () => [] },
    notifications: { dispatch: async () => {}, flushPending: async () => {} },
    store,
    config: testConfig(),
    logger: quietLogger,
  });
  const first = poller.pollOnce();
  const second = poller.pollOnce();
  await started;
  assert.equal(calls, 1);
  release();
  assert.equal((await first).outcome, 'not-modified');
  assert.equal((await second).outcome, 'not-modified');
  assert.equal(calls, 1);
});

test('persisted hard minimum survives a new poller instance', async (t) => {
  const store = await storeFixture(t);
  let calls = 0;
  const provider = {
    descriptor: { id: 'external', externalNetwork: true, minimumPollIntervalMs: 60_000 },
    async fetchSnapshot() {
      calls += 1;
      return { kind: 'not-modified' };
    },
  };
  const options = {
    provider,
    processor: { process: async () => [] },
    notifications: { dispatch: async () => {}, flushPending: async () => {} },
    store,
    config: testConfig({ pollIntervalMs: 1_000 }),
    logger: quietLogger,
  };
  const firstPoller = new PollLoop(options);
  assert.equal((await firstPoller.pollOnce()).outcome, 'not-modified');
  const restartedPoller = new PollLoop(options);
  const deferred = await restartedPoller.pollOnce();
  assert.equal(deferred.outcome, 'deferred');
  assert.ok(deferred.retryAfterMs > 50_000);
  assert.equal(calls, 1);
});

test('persisted suspension blocks requests until explicit resume without clearing rate floor', async (t) => {
  const store = await storeFixture(t);
  const nextAllowed = new Date(Date.now() + 30_000).toISOString();
  await store.update((state) => {
    state.meta.sourceSuspended = true;
    state.meta.sourceSuspendedReason = 'HTTP_403';
    state.meta.lastPollAt = new Date().toISOString();
    state.meta.nextPollNotBefore = nextAllowed;
  });
  let calls = 0;
  const provider = {
    descriptor: { id: 'external', externalNetwork: true, minimumPollIntervalMs: 60_000 },
    async fetchSnapshot() {
      calls += 1;
      return { kind: 'not-modified' };
    },
  };
  const poller = new PollLoop({
    provider,
    processor: { process: async () => [] },
    notifications: { dispatch: async () => {}, flushPending: async () => {} },
    store,
    config: testConfig({ pollIntervalMs: 60_000 }),
    logger: quietLogger,
  });
  assert.equal((await poller.pollOnce()).outcome, 'suspended');
  await poller.resume();
  const state = await store.read();
  assert.equal(state.meta.sourceSuspended, false);
  assert.ok(new Date(state.meta.nextPollNotBefore).getTime() >= new Date(nextAllowed).getTime());
  assert.equal((await poller.pollOnce()).outcome, 'deferred');
  assert.equal(calls, 0);
});
