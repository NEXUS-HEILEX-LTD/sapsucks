import { Prisma } from '@prisma/client';
import type { z } from 'zod';
import { CsvError, csvRows, type CsvRow } from '@/shared/csv';
import { hasAtMostPlaces, type Decimal } from '@/shared/money';
import { MAX_IMPORT_ROWS, type ImportColumn, type ImportKind } from './kinds';

/** Something that keeps a file from being imported, in words for the person who made the file. */
export interface ImportProblem {
  /** The row number the spreadsheet shows, or null if it is about the file as a whole. */
  row: number | null;
  column: string | null;
  message: string;
}

const PREVIEW_ROWS = 5;
/** Few enough digits that the number is also exact where it is handled as a JSON number. */
const MAX_NUMBER = 99_999_999_999;

const columnKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
export const quoted = (value: string) => `“${value.length > 60 ? `${value.slice(0, 60)}…` : value}”`;

/** The same text whatever its capitals, its spacing and the way its accents were typed. */
export const sameText = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** The rows of a file below its column names, and the problems found in it so far. */
export class Sheet {
  readonly rows: SheetRow[] = [];
  readonly problems: ImportProblem[] = [];
  /** What people should know although it does not keep the file from being imported. */
  readonly notices: string[] = [];
  /** The first rows as they were read, without the columns that are not known. */
  readonly preview: { columns: string[]; rows: string[][] } = { columns: [], rows: [] };
  /** The field in each column of the file, or null where the column is not known. */
  private fields: Array<string | null> = [];

  constructor(readonly columns: ImportColumn[]) {}

  static read(kind: ImportKind, csv: string): Sheet {
    const sheet = new Sheet(kind.columns);
    try {
      sheet.addRows(csvRows(csv));
    } catch (error) {
      if (!(error instanceof CsvError)) throw error;
      sheet.problems.push({ row: error.row, column: null, message: error.message });
    }
    return sheet;
  }

  /** Reports something about the file as a whole. */
  reject(message: string): void {
    this.problems.push({ row: null, column: null, message });
  }

  column(field: string): ImportColumn {
    return this.columns.find((column) => column.field === field)!;
  }

  private addRows(rows: Iterable<CsvRow>): void {
    let header: CsvRow | undefined;
    let count = 0;
    const body: CsvRow[] = [];
    for (const { row, cells: untrimmed } of rows) {
      const cells = untrimmed.map((cell) => cell.trim());
      if (!cells.some(Boolean)) continue;
      if (!header) {
        header = { row, cells };
        continue;
      }
      count += 1;
      // Rows over the limit are only counted: there can be millions, too many to keep.
      if (count <= MAX_IMPORT_ROWS) body.push({ row, cells });
    }
    if (!header) return this.reject('There is nothing to import: the file is empty');
    // Workbooks and other files that are not text are full of these.
    if (header.cells.some((cell) => cell.includes('\0'))) {
      return this.reject('This is not a CSV file. Save the spreadsheet as CSV, or copy its cells and paste them here');
    }
    if (!this.readHeader(header.cells)) return;
    if (count === 0) return this.reject('There are no rows below the column names');
    if (count > MAX_IMPORT_ROWS) {
      return this.reject(`The file has ${count} rows, and ${MAX_IMPORT_ROWS} can be imported at a time. Split it up`);
    }
    for (const { row, cells } of body) this.addRow(row, cells);
  }

  private readHeader(names: string[]): boolean {
    const known = new Map(this.columns.map(({ field, label }) => [columnKey(label), field]));
    this.fields = names.slice(0, names.findLastIndex(Boolean) + 1).map((name) => known.get(columnKey(name)) ?? null);
    const required = this.columns.filter((column) => column.required);
    const missing = required.filter(({ field }) => !this.fields.includes(field));
    const repeated = this.columns.filter(({ field }) => this.fields.filter((other) => other === field).length > 1);
    const unknown = names.filter((name, index) => name && !this.fields[index]);

    if (missing.length === required.length) {
      this.reject(`The first row has to hold the names of the columns: ${this.columns.map(({ label }) => label).join(', ')}`);
      return false;
    }
    for (const { label } of missing) this.reject(`The column ${quoted(label)} is missing`);
    for (const { label } of repeated) this.reject(`There are several columns named ${quoted(label)}`);
    if (unknown.length > 0) this.notices.push(`Columns that are not known are left out: ${unknown.map(quoted).join(', ')}`);
    this.preview.columns = this.fields.flatMap((field) => field ? [this.column(field).label] : []);
    return missing.length + repeated.length === 0;
  }

