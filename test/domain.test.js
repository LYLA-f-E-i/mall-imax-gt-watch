import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSubscription, parseSnapshot, parseSubscription } from '../src/domain.js';
import { snapshot } from '../test-support/helpers.js';

const options = { purchaseHosts: ['www.maoyan.com'] };

test('parseSnapshot normalizes and namespaces showtime ids', () => {
  const result = parseSnapshot(snapshot(), options);
  assert.equal(result.showtimes[0].id, 'test-source:show-1');
  assert.equal(result.venue.timezone, 'Asia/Shanghai');
  assert.equal(result.showtimes[0].observedAt, '2026-08-15T06:00:00.000Z');
});

test('parseSnapshot rejects duplicate showtime ids', () => {
  const input = snapshot();
  input.showtimes.push({ ...input.showtimes[0] });
  assert.throws(() => parseSnapshot(input, options), /duplicate showtime id/);
});

test('parseSnapshot rejects purchase links outside the allowlist', () => {
  assert.throws(
    () => parseSnapshot(snapshot({ showtime: { purchaseUrl: 'https://evil.example/buy' } }), options),
    /purchaseUrl host is not allowed/,
  );
});

test('parseSnapshot rejects credentials embedded in purchase URLs', () => {
  assert.throws(
    () => parseSnapshot(snapshot({ showtime: { purchaseUrl: 'https://user:pass@www.maoyan.com/buy' } }), options),
    /credential-free HTTPS/,
  );
});

test('parseSnapshot rejects seat-level and hold-token fields', () => {
  for (const forbidden of ['seats', 'seatMap', 'seatIds', 'availableSeatIds', 'holdToken']) {
    assert.throws(
      () => parseSnapshot(snapshot({ showtime: { [forbidden]: ['A1'] } }), options),
      /intentionally unsupported/,
    );
  }
});

test('parseSnapshot rejects unknown keys at every schema level', () => {
  const cases = [
    () => ({ ...snapshot(), unexpected: true }),
    () => {
      const input = snapshot();
      input.source.unexpected = true;
      return input;
    },
    () => {
      const input = snapshot();
      input.venue.unexpected = true;
      return input;
    },
    () => snapshot({ showtime: { inventory: { seats: ['A1'] } } }),
  ];
  for (const makeInput of cases) {
    assert.throws(() => parseSnapshot(makeInput(), options), /not allowed by the snapshot schema/);
  }
});

test('parseSnapshot rejects unsupported availability states', () => {
  assert.throws(
    () => parseSnapshot(snapshot({ showtime: { availability: 'held' } }), options),
    /unsupported value/,
  );
});

test('parseSnapshot requires explicit RFC 3339 timezone and valid calendar dates', () => {
  assert.throws(
    () => parseSnapshot(snapshot({ generatedAt: '2026-08-15T06:00:00' }), options),
    /explicit timezone/,
  );
  assert.throws(
    () => parseSnapshot(snapshot({ generatedAt: '2026-02-30T06:00:00Z' }), options),
    /valid RFC 3339/,
  );
});

test('showtime observation cannot be far ahead of snapshot generation', () => {
  assert.throws(
    () =>
      parseSnapshot(
        snapshot({ showtime: { observedAt: '2026-08-15T06:06:00.000Z' } }),
        options,
      ),
    /observedAt cannot be more than 5 minutes/,
  );
});

test('parseSubscription deduplicates filters and supplies defaults', () => {
  const result = parseSubscription({
    name: '我的提醒',
    movieKeywords: ['沙丘', '沙丘'],
    formats: ['IMAX GT', 'IMAX GT'],
  });
  assert.deepEqual(result.movieKeywords, ['沙丘']);
  assert.deepEqual(result.formats, ['IMAX GT']);
  assert.equal(result.eventTypes.length, 6);
  assert.ok(result.id);
});

test('matchesSubscription uses title, format, event type, and enabled flag', () => {
  const subscription = parseSubscription({
    name: '沙丘提醒',
    movieKeywords: ['沙丘'],
    formats: ['IMAX GT'],
    eventTypes: ['sales_opened'],
  });
  const event = {
    type: 'sales_opened',
    current: {
      movieTitle: '沙丘 3',
      format: 'IMAX GT',
    },
  };
  assert.equal(matchesSubscription(subscription, event), true);
  assert.equal(matchesSubscription({ ...subscription, enabled: false }, event), false);
  assert.equal(matchesSubscription(subscription, { ...event, type: 'sold_out' }), false);
});
