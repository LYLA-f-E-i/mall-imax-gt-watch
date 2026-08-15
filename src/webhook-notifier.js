import { createHmac } from 'node:crypto';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import { validatePublicHttpsUrl, withAbsoluteTimeout } from './providers/safe-json-client.js';

const MAX_RESPONSE_BYTES = 65_536;
const TIMEOUT_MS = 8_000;

export class WebhookNotifier {
  constructor({ url, secret, allowedHosts, logger }) {
    this.url = url;
    this.secret = secret;
    this.allowedHosts = allowedHosts;
    this.logger = logger.child({ component: 'webhook' });
  }

  async send(event, subscriptions) {
    const deadline = performance.now() + TIMEOUT_MS;
    const remainingBudget = () => Math.ceil(deadline - performance.now());
    const payload = JSON.stringify({
      schemaVersion: 1,
      project: 'mall-imax-gt-watch',
      event: {
        id: event.id,
        type: event.type,
        createdAt: event.createdAt,
        showtime: event.current ?? event.previous,
      },
      matchedSubscriptions: subscriptions.map(({ id, name }) => ({ id, name })),
      instruction: '请在官方渠道手动完成登录、验证、选座与支付。',
    });
    const timeoutError = () => new Error('Webhook exceeded its absolute timeout');
    const dnsBudget = remainingBudget();
    if (dnsBudget <= 0) throw timeoutError();
    const { url, addresses } = await withAbsoluteTimeout(
      validatePublicHttpsUrl(this.url, this.allowedHosts),
      dnsBudget,
      timeoutError,
    );
    const selected = addresses.find(({ family }) => family === 4) ?? addresses[0];
    const signature = this.secret
      ? `sha256=${createHmac('sha256', this.secret).update(payload).digest('hex')}`
      : null;

    const remainingMs = remainingBudget();
    if (remainingMs <= 0) throw timeoutError();
    let request;
    const operation = new Promise((resolve, reject) => {
      request = https.request(
        {
          protocol: 'https:',
          hostname: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          servername: url.hostname,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            'User-Agent': 'MallImaxGtWatch/0.1',
            ...(signature ? { 'X-FairSeat-Signature': signature } : {}),
          },
          lookup(_hostname, _options, callback) {
            callback(null, selected.address, selected.family);
          },
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            response.destroy();
            reject(new Error('Webhook redirects are disabled'));
            return;
          }
          if (status < 200 || status >= 300) {
            response.destroy();
            reject(new Error(`Webhook returned HTTP ${status}`));
            return;
          }
          let received = 0;
          response.on('data', (chunk) => {
            received += chunk.length;
            if (received > MAX_RESPONSE_BYTES) request.destroy(new Error('Webhook response too large'));
          });
          response.on('end', () => {
            resolve();
          });
          response.on('error', reject);
        },
      );
      request.setTimeout(TIMEOUT_MS, () => request.destroy(new Error('Webhook timed out')));
      request.on('error', reject);
      request.end(payload);
    });
    await withAbsoluteTimeout(operation, remainingMs, () => {
      const error = timeoutError();
      request?.destroy(error);
      return error;
    });
  }
}
