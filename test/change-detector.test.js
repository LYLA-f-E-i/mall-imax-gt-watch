import assert from 'node:assert/strict';
import test from 'node:test';
import { detectChange } from '../src/change-detector.js';

const base = {
  id: 'source:show-1',
  movieTitle: '影片',
  startsAt: '2026-08-16T12:00:00.000Z',
  auditorium: 'IMAX激光GT厅',
  format: 'IMAX GT',
  availability: 'not_on_sale',
  quantityBand: 'unknown',
  purchaseUrl: null,
  observedAt: '2026-08-15T06:00:00.000Z',
};

test('new showtime produces showtime_added', () => {
  assert.equal(detectChange(null, base).type, 'showtime_added');
});

test('not-on-sale to available produces sales_opened', () => {
  const current = { ...base, availability: 'available', quantityBand: '20+' };
  assert.equal(detectChange(base, current).type, 'sales_opened');
});

test('sold out to limited produces availability_returned', () => {
  const previous = { ...base, availability: 'sold_out' };
  const current = { ...base, availability: 'limited', quantityBand: '1-5' };
  assert.equal(detectChange(previous, current).type, 'availability_returned');
});

test('available to sold out produces sold_out', () => {
  const previous = { ...base, availability: 'available', quantityBand: '6-20' };
  const current = { ...base, availability: 'sold_out', quantityBand: 'unknown' };
  assert.equal(detectChange(previous, current).type, 'sold_out');
});

test('larger quantity band produces availability_increased', () => {
  const previous = { ...base, availability: 'limited', quantityBand: '1-5' };
  const current = { ...base, availability: 'available', quantityBand: '6-20' };
  assert.equal(detectChange(previous, current).type, 'availability_increased');
});

test('unchanged or degrading non-terminal state does not notify', () => {
  const previous = { ...base, availability: 'available', quantityBand: '20+' };
  const current = { ...base, availability: 'limited', quantityBand: '6-20' };
  assert.equal(detectChange(previous, current), null);
  assert.equal(detectChange(previous, previous), null);
});

test('missing showtime produces a cancellation event', () => {
  const result = detectChange(base, null, '2026-08-15T07:00:00.000Z');
  assert.equal(result.type, 'showtime_cancelled');
  assert.equal(result.current.availability, 'cancelled');
});
