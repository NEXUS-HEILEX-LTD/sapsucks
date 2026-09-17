type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type LogFields = Record<string, unknown>;

const REDACTED_KEYS = /authorization|cookie|password|secret|token/i;

function sanitize(value: unknown, key = '', depth = 0): unknown {
  if (REDACTED_KEYS.test(key)) return '[REDACTED]';
  if (depth > 4) return '[TRUNCATED]';

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(process.env.NODE_ENV === 'development' && { stack: value.stack }),
    };
  }

  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, key, depth + 1));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([nestedKey, nestedValue]) => [
        nestedKey,
        sanitize(nestedValue, nestedKey, depth + 1),
      ])
    );
  }

  return value;
}

export function log(
  level: LogLevel,
  event: string,
  fields: LogFields = {}
): void {
  if (level === 'debug' && process.env.NODE_ENV === 'production') return;

  const safeFields = sanitize(fields) as LogFields;

  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...safeFields,
  });

  if (level === 'error') console.error(record);
  else if (level === 'warn') console.warn(record);
  else console.info(record);
}
