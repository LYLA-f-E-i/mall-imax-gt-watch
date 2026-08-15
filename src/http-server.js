import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseSnapshot, parseSubscription } from './domain.js';
import { ProviderError } from './providers/errors.js';
import { renderRss } from './rss.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

function setSecurityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
}

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function constantTimeEqual(actual, expected) {
  const actualBuffer = Buffer.from(actual ?? '');
  const expectedBuffer = Buffer.from(expected ?? '');
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

function bearer(request) {
  const header = request.headers.authorization;
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
}

function shanghaiDay(milliseconds) {
  return new Date(milliseconds + 8 * 60 * 60_000).toISOString().slice(0, 10);
}

function millisecondsUntilNextShanghaiDay(milliseconds) {
  const shifted = new Date(milliseconds + 8 * 60 * 60_000);
  const nextMidnightUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1,
  );
  return Math.max(1_000, nextMidnightUtc - shifted.getTime());
}

async function readJson(request, maxBytes = 65_536) {
  const contentType = String(request.headers['content-type'] ?? '');
  if (!contentType.toLowerCase().startsWith('application/json')) {
    const error = new Error('Content-Type must be application/json');
    error.statusCode = 415;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request body too large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Request body must be valid JSON');
    error.statusCode = 400;
    throw error;
  }
}

