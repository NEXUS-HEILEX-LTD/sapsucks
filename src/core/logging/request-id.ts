import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * The id that ties a response to its log entries: the one the caller sent (a proxy, for example)
 * when it looks like an id, otherwise a new one.
 */
export function requestIdFor(req: Request): string {
  const provided = req.headers.get(REQUEST_ID_HEADER);
  if (provided && /^[A-Za-z0-9_-]{8,64}$/.test(provided)) return provided;
  return randomUUID();
}
