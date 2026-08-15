import { lookup } from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { ProviderError } from './errors.js';

const MAX_BODY_BYTES = 1_048_576;

export async function withAbsoluteTimeout(operation, timeoutMs, createError) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(createError()), timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function parseRetryAfterMs(value, now = Date.now()) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
  const retryAt = Date.parse(raw);
  if (Number.isNaN(retryAt)) return null;
  return Math.max(0, retryAt - now);
}

export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    return (
      parts[0] === 0 ||
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 0 && (parts[2] === 0 || parts[2] === 2)) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) ||
      (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) ||
      (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) ||
      parts[0] >= 224
    );
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) {
      return isPrivateAddress(normalized.slice('::ffff:'.length));
    }
    return (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff') ||
      normalized.startsWith('2001:db8:')
    );
  }
  return true;
}

export async function validatePublicHttpsUrl(value, allowedHosts, { lookupFn = lookup } = {}) {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ProviderError('Only credential-free HTTPS URLs without query strings or fragments are allowed', {
      fatal: true,
      code: 'URL_POLICY',
    });
  }
  if (!allowedHosts.includes(hostname)) {
    throw new ProviderError(`Host is not allowlisted: ${hostname}`, {
      fatal: true,
      code: 'HOST_POLICY',
    });
  }
  const addresses = await lookupFn(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new ProviderError('Source hostname resolves to a private or unsupported address', {
      fatal: true,
      code: 'SSRF_POLICY',
    });
  }
  return { url, addresses };
}

export async function safeGetJson(
  value,
  {
    allowedHosts,
    contactEmail,
    etag = null,
    timeoutMs = 8_000,
    lookupFn = lookup,
    requestFn = https.request,
  },
) {
  const deadline = performance.now() + timeoutMs;
  const timeoutError = () => new ProviderError('Source request exceeded its absolute timeout', { code: 'TIMEOUT' });
  const remainingBudget = () => Math.ceil(deadline - performance.now());
  const dnsBudget = remainingBudget();
  if (dnsBudget <= 0) throw timeoutError();
  const { url, addresses } = await withAbsoluteTimeout(
    validatePublicHttpsUrl(value, allowedHosts, { lookupFn }),
    dnsBudget,
    timeoutError,
  );
  const selected = addresses.find(({ family }) => family === 4) ?? addresses[0];
  const remainingMs = remainingBudget();
  if (remainingMs <= 0) throw timeoutError();
  let request;
  const operation = new Promise((resolve, reject) => {
    request = requestFn(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        servername: url.hostname,
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
          'User-Agent': `MallImaxGtWatch/0.1 (+mailto:${contactEmail})`,
          ...(etag ? { 'If-None-Match': etag } : {}),
        },
        lookup(_hostname, _options, callback) {
          callback(null, selected.address, selected.family);
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status === 304) {
          response.destroy();
          resolve({ status, etag: response.headers.etag ?? etag, json: null });
          return;
        }
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(
            new ProviderError('Redirects are disabled for source feeds', {
              fatal: true,
              code: 'REDIRECT_POLICY',
            }),
          );
          return;
        }
        if (status === 401 || status === 403) {
          response.destroy();
          reject(new ProviderError(`Source rejected read-only access (${status})`, { fatal: true, code: `HTTP_${status}` }));
          return;
        }
        if (status === 429 || status === 503) {
          const retryAfterMs = parseRetryAfterMs(response.headers['retry-after']);
          response.destroy();
          reject(
            new ProviderError(status === 429 ? 'Source rate limit reached' : 'Source temporarily unavailable', {
              retryAfterMs,
              code: `HTTP_${status}`,
            }),
          );
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new ProviderError(`Source returned HTTP ${status}`, { code: `HTTP_${status}` }));
          return;
        }
        const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.includes('application/json')) {
          response.destroy();
          reject(
            new ProviderError('Source stopped returning JSON; adapter suspended for review', {
              fatal: true,
              code: 'CONTENT_POLICY',
            }),
          );
          return;
        }
        const declaredLength = Number(response.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
          response.destroy();
          reject(new ProviderError('Source response exceeds the 1 MiB limit', { fatal: true, code: 'BODY_LIMIT' }));
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            request.destroy(new ProviderError('Source response exceeds the 1 MiB limit', { fatal: true, code: 'BODY_LIMIT' }));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            const body = Buffer.concat(chunks).toString('utf8');
            resolve({ status, etag: response.headers.etag ?? null, json: JSON.parse(body) });
          } catch {
            reject(new ProviderError('Source returned invalid JSON', { fatal: true, code: 'INVALID_JSON' }));
          }
        });
        response.on('error', reject);
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new ProviderError('Source request timed out', { code: 'TIMEOUT' })));
    request.on('error', (error) => reject(error));
    request.end();
  });
  return withAbsoluteTimeout(operation, remainingMs, () => {
    const error = timeoutError();
    request?.destroy(error);
    return error;
  });
}
