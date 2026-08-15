import path from 'node:path';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MODES = new Set(['demo', 'file', 'http-json', 'push']);

function normalizeHostname(value) {
  return value.toLowerCase().replace(/^\[|\]$/g, '');
}

function integer(name, fallback, { min, max }) {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function csv(value) {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function optionalHttpsUrl(name) {
  const value = process.env[name]?.trim();
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:') throw new Error(`${name} must use HTTPS`);
  if (url.username || url.password) throw new Error(`${name} cannot contain credentials`);
  if (url.search || url.hash) throw new Error(`${name} cannot contain a query string or fragment`);
  return url.toString();
}

function isKnownPlaceholder(value) {
  return /^(?:replace[_-]?with|change[_-]?me|<)/i.test(value ?? '');
}

function optionalPublicBaseUrl() {
  const value = process.env.PUBLIC_BASE_URL?.trim();
  if (!value) return null;
  const url = new URL(value);
  const loopback = LOOPBACK_HOSTS.has(normalizeHostname(url.hostname));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('PUBLIC_BASE_URL must use HTTPS (HTTP is allowed only for loopback)');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('PUBLIC_BASE_URL cannot contain credentials, a query, or a fragment');
  }
  if (url.pathname !== '/') throw new Error('PUBLIC_BASE_URL must not contain a path');
  return url.origin;
}

export function loadConfig() {
  const mode = (process.env.MODE ?? 'demo').trim();
  if (!MODES.has(mode)) throw new Error(`MODE must be one of: ${[...MODES].join(', ')}`);

  const host = (process.env.HOST ?? '127.0.0.1').trim();
  const defaultPollSeconds = mode === 'demo' ? 5 : mode === 'http-json' ? 120 : 60;
  const requestedPollSeconds = integer('POLL_INTERVAL_SECONDS', defaultPollSeconds, {
    min: 1,
    max: 86_400,
  });
  const liveMinimum = mode === 'http-json' ? 60 : mode === 'file' ? 15 : 1;
  const pollIntervalSeconds = Math.max(requestedPollSeconds, liveMinimum);
  const defaultMaxSnapshotAgeSeconds = Math.max(pollIntervalSeconds * 3, 300);
  const maxSnapshotAgeMs = process.env.MAX_SNAPSHOT_AGE_SECONDS
    ? integer('MAX_SNAPSHOT_AGE_SECONDS', defaultMaxSnapshotAgeSeconds, {
        min: 30,
        max: 604_800,
      }) * 1_000
    : ['http-json', 'push'].includes(mode)
      ? defaultMaxSnapshotAgeSeconds * 1_000
      : Number.POSITIVE_INFINITY;
  const purchaseHosts = csv(process.env.PURCHASE_HOSTS ?? 'www.maoyan.com,www.ruyifilm.com');
  const isLoopbackBind = LOOPBACK_HOSTS.has(normalizeHostname(host));
  const adminToken = process.env.ADMIN_TOKEN?.trim() || null;

  const config = {
    mode,
    host,
    port: integer('PORT', 8787, { min: 1, max: 65_535 }),
    dataFile: path.resolve(process.env.DATA_FILE ?? `./data/${mode}-state.json`),
    feedFile: path.resolve(process.env.FEED_FILE ?? './examples/authorized-feed.example.json'),
    feedUrl: optionalHttpsUrl('FEED_URL'),
    allowedSourceHosts: csv(process.env.ALLOWED_SOURCE_HOSTS),
    sourceTermsUrl: optionalHttpsUrl('SOURCE_TERMS_URL'),
    sourceApproved: process.env.SOURCE_APPROVED === 'true',
    contactEmail: process.env.CONTACT_EMAIL?.trim() || null,
    dailyRequestBudget: integer('DAILY_REQUEST_BUDGET', 720, { min: 1, max: 1_440 }),
    dailyIngestBudget: integer('DAILY_INGEST_BUDGET', 5_760, { min: 1, max: 86_400 }),
    ingestMinIntervalMs:
      integer('INGEST_MIN_INTERVAL_SECONDS', 5, { min: 1, max: 3_600 }) * 1_000,
    eventCooldownMs:
      integer('EVENT_COOLDOWN_SECONDS', mode === 'push' ? 60 : 0, { min: 0, max: 3_600 }) * 1_000,
    pollIntervalMs: pollIntervalSeconds * 1_000,
    maxSnapshotAgeMs,
    requestedPollSeconds,
    liveMinimum,
    adminToken,
    ingestToken: process.env.INGEST_TOKEN?.trim() || null,
    webhookUrl: optionalHttpsUrl('WEBHOOK_URL'),
    webhookSecret: process.env.WEBHOOK_SECRET?.trim() || null,
    allowedWebhookHosts: csv(process.env.ALLOWED_WEBHOOK_HOSTS),
    publicBaseUrl: optionalPublicBaseUrl(),
    purchaseHosts,
    targetVenueId: 'wanda-dongguan-south-china-mall',
    isLoopbackBind,
    allowLocalAdminWithoutToken: false,
  };

  if (mode === 'http-json') {
    if (!config.sourceApproved) throw new Error('http-json mode requires SOURCE_APPROVED=true');
    if (!config.feedUrl) throw new Error('http-json mode requires FEED_URL');
    if (!config.allowedSourceHosts.length) {
      throw new Error('http-json mode requires ALLOWED_SOURCE_HOSTS');
    }
    if (!config.sourceTermsUrl) throw new Error('http-json mode requires SOURCE_TERMS_URL');
    if (!config.contactEmail || !config.contactEmail.includes('@')) {
      throw new Error('http-json mode requires a valid CONTACT_EMAIL');
    }
    const feedHost = new URL(config.feedUrl).hostname.toLowerCase();
    if (!config.allowedSourceHosts.includes(feedHost)) {
      throw new Error('FEED_URL host must be present in ALLOWED_SOURCE_HOSTS');
    }
  }

  if (mode === 'push' && (!config.ingestToken || config.ingestToken.length < 24)) {
    throw new Error('push mode requires an INGEST_TOKEN of at least 24 characters');
  }
  if (config.adminToken && config.adminToken.length < 24) {
    throw new Error('ADMIN_TOKEN must contain at least 24 characters');
  }
  if ([config.adminToken, config.ingestToken, config.webhookSecret].some(isKnownPlaceholder)) {
    throw new Error('Configured secrets must be randomly generated, not example placeholders');
  }
  if ((!config.isLoopbackBind || mode !== 'demo') && !config.adminToken) {
    throw new Error('All non-demo or non-loopback deployments require an ADMIN_TOKEN');
  }
  if (mode === 'push' && config.ingestToken === config.adminToken) {
    throw new Error('INGEST_TOKEN and ADMIN_TOKEN must be different secrets');
  }
  if (config.webhookSecret && config.webhookSecret.length < 32) {
    throw new Error('WEBHOOK_SECRET must contain at least 32 characters');
  }
  if (
    config.webhookSecret &&
    [config.adminToken, config.ingestToken].filter(Boolean).includes(config.webhookSecret)
  ) {
    throw new Error('WEBHOOK_SECRET must not reuse an administrator or ingest token');
  }
  if (config.webhookUrl) {
    const webhookHost = new URL(config.webhookUrl).hostname.toLowerCase();
    if (!config.allowedWebhookHosts.includes(webhookHost)) {
      throw new Error('WEBHOOK_URL host must be present in ALLOWED_WEBHOOK_HOSTS');
    }
    if (config.allowedSourceHosts.includes(webhookHost) || config.purchaseHosts.includes(webhookHost)) {
      throw new Error('Webhook hosts must not overlap source or purchase hosts');
    }
  }

  return Object.freeze(config);
}

export function isLoopbackAddress(address) {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}
