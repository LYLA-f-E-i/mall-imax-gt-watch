const DEFAULT_STARTS_AT = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();

export function snapshot(overrides = {}) {
  const { showtime: showtimeOverrides = {}, ...snapshotOverrides } = overrides;
  const generatedAt = snapshotOverrides.generatedAt ?? '2026-08-15T06:00:00.000Z';
  return {
    schemaVersion: 1,
    source: { id: 'test-source', name: 'Test source', kind: 'manual' },
    venue: {
      id: 'wanda-dongguan-south-china-mall',
      name: '东莞万达影城华南MALL店',
      timezone: 'Asia/Shanghai',
    },
    generatedAt,
    showtimes: [
      {
        id: 'show-1',
        movieTitle: '测试影片',
        startsAt: DEFAULT_STARTS_AT,
        auditorium: 'IMAX激光GT厅',
        format: 'IMAX GT',
        availability: 'not_on_sale',
        quantityBand: 'unknown',
        purchaseUrl: 'https://www.maoyan.com/cinema/1485',
        observedAt: generatedAt,
        ...showtimeOverrides,
      },
    ],
    ...snapshotOverrides,
  };
}

export function testConfig(overrides = {}) {
  return {
    mode: 'demo',
    host: '127.0.0.1',
    port: 0,
    dataFile: '',
    feedFile: '',
    feedUrl: null,
    allowedSourceHosts: [],
    sourceTermsUrl: null,
    sourceApproved: false,
    contactEmail: null,
    dailyRequestBudget: 720,
    dailyIngestBudget: 5_760,
    ingestMinIntervalMs: 5_000,
    eventCooldownMs: 0,
    pollIntervalMs: 5_000,
    maxSnapshotAgeMs: Infinity,
    requestedPollSeconds: 5,
    liveMinimum: 1,
    adminToken: null,
    ingestToken: null,
    webhookUrl: null,
    webhookSecret: null,
    allowedWebhookHosts: [],
    publicBaseUrl: null,
    purchaseHosts: ['www.maoyan.com', 'www.ruyifilm.com'],
    targetVenueId: 'wanda-dongguan-south-china-mall',
    isLoopbackBind: true,
    allowLocalAdminWithoutToken: false,
    ...overrides,
  };
}