export function createHttpServer({ config, store, provider, processor, notifications, poller, logger }) {
  const requestLogger = logger.child({ component: 'http' });
  let localIngestBlockedUntil = 0;
  let localIngestBlockReason = 'minimum-interval';
  let localSourceSuspended = false;
  const normalizeHostname = (value) => value.toLowerCase().replace(/^\[|\]$/g, '');
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (config.publicBaseUrl) localHosts.add(normalizeHostname(new URL(config.publicBaseUrl).hostname));
  if (!['0.0.0.0', '::'].includes(config.host)) localHosts.add(normalizeHostname(config.host));

  function requestHostname(request) {
    try {
      return normalizeHostname(new URL(`http://${request.headers.host ?? ''}`).hostname);
    } catch {
      return '';
    }
  }

  function originAllowed(request) {
    const origin = request.headers.origin;
    if (!origin) return true;
    try {
      const parsed = new URL(origin);
      if (config.publicBaseUrl && parsed.origin === config.publicBaseUrl) return true;
      return localHosts.has(normalizeHostname(parsed.hostname));
    } catch {
      return false;
    }
  }

  function isAdmin(request) {
    return Boolean(config.adminToken) && constantTimeEqual(bearer(request), config.adminToken);
  }

  async function reserveIngestSlot() {
    const now = Date.now();
    if (localSourceSuspended) {
      return { accepted: false, suspended: true, reason: 'source-suspended' };
    }
    if (localIngestBlockedUntil > now) {
      return {
        accepted: false,
        reason: localIngestBlockReason,
        retryAfterMs: localIngestBlockedUntil - now,
      };
    }
    const reservation = await store.update((state) => {
      if (state.meta.sourceSuspended) {
        return { accepted: false, suspended: true, reason: state.meta.sourceSuspendedReason };
      }
      const nextAllowed = new Date(state.meta.nextIngestNotBefore ?? 0).getTime();
      if (nextAllowed > now) {
        return { accepted: false, reason: 'minimum-interval', retryAfterMs: nextAllowed - now };
      }
      const day = shanghaiDay(now);
      if (!state.meta.ingestBudget || state.meta.ingestBudget.day !== day) {
        state.meta.ingestBudget = { day, count: 0 };
      }
      if (state.meta.ingestBudget.count >= config.dailyIngestBudget) {
        return {
          accepted: false,
          reason: 'daily-budget',
          retryAfterMs: millisecondsUntilNextShanghaiDay(now),
        };
      }
      state.meta.ingestBudget.count += 1;
      state.meta.nextIngestNotBefore = new Date(now + config.ingestMinIntervalMs).toISOString();
      state.meta.lastPollAt = new Date(now).toISOString();
      state.meta.lastPollOutcome = 'push-ingest-started';
      return { accepted: true };
    });
    if (reservation.suspended) {
      localSourceSuspended = true;
    } else {
      localIngestBlockedUntil = now + (reservation.accepted
        ? config.ingestMinIntervalMs
        : reservation.retryAfterMs);
      localIngestBlockReason = reservation.accepted ? 'minimum-interval' : reservation.reason;
    }
    return reservation;
  }

  return http.createServer(async (request, response) => {
    setSecurityHeaders(response);
    let requestUrl;
    try {
      try {
        requestUrl = new URL(request.url ?? '/', 'http://localhost');
      } catch {
        const error = new Error('Invalid request target');
        error.statusCode = 400;
        throw error;
      }
      if (!localHosts.has(requestHostname(request))) {
        json(response, 421, { error: 'Request Host is not allowed' });
        return;
      }
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method ?? '') && !originAllowed(request)) {
        json(response, 403, { error: 'Request Origin is not allowed' });
        return;
      }
      if (request.method === 'GET' && STATIC_FILES.has(requestUrl.pathname)) {
        const [file, contentType] = STATIC_FILES.get(requestUrl.pathname);
        const absolute = path.join(PUBLIC_DIR, file);
        const info = await stat(absolute);
        response.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': info.size,
          'Cache-Control': file === 'index.html' ? 'no-cache' : 'public, max-age=3600',
        });
        createReadStream(absolute).pipe(response);
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/healthz') {
        json(response, 200, { status: 'ok', time: new Date().toISOString() });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/readyz') {
        const state = await store.read();
        const ageMs = state.meta.lastSnapshotAt
          ? Math.max(0, Date.now() - new Date(state.meta.lastSnapshotAt).getTime())
          : null;
        const ready =
          state.meta.hasBaseline &&
          !state.meta.sourceSuspended &&
          ageMs !== null &&
          ageMs <= config.maxSnapshotAgeMs;
        const reason = !state.meta.hasBaseline
          ? 'warming-up'
          : state.meta.sourceSuspended
            ? 'source-suspended'
            : ageMs > config.maxSnapshotAgeMs
              ? 'snapshot-stale'
              : 'ready';
        json(response, ready ? 200 : 503, { status: ready ? 'ready' : 'not-ready', reason, ageMs });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/api/info') {
        const state = await store.read();
        json(response, 200, {
          project: 'mall-imax-gt-watch',
          version: '0.1.0',
          mode: config.mode,
          provider: provider?.descriptor ?? { id: 'push', displayName: '获授权推送', kind: 'authorized-feed' },
          pollIntervalSeconds: config.pollIntervalMs / 1_000,
          requestedPollSeconds: config.requestedPollSeconds,
          ingestMinIntervalSeconds: config.ingestMinIntervalMs / 1_000,
          dailyIngestBudget: config.dailyIngestBudget,
          adminWrites: Boolean(config.adminToken) || config.allowLocalAdminWithoutToken,
          webhookEnabled: Boolean(config.webhookUrl),
          policy: {
            readOnlySource: true,
            automaticReservation: false,
            captchaBypass: false,
            manualOfficialCheckout: true,
          },
          status: state.meta,
        });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/api/showtimes') {
        const state = await store.read();
        json(response, 200, {
          items: Object.values(state.showtimes).sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt)),
          observedAt: state.meta.lastSnapshotAt,
        });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/api/events') {
        const state = await store.read();
        const limit = Math.min(Math.max(Number(requestUrl.searchParams.get('limit')) || 50, 1), 200);
        const items = state.events.slice(-limit).reverse().map(({ matchedSubscriptionIds: _private, ...event }) => event);
        json(response, 200, { items });
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/api/subscriptions') {
        if (!isAdmin(request)) {
          json(response, 200, { items: [], authorizationRequired: true });
          return;
        }
        const state = await store.read();
        json(response, 200, { items: state.subscriptions, authorizationRequired: false });
        return;
      }

      if (request.method === 'POST' && requestUrl.pathname === '/api/subscriptions') {
        if (!isAdmin(request)) {
          json(response, 401, { error: 'Administrator authorization required' });
          return;
        }
        const subscription = parseSubscription(await readJson(request));
        await store.update((state) => {
          if (state.subscriptions.some((item) => item.id === subscription.id)) {
            const error = new Error('Subscription id already exists');
            error.statusCode = 409;
            throw error;
          }
          state.subscriptions.push(subscription);
        });
        json(response, 201, subscription);
        return;
      }

      if (request.method === 'DELETE' && requestUrl.pathname.startsWith('/api/subscriptions/')) {
        if (!isAdmin(request)) {
          json(response, 401, { error: 'Administrator authorization required' });
          return;
        }
        const id = decodeURIComponent(requestUrl.pathname.slice('/api/subscriptions/'.length));
        const deleted = await store.update((state) => {
          const before = state.subscriptions.length;
          state.subscriptions = state.subscriptions.filter((item) => item.id !== id);
          return state.subscriptions.length !== before;
        });
        if (!deleted) json(response, 404, { error: 'Subscription not found' });
        else response.writeHead(204).end();
        return;
      }

      if (request.method === 'POST' && requestUrl.pathname === '/api/poll') {
        if (!isAdmin(request)) {
          json(response, 401, { error: 'Administrator authorization required' });
          return;
        }
        if (!['demo', 'file'].includes(config.mode)) {
          json(response, 403, { error: 'Manual polling is disabled for external sources' });
          return;
        }
        const result = await poller.pollOnce();
        json(response, 202, result);
        return;
      }

      if (request.method === 'POST' && requestUrl.pathname === '/api/source/resume') {
        if (!isAdmin(request)) {
          json(response, 401, { error: 'Administrator authorization required' });
          return;
        }
        await poller.resume();
        localSourceSuspended = false;
        json(response, 202, { resumed: true });
        return;
      }

      if (request.method === 'POST' && requestUrl.pathname === '/api/ingest') {
        if (config.mode !== 'push') {
          json(response, 404, { error: 'Not found' });
          return;
        }
        if (!constantTimeEqual(bearer(request), config.ingestToken)) {
          json(response, 401, { error: 'Ingest authorization required' });
          return;
        }
        const reservation = await reserveIngestSlot();
        if (reservation.suspended) {
          json(response, 423, { error: 'Source is suspended pending administrator review' });
          return;
        }
        if (!reservation.accepted) {
          response.setHeader('Retry-After', Math.max(1, Math.ceil(reservation.retryAfterMs / 1_000)));
          json(response, 429, { error: 'Ingest rate limit reached', reason: reservation.reason });
          return;
        }
        try {
          const snapshot = parseSnapshot(await readJson(request, 1_048_576), {
            purchaseHosts: config.purchaseHosts,
          });
          if (!['official-api', 'licensed-feed', 'manual'].includes(snapshot.source.kind)) {
            throw new ProviderError('Unsupported source kind for push mode', {
              fatal: true,
              code: 'SOURCE_KIND_POLICY',
            });
          }
          const events = await processor.process(snapshot);
          await notifications.dispatch(events);
          json(response, 202, { accepted: true, showtimes: snapshot.showtimes.length, events: events.length });
        } catch (error) {
          if (error?.retryAfterMs) {
            const retryAt = Date.now() + error.retryAfterMs;
            localIngestBlockedUntil = Math.max(localIngestBlockedUntil, retryAt);
            localIngestBlockReason = 'downstream-backpressure';
            await store.update((state) => {
              const existing = new Date(state.meta.nextIngestNotBefore ?? 0).getTime();
              state.meta.nextIngestNotBefore = new Date(Math.max(existing, retryAt)).toISOString();
              state.meta.lastPollOutcome = error.code ?? 'downstream-backpressure';
            });
          }
          if (error instanceof TypeError || (error instanceof ProviderError && error.fatal)) {
            localSourceSuspended = true;
            await store.update((state) => {
              if (!state.meta.sourceSuspended) {
                state.meta.sourceSuspended = true;
                state.meta.sourceSuspendedReason =
                  error instanceof ProviderError ? error.code : 'PUSH_SCHEMA_POLICY';
                state.meta.lastPollOutcome = 'suspended';
              }
            });
          }
          throw error;
        }
        return;
      }

      if (request.method === 'GET' && requestUrl.pathname === '/feed.xml') {
        const state = await store.read();
        const rawDisplayHost = ['0.0.0.0', '::'].includes(config.host) ? 'localhost' : config.host;
        const displayHost = rawDisplayHost.includes(':') ? `[${rawDisplayHost}]` : rawDisplayHost;
        const origin = config.publicBaseUrl ?? `http://${displayHost}:${config.port}`;
        const payload = renderRss(state.events, origin);
        response.writeHead(200, {
          'Content-Type': 'application/rss+xml; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Content-Length': Buffer.byteLength(payload),
        });
        response.end(payload);
        return;
      }

      json(response, 404, { error: 'Not found' });
    } catch (error) {
      const status =
        Number(error?.statusCode) || (error instanceof TypeError || error instanceof ProviderError ? 422 : 500);
      if (error?.retryAfterMs && !response.headersSent) {
        response.setHeader('Retry-After', Math.max(1, Math.ceil(error.retryAfterMs / 1_000)));
      }
      requestLogger.warn('Request failed', {
        method: request.method,
        path: requestUrl?.pathname ?? '[invalid-request-target]',
        status,
        error: error instanceof Error ? error.message : 'unknown error',
      });
      json(response, status, { error: status >= 500 ? 'Internal server error' : error.message });
    }
  });
}
