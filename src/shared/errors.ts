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
