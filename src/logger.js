const REDACTED_KEYS = /token|secret|authorization|cookie|password|destination/i;

function sanitize(value, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        REDACTED_KEYS.test(key) ? '[redacted]' : sanitize(item, depth + 1),
      ]),
    );
  }
  if (typeof value === 'string' && value.length > 500) return `${value.slice(0, 500)}…`;
  return value;
}

export function createLogger(base = {}) {
  function emit(level, message, fields = {}) {
    const entry = sanitize({
      time: new Date().toISOString(),
      level,
      message,
      ...base,
      ...fields,
    });
    const output = `${JSON.stringify(entry)}\n`;
    if (level === 'error' || level === 'warn') process.stderr.write(output);
    else process.stdout.write(output);
  }
  return {
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    child: (fields) => createLogger({ ...base, ...fields }),
  };
}
