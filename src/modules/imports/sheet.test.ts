import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ImportKind } from './kinds';
import { Sheet } from './sheet';

const kind: ImportKind = {
  title: 'Parts',
  noun: ['part', 'parts'],
  description: '',
  permission: 'parts.create',
  href: '/parts',
  columns: [
    { field: 'code', label: 'Part code', required: true, example: 'EXAMPLE' },
    { field: 'name', label: 'Name', required: true, example: 'Example part' },
    { field: 'email', label: 'Email', example: 'a@part.example' },
    { field: 'from.street', label: 'Street', example: '1 Pier Road' },
    { field: 'bought', label: 'Bought on', example: '2026-12-31' },
    { field: 'price', label: 'Price', example: '1.50' },
  ],
};
const read = (csv: string) => Sheet.read(kind, csv);
const problems = (sheet: Sheet) => sheet.problems.map(({ row, column, message }) => [row, column, message]);

describe('the columns of a file', () => {
  it('come in any order, with or without capitals and punctuation, and the optional ones may be missing', () => {
    const sheet = read('PRICE;name;part_code\n1.5;Bolt;B-1\n;;\n2;Nut;N-1');

    expect(problems(sheet)).toEqual([]);
    expect(sheet.rows.map((row) => [row.row, row.text('code'), row.text('name'), row.number('price', 2)!.toString(), row.text('email')]))
      .toEqual([[2, 'B-1', 'Bolt', '1.5', undefined], [4, 'N-1', 'Nut', '2', undefined]]);
    expect(sheet.preview).toEqual({ columns: ['Price', 'Name', 'Part code'], rows: [['1.5', 'Bolt', 'B-1'], ['2', 'Nut', 'N-1']] });
  });

  it('are named when they are missing, repeated or not known', () => {
    const sheet = read('Part code,Price,Price,Colour,E-mail address\nB-1,1,2,red,x');

    expect(problems(sheet)).toEqual([
      [null, null, 'The column “Name” is missing'],
      [null, null, 'There are several columns named “Price”'],
    ]);
    expect(sheet.notices).toEqual(['Columns that are not known are left out: “Colour”, “E-mail address”']);
    expect(sheet.rows).toEqual([]);
  });

  it.each([
    ['nothing', '', null, 'There is nothing to import: the file is empty'],
    ['empty rows only', '\n,,\n', null, 'There is nothing to import: the file is empty'],
    ['values without column names', 'B-1,Bolt\nN-1,Nut', null, 'The first row has to hold the names of the columns: Part code, Name, Email, Street, Bought on, Price'],
    ['column names only', 'Part code,Name\n,\n', null, 'There are no rows below the column names'],
    ['a workbook', 'PK\u0003\u0004\0\0', null, 'This is not a CSV file. Save the spreadsheet as CSV, or copy its cells and paste them here'],
    ['a quote that is never closed', 'Part code,Name\nB-1,"Bolt\nN-1,Nut', 2, 'A quotation mark (") in this row is opened but never closed'],
  ])('are missed with a clear message in a file with %s', (_label, csv, row, message) => {
    expect(problems(read(csv))).toEqual([[row, null, message]]);
  });

  it('must hold all cells of a row, or a separator was not in quotes', () => {
    const sheet = read('Part code,Name\nB-1,Bolt, large\nN-1,Nut,,');

    expect(problems(sheet)).toEqual([
      [2, null, 'This row has 3 cells, but there are 2 columns. A value that contains the separator has to be in quotes'],
    ]);
    expect(sheet.rows.map((row) => row.row)).toEqual([3]);
  });

  it('are limited to a number of rows that can be saved at once', () => {
    const rows = (count: number) => `Part code,Name\n${'B,Bolt\n'.repeat(count)}`;
    expect(read(rows(5_000)).rows).toHaveLength(5_000);
    expect(problems(read(rows(5_001)))).toEqual([[null, null, 'The file has 5001 rows, and 5000 can be imported at a time. Split it up']]);
  });

  it('never take much memory, although a request of 6 KB can unpack to millions of rows or cells', () => {
    const script = `
      import { importKinds, MAX_IMPORT_BYTES } from './src/modules/imports/kinds.ts';
      import { Sheet } from './src/modules/imports/sheet.ts';
      const full = (start, repeated, end = '') =>
        start + repeated.repeat((MAX_IMPORT_BYTES - start.length - end.length) / repeated.length) + end;
      const files = [full('', '\\n'), full('Name\\n', 'a\\n'), full('', ',', 'a'), full('Name\\n"', '""', '"')];
      const sheets = files.map((csv) => Sheet.read(importKinds.customers, csv));
      console.log(JSON.stringify(sheets.map(({ rows, problems }) => problems[0]?.message ?? rows.length)));
    `;
    // Runs out of memory unless the rows and cells that are not needed are given up at once.
    const options = ['--max-old-space-size=128', '--import', 'tsx', '--input-type=module', '--eval', script];
    expect(JSON.parse(execFileSync(process.execPath, options, { encoding: 'utf8' }))).toEqual([
      'There is nothing to import: the file is empty',
      'The file has 2499997 rows, and 5000 can be imported at a time. Split it up',
      'This row has more cells than a spreadsheet can have',
      1,
    ]);
  }, 30_000);

  it('never import the example row of the template, however the spreadsheet has rewritten it', () => {
    expect(problems(read('Part code,Name,Bought on\nEXAMPLE,Example part,31.12.26\nB-1,Bolt,2026-12-31')))
      .toEqual([[2, null, 'This is the example from the template. Delete it or write over it']]);
  });
});

