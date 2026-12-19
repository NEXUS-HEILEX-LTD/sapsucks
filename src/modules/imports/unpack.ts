import { gunzipSync } from 'node:zlib';
import { DomainError } from '@/shared/errors';
import { IMPORT_TOO_LARGE, MAX_IMPORT_BYTES } from './kinds';

/** The text of a file that the browser packed into one request. */
export function unpackFile(packed: string): string {
  try {
    // A small request can unpack to gigabytes, so this stops at the limit.
    return gunzipSync(Buffer.from(packed, 'base64'), { maxOutputLength: MAX_IMPORT_BYTES }).toString('utf8');
  } catch (error) {
    const tooLarge = error instanceof RangeError;
    throw new DomainError(tooLarge ? IMPORT_TOO_LARGE : 'The file did not arrive in one piece. Try again.');
  }
}
