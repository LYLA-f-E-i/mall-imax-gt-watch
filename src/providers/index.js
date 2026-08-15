import { DemoProvider } from './demo-provider.js';
import { FileProvider } from './file-provider.js';
import { HttpJsonProvider } from './http-json-provider.js';

export function createProvider(config) {
  if (config.mode === 'demo') return new DemoProvider(config);
  if (config.mode === 'file') {
    return new FileProvider({ file: config.feedFile, purchaseHosts: config.purchaseHosts });
  }
  if (config.mode === 'http-json') return new HttpJsonProvider(config);
  if (config.mode === 'push') return null;
  throw new Error(`Unsupported provider mode: ${config.mode}`);
}
