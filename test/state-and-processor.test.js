import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseSnapshot, parseSubscription } from '../src/domain.js';
import { SnapshotProcessor } from '../src/snapshot-processor.js';
import { StateStore } from '../src/state-store.js';
import { snapshot } from '../test-support/helpers.js';

async function fixture(t, processorOptions = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fairseat-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.json');
  const store = new StateStore(file);
  await store.initialize();
  await store.update((state) => {
    state.subscriptions.push(
      parseSubscription({ id: 'sub-1', name: '全部 GT', formats: ['IMAX GT'] }),
    );
  });
  return {
    file,
    store,
    processor: new SnapshotProcessor(store, {
      targetVenueId: 'wanda-dongguan-south-china-mall',
      deliveryChannels: ['webhook'],
      ...processorOptions,
    }),
  };
}

const parse = (value) => parseSnapshot(value, { purchaseHosts: ['www.maoyan.com'] });

test('first snapshot establishes a baseline without notifications', async (t) => {
  const { store, processor } = await fixture(t);
  const events = await processor.process(parse(snapshot()));
  assert.deepEqual(events, []);
  const state = await store.read();
  assert.equal(state.meta.hasBaseline, true);
  assert.equal(Object.keys(state.showtimes).length, 1);
});

test('availability transition creates one matched event and deduplicates repeats', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  const current = parse(
    snapshot({
      generatedAt: '2026-08-15T06:01:00.000Z',
      showtime: { availability: 'available', quantityBand: '20+' },
    }),
  );
  const first = await processor.process(current);
  const second = await processor.process(current);
  assert.equal(first.length, 1);
  assert.equal(first[0].type, 'sales_opened');
  assert.deepEqual(first[0].matchedSubscriptionIds, ['sub-1']);
  assert.deepEqual(second, []);
  const state = await store.read();
  assert.equal(state.events.length, 1);
  assert.equal(state.deliveries.length, 1);
  assert.equal(state.deliveries[0].eventId, first[0].id);
  assert.equal(state.deliveries[0].event.id, first[0].id);
  assert.deepEqual(state.deliveries[0].subscriptions, [{ id: 'sub-1', name: '全部 GT' }]);
});

test('a missing showtime requires two consecutive snapshots before cancellation', async (t) => {
  const { processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  const missing1 = parse(snapshot({ generatedAt: '2026-08-15T06:01:00.000Z', showtimes: [] }));
  const missing2 = parse(snapshot({ generatedAt: '2026-08-15T06:02:00.000Z', showtimes: [] }));
  assert.deepEqual(await processor.process(missing1), []);
  const events = await processor.process(missing2);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'showtime_cancelled');
});

test('state survives a new StateStore instance', async (t) => {
  const { file, store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  const copy = new StateStore(file);
  await copy.initialize();
  const reloaded = await copy.read();
  assert.equal(reloaded.showtimes['test-source:show-1'].movieTitle, '测试影片');
  assert.deepEqual(reloaded.subscriptions, (await store.read()).subscriptions);
});

test('out-of-order snapshots cannot regress availability state', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot({ generatedAt: '2026-08-15T06:10:00.000Z' })));
  await processor.process(
    parse(
      snapshot({
        generatedAt: '2026-08-15T06:20:00.000Z',
        showtime: { availability: 'sold_out' },
      }),
    ),
  );
  const stale = await processor.process(
    parse(
      snapshot({
        generatedAt: '2026-08-15T06:15:00.000Z',
        showtime: { availability: 'available', quantityBand: '20+' },
      }),
    ),
  );
  assert.deepEqual(stale, []);
  const state = await store.read();
  assert.equal(state.showtimes['test-source:show-1'].availability, 'sold_out');
  assert.equal(state.meta.lastPollOutcome, 'stale-snapshot');
});

test('processor rejects snapshots for a different venue', async (t) => {
  const { processor } = await fixture(t);
  const input = snapshot();
  input.venue.id = 'another-cinema';
  await assert.rejects(processor.process(parse(input)), /Snapshot venue must be/);
});

test('future snapshot is rejected without poisoning lastSnapshotAt', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  const before = (await store.read()).meta.lastSnapshotAt;
  const future = snapshot({ generatedAt: new Date(Date.now() + 10 * 60_000).toISOString() });
  await assert.rejects(processor.process(parse(future)), /too far in the future/);
  assert.equal((await store.read()).meta.lastSnapshotAt, before);
});

test('stale snapshot and observation are rejected without changing persisted state', async (t) => {
  const now = Date.parse('2026-08-15T06:10:00.000Z');
  const { store, processor } = await fixture(t, {
    clock: () => now,
    maxSnapshotAgeMs: 5 * 60_000,
  });
  await processor.process(parse(snapshot({ generatedAt: '2026-08-15T06:09:00.000Z' })));
  const before = await store.read();

  await assert.rejects(
    processor.process(parse(snapshot({ generatedAt: '2026-08-15T06:00:00.000Z' }))),
    /too stale/,
  );
  assert.deepEqual(await store.read(), before);

  await assert.rejects(
    processor.process(
      parse(
        snapshot({
          generatedAt: '2026-08-15T06:10:00.000Z',
          showtime: { observedAt: '2026-08-15T06:00:00.000Z' },
        }),
      ),
    ),
    /stale showtime observations/,
  );
  assert.deepEqual(await store.read(), before);
});

