import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';

const KEYS = [
  'MODE', 'HOST', 'PORT', 'DATA_FILE', 'FEED_FILE', 'POLL_INTERVAL_SECONDS', 'SOURCE_APPROVED',
  'FEED_URL', 'ALLOWED_SOURCE_HOSTS', 'SOURCE_TERMS_URL', 'CONTACT_EMAIL', 'DAILY_REQUEST_BUDGET',
  'ADMIN_TOKEN', 'INGEST_TOKEN', 'WEBHOOK_URL', 'WEBHOOK_SECRET', 'PURCHASE_HOSTS',
  'ALLOWED_WEBHOOK_HOSTS', 'PUBLIC_BASE_URL', 'MAX_SNAPSHOT_AGE_SECONDS',
  'DAILY_INGEST_BUDGET', 'INGEST_MIN_INTERVAL_SECONDS', 'EVENT_COOLDOWN_SECONDS',
];

function withEnvironment(values, callback) {
  const previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try {
    return callback();
  } finally {
    for (const key of KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('default configuration is local demo mode', () => {
  withEnvironment({}, () => {
    const config = loadConfig();
    assert.equal(config.mode, 'demo');
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.pollIntervalMs, 5_000);
    assert.equal(config.isLoopbackBind, true);
  });
});

test('http-json mode enforces the 60-second minimum', () => {
  withEnvironment(
    {
      MODE: 'http-json',
      SOURCE_APPROVED: 'true',
      FEED_URL: 'https://feed.example.org/snapshot.json',
      ALLOWED_SOURCE_HOSTS: 'feed.example.org',
      SOURCE_TERMS_URL: 'https://feed.example.org/terms',
      CONTACT_EMAIL: 'maintainer@example.org',
      POLL_INTERVAL_SECONDS: '1',
      ADMIN_TOKEN: 'a'.repeat(24),
    },
    () => assert.equal(loadConfig().pollIntervalMs, 60_000),
  );
});

test('snapshot freshness default scales with a valid long polling interval', () => {
  withEnvironment(
    {
      MODE: 'http-json',
      SOURCE_APPROVED: 'true',
      FEED_URL: 'https://feed.example.org/snapshot.json',
      ALLOWED_SOURCE_HOSTS: 'feed.example.org',
      SOURCE_TERMS_URL: 'https://feed.example.org/terms',
      CONTACT_EMAIL: 'maintainer@example.org',
      POLL_INTERVAL_SECONDS: '86400',
      ADMIN_TOKEN: 'a'.repeat(24),
    },
    () => assert.equal(loadConfig().maxSnapshotAgeMs, 259_200_000),
  );
});

test('http-json mode fails closed without recorded approval metadata', () => {
  withEnvironment({ MODE: 'http-json' }, () => {
    assert.throws(() => loadConfig(), /SOURCE_APPROVED/);
  });
});

test('push mode requires a long ingest token', () => {
  withEnvironment({ MODE: 'push', INGEST_TOKEN: 'short' }, () => {
    assert.throws(() => loadConfig(), /at least 24/);
  });
});

test('push and webhook secrets cannot reuse administrator credentials', () => {
  withEnvironment(
    {
      MODE: 'push',
      INGEST_TOKEN: 'a'.repeat(24),
      ADMIN_TOKEN: 'a'.repeat(24),
    },
    () => assert.throws(() => loadConfig(), /must be different secrets/),
  );
  withEnvironment(
    {
      ADMIN_TOKEN: 'b'.repeat(32),
      WEBHOOK_URL: 'https://hooks.example.org/fairseat',
      ALLOWED_WEBHOOK_HOSTS: 'hooks.example.org',
      WEBHOOK_SECRET: 'b'.repeat(32),
    },
    () => assert.throws(() => loadConfig(), /must not reuse/),
  );
});

test('known example placeholders and credential-like feed URLs fail closed', () => {
  withEnvironment({ ADMIN_TOKEN: 'replace-with-a-random-admin-token-12345' }, () => {
    assert.throws(() => loadConfig(), /not example placeholders/);
  });
  withEnvironment(
    {
      MODE: 'http-json',
      SOURCE_APPROVED: 'true',
      FEED_URL: 'https://feed.example.org/snapshot.json?token=secret',
      ALLOWED_SOURCE_HOSTS: 'feed.example.org',
      SOURCE_TERMS_URL: 'https://feed.example.org/terms',
      CONTACT_EMAIL: 'maintainer@example.org',
      ADMIN_TOKEN: 'a'.repeat(24),
    },
    () => assert.throws(() => loadConfig(), /query string or fragment/),
  );
});

test('remote binding requires administrator authentication', () => {
  withEnvironment({ HOST: '0.0.0.0' }, () => {
    assert.throws(() => loadConfig(), /ADMIN_TOKEN/);
  });
});

test('non-demo modes require an administrator token even on loopback', () => {
  withEnvironment({ MODE: 'file' }, () => {
    assert.throws(() => loadConfig(), /ADMIN_TOKEN/);
  });
});

test('webhook destination requires a separate allowlist and cannot overlap ticket hosts', () => {
  withEnvironment(
    {
      WEBHOOK_URL: 'https://hooks.example.org/fairseat',
      ALLOWED_WEBHOOK_HOSTS: 'hooks.example.org',
    },
    () => assert.equal(loadConfig().allowedWebhookHosts[0], 'hooks.example.org'),
  );
  withEnvironment(
    {
      WEBHOOK_URL: 'https://www.maoyan.com/hook',
      ALLOWED_WEBHOOK_HOSTS: 'www.maoyan.com',
    },
    () => assert.throws(() => loadConfig(), /must not overlap/),
  );
});

test('public base URL requires HTTPS except on loopback', () => {
  withEnvironment({ PUBLIC_BASE_URL: 'http://public.example.org' }, () => {
    assert.throws(() => loadConfig(), /must use HTTPS/);
  });
  withEnvironment({ PUBLIC_BASE_URL: 'http://localhost:8787' }, () => {
    assert.equal(loadConfig().publicBaseUrl, 'http://localhost:8787');
  });
});
