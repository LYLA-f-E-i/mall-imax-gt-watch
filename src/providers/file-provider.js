import { readFile } from 'node:fs/promises';
import { parseSnapshot } from '../domain.js';

export class FileProvider {
  constructor({ file, purchaseHosts }) {
    this.file = file;
    this.purchaseHosts = purchaseHosts;
    this.descriptor = Object.freeze({
      id: 'local-file',
      displayName: '本地标准化快照（人工导入）',
      kind: 'manual-import',
      readOnly: true,
      minimumPollIntervalMs: 15_000,
      externalNetwork: false,
    });
  }

  async fetchSnapshot() {
    const raw = await readFile(this.file, 'utf8');
    return {
      kind: 'snapshot',
      snapshot: parseSnapshot(JSON.parse(raw), { purchaseHosts: this.purchaseHosts }),
    };
  }
}
