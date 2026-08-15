import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  isPrivateAddress,
  parseRetryAfterMs,
  safeGetJson,
  validatePublicHttpsUrl,
  withAbsoluteTimeout,
} from '../src/providers/safe-json-client.js';

function fakeHttpsExchange(statusCode, headers = {}) {
  const response = new EventEmitter();
  response.statusCode = statusCode;
  response.headers = headers;
  response.destroyed = false;
  response.destroy = () => {
    response.destroyed = true;
  };
  const request = new EventEmitter();
  request.destroyed = false;
  request.setTimeout = () => request;
  request.destroy = (error) => {
    request.destroyed = true;
    if (error) queueMicrotask(() => request.emit('error', error));
  };
  const requestFn = (_options, callback) => {
    request.end = () => queueMicrotask(() => callback(response));
    return request;
  };
  return { request, requestFn, response };
}

test('private and special IPv4 ranges are blocked', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '100.64.0.1', '172.16.0.1', '192.168.1.1', '169.254.2.3', '198.51.100.1', '224.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress('8.8.8.8'), false);
});

test('private and special IPv6 ranges are blocked', () => {
  for (const address of ['::1', '::', 'fc00::1', 'fd00::1', 'fe80::1', 'ff02::1', '2001:db8::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress('2606:4700:4700::1111'), false);
});

test('source URL must be HTTPS and allowlisted before DNS lookup', async () => {
  await assert.rejects(
    validatePublicHttpsUrl('http://feed.example.org/data', ['feed.example.org']),
    /Only credential-free HTTPS/,
  );
  await assert.rejects(
    validatePublicHttpsUrl('https://other.example.org/data', ['feed.example.org']),
    /not allowlisted/,
  );
});

test('embedded URL credentials are rejected', async () => {
  await assert.rejects(
    validatePublicHttpsUrl('https://user:pass@feed.example.org/data', ['feed.example.org']),
    /credential-free HTTPS/,
  );
  await assert.rejects(
    validatePublicHttpsUrl('https://feed.example.org/data?token=secret', ['feed.example.org']),
    /without query strings/,
  );
});

test('Retry-After supports delta-seconds and HTTP-date without shortening', () => {
  const now = Date.parse('2026-08-15T06:00:00.000Z');
  assert.equal(parseRetryAfterMs('120', now), 120_000);
  assert.equal(parseRetryAfterMs('Sat, 15 Aug 2026 06:02:00 GMT', now), 120_000);
  assert.equal(parseRetryAfterMs('invalid', now), null);
});

test('absolute timeout is independent of operation activity and is cleared after success', async () => {
  await assert.rejects(
    withAbsoluteTimeout(new Promise(() => {}), 20, () => new Error('absolute deadline reached')),
    /absolute deadline reached/,
  );

  let timeoutCreated = false;
  const result = await withAbsoluteTimeout(Promise.resolve('ok'), 20, () => {
    timeoutCreated = true;
    return new Error('should not fire');
  });
  assert.equal(result, 'ok');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(timeoutCreated, false);
});

test('304 is accepted before redirect policy and header-only exits destroy the transport', async () => {
  const lookupFn = async () => [{ address: '8.8.8.8', family: 4 }];
  const notModified = fakeHttpsExchange(304, { etag: 'next' });
  const result = await safeGetJson('https://feed.example.org/data', {
    allowedHosts: ['feed.example.org'],
    contactEmail: 'maintainer@example.org',
    etag: 'previous',
    lookupFn,
    requestFn: notModified.requestFn,
  });
  assert.deepEqual(result, { status: 304, etag: 'next', json: null });
  assert.equal(notModified.response.destroyed, true);

  const redirect = fakeHttpsExchange(302, { location: 'https://other.example.org' });
  await assert.rejects(
    safeGetJson('https://feed.example.org/data', {
      allowedHosts: ['feed.example.org'],
      contactEmail: 'maintainer@example.org',
      lookupFn,
      requestFn: redirect.requestFn,
    }),
    (error) => error.code === 'REDIRECT_POLICY',
  );
  assert.equal(redirect.response.destroyed, true);
});
