import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoProvider } from '../src/providers/demo-provider.js';

test('demo provider is explicitly offline and replays the release lifecycle', async () => {
  const provider = new DemoProvider({ purchaseHosts: ['www.maoyan.com'] });
  assert.equal(provider.descriptor.externalNetwork, false);
  const states = [];
  const starts = [];
  for (let index = 0; index < 5; index += 1) {
    const result = await provider.fetchSnapshot();
    states.push(result.snapshot.showtimes[0].availability);
    starts.push(result.snapshot.showtimes[0].startsAt);
  }
  assert.deepEqual(states, ['not_on_sale', 'available', 'limited', 'sold_out', 'limited']);
  assert.equal(new Set(starts).size, 1);
});
