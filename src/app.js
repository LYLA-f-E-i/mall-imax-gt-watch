import { parseSubscription } from './domain.js';
import { createHttpServer } from './http-server.js';
import { createLogger } from './logger.js';
import { NotificationService } from './notification-service.js';
import { PollLoop } from './poll-loop.js';
import { createProvider } from './providers/index.js';
import { SnapshotProcessor } from './snapshot-processor.js';
import { StateStore } from './state-store.js';

export async function buildApplication(config) {
  const logger = createLogger({ service: 'mall-imax-gt-watch' });
  const store = new StateStore(config.dataFile);
  await store.initialize();
  if (config.mode === 'demo') {
    await store.update((state) => {
      if (state.subscriptions.length === 0) {
        state.subscriptions.push(
          parseSubscription({
            id: 'demo-imax-gt',
            name: 'IMAX GT 全部场次（演示）',
            formats: ['IMAX GT'],
          }),
        );
      }
    });
  }
  const provider = createProvider(config);
  const processor = new SnapshotProcessor(store, {
    targetVenueId: config.targetVenueId,
    deliveryChannels: config.webhookUrl ? ['webhook'] : [],
    maxSnapshotAgeMs: config.maxSnapshotAgeMs,
    eventCooldownMs: config.eventCooldownMs,
  });
  const notifications = new NotificationService({ store, config, logger });
  const poller = new PollLoop({ provider, processor, notifications, store, config, logger });
  const server = createHttpServer({
    config,
    store,
    provider,
    processor,
    notifications,
    poller,
    logger,
  });
  return { config, logger, store, provider, processor, notifications, poller, server };
}

export async function startApplication(application) {
  const { config, logger, poller, server } = application;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  await application.notifications.start();
  await poller.start();
  logger.info('Service started', {
    mode: config.mode,
    address: `http://${config.host}:${config.port}`,
    readOnly: true,
  });
}

export async function stopApplication(application) {
  await application.poller.stop();
  await application.notifications.stop();
  await new Promise((resolve, reject) => {
    application.server.close((error) => (error ? reject(error) : resolve()));
  });
}
