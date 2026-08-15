import { parseSnapshot } from '../domain.js';

const STATES = [
  ['not_on_sale', 'unknown'],
  ['available', '20+'],
  ['limited', '6-20'],
  ['sold_out', 'unknown'],
  ['limited', '1-5'],
];

export class DemoProvider {
  #pollCount = 0;

  constructor({ purchaseHosts }) {
    this.purchaseHosts = purchaseHosts;
    const purchaseHostSet = new Set(purchaseHosts);
    this.purchaseUrl = purchaseHostSet.has('www.maoyan.com')
      ? 'https://www.maoyan.com/cinema/1485'
      : purchaseHostSet.has('www.ruyifilm.com')
        ? 'https://www.ruyifilm.com/'
        : null;
    this.startsAt = new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString();
    this.descriptor = Object.freeze({
      id: 'demo',
      displayName: '离线演示数据',
      kind: 'demo',
      readOnly: true,
      minimumPollIntervalMs: 1_000,
      externalNetwork: false,
    });
  }

  async fetchSnapshot() {
    const now = new Date();
    const [availability, quantityBand] = STATES[Math.min(this.#pollCount, STATES.length - 1)];
    this.#pollCount += 1;
    return {
      kind: 'snapshot',
      snapshot: parseSnapshot(
        {
          schemaVersion: 1,
          source: { id: 'demo', name: '离线演示数据', kind: 'demo' },
          venue: {
            id: 'wanda-dongguan-south-china-mall',
            name: '东莞万达影城华南MALL店',
            timezone: 'Asia/Shanghai',
          },
          generatedAt: now.toISOString(),
          showtimes: [
            {
              id: 'demo-imax-gt-001',
              movieTitle: 'IMAX GT 演示影片',
              startsAt: this.startsAt,
              auditorium: 'IMAX激光GT厅（演示）',
              format: 'IMAX GT',
              availability,
              quantityBand,
              purchaseUrl: this.purchaseUrl,
              observedAt: now.toISOString(),
            },
          ],
        },
        { purchaseHosts: this.purchaseHosts },
      ),
    };
  }
}
