import { buildApplication, startApplication, stopApplication } from './app.js';
import { loadConfig } from './config.js';

let application;

try {
  const config = loadConfig();
  application = await buildApplication(config);
  await startApplication(application);
} catch (error) {
  process.stderr.write(`Startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    if (!application) return;
    try {
      await stopApplication(application);
    } finally {
      process.exit(0);
    }
  });
}
