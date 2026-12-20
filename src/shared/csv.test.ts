import { describe, expect, it } from 'vitest';
import { seededRandom } from '@/test/random';
import { CsvError, csvRow, csvRows } from './csv';

const cellsOf = (text: string) => [...csvRows(text)].map(({ cells }) => cells);

describe('csvRows', () => {
  it.each([
    ['commas', 'Name,Email\nAcme,a@acme.example'],
    ['semicolons', 'Name;Email\nAcme;a@acme.example'],
    ['tabs, as copied from a spreadsheet', 'Name\tEmail\nAcme\ta@acme.example'],
    ['Windows line breaks and a last one', 'Name,Email\r\nAcme,a@acme.example\r\n'],
    ['old Mac line breaks', 'Name,Email\rAcme,a@acme.example\r'],
    ['a byte-order mark', '\uFEFFName,Email\nAcme,a@acme.example'],
    ['quotes that are not needed', '"Name","Email"\n"Acme",a@acme.example'],
  ])('reads %s', (_label, text) => {
    expect(cellsOf(text)).toEqual([['Name', 'Email'], ['Acme', 'a@acme.example']]);
  });

  it('keeps separators, quotes and line breaks that are inside quotes', () => {
    expect(cellsOf('Name;Notes\n"Smith; Sons";"The ""best"", they say,\r\nand cheap"\nAcme;')).toEqual([
      ['Name', 'Notes'],
      ['Smith; Sons', 'The "best", they say,\nand cheap'],
      ['Acme', ''],
    ]);
  });

  it('takes the separator from the first row with content, not from the values', () => {
    expect(cellsOf('"Name, short";Amount\n"a";1,5')).toEqual([['Name, short', 'Amount'], ['a', '1,5']]);
    expect(cellsOf(',,\nName;Amount\nAcme;1,234,567')).toEqual([[',,'], ['Name', 'Amount'], ['Acme', '1,234,567']]);
    expect(cellsOf('Name\nAcme')).toEqual([['Name'], ['Acme']]);
  });

  it('numbers rows as the spreadsheet does, with empty rows and line breaks in cells', () => {
    expect([...csvRows('Name,Notes\n\n"Acme","two\nlines"\n,\nBolt,\n')]).toEqual([
      { row: 1, cells: ['Name', 'Notes'] },
      { row: 2, cells: [''] },
      { row: 3, cells: ['Acme', 'two\nlines'] },
      { row: 4, cells: ['', ''] },
      { row: 5, cells: ['Bolt', ''] },
    ]);
  });

  it('keeps empty cells at the end of a row', () => {
    expect(cellsOf('a,b,c\n1,,\n,,3')).toEqual([['a', 'b', 'c'], ['1', '', ''], ['', '', '3']]);
  });

  it('takes quotes literally that do not surround the whole cell', () => {
    expect(cellsOf('Name\tSize\n"Best" Ltd\t5" pipe')).toEqual([['Name', 'Size'], ['"Best" Ltd', '5" pipe']]);
  });

  it('says in which row a quote is never closed, instead of swallowing the rest of the file', () => {
    const broken = () => cellsOf('Name,Notes\nAcme,fine\nBolt,"broken\nCog,fine');
    expect(broken).toThrow(CsvError);
    expect(broken).toThrow('A quotation mark (") in this row is opened but never closed');
    try {
      broken();
    } catch (error) {
      expect((error as CsvError).row).toBe(3);
    }
  });

  it.each(['', '\uFEFF'])('finds no rows in an empty file', (text) => {
    expect(cellsOf(text)).toEqual([]);
  });

  it('refuses a row with more cells than any spreadsheet has columns', () => {
    const row = (cells: number) => `Name\n${','.repeat(cells - 1)}`;
    expect(cellsOf(row(20_000))[1]).toHaveLength(20_000);
    expect(() => cellsOf(row(20_001))).toThrow('This row has more cells than a spreadsheet can have');
  });

  it('reads back anything that was written as CSV', () => {
    const seed = 20261219;
    const { integer, pick } = seededRandom(seed);
    const parts = ['a', 'é', '1.5', ' ', ',', ';', '\t', '"', '""', '\n', 'Ltd', ''];
    for (let round = 0; round < 500; round += 1) {
      const separator = pick([',', ';', '\t']);
      const width = integer(2, 5);
      const rows = [
        Array.from({ length: width }, (_, index) => `Column ${index}`),
        ...Array.from({ length: integer(1, 6) }, () =>
          Array.from({ length: width }, () => Array.from({ length: integer(0, 4) }, () => pick(parts)).join(''))),
      ];
      const lineBreak = pick(['\n', '\r\n']);
      const text = `${pick(['', '\uFEFF'])}${rows.map((row) => csvRow(row, separator)).join(lineBreak)}${pick(['', lineBreak])}`;
      expect(cellsOf(text), `seed ${seed}, round ${round}`).toEqual(rows);
    }
  });
});
