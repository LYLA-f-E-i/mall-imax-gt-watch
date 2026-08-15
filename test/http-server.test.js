import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildApplication } from '../src/app.js';
import { snapshot, testConfig } from '../test-support/helpers.js';

function rawHttpRequest(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(port, '127.0.0.1');
    let output = '';
    socket.setEncoding('utf8');
    socket.setTimeout(2_000, () => socket.destroy(new Error('Raw HTTP request timed out')));
    socket.on('connect', () => socket.end(requestText));
    socket.on('data', (chunk) => {
      output += chunk;
    });
    socket.on('end', () => resolve(output));
    socket.on('error', reject);
  });
}

async function runningApplication(t, overrides = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fairseat-http-'));
  const config = testConfig({ dataFile: path.join(directory, 'state.json'), ...overrides });
  const application = await buildApplication(config);
  await new Promise((resolve, reject) => {
    application.server.once('error', reject);
    application.server.listen(0, '127.0.0.1', resolve);
  });
  const address = application.server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise((resolve) => application.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { application, origin };
}

test('dashboard and read APIs return security headers and cached state', async (t) => {
  const { application, origin } = await runningApplication(t);
  await application.poller.pollOnce();
  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await page.text(), /公平购票提醒/);

  const response = await fetch(`${origin}/api/showtimes`);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.items.length, 1);
});

test('public event API does not expose matched subscription identifiers', async (t) => {
  const { application, origin } = await runningApplication(t);
  await application.poller.pollOnce();
  await application.poller.pollOnce();
  const response = await fetch(`${origin}/api/events`);
  const body = await response.json();
  assert.equal(body.items.length, 1);
  assert.equal(Object.hasOwn(body.items[0], 'matchedSubscriptionIds'), false);
});

test('loopback deployment can create and delete a subscription', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { origin } = await runningApplication(t, { adminToken });
  const created = await fetch(`${origin}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: '测试订阅', movieKeywords: ['影片'], formats: ['IMAX GT'] }),
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  const removed = await fetch(`${origin}/api/subscriptions/${encodeURIComponent(item.id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(removed.status, 204);
});

test('administrator token is required when configured', async (t) => {
  const { origin } = await runningApplication(t, { adminToken: 'a'.repeat(24) });
  const denied = await fetch(`${origin}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试订阅' }),
  });
  assert.equal(denied.status, 401);
  const accepted = await fetch(`${origin}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${'a'.repeat(24)}` },
    body: JSON.stringify({ name: '测试订阅' }),
  });
  assert.equal(accepted.status, 201);
});

test('manual poll endpoint is limited to demo and file modes', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { origin } = await runningApplication(t, { adminToken });
  const response = await fetch(`${origin}/api/poll`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).outcome, 'ok');
});

test('JSON mutation endpoints reject an unsafe content type', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { origin } = await runningApplication(t, { adminToken });
  const response = await fetch(`${origin}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${adminToken}` },
    body: '{}',
  });
  assert.equal(response.status, 415);
});

test('subscription list remains private without administrator token', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { origin } = await runningApplication(t, { adminToken });
  const hidden = await fetch(`${origin}/api/subscriptions`);
  assert.deepEqual(await hidden.json(), { items: [], authorizationRequired: true });
  const visible = await fetch(`${origin}/api/subscriptions`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const body = await visible.json();
  assert.equal(body.authorizationRequired, false);
  assert.equal(body.items.length, 1);
});

test('untrusted Host and Origin headers are rejected before mutations', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { application, origin } = await runningApplication(t, { adminToken });
  const address = application.server.address();
  const badHost = await rawHttpRequest(
    address.port,
    'GET /healthz HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n',
  );
  assert.match(badHost, /^HTTP\/1\.1 421 /);
  const badOrigin = await fetch(`${origin}/api/poll`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, Origin: 'https://evil.example' },
  });
  assert.equal(badOrigin.status, 403);
});

test('invalid raw request target returns 400 without crashing the server', async (t) => {
  const { application } = await runningApplication(t);
  const address = application.server.address();
  const response = await rawHttpRequest(
    address.port,
    `GET http://[ HTTP/1.1\r\nHost: 127.0.0.1:${address.port}\r\nConnection: close\r\n\r\n`,
  );
  assert.match(response, /^HTTP\/1\.1 400 /);
  assert.equal((await fetch(`http://127.0.0.1:${address.port}/healthz`)).status, 200);
});

test('administrator can explicitly resume a reviewed source', async (t) => {
  const adminToken = 'a'.repeat(24);
  const { application, origin } = await runningApplication(t, { adminToken });
  await application.store.update((state) => {
    state.meta.sourceSuspended = true;
    state.meta.sourceSuspendedReason = 'CONTENT_POLICY';
  });
  assert.equal((await fetch(`${origin}/readyz`)).status, 503);
  const response = await fetch(`${origin}/api/source/resume`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(response.status, 202);
  assert.equal((await application.store.read()).meta.sourceSuspended, false);
});

test('push mode accepts only authenticated, normalized, authorized-source snapshots', async (t) => {
  const ingestToken = 'i'.repeat(24);
  const { origin } = await runningApplication(t, {
    mode: 'push',
    ingestToken,
  });
  const denied = await fetch(`${origin}/api/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot()),
  });
  assert.equal(denied.status, 401);

  const accepted = await fetch(`${origin}/api/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ingestToken}`,
    },
    body: JSON.stringify(snapshot()),
  });
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { accepted: true, showtimes: 1, events: 0 });
});

test('push mode rejects demo source claims', async (t) => {
  const ingestToken = 'i'.repeat(24);
  const { application, origin } = await runningApplication(t, { mode: 'push', ingestToken });
  const input = snapshot();
  input.source.kind = 'demo';
  const response = await fetch(`${origin}/api/ingest`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ingestToken}`,
    },
    body: JSON.stringify(input),
  });
  assert.equal(response.status, 422);
  const state = await application.store.read();
  assert.equal(state.meta.sourceSuspended, true);
  assert.equal(state.meta.sourceSuspendedReason, 'SOURCE_KIND_POLICY');
});

test('push mode enforces a persistent per-token minimum ingest interval', async (t) => {
  const ingestToken = 'i'.repeat(24);
  const { origin } = await runningApplication(t, {
    mode: 'push',
    ingestToken,
    ingestMinIntervalMs: 60_000,
  });
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${ingestToken}`,
  };
  const first = await fetch(`${origin}/api/ingest`, {
    method: 'POST',
    headers,
    body: JSON.stringify(snapshot()),
  });
  assert.equal(first.status, 202);
  const second = await fetch(`${origin}/api/ingest`, {
    method: 'POST',
    headers,
    body: JSON.stringify(snapshot({ generatedAt: '2026-08-15T06:01:00.000Z' })),
  });
  assert.equal(second.status, 429);
  assert.ok(Number(second.headers.get('retry-after')) >= 1);
  assert.equal((await second.json()).reason, 'minimum-interval');
});
