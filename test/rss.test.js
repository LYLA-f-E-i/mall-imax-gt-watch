import assert from 'node:assert/strict';
import test from 'node:test';
import { renderRss } from '../src/rss.js';

test('RSS escapes untrusted movie and auditorium text', () => {
  const result = renderRss(
    [
      {
        id: 'evt&1',
        type: 'sales_opened',
        createdAt: '2026-08-15T06:00:00.000Z',
        current: {
          movieTitle: '<script>alert(1)</script>',
          auditorium: 'GT & Laser',
          format: 'IMAX GT',
          startsAt: '2026-08-16T06:00:00.000Z',
          availability: 'available',
          purchaseUrl: null,
        },
      },
    ],
    'http://localhost:8787',
  );
  assert.match(result, /&lt;script&gt;/);
  assert.equal(result.includes('<script>'), false);
  assert.match(result, /GT &amp; Laser/);
});
