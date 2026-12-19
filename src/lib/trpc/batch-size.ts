/**
 * How many calls one request to the API may carry. The proxy counts requests, so without this limit a
 * single one could do the work of thousands. The browser's client splits larger batches by itself.
 */
export const MAX_BATCH_SIZE = 20;