  private addRow(row: number, cells: string[]): void {
    const values = new Map(this.fields.flatMap((field, index) => field ? [[field, cells[index] ?? ''] as const] : []));
    if (this.preview.rows.length < PREVIEW_ROWS) this.preview.rows.push([...values.values()]);
    const [first] = this.columns;
    if (cells.slice(this.fields.length).some(Boolean)) {
      const message = `This row has ${cells.length} cells, but there are ${this.fields.length} columns. ` +
        'A value that contains the separator has to be in quotes';
      this.problems.push({ row, column: null, message });
    } else if (values.get(first.field) === first.example) {
      // Spreadsheets may have rewritten its dates and numbers, so the first column has to do.
      this.problems.push({ row, column: null, message: 'This is the example from the template. Delete it or write over it' });
    } else {
      this.rows.push(new SheetRow(this, row, values));
    }
  }
}

/**
 * One row of a file. Reading a cell checks how its value is written: one that looks like another
 * format is reported, not guessed at, and reads as undefined. So does an empty cell.
 */
export class SheetRow {
  constructor(
    private readonly sheet: Sheet,
    readonly row: number,
    private readonly values: Map<string, string>
  ) {}

  report(field: string, message: string): void {
    this.sheet.problems.push({ row: this.row, column: this.sheet.column(field).label, message });
  }

  text(field: string): string | undefined {
    const value = this.values.get(field);
    if (!value && this.sheet.column(field).required) this.report(field, 'This cell is empty, but it needs a value');
    return value || undefined;
  }

  /** The code or number of something, such as a SKU, which has to arrive exactly as it was. */
  code(field: string): string | undefined {
    const value = this.text(field);
    if (!value || !/^\d([.,]\d+)?E\+\d+$/i.test(value)) return value;
    this.report(field, `${quoted(value)} is a long number that the spreadsheet has shortened. Format the column as text and enter it again`);
    return undefined;
  }

  date(field: string): Date | undefined {
    const value = this.text(field);
    if (!value) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      this.report(field, `${quoted(value)} is not written as YYYY-MM-DD, like 2026-12-31`);
      return undefined;
    }
    const date = new Date(`${value}T00:00:00.000Z`);
    // A day that does not exist is either invalid or becomes one of the next month.
    if (value >= '1900' && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)) return date;
    this.report(field, `${quoted(value)} is not a day in the calendar`);
    return undefined;
  }

  number(field: string, places: number): Decimal | undefined {
    const value = this.text(field);
    if (!value) return undefined;
    if (!/^-?\d+(\.\d+)?$/.test(value)) {
      const how = 'with a point for decimals and nothing between thousands, like 1234.56';
      this.report(field, /^-?[\d.,'\s]+$/.test(value) && value.includes(',')
        ? `${quoted(value)} has a comma. Write numbers ${how}`
        : `${quoted(value)} is not a plain number. Write it ${how}`);
      return undefined;
    }
    const number = new Prisma.Decimal(value);
    if (number.abs().greaterThan(MAX_NUMBER)) this.report(field, `${quoted(value)} is too large`);
    else if (!hasAtMostPlaces(number, places)) this.report(field, `${quoted(value)} has more than ${places} decimals`);
    else return number;
    return undefined;
  }

  /**
   * The whole row as a new record, checked with the rules of the form for such records. `read` has
   * the values that were read before. Undefined if the row breaks a rule, which is reported.
   */
  record<T>(schema: z.ZodType<T>, read: Record<string, unknown> = {}): T | undefined {
    const record: Record<string, unknown> = {};
    for (const { field } of this.sheet.columns) {
      const value = field in read ? read[field] : this.text(field);
      if (value === undefined) continue;
      const [name, part] = field.split('.');
      record[name] = part ? { ...(record[name] as object | undefined), [part]: value } : value;
    }
    const result = schema.safeParse(record);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      const field = issue.path.join('.');
      const value = this.values.get(field);
      // Empty and badly written cells were reported when they were read.
      if (!value || (field in read && read[field] === undefined)) continue;
      if (issue.code === 'invalid_format' && issue.format === 'email') this.report(field, `${quoted(value)} is not an email address`);
      else if (issue.code === 'too_big' && issue.origin === 'string') this.report(field, `This is longer than ${issue.maximum} characters`);
      else if (issue.code === 'too_small' && issue.origin === 'number') this.report(field, `This cannot be less than ${issue.minimum}`);
      else this.report(field, issue.message);
    }
    return undefined;
  }
}
