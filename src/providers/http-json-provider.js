import { parseSnapshot } from '../domain.js';
import { ProviderError } from './errors.js';
import { safeGetJson } from './safe-json-client.js';

export class HttpJsonProvider {
  #etag = null;

  constructor(config) {
    this.config = config;
    this.descriptor = Object.freeze({
      id: 'authorized-http-json',
      displayName: '获授权 HTTPS JSON Feed',
      kind: 'authorized-feed',
      readOnly: true,
      minimumPollIntervalMs: 60_000,
      externalNetwork: true,
      termsUrl: config.sourceTermsUrl,
      allowedHosts: config.allowedSourceHosts,
    });
  }

  async fetchSnapshot() {
    const result = await safeGetJson(this.config.feedUrl, {
      allowedHosts: this.config.allowedSourceHosts,
      contactEmail: this.config.contactEmail,
      etag: this.#etag,
    });
    if (result.status === 304) return { kind: 'not-modified' };
    let snapshot;
    try {
      snapshot = parseSnapshot(result.json, { purchaseHosts: this.config.purchaseHosts });
    } catch {
      throw new ProviderError('Source snapshot failed schema validation', {
        fatal: true,
        code: 'SCHEMA_POLICY',
      });
    }
    if (snapshot.venue.id !== this.config.targetVenueId) {
      throw new ProviderError('Source snapshot targets an unexpected venue', {
        fatal: true,
        code: 'VENUE_POLICY',
      });
    }
    return {
      kind: 'snapshot',
      snapshot,
      cacheTag: result.etag,
    };
  }

  acknowledge(result) {
    this.#etag = result.cacheTag ?? this.#etag;
  }
}
