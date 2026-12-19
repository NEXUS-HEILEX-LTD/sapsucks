import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_BYTES } from './kinds';
import { unpackFile } from './unpack';

const pack = (text: string) => gzipSync(text).toString('base64');

describe('unpackFile', () => {
  it('stops at the size limit, however small the request is', () => {
    expect(unpackFile(pack('a'.repeat(MAX_IMPORT_BYTES)))).toHaveLength(MAX_IMPORT_BYTES);
    const small = pack('a'.repeat(MAX_IMPORT_BYTES + 1));
    expect(small.length).toBeLessThan(10_000);
    expect(() => unpackFile(small)).toThrow('too large to import at once');
  });

  it.each([
    ['nothing', ''],
    ['plain text', 'Name,Email'],
    ['a part of a file', pack('Name,Email\n'.repeat(1_000)).slice(0, 40)],
  ])('refuses %s', (_label, packed) => {
    expect(() => unpackFile(packed)).toThrow('did not arrive in one piece');
  });
});