describe('the values in a file', () => {
  const row = (column: string, value: string) => {
    const sheet = read(`Part code\tName\t${column}\nB-1\tBolt\t${value}`);
    return { sheet, row: sheet.rows[0] };
  };

  it.each([
    ['2026-12-31', '2026-12-31'],
    ['2028-02-29', '2028-02-29'],
  ])('can be the date %s', (value, day) => {
    expect(row('Bought on', value).row.date('bought')!.toISOString()).toBe(`${day}T00:00:00.000Z`);
  });

  it.each([
    ['12/31/2026', 'is not written as YYYY-MM-DD, like 2026-12-31'],
    ['31.12.2026', 'is not written as YYYY-MM-DD, like 2026-12-31'],
    ['2026-1-5', 'is not written as YYYY-MM-DD, like 2026-12-31'],
    ['2026-12-31 00:00:00', 'is not written as YYYY-MM-DD, like 2026-12-31'],
    ['46387', 'is not written as YYYY-MM-DD, like 2026-12-31'],
    ['2026-02-30', 'is not a day in the calendar'],
    ['2026-13-01', 'is not a day in the calendar'],
    ['0026-12-31', 'is not a day in the calendar'],
  ])('are not guessed to be a date when they read %s', (value, message) => {
    const { sheet, row: entry } = row('Bought on', value);
    expect(entry.date('bought')).toBeUndefined();
    expect(problems(sheet)).toEqual([[2, 'Bought on', `“${value}” ${message}`]]);
  });

  it.each(['0', '12', '-3.5', '1234.56', '99999999999'])('can be the number %s', (value) => {
    expect(row('Price', value).row.number('price', 2)!.toString()).toBe(value);
  });

  it.each([
    ['1,5', 'has a comma. Write numbers with a point for decimals and nothing between thousands, like 1234.56'],
    ['1.234,56', 'has a comma. Write numbers with a point for decimals and nothing between thousands, like 1234.56'],
    ['1,234.56', 'has a comma. Write numbers with a point for decimals and nothing between thousands, like 1234.56'],
    ['1 234.56', 'is not a plain number. Write it with a point for decimals and nothing between thousands, like 1234.56'],
    ['$12.50', 'is not a plain number. Write it with a point for decimals and nothing between thousands, like 1234.56'],
    ['(12.50)', 'is not a plain number. Write it with a point for decimals and nothing between thousands, like 1234.56'],
    ['1.2E+05', 'is not a plain number. Write it with a point for decimals and nothing between thousands, like 1234.56'],
    ['12.505', 'has more than 2 decimals'],
    ['100000000000', 'is too large'],
  ])('are not guessed to be a number when they read %s', (value, message) => {
    const { sheet, row: entry } = row('Price', value);
    expect(entry.number('price', 2)).toBeUndefined();
    expect(problems(sheet)).toEqual([[2, 'Price', `“${value}” ${message}`]]);
  });

  it('keep the digits of a code, or say that the spreadsheet has lost them', () => {
    const codes = (value: string) => {
      const sheet = read(`Part code,Name\n${value},Bolt`);
      return [sheet.rows[0].code('code'), sheet.problems[0]?.message];
    };
    expect(codes('0012')).toEqual(['0012', undefined]);
    expect(codes('1E5')).toEqual(['1E5', undefined]);
    expect(codes('4.00638E+12')).toEqual([undefined,
      '“4.00638E+12” is a long number that the spreadsheet has shortened. Format the column as text and enter it again']);
  });

  it('are shortened in messages, as a cell can hold a whole page', () => {
    const { sheet, row: entry } = row('Price', 'x'.repeat(500));
    entry.number('price', 2);
    expect(sheet.problems[0].message).toContain(`“${'x'.repeat(60)}…”`);
  });
});

describe('a row as a new record', () => {
  const schema = z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    email: z.string().email().optional(),
    from: z.object({ street: z.string().max(10) }).optional(),
    price: z.number().min(0).optional(),
  });
  const record = (csv: string) => {
    const sheet = read(csv);
    const [row] = sheet.rows;
    return { record: row.record(schema, { price: row.number('price', 2)?.toNumber() }), problems: problems(sheet) };
  };

  it('is what the form would send, without the empty cells', () => {
    expect(record('Part code,Name,Email,Street,Price\nB-1,Bolt,,1 Pier Rd,1.5')).toEqual({
      record: { code: 'B-1', name: 'Bolt', from: { street: '1 Pier Rd' }, price: 1.5 }, problems: [],
    });
  });

  it('is refused with every rule of the form it breaks, once and in plain words', () => {
    expect(record('Part code,Name,Email,Street,Price\nB-1,,bolt(at)part.example,A very long street,-1')).toEqual({
      record: undefined,
      problems: [
        [2, 'Name', 'This cell is empty, but it needs a value'],
        [2, 'Email', '“bolt(at)part.example” is not an email address'],
        [2, 'Street', 'This is longer than 10 characters'],
        [2, 'Price', 'This cannot be less than 0'],
      ],
    });
    expect(record('Part code,Name,Price\nB-1,Bolt,"1,5"').problems).toHaveLength(1);
  });
});
