export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'BAD_REQUEST'
      | 'CONFLICT'
      | 'FORBIDDEN'
      | 'NOT_FOUND' = 'BAD_REQUEST'
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/** A setting (environment variable) is missing or has an invalid value. */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}
