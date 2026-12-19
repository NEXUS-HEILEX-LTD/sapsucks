import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_ROWS } from '@/modules/imports/kinds';
import { unpackFile } from '@/modules/imports/unpack';
import { decodeSpreadsheet, packFile } from './spreadsheet-file';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const text = 'Name;City\nCafé Müller;Zürich';

describe('decodeSpreadsheet', () => {
  it.each([
    ['UTF-8', Buffer.from(text)],
    ['UTF-8 with a byte-order mark', Buffer.from(`\uFEFF${text}`)],
    ['UTF-16, as Excel saves Unicode text', Buffer.from(`\uFEFF${text}`, 'utf16le')],
    ['big-endian UTF-16', Buffer.from(`\uFEFF${text}`, 'utf16le').swap16()],
  ])('reads %s', (_label, file) => {
    expect(decodeSpreadsheet(new Uint8Array(file).buffer)).toBe(text);
  });

  it('refuses an encoding it could only guess, instead of garbling names', () => {
    // "Café" as older Excel versions save it in western Europe.
    expect(() => decodeSpreadsheet(bytes(0x43, 0x61, 0x66, 0xe9))).toThrow('save it as “CSV UTF-8');
  });

  it.each([
    ['xlsx', bytes(0x50, 0x4b, 0x03, 0x04)],
    ['xls', bytes(0xd0, 0xcf, 0x11, 0xe0)],
  ])('says what to do with an %s workbook', (_label, file) => {
    expect(() => decodeSpreadsheet(file)).toThrow('Save its sheet as CSV first');
  });

  it('refuses a file that is far too large without reading it', () => {
    expect(() => decodeSpreadsheet(new ArrayBuffer(10_000_001))).toThrow('too large');
  });
});

describe('packFile', () => {
  it('keeps every character', async () => {
    const csv = '\uFEFFName;Notes\r\n"Café ""Müller""";"Zürich\n東京 🪔"\r\n';
    expect(unpackFile(await packFile(csv))).toBe(csv);
  });

  it('makes a full file with long rows fit in a request that the proxy accepts', async () => {
    // Random text, which is harder to compress than names and addresses.
    const row = () => `"${randomUUID()} Hotel, ${randomUUID()}",${randomUUID()}@hotel.example,"${randomUUID()} ${randomUUID()}"`;
    const csv = ['Name,Email,Notes', ...Array.from({ length: MAX_IMPORT_ROWS }, row)].join('\n');
    expect(Buffer.byteLength(csv)).toBeGreaterThan(1024 * 1024);
    const packed = await packFile(csv);
    expect(packed.length).toBeLessThan(800_000);
    expect(unpackFile(packed)).toBe(csv);
  });

  it('refuses a file that would still be too large', async () => {
    await expect(packFile(randomBytes(800_000).toString('base64'))).rejects.toThrow('too large to import at once');
  });
});
