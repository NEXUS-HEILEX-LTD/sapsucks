import { IMPORT_TOO_LARGE, MAX_IMPORT_BYTES, MAX_PACKED_LENGTH } from '@/modules/imports/kinds';

const startsWith = (bytes: Uint8Array, ...start: number[]) => start.every((byte, index) => bytes[index] === byte);

/**
 * The text of a file that a spreadsheet saved. A file in an encoding that can't be told for certain
 * is refused, with what to do, because guessing would garble accented letters in names.
 */
export function decodeSpreadsheet(content: ArrayBuffer): string {
  const bytes = new Uint8Array(content);
  // UTF-16 takes up to twice the space of the UTF-8 that is sent.
  if (bytes.length > 2 * MAX_IMPORT_BYTES) throw new Error(IMPORT_TOO_LARGE);
  if (startsWith(bytes, 0x50, 0x4b) || startsWith(bytes, 0xd0, 0xcf)) {
    throw new Error('This is a workbook. Save its sheet as CSV first, or copy the cells and paste them below.');
  }
  // Excel saves “Unicode text” as UTF-16, which begins with a mark that says so.
  if (startsWith(bytes, 0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes);
  if (startsWith(bytes, 0xfe, 0xff)) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      'This file is not saved as UTF-8, so its accented letters cannot be read. In Excel, save it as “CSV UTF-8 (Comma ' +
        'delimited)”, or copy the cells and paste them below.'
    );
  }
}

/** Compresses the text of a file for the request it is sent in, and writes that in letters. */
export async function packFile(csv: string): Promise<string> {
  const compressed = new Response(csv).body!.pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  let characters = '';
  for (let start = 0; start < bytes.length; start += 10_000) characters += String.fromCharCode(...bytes.subarray(start, start + 10_000));
  const packed = btoa(characters);
  if (packed.length > MAX_PACKED_LENGTH) throw new Error(IMPORT_TOO_LARGE);
  return packed;
}