test('source identity mismatch fails closed without deleting events or outbox', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  await processor.process(
    parse(
      snapshot({
        generatedAt: '2026-08-15T06:01:00.000Z',
        showtime: { availability: 'available', quantityBand: '20+' },
      }),
    ),
  );
  const before = await store.read();
  const changed = snapshot({ generatedAt: '2026-08-15T06:02:00.000Z' });
  changed.source = { id: 'changed-source', name: 'Changed', kind: 'manual' };
  await assert.rejects(processor.process(parse(changed)), /source identity changed/i);
  const after = await store.read();
  assert.deepEqual(after.events, before.events);
  assert.deepEqual(after.deliveries, before.deliveries);
  assert.deepEqual(after.showtimes, before.showtimes);
});

test('terminal showtime disappearance does not emit a second cancellation', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(
    parse(snapshot({ showtime: { availability: 'cancelled' } })),
  );
  await processor.process(parse(snapshot({ generatedAt: '2026-08-15T06:01:00.000Z', showtimes: [] })));
  const events = await processor.process(
    parse(snapshot({ generatedAt: '2026-08-15T06:02:00.000Z', showtimes: [] })),
  );
  assert.deepEqual(events, []);
  assert.equal(Object.keys((await store.read()).showtimes).length, 0);
});

test('event cooldown suppresses rapid repeated transition types while retaining state', async (t) => {
  const now = Date.parse('2026-08-15T07:00:00.000Z');
  const { store, processor } = await fixture(t, {
    clock: () => now,
    eventCooldownMs: 60_000,
  });
  await processor.process(parse(snapshot()));
  await processor.process(
    parse(snapshot({
      generatedAt: '2026-08-15T06:01:00.000Z',
      showtime: { availability: 'available', quantityBand: '20+' },
    })),
  );
  await processor.process(
    parse(snapshot({
      generatedAt: '2026-08-15T06:02:00.000Z',
      showtime: { availability: 'sold_out', quantityBand: 'unknown' },
    })),
  );
  await processor.process(
    parse(snapshot({
      generatedAt: '2026-08-15T06:03:00.000Z',
      showtime: { availability: 'available', quantityBand: '1-5' },
    })),
  );
  const suppressed = await processor.process(
    parse(snapshot({
      generatedAt: '2026-08-15T06:04:00.000Z',
      showtime: { availability: 'sold_out', quantityBand: 'unknown' },
    })),
  );
  assert.deepEqual(suppressed, []);
  const state = await store.read();
  assert.equal(state.showtimes['test-source:show-1'].availability, 'sold_out');
  assert.equal(state.events.filter((event) => event.type === 'sold_out').length, 1);
});

test('only an explicit administrator resume can clear source suspension', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  await store.update((state) => {
    state.meta.sourceSuspended = true;
    state.meta.sourceSuspendedReason = 'PUSH_SCHEMA_POLICY';
  });
  const before = await store.read();
  await assert.rejects(
    processor.process(parse(snapshot({ generatedAt: '2026-08-15T06:01:00.000Z' }))),
    /suspended pending administrator review/,
  );
  assert.deepEqual(await store.read(), before);
});

test('rotating full snapshots keeps showtime metadata maps strictly bounded', async (t) => {
  const now = Date.parse('2026-08-15T07:00:00.000Z');
  const { store, processor } = await fixture(t, {
    clock: () => now,
    eventCooldownMs: 60_000,
    deliveryChannels: [],
  });
  const template = snapshot().showtimes[0];
  const batch = (prefix, generatedAt) =>
    parse(
      snapshot({
        generatedAt,
        showtimes: Array.from({ length: 500 }, (_, index) => ({
          ...template,
          id: `${prefix}-${index}`,
          observedAt: generatedAt,
        })),
      }),
    );

  await processor.process(batch('a', '2026-08-15T06:00:00.000Z'));
  await processor.process(batch('b', '2026-08-15T06:01:00.000Z'));
  await processor.process(batch('c', '2026-08-15T06:02:00.000Z'));
  const state = await store.read();
  assert.equal(Object.keys(state.showtimes).length, 500);
  assert.equal(Object.keys(state.absentCounts).length, 500);
  assert.ok(Object.keys(state.meta.eventCooldowns).length <= 500 * 6);
  assert.ok(Object.keys(state.showtimes).every((id) => id.startsWith('test-source:c-')));
});

test('a full active outbox applies backpressure without dropping pending deliveries', async (t) => {
  const { store, processor } = await fixture(t);
  await processor.process(parse(snapshot()));
  await store.update((state) => {
    state.deliveries = Array.from({ length: 2_000 }, (_, index) => ({
      key: `pending-${index}:webhook`,
      eventId: `pending-${index}`,
      channel: 'webhook',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date().toISOString(),
      leaseUntil: null,
      lastError: null,
      event: { id: `pending-${index}`, matchedSubscriptionIds: [] },
      subscriptions: [],
    }));
  });
  const before = await store.read();
  await assert.rejects(
    processor.process(
      parse(snapshot({
        generatedAt: '2026-08-15T06:01:00.000Z',
        showtime: { availability: 'available', quantityBand: '20+' },
      })),
    ),
    (error) => error.code === 'OUTBOX_CAPACITY' && error.statusCode === 503,
  );
  assert.deepEqual(await store.read(), before);
});
