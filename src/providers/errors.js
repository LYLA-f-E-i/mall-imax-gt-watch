export class ProviderError extends Error {
  constructor(
    message,
    { fatal = false, retryAfterMs = null, code = 'PROVIDER_ERROR', statusCode = null } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.fatal = fatal;
    this.retryAfterMs = retryAfterMs;
    this.code = code;
    this.statusCode = statusCode;
  }
}
